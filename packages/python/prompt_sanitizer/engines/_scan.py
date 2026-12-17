"""Shared matching loop for the regex and secrets engines."""
from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass

from ..entities import EntityType
from ..result import DetectedEntity
from ._builtin_patterns import BUILTIN_PATTERNS, BuiltinPattern


def luhn_valid(card: str) -> bool:
    """Luhn checksum, used for payment card numbers."""
    digits = [int(d) for d in card if d.isdigit()]
    if len(digits) < 13:
        return False
    odd = digits[-1::-2]
    even = digits[-2::-2]
    total = sum(odd) + sum(sum(divmod(d * 2, 10)) for d in even)
    return total % 10 == 0


def iban_valid(iban: str) -> bool:
    """IBAN mod-97 check."""
    raw = iban.replace(" ", "").replace("-", "").upper()
    if not 15 <= len(raw) <= 34 or not raw.isascii() or not raw.isalnum():
        return False
    rearranged = raw[4:] + raw[:4]
    numeric = "".join(str(ord(c) - 55) if c.isalpha() else c for c in rearranged)
    return int(numeric) % 97 == 1


_VALIDATORS: dict[str, Callable[[str], bool]] = {"luhn": luhn_valid, "iban": iban_valid}


@dataclass
class CompiledPattern:
    entity_type: EntityType
    regex: re.Pattern[str]
    confidence: float
    group: int = 0
    validator: Callable[[str], bool] | None = None
    label: str | None = None


def builtin(layer: str) -> list[CompiledPattern]:
    """The built-in patterns for *layer* (``"regex"`` or ``"secrets"``)."""
    return [_compile(p) for p in BUILTIN_PATTERNS if p.layer == layer]


def _compile(p: BuiltinPattern) -> CompiledPattern:
    # re.ASCII keeps \d, \w, \s and \b in step with JavaScript and Ruby.
    flags = re.ASCII | (re.IGNORECASE if p.ignore_case else 0)
    return CompiledPattern(
        entity_type=p.entity_type,
        regex=re.compile(p.pattern, flags),
        confidence=p.confidence,
        group=p.group,
        validator=_VALIDATORS[p.validator] if p.validator else None,
    )


def scan(patterns: list[CompiledPattern], text: str, layer: str) -> list[DetectedEntity]:
    """
    Run each pattern over *text*. When a pattern has ``group=1`` and that group
    took part in the match, only the group is reported (e.g. the value of
    ``password = "..."``, not the whole assignment).
    """
    entities: list[DetectedEntity] = []
    for pat in patterns:
        for m in pat.regex.finditer(text):
            g = pat.group if pat.group and m.group(pat.group) is not None else 0
            value = m.group(g)
            if not value:
                continue
            if pat.validator is not None and not pat.validator(value):
                continue
            entities.append(
                DetectedEntity(
                    entity_type=pat.entity_type,
                    original=value,
                    start=m.start(g),
                    end=m.end(g),
                    confidence=pat.confidence,
                    layer=layer,
                    label=pat.label,
                )
            )
    return entities
