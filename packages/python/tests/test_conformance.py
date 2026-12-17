"""Cross-runtime conformance: the shared spec/ files at the repository root."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from prompt_sanitizer import EntityType, Sanitizer
from prompt_sanitizer.synthetic import PLACEHOLDER_ONLY_TYPES

SPEC = Path(__file__).resolve().parents[3] / "spec"

pytestmark = pytest.mark.skipif(
    not SPEC.is_dir(), reason="spec/ not available (running outside the repository)"
)


def _load(name: str) -> dict:
    return json.loads((SPEC / name).read_text(encoding="utf-8"))


def _cases() -> list[dict]:
    return _load("conformance.json")["cases"] if SPEC.is_dir() else []


@pytest.mark.parametrize("case", _cases(), ids=lambda c: c["id"])
def test_detections(case: dict) -> None:
    result = Sanitizer(on_detect="warn").sanitize(case["text"])
    got = [{"type": e.name, "value": e.original} for e in result.entities]
    assert got == case["entities"]


@pytest.mark.parametrize(
    "case", [c for c in _cases() if "sanitized" in c], ids=lambda c: c["id"]
)
def test_sanitized_text(case: dict) -> None:
    assert Sanitizer().sanitize(case["text"]).text == case["sanitized"]


def test_entity_names_match_spec() -> None:
    names = [e["name"] for e in _load("entities.json")["entities"]]
    assert sorted(e.value for e in EntityType) == sorted(names)


def test_placeholder_only_types_match_spec() -> None:
    expected = set(_load("entities.json")["placeholderOnly"])
    assert {t.value for t in PLACEHOLDER_ONLY_TYPES} == expected
