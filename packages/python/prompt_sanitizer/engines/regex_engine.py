"""
Regex Engine — Layer 1 of prompt-sanitizer.

Detects structured PII (email, phone, SSN, payment cards, IBANs, IPs, MAC
addresses, URLs, crypto addresses, and labelled dates of birth, passport
numbers and ZIP codes). The built-in patterns come from ``spec/patterns.json``
(shared with the JavaScript and Ruby packages) via the generated
``_builtin_patterns.py``. Checksums are validated where they exist (Luhn for
cards, mod-97 for IBAN).
"""
from __future__ import annotations

import re
from collections.abc import Callable

from ..entities import EntityType
from ..result import DetectedEntity
from ._scan import CompiledPattern, builtin, iban_valid, luhn_valid, scan

# Kept for backwards compatibility with code that imported the private names.
_luhn_valid = luhn_valid
_iban_valid = iban_valid


class RegexEngine:
    """
    Runs all regex patterns against the input text and returns detected entities.

    Custom patterns can be added at runtime via ``add_pattern()``.
    """

    def __init__(self) -> None:
        self._patterns: list[CompiledPattern] = builtin("regex")

    def add_pattern(
        self,
        entity_type: EntityType,
        pattern: str,
        confidence: float = 0.80,
        flags: int = re.IGNORECASE,
        validator: Callable[[str], bool] | None = None,
        label: str | None = None,
    ) -> None:
        """Register a custom regex pattern, optionally under a custom *label*."""
        self._patterns.append(
            CompiledPattern(
                entity_type=entity_type,
                regex=re.compile(pattern, flags),
                confidence=confidence,
                validator=validator,
                label=label,
            )
        )

    def detect(self, text: str) -> list[DetectedEntity]:
        """
        Run all patterns against *text* and return a list of DetectedEntity.

        Overlapping matches from different patterns are kept — deduplication
        happens in the Sanitizer which has the full multi-engine view.
        """
        return scan(self._patterns, text, "regex")
