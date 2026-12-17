"""
Decoding for the OpenAI Privacy Filter model (pure Python, no dependencies).

The model tags each token with one of 33 BIOES classes. This module turns
per-token log-probabilities into character spans the same way OpenAI's
reference implementation does (``opf/_core/decoding.py`` and ``spans.py`` in
github.com/openai/privacy-filter):

1. constrained Viterbi decoding over the legal BIOES transitions,
2. token labels -> token spans,
3. token byte ranges -> character ranges, trimmed of surrounding whitespace.

The constants and the conformance cases are shared with the JavaScript and
Ruby packages through ``spec/ner.json`` at the repository root.
"""
from __future__ import annotations

import math
from bisect import bisect_left, bisect_right
from collections.abc import Iterator, Sequence

from ..entities import EntityType

MODEL_REPO = "openai/privacy-filter"
MODEL_REVISION = "7ffa9a043d54d1be65afb281eddf0ffbe629385b"
DEFAULT_DTYPE = "q4"

#: ONNX files per weight format, as published in the model repository.
DTYPE_FILES: dict[str, tuple[str, ...]] = {
    "q4": ("onnx/model_q4.onnx", "onnx/model_q4.onnx_data"),
    "q4f16": ("onnx/model_q4f16.onnx", "onnx/model_q4f16.onnx_data"),
    "quantized": ("onnx/model_quantized.onnx", "onnx/model_quantized.onnx_data"),
    "fp16": (
        "onnx/model_fp16.onnx",
        "onnx/model_fp16.onnx_data",
        "onnx/model_fp16.onnx_data_1",
    ),
    "fp32": (
        "onnx/model.onnx",
        "onnx/model.onnx_data",
        "onnx/model.onnx_data_1",
        "onnx/model.onnx_data_2",
    ),
}
TOKENIZER_FILE = "tokenizer.json"

CATEGORIES: tuple[str, ...] = (
    "account_number",
    "private_address",
    "private_date",
    "private_email",
    "private_person",
    "private_phone",
    "private_url",
    "secret",
)
#: Class index -> label, in the model's output order: O, then B/I/E/S per category.
LABELS: tuple[str, ...] = ("O",) + tuple(
    f"{tag}-{cat}" for cat in CATEGORIES for tag in "BIES"
)
NUM_LABELS = len(LABELS)

ENTITY_MAP: dict[str, EntityType] = {
    "account_number": EntityType.BANK_ACCOUNT,
    "private_address": EntityType.ADDRESS,
    "private_date": EntityType.DATE,
    "private_email": EntityType.EMAIL,
    "private_person": EntityType.PERSON,
    "private_phone": EntityType.PHONE,
    "private_url": EntityType.URL,
    "secret": EntityType.SECRET,
}

#: Span confidence is this times the geometric-mean token probability, so a
#: model span never outranks a validated pattern (0.95-0.99) on overlap.
CONFIDENCE_SCALE = 0.9

#: Long inputs run in windows: each window scores WINDOW_CORE tokens and sees
#: WINDOW_CONTEXT extra tokens on each side (the model's attention band is 128).
WINDOW_CORE = 512
WINDOW_CONTEXT = 128

# Viterbi transition biases from the published viterbi_calibration.json
# ("default" operating point). All zero in the current release.
BIAS_BACKGROUND_STAY = 0.0
BIAS_BACKGROUND_TO_START = 0.0
BIAS_INSIDE_TO_CONTINUE = 0.0
BIAS_INSIDE_TO_END = 0.0
BIAS_END_TO_BACKGROUND = 0.0
BIAS_END_TO_START = 0.0

_NEG = -1e9


def _b(k: int) -> int:
    return 1 + 4 * k


_END_LIKE = tuple(i for k in range(len(CATEGORIES)) for i in (3 + 4 * k, 4 + 4 * k))  # E, S


def viterbi(logprobs: Sequence[Sequence[float]]) -> list[int]:
    """
    Best legal BIOES label path for ``logprobs`` (``[tokens][NUM_LABELS]``).

    Equivalent to the reference's dense CRF Viterbi (start, transition and
    end scores of 0 for legal moves, -1e9 otherwise; ties go to the lowest
    class index), computed in O(tokens x labels) using the transition
    structure:

    * O, B-x and S-x may follow O or any E-/S- label;
    * I-x and E-x may follow only B-x or I-x.
    """
    n = len(logprobs)
    if n == 0:
        return []
    cats = len(CATEGORIES)

    first = logprobs[0]
    score = [
        float(first[j]) + (0.0 if j == 0 or (j - 1) % 4 in (0, 3) else _NEG)
        for j in range(NUM_LABELS)
    ]
    back: list[list[int]] = []
    for t in range(1, n):
        row = logprobs[t]
        # Best predecessor among E-/S- labels (first maximum wins).
        best_end = _END_LIKE[0]
        for i in _END_LIKE[1:]:
            if score[i] > score[best_end]:
                best_end = i
        ptr = [0] * NUM_LABELS
        new = [0.0] * NUM_LABELS

        # -> O
        a, b = score[0] + BIAS_BACKGROUND_STAY, score[best_end] + BIAS_END_TO_BACKGROUND
        ptr[0], new[0] = (0, a) if a >= b else (best_end, b)
        # -> B-x / S-x
        a, b = score[0] + BIAS_BACKGROUND_TO_START, score[best_end] + BIAS_END_TO_START
        start_ptr, start_val = (0, a) if a >= b else (best_end, b)
        for k in range(cats):
            bi = _b(k)
            ii, ei, si = bi + 1, bi + 2, bi + 3
            ptr[bi] = ptr[si] = start_ptr
            new[bi] = new[si] = start_val
            # -> I-x / E-x, from B-x or I-x
            src = bi if score[bi] >= score[ii] else ii
            ptr[ii] = ptr[ei] = src
            new[ii] = score[src] + BIAS_INSIDE_TO_CONTINUE
            new[ei] = score[src] + BIAS_INSIDE_TO_END
        for j in range(NUM_LABELS):
            new[j] += float(row[j])
        back.append(ptr)
        score = new

    if not any(math.isfinite(s) for s in score):
        return [max(range(NUM_LABELS), key=lambda j, r=r: (r[j], -j)) for r in logprobs]

    final = [s + (0.0 if j == 0 or (j - 1) % 4 in (2, 3) else _NEG) for j, s in enumerate(score)]
    last = 0
    for j in range(1, NUM_LABELS):
        if final[j] > final[last]:
            last = j
    path = [last]
    for ptr in reversed(back):
        last = ptr[last]
        path.append(last)
    path.reverse()
    return path


