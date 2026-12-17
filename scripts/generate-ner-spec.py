"""Generate spec/ner.json: Privacy Filter constants + decoder conformance cases.

Expected values come from a line-by-line NumPy port of openai/privacy-filter
opf/_core/decoding.py (ViterbiCRFDecoder) and opf/_core/spans.py
(labels_to_spans, token_char_ranges_for_text, token_spans_to_char_spans,
trim_char_spans_whitespace).
"""

import json
import math
import sys
from bisect import bisect_left, bisect_right

import numpy as np

CATS = [
    "account_number",
    "private_address",
    "private_date",
    "private_email",
    "private_person",
    "private_phone",
    "private_url",
    "secret",
]
LABELS = ["O"] + [f"{t}-{c}" for c in CATS for t in "BIES"]
C = len(LABELS)
TAG = [None] + [name.split("-", 1)[0] for name in LABELS[1:]]
SPAN = [None] + [name.split("-", 1)[1] for name in LABELS[1:]]
NEG = -1e9
DEFAULT_SCORE = -20.0

ENTITY_MAP = {
    "account_number": "BANK_ACCOUNT",
    "private_address": "ADDRESS",
    "private_date": "DATE",
    "private_email": "EMAIL",
    "private_person": "PERSON",
    "private_phone": "PHONE",
    "private_url": "URL",
    "secret": "SECRET",
}
CONFIDENCE_SCALE = 0.9


def tables():
    start = np.full(C, NEG)
    end = np.full(C, NEG)
    trans = np.full((C, C), NEG)
    for i in range(C):
        t, s = TAG[i], SPAN[i]
        if t in ("B", "S") or i == 0:
            start[i] = 0.0
        if t in ("E", "S") or i == 0:
            end[i] = 0.0
        for j in range(C):
            nt, ns = TAG[j], SPAN[j]
            nbg = j == 0
            if i == 0 or t in ("E", "S"):
                ok = nbg or nt in ("B", "S")
            else:
                ok = s == ns and nt in ("I", "E")
            if ok:
                trans[i, j] = 0.0  # all calibration biases are 0.0 in the shipped calibration
    return start, end, trans


START, END, TRANS = tables()


def viterbi(lp):
    T = lp.shape[0]
    if T == 0:
        return []
    scores = lp[0] + START
    bp = np.zeros((max(T - 1, 0), C), dtype=np.int64)
    for t in range(1, T):
        cand = scores[:, None] + TRANS
        bp[t - 1] = cand.argmax(axis=0)  # first max wins, like torch.max
        scores = cand.max(axis=0) + lp[t]
    if not np.isfinite(scores).any():
        return [int(x) for x in lp.argmax(axis=1)]
    scores = scores + END
    last = int(scores.argmax())
    path = [last]
    for t in range(T - 2, -1, -1):
        last = int(bp[t, last])
        path.append(last)
    return path[::-1]


def labels_to_spans(labels):
    spans = []
    cur = None
    st = None
    prev = None
    for i, lab in enumerate(labels):
        t, s = TAG[lab], SPAN[lab]
        if lab == 0:
            if cur is not None:
                spans.append((cur, st, i))
            cur = st = None
            prev = i
            continue
        if t == "S":
            if cur is not None:
                spans.append((cur, st, prev + 1))
            spans.append((s, i, i + 1))
            cur = st = None
        elif t == "B":
            if cur is not None:
                spans.append((cur, st, prev + 1))
            cur, st = s, i
        elif t == "I":
            if cur is None or cur != s:
                if cur is not None:
                    spans.append((cur, st, prev + 1))
                cur, st = s, i
        elif t == "E":
            if cur is None or cur != s:
                if cur is not None:
                    spans.append((cur, st, prev + 1))
                spans.append((s, i, i + 1))
            else:
                spans.append((cur, st, i + 1))
            cur = st = None
        prev = i
    if cur is not None:
        spans.append((cur, st, prev + 1))
    return spans


