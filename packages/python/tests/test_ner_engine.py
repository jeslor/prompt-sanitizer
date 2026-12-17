"""NER layer: the OpenAI Privacy Filter decoder and engine.

The decoder is checked against spec/ner.json (shared with JavaScript and
Ruby). The engine runs with a fake ONNX session, so no model is downloaded.
Set PROMPT_SANITIZER_TEST_MODEL=1 to also run against the real model.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest

from prompt_sanitizer import EntityType, Mode, NEREngine, Sanitizer
from prompt_sanitizer.engines import _privacy_filter as pf

SPEC_FILE = Path(__file__).resolve().parents[3] / "spec" / "ner.json"
SPEC = json.loads(SPEC_FILE.read_text(encoding="utf-8")) if SPEC_FILE.is_file() else None
needs_spec = pytest.mark.skipif(SPEC is None, reason="spec/ not available")


def _emissions(tokens: list[dict[str, float]]) -> list[list[float]]:
    assert SPEC is not None
    default = SPEC["decoder"]["defaultScore"]
    rows = []
    for tok in tokens:
        row = [default] * pf.NUM_LABELS
        for label, value in tok.items():
            row[pf.LABELS.index(label)] = value
        rows.append(row)
    return rows


# ── Shared constants ─────────────────────────────────────────────────────────


@needs_spec
def test_constants_match_spec() -> None:
    assert SPEC is not None
    model = SPEC["model"]
    assert list(pf.LABELS) == SPEC["labels"]
    assert {k: v.value for k, v in pf.ENTITY_MAP.items()} == SPEC["entityMap"]
    assert model["repo"] == pf.MODEL_REPO
    assert model["revision"] == pf.MODEL_REVISION
    assert model["defaultDtype"] == pf.DEFAULT_DTYPE
    assert {k: list(v) for k, v in pf.DTYPE_FILES.items()} == model["files"]
    assert SPEC["confidenceScale"] == pf.CONFIDENCE_SCALE
    assert (
        SPEC["window"]["core"],
        SPEC["window"]["context"],
    ) == (pf.WINDOW_CORE, pf.WINDOW_CONTEXT)


# ── Decoder conformance ──────────────────────────────────────────────────────


@needs_spec
@pytest.mark.parametrize(
    "case", SPEC["decoder"]["cases"] if SPEC else [], ids=lambda c: c["name"]
)
def test_viterbi_cases(case: dict) -> None:
    logprobs = _emissions(case["tokens"])
    labels = pf.viterbi(logprobs)
    assert [pf.LABELS[i] for i in labels] == case["labels"]
    spans = [
        [cat, a, z, pf.span_confidence(logprobs, labels, a, z)]
        for cat, a, z in pf.labels_to_spans(labels)
    ]
    assert spans == case["spans"]


@needs_spec
@pytest.mark.parametrize(
    "case", SPEC["spans"]["cases"] if SPEC else [], ids=lambda c: c["name"]
)
def test_labels_to_spans_cases(case: dict) -> None:
    labels = [pf.LABELS.index(name) for name in case["labels"]]
    assert [list(s) for s in pf.labels_to_spans(labels)] == case["spans"]


@needs_spec
def test_offsets_case() -> None:
    assert SPEC is not None
    off = SPEC["offsets"]
    pieces = [bytes.fromhex(h) for h in off["tokenBytes"]]
    starts, ends = pf.token_char_ranges(pieces, off["text"])
    spans = [tuple(s) for s in off["tokenSpans"]]
    got = [[c, a, z] for c, a, z, _, _ in pf.char_spans(spans, starts, ends, off["text"])]
    assert got == off["chars"]


def test_viterbi_empty_and_dense_reference_agree() -> None:
    """The O(n·k) decoder matches a plain dense Viterbi on random scores."""
    import random

    rng = random.Random(7)
    neg = -1e9

    def legal(i: int, j: int) -> bool:
        if i == 0 or (i - 1) % 4 in (2, 3):  # O, E, S
            return j == 0 or (j - 1) % 4 in (0, 3)
        return (j - 1) // 4 == (i - 1) // 4 and (j - 1) % 4 in (1, 2)

    def dense(lp: list[list[float]]) -> list[int]:
        k = pf.NUM_LABELS
        score = [lp[0][j] + (0 if j == 0 or (j - 1) % 4 in (0, 3) else neg) for j in range(k)]
        back = []
        for t in range(1, len(lp)):
            ptr, new = [], []
            for j in range(k):
                best = max(range(k), key=lambda i: (score[i] + (0 if legal(i, j) else neg), -i))
                ptr.append(best)
                new.append(score[best] + (0 if legal(best, j) else neg) + lp[t][j])
            back.append(ptr)
            score = new
        final = [s + (0 if j == 0 or (j - 1) % 4 in (2, 3) else neg) for j, s in enumerate(score)]
        last = max(range(k), key=lambda j: (final[j], -j))
        path = [last]
        for ptr in reversed(back):
            last = ptr[last]
            path.append(last)
        return path[::-1]

    assert pf.viterbi([]) == []
    for _ in range(40):
        n = rng.randrange(1, 12)
        choices = [-0.1, -1.0, -3.0, -8.0]
        lp = [[rng.choice(choices) for _ in range(pf.NUM_LABELS)] for _ in range(n)]
        assert pf.viterbi(lp) == dense(lp)


def test_windows_cover_every_token_once() -> None:
    for n in (1, 511, 512, 513, 1500, 4096):
        seen: list[int] = []
        for lo, a, z, hi in pf.windows(n):
            assert lo <= a < z <= hi <= n
            assert a - lo <= pf.WINDOW_CONTEXT and hi - z <= pf.WINDOW_CONTEXT
            seen.extend(range(a, z))
        assert seen == list(range(n))


def test_bytes_to_unicode_is_a_bijection() -> None:
    table = pf.bytes_to_unicode()
    assert sorted(table) == list(range(256))
    assert len(set(table.values())) == 256
    assert table[ord("A")] == "A" and table[ord(" ")] == "Ġ"


# ── Engine with a fake model ─────────────────────────────────────────────────


class _FakeEncoding:
    """One token per whitespace-separated piece (with its leading space)."""

    def __init__(self) -> None:
        self.pieces: list[bytes] = []

    def encode(self, text: str, allowed_special: str = "") -> list[int]:
        import re

        self.pieces = [m.group().encode() for m in re.finditer(r"\s*\S+|\s+", text)]
        return list(range(len(self.pieces)))

    def decode_single_token_bytes(self, token: int) -> bytes:
        return self.pieces[token]


class _FakeSession:
    """Tags every token that starts with an upper-case letter as part of a person."""

    def __init__(self, encoding: _FakeEncoding) -> None:
        self.encoding = encoding
        self.calls: list[int] = []

    def run(self, _outputs, feeds):
        import numpy as np

        ids = feeds["input_ids"][0].tolist()
        self.calls.append(len(ids))
        logits = np.full((1, len(ids), pf.NUM_LABELS), -10.0, dtype=np.float32)
        b, i, e, s = (pf.LABELS.index(f"{t}-private_person") for t in "BIES")
        caps = [self.encoding.pieces[t].strip()[:1].isupper() for t in ids]
        for n, cap in enumerate(caps):
            if not cap:
                logits[0, n, 0] = 5.0
                continue
            prev = n > 0 and caps[n - 1]
            nxt = n + 1 < len(caps) and caps[n + 1]
            tag = {(False, False): s, (False, True): b, (True, True): i, (True, False): e}
            logits[0, n, tag[(prev, nxt)]] = 5.0
        return [logits]


@pytest.fixture
def fake_engine():
    pytest.importorskip("numpy")
    import numpy as np

    engine = NEREngine()
    enc = _FakeEncoding()
    engine._encoding = enc
    engine._session = _FakeSession(enc)
    engine._np = np
    return engine


def test_engine_reports_spans_with_offsets(fake_engine) -> None:
    text = "please email  Ada Lovelace about it"
    [ent] = fake_engine.detect(text)
    assert ent.entity_type == EntityType.PERSON
    assert ent.original == "Ada Lovelace"
    assert text[ent.start : ent.end] == "Ada Lovelace"
    assert ent.layer == "ner"
    assert 0.85 < ent.confidence <= pf.CONFIDENCE_SCALE


def test_engine_windows_long_text(fake_engine) -> None:
    words = ["word"] * 1200 + ["Grace", "Hopper"] + ["word"] * 10
    text = " ".join(words)
    ents = fake_engine.detect(text)
    assert [e.original for e in ents] == ["Grace Hopper"]
    assert fake_engine._session.calls == [640, 768, 316]


def test_engine_empty_text(fake_engine) -> None:
    assert fake_engine.detect("") == []


def test_sanitizer_uses_the_given_engine(fake_engine) -> None:
    s = Sanitizer(mode=Mode.SMART, ner=fake_engine)
    result = s.sanitize("ask Alan Turing for alan@example.com")
    assert result.text == "ask [PERSON_1] for [EMAIL_1]"


def test_ner_engine_rejects_unknown_dtype() -> None:
    with pytest.raises(ValueError, match="Unknown dtype"):
        NEREngine(dtype="int3")


def test_missing_dependencies_warn_once_and_skip(monkeypatch) -> None:
    monkeypatch.setitem(sys.modules, "onnxruntime", None)
    engine = NEREngine()
    with pytest.warns(UserWarning, match=r"ai-prompt-sanitizer\[nlp\]"):
        assert engine.detect("Ada Lovelace") == []
    import warnings

    with warnings.catch_warnings():
        warnings.simplefilter("error")
        assert engine.detect("Ada Lovelace") == []


def test_model_dir_must_contain_files(tmp_path) -> None:
    pytest.importorskip("onnxruntime")
    pytest.importorskip("tiktoken")
    engine = NEREngine(model_dir=tmp_path)
    with pytest.raises(FileNotFoundError, match="tokenizer.json"):
        engine.detect("hello")


# ── Real model (opt-in) ──────────────────────────────────────────────────────


@pytest.mark.skipif(
    os.environ.get("PROMPT_SANITIZER_TEST_MODEL") != "1",
    reason="set PROMPT_SANITIZER_TEST_MODEL=1 to download and run the model",
)
def test_real_model_finds_a_name_and_an_address() -> None:
    text = "Hi, I'm Alice Walker and I live at 221B Baker Street, London NW1 6XE."
    found = {(e.entity_type, e.original) for e in NEREngine().detect(text)}
    assert (EntityType.PERSON, "Alice Walker") in found
    assert (EntityType.ADDRESS, "221B Baker Street, London NW1 6XE") in found
