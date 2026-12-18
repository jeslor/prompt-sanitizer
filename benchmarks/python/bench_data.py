"""
Benchmark datasets, normalised to one shape.

Every sample is ``{"id", "text", "gold": [{"start", "end", "label", "category"}]}``.

* ``corpus``   — benchmarks/corpus/pii_samples.json (hand-written, includes
  secrets and PII-free texts).
* ``nemotron`` — nvidia/Nemotron-PII test split (CC BY 4.0), character spans.
* ``gretel``   — gretelai/gretel-pii-masking-en-v1 test split (Apache-2.0);
  gold values are located in the text to get spans.

The two external datasets are downloaded from the Hugging Face Hub at a
pinned commit (into the normal Hugging Face cache) and sampled with a fixed
seed, so every run sees the same documents. Nothing from them is stored in
this repository.
"""

from __future__ import annotations

import ast
import json
import random
import re
from pathlib import Path

CORPUS_PATH = Path(__file__).resolve().parent.parent / "corpus" / "pii_samples.json"

DATASETS = {
    "nemotron": {
        "repo": "nvidia/Nemotron-PII",
        "revision": "b70ffaf5ff39e079776134c5bf4381f00a9fd1ed",
        "file": "data/test-00000-of-00001.parquet",
        "license": "CC BY 4.0",
    },
    "gretel": {
        "repo": "gretelai/gretel-pii-masking-en-v1",
        "revision": "e06eb1499ca8d54470f085021cd8e54f9efac7fd",
        "file": "data/test-00000-of-00001.parquet",
        "license": "Apache-2.0",
    },
}

#: Categories a prompt sanitizer is expected to remove. Recall is reported
#: overall on these; the others (locations, organisations, plain dates,
#: demographics, ...) are shown per category only.
CORE = (
    "PERSON",
    "EMAIL",
    "PHONE",
    "ADDRESS",
    "ID_NUMBER",
    "FINANCIAL",
    "SECRET",
    "DATE_OF_BIRTH",
    "URL",
    "NETWORK",
    "USERNAME",
)

_RULES: tuple[tuple[str, str], ...] = (
    # (regex on the lower-cased label, category); first match wins
    (r"email", "EMAIL"),
    (r"phone|fax", "PHONE"),
    (r"user_?name|^handle$", "USERNAME"),
    (r"^(first_name|last_name|middle_name|name|full_name|person|given_name|surname)$", "PERSON"),
    (r"birth|^dob$", "DATE_OF_BIRTH"),
    (
        r"password|api_key|secret|token|^pin$|credential|^jwt$|private_key|db_connection|access_key|^aws_",
        "SECRET",
    ),
    (r"credit|card|account|iban|swift|routing|bank|cvv", "FINANCIAL"),
    (r"street|^address$|building|postcode|zip|postal", "ADDRESS"),
    (r"^url$|website|domain", "URL"),
    (r"^ip|ipv|mac_address|device|imei", "NETWORK"),
    (
        (
            r"ssn|social_security|passport|licen[cs]e|national_id|tax|medical_record|"
            r"health_plan|insurance|employee_id|customer_id|certificate|vehicle|plate|"
            r"^vin$|_id$|_number$|^id$|identifier|unique_id"
        ),
        "ID_NUMBER",
    ),
    (r"^(city|county|state|country|location|coordinate|latitude|longitude)$", "LOCATION"),
    (r"company|organi[sz]ation|^org$|employer", "ORGANIZATION"),
    (r"date|time", "DATE"),
)


def category(label: str) -> str:
    """Coarse category for a dataset or tool label."""
    low = label.lower()
    for pattern, cat in _RULES:
        if re.search(pattern, low):
            return cat
    return "OTHER"


def _spans_of(text: str, value: str) -> list[tuple[int, int]]:
    """Every occurrence of *value* in *text* (non-overlapping)."""
    out, start = [], 0
    while value:
        i = text.find(value, start)
        if i < 0:
            break
        out.append((i, i + len(value)))
        start = i + len(value)
    return out


def load_corpus() -> list[dict]:
    samples = []
    for s in json.loads(CORPUS_PATH.read_text(encoding="utf-8")):
        found = {(a, z, e["type"]) for e in s["entities"] for a, z in _spans_of(s["text"], e["value"])}
        gold = [{"start": a, "end": z, "label": t, "category": category(t)} for a, z, t in sorted(found)]
        samples.append({"id": s["id"], "text": s["text"], "gold": gold})
    return samples


def _parquet_rows(name: str) -> list[dict]:
    import pyarrow.parquet as pq
    from huggingface_hub import hf_hub_download

    spec = DATASETS[name]
    path = hf_hub_download(spec["repo"], spec["file"], revision=spec["revision"], repo_type="dataset")
    return pq.read_table(path).to_pylist()


def _sample(rows: list[dict], n: int, seed: int) -> list[dict]:
    rng = random.Random(seed)
    return rng.sample(rows, min(n, len(rows)))


def load_nemotron(n: int = 500, seed: int = 0) -> list[dict]:
    samples = []
    for row in _sample(_parquet_rows("nemotron"), n, seed):
        spans = ast.literal_eval(row["spans"]) if isinstance(row["spans"], str) else row["spans"]
        gold = [
            {"start": sp["start"], "end": sp["end"], "label": sp["label"], "category": category(sp["label"])}
            for sp in spans
        ]
        samples.append({"id": row["uid"], "text": row["text"], "gold": gold})
    return samples


def load_gretel(n: int = 500, seed: int = 0) -> list[dict]:
    samples = []
    for row in _sample(_parquet_rows("gretel"), n, seed):
        ents = ast.literal_eval(row["entities"]) if isinstance(row["entities"], str) else row["entities"]
        gold = []
        for e in ents:
            label = (e.get("types") or ["other"])[0]
            for a, z in _spans_of(row["text"], e["entity"]):
                gold.append({"start": a, "end": z, "label": label, "category": category(label)})
        samples.append({"id": row["uid"], "text": row["text"], "gold": gold})
    return samples


LOADERS = {"corpus": load_corpus, "nemotron": load_nemotron, "gretel": load_gretel}
