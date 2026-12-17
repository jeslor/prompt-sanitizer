"""
Secrets Engine — Layer 1 of prompt-sanitizer (secrets branch).

Detects credentials, API keys, tokens, private keys, connection strings and
passwords that should never reach an LLM. The built-in patterns come from
``spec/patterns.json`` (shared with the JavaScript and Ruby packages) via the
generated ``_builtin_patterns.py``.
"""
from __future__ import annotations

import re

from ..entities import EntityType
from ..result import DetectedEntity
from ._scan import CompiledPattern, builtin, scan


class SecretsEngine:
    """
    Detects credentials, tokens, and connection strings in text.

    Runs on every sanitize() call regardless of Mode.
    Results are merged with the RegexEngine output before deduplication.
    """

    def __init__(self) -> None:
        self._patterns: list[CompiledPattern] = builtin("secrets")

    def add_pattern(
        self,
        entity_type: EntityType,
        pattern: str,
        label: str = "custom secret",
        confidence: float = 0.85,
        flags: int = 0,
    ) -> None:
        """
        Register a custom secrets pattern. If it has a capturing group, only
        group 1 is reported. *label* is a description and is not used.
        """
        regex = re.compile(pattern, flags)
        self._patterns.append(
            CompiledPattern(
                entity_type=entity_type,
                regex=regex,
                confidence=confidence,
                group=1 if regex.groups else 0,
            )
        )

    def detect(self, text: str) -> list[DetectedEntity]:
        """Scan *text* for secrets and return a list of DetectedEntity."""
        return scan(self._patterns, text, "secrets")