def char_ranges(token_bytes, text, utf16=False):
    unit = (lambda ch: len(ch.encode("utf-16-le")) // 2) if utf16 else (lambda ch: 1)
    cbs, cbe, cstart_unit = [], [], []
    b = 0
    u = 0
    for ch in text:
        cbs.append(b)
        b += len(ch.encode())
        cbe.append(b)
        cstart_unit.append(u)
        u += unit(ch)
    cstart_unit.append(u)
    starts, ends = [], []
    cur = 0
    for tb in token_bytes:
        s0, e0 = cur, cur + len(tb)
        cur = e0
        a = bisect_right(cbe, s0)
        z = bisect_left(cbs, e0)
        if z < a:
            z = a
        starts.append(cstart_unit[a])
        ends.append(cstart_unit[z])
    return starts, ends


def finish(spans, token_bytes, text, utf16=False):
    starts, ends = char_ranges(token_bytes, text, utf16)
    units = []
    for ch in text:
        n = len(ch.encode("utf-16-le")) // 2 if utf16 else 1
        units.extend([ch] * n)
    out = []
    for lab, ts, te in spans:
        a, z = starts[ts], ends[te - 1]
        if z <= a:
            continue
        while a < z and units[a].isspace():
            a += 1
        while z > a and units[z - 1].isspace():
            z -= 1
        if z > a:
            out.append([lab, a, z])
    return out


def emissions(tokens):
    lp = np.full((len(tokens), C), DEFAULT_SCORE)
    for i, tok in enumerate(tokens):
        for lab, v in tok.items():
            lp[i, LABELS.index(lab)] = v
    return lp


def confidence(lp, labels, ts, te):
    mean = sum(lp[k, labels[k]] for k in range(ts, te)) / (te - ts)
    return round(CONFIDENCE_SCALE * math.exp(mean), 4)


DECODE_CASES = [
    (
        "person_bioes",
        "A clean B-E person span between background tokens.",
        [{"O": -0.01}, {"B-private_person": -0.05}, {"E-private_person": -0.1}, {"O": -0.02}],
    ),
    (
        "i_without_b_is_repaired",
        "Argmax would start with I-, which BIOES forbids; Viterbi picks the best valid path (B then E).",
        [
            {"O": -0.01},
            {"I-private_person": -0.1, "B-private_person": -2.5},
            {"E-private_person": -0.05},
        ],
    ),
    ("single_token_email", "S- is a one-token span.", [{"S-private_email": -0.01}, {"O": -0.01}]),
    (
        "adjacent_spans",
        "E- followed directly by S- of another type: two spans, no background between.",
        [{"B-private_person": -0.1}, {"E-private_person": -0.1}, {"S-private_phone": -0.2}],
    ),
    (
        "unterminated_at_end",
        "The end constraint forbids finishing on B-/I-; the path must close the span.",
        [
            {"O": -0.01},
            {"B-private_address": -0.1},
            {"I-private_address": -0.1, "E-private_address": -1.5},
        ],
    ),
    (
        "type_switch_inside_span",
        "I-person then I-address is not a legal transition; Viterbi must choose one consistent span.",
        [
            {"B-private_person": -0.1},
            {"I-private_person": -0.2, "I-private_address": -0.1},
            {"E-private_person": -0.1},
        ],
    ),
    ("all_background", "Nothing detected.", [{"O": -0.01}, {"O": -0.01}, {"O": -0.01}]),
    (
        "long_secret",
        "A B-I-I-E span of four tokens.",
        [
            {"B-secret": -0.3},
            {"I-secret": -0.2},
            {"I-secret": -0.2},
            {"E-secret": -0.3},
            {"O": -0.01},
        ],
    ),
    (
        "ties_pick_lowest_index",
        "Equal scores: argmax picks the lowest class index (O beats every span label).",
        [{"O": -1.0, "S-private_date": -1.0}],
    ),
]

SPAN_CASES = [
    ("stray_i_then_e", ["O", "I-private_person", "E-private_person"]),
    ("b_then_o", ["B-private_url", "O"]),
    ("lone_e", ["O", "E-private_date", "O"]),
    ("b_b", ["B-private_person", "B-private_person", "E-private_person"]),
    ("i_type_change", ["B-private_person", "I-private_address", "E-private_address"]),
    ("e_type_mismatch", ["B-private_person", "E-private_address"]),
    ("open_at_end", ["O", "B-secret", "I-secret"]),
    ("s_inside_open_span", ["B-private_person", "S-private_email", "E-private_person"]),
]

# Offsets: text, how its UTF-8 bytes are split into tokens, and token spans.
OFFSET_TEXT = "Hi Ünal 😀 at x@y.io \n"
OFFSET_SPLITS = [2, 2, 1, 3, 1, 2, 2, 1, 2, 1, 1, 1, 4, 1, 1]  # byte length of each token
OFFSET_SPANS = [
    [
        "private_person",
        1,
        4,
    ],  # " " + half of "Ü", the other half, "nal" -> "Ünal" once the space is trimmed
    ["private_url", 5, 6],  # the first two bytes of the emoji -> the whole emoji
    ["private_email", 9, 15],  # " x@y.io \n" -> surrounding whitespace trimmed
    ["secret", 13, 15],  # whitespace only -> dropped
]


def main(out_path):
    raw = OFFSET_TEXT.encode()
    assert sum(OFFSET_SPLITS) == len(raw), (sum(OFFSET_SPLITS), len(raw))
    pieces, c = [], 0
    for n in OFFSET_SPLITS:
        pieces.append(raw[c : c + n])
        c += n

    decode = []
    for name, desc, toks in DECODE_CASES:
        lp = emissions(toks)
        labels = viterbi(lp)
        spans = labels_to_spans(labels)
        decode.append(
            {
                "name": name,
                "description": desc,
                "tokens": toks,
                "labels": [LABELS[x] for x in labels],
                "spans": [[s, a, b, confidence(lp, labels, a, b)] for s, a, b in spans],
            }
        )
    span_cases = [
        {
            "name": n,
            "labels": seq,
            "spans": [list(x) for x in labels_to_spans([LABELS.index(y) for y in seq])],
        }
        for n, seq in SPAN_CASES
    ]
    spec = {
        "$comment": "Privacy Filter NER contract shared by the Python, JavaScript and Ruby packages. Generated by scripts/generate-ner-spec.py; expected values follow openai/privacy-filter opf/_core/decoding.py and spans.py.",
        "version": 1,
        "model": {
            "repo": "openai/privacy-filter",
            "revision": "7ffa9a043d54d1be65afb281eddf0ffbe629385b",
            "license": "Apache-2.0",
            "encoding": "o200k_base",
            "defaultDtype": "q4",
            "files": {
                "q4": ["onnx/model_q4.onnx", "onnx/model_q4.onnx_data"],
                "q4f16": ["onnx/model_q4f16.onnx", "onnx/model_q4f16.onnx_data"],
                "quantized": ["onnx/model_quantized.onnx", "onnx/model_quantized.onnx_data"],
                "fp16": [
                    "onnx/model_fp16.onnx",
                    "onnx/model_fp16.onnx_data",
                    "onnx/model_fp16.onnx_data_1",
                ],
                "fp32": [
                    "onnx/model.onnx",
                    "onnx/model.onnx_data",
                    "onnx/model.onnx_data_1",
                    "onnx/model.onnx_data_2",
                ],
            },
            "tokenizerFiles": ["tokenizer.json", "tokenizer_config.json", "config.json"],
            "inputs": ["input_ids", "attention_mask"],
            "output": "logits",
        },
        "labels": LABELS,
        "entityMap": ENTITY_MAP,
        "confidenceScale": CONFIDENCE_SCALE,
        "window": {"core": 512, "context": 128},
        "decoder": {
            "defaultScore": DEFAULT_SCORE,
            "$comment": "Each token lists log-probabilities for some labels; every other label scores defaultScore. Span tuples are [category, tokenStart, tokenEnd, confidence].",
            "cases": decode,
        },
        "spans": {
            "$comment": "labels_to_spans on a fixed label sequence. Span tuples are [category, tokenStart, tokenEnd].",
            "cases": span_cases,
        },
        "offsets": {
            "$comment": "Token byte pieces (hex) of text; token spans become character spans after whitespace trimming. 'chars' counts code points (Python, Ruby); 'utf16' counts UTF-16 code units (JavaScript).",
            "text": OFFSET_TEXT,
            "tokenBytes": [p.hex() for p in pieces],
            "tokenSpans": OFFSET_SPANS,
            "chars": finish([tuple(s) for s in OFFSET_SPANS], pieces, OFFSET_TEXT),
            "utf16": finish([tuple(s) for s in OFFSET_SPANS], pieces, OFFSET_TEXT, utf16=True),
        },
    }
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(spec, f, indent=2, ensure_ascii=False)
        f.write("\n")


if __name__ == "__main__":
    main(sys.argv[1])