def labels_to_spans(labels: Sequence[int]) -> list[tuple[str, int, int]]:
    """Token label ids -> ``(category, token_start, token_end)`` spans."""
    spans: list[tuple[str, int, int]] = []
    current: str | None = None
    start = 0
    for i, label in enumerate(labels):
        if label == 0:
            if current is not None:
                spans.append((current, start, i))
            current = None
            continue
        tag = "BIES"[(label - 1) % 4]
        cat = CATEGORIES[(label - 1) // 4]
        if tag == "S":
            if current is not None:
                spans.append((current, start, i))
            spans.append((cat, i, i + 1))
            current = None
        elif tag == "B":
            if current is not None:
                spans.append((current, start, i))
            current, start = cat, i
        elif tag == "I":
            if current != cat:
                if current is not None:
                    spans.append((current, start, i))
                current, start = cat, i
        else:  # E
            if current != cat:
                if current is not None:
                    spans.append((current, start, i))
                spans.append((cat, i, i + 1))
            else:
                spans.append((cat, start, i + 1))
            current = None
    if current is not None:
        spans.append((current, start, len(labels)))
    return spans


def token_char_ranges(
    token_bytes: Sequence[bytes], text: str
) -> tuple[list[int], list[int]]:
    """
    Character range of each token in *text*, from the tokens' UTF-8 bytes.

    A token that covers only part of a character's bytes is widened to the
    whole character.
    """
    char_byte_starts: list[int] = []
    char_byte_ends: list[int] = []
    cursor = 0
    for ch in text:
        char_byte_starts.append(cursor)
        cursor += len(ch.encode("utf-8"))
        char_byte_ends.append(cursor)
    starts: list[int] = []
    ends: list[int] = []
    cursor = 0
    for raw in token_bytes:
        lo, hi = cursor, cursor + len(raw)
        cursor = hi
        a = bisect_right(char_byte_ends, lo)
        z = bisect_left(char_byte_starts, hi)
        starts.append(a)
        ends.append(max(a, z))
    return starts, ends


def char_spans(
    spans: Sequence[tuple[str, int, int]],
    starts: Sequence[int],
    ends: Sequence[int],
    text: str,
) -> list[tuple[str, int, int, int, int]]:
    """
    Token spans -> ``(category, char_start, char_end, token_start, token_end)``,
    trimmed of leading/trailing whitespace; empty spans are dropped.
    """
    out: list[tuple[str, int, int, int, int]] = []
    for cat, ts, te in spans:
        a, z = starts[ts], ends[te - 1]
        while a < z and text[a].isspace():
            a += 1
        while z > a and text[z - 1].isspace():
            z -= 1
        if z > a:
            out.append((cat, a, z, ts, te))
    return out


def span_confidence(
    logprobs: Sequence[Sequence[float]], labels: Sequence[int], start: int, end: int
) -> float:
    """``CONFIDENCE_SCALE`` x geometric-mean probability of the span's labels."""
    mean = sum(float(logprobs[t][labels[t]]) for t in range(start, end)) / (end - start)
    return round(CONFIDENCE_SCALE * math.exp(mean), 4)


def windows(n_tokens: int) -> Iterator[tuple[int, int, int, int]]:
    """
    Yield ``(lo, core_start, core_end, hi)`` covering ``range(n_tokens)``:
    the model runs on tokens ``lo:hi`` and its rows for ``core_start:core_end``
    are kept.
    """
    for core_start in range(0, n_tokens, WINDOW_CORE):
        core_end = min(n_tokens, core_start + WINDOW_CORE)
        yield (
            max(0, core_start - WINDOW_CONTEXT),
            core_start,
            core_end,
            min(n_tokens, core_end + WINDOW_CONTEXT),
        )


def bytes_to_unicode() -> dict[int, str]:
    """The GPT-2 byte <-> printable-character table used by byte-level BPE vocabularies."""
    bs = list(range(ord("!"), ord("~") + 1)) + list(range(ord("¡"), ord("¬") + 1)) + list(
        range(ord("®"), ord("ÿ") + 1)
    )
    cs = bs[:]
    n = 0
    for b in range(256):
        if b not in bs:
            bs.append(b)
            cs.append(256 + n)
            n += 1
    return dict(zip(bs, (chr(c) for c in cs), strict=True))
