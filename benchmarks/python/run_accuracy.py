"""
Accuracy benchmark: prompt-sanitizer (FAST, SMART) vs Presidio vs LLM Guard.

Usage:
    pip install -r requirements.txt          # in a fresh virtualenv
    python -m spacy download en_core_web_lg  # for Presidio
    python run_accuracy.py                                   # everything
    python run_accuracy.py --datasets corpus --tools ps-fast # a subset
    python run_accuracy.py --n 200 --json results.json

Datasets (see bench_data.py): the hand-written corpus, and fixed-seed samples
of the Nemotron-PII and Gretel PII test splits, downloaded at pinned commits.

Scoring is label-agnostic, because what matters for a sanitizer is whether a
value leaves the process, not what a tool calls it:

* a gold value is *masked* when every letter and digit in it falls inside
  something the tool would replace (an address with only its house number
  masked still leaks);
* recall = masked gold values / gold values, over the CORE categories;
* precision = masked spans that overlap any gold value / masked spans (a
  lower bound: datasets do not label every personal detail);
* leak-free docs = documents where every CORE gold value is masked.

Per-category recall is reported for every category, CORE or not.
LLM Guard's Anonymize.scan() returns only rewritten text, so the adapter runs
the same analysis steps scan() does and reads the spans it would replace.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import statistics
import subprocess
import sys
import tempfile
import time
import warnings
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bench_data import CORE, DATASETS, LOADERS

Span = tuple[int, int]

# ── Tools ──────────────────────────────────────────────────────────────────


def _prompt_sanitizer(mode: str) -> Callable[[], Callable[[str], list[Span]]]:
    def setup() -> Callable[[str], list[Span]]:
        from prompt_sanitizer import Mode, Sanitizer

        s = Sanitizer(mode=Mode(mode), on_detect="warn")
        s.sanitize("warm-up: Ada Lovelace, ada@example.com")  # loads the model in SMART

        def detect(text: str) -> list[Span]:
            return [(e.start, e.end) for e in s.sanitize(text).entities]

        return detect

    return setup


def _presidio() -> Callable[[str], list[Span]]:
    from presidio_analyzer import AnalyzerEngine

    analyzer = AnalyzerEngine()  # spaCy en_core_web_lg, all default recognizers
    analyzer.analyze(text="warm-up: Ada Lovelace", language="en")

    def detect(text: str) -> list[Span]:
        return [(r.start, r.end) for r in analyzer.analyze(text=text, language="en")]

    return detect


def _llm_guard() -> Callable[[str], list[Span]]:
    from llm_guard.input_scanners import Anonymize
    from llm_guard.util import configure_logger
    from llm_guard.vault import Vault

    configure_logger(log_level="ERROR", stream=sys.stderr)
    scanner = Anonymize(Vault())  # default settings: entity types, threshold 0.5, model

    def detect(text: str) -> list[Span]:
        # The same steps Anonymize.scan() runs to choose what to replace; scan()
        # itself returns only the rewritten text, not the spans.
        results = scanner._analyzer.analyze(
            text=Anonymize.remove_single_quotes(text),  # length-preserving
            language=scanner._language,
            entities=scanner._entity_types,
            allow_list=scanner._allowed_names,
            score_threshold=scanner._threshold,
        )
        results = scanner._remove_conflicts_and_get_text_manipulation_data(results)
        merged = scanner._merge_entities_with_whitespace_between(text, results)
        return [(r.start, r.end) for r in merged]

    detect("warm-up: Ada Lovelace")
    return detect


TOOLS: dict[str, tuple[str, Callable[[], Callable[[str], list[Span]]]]] = {
    "ps-fast": ("prompt-sanitizer FAST", _prompt_sanitizer("fast")),
    "ps-smart": ("prompt-sanitizer SMART", _prompt_sanitizer("smart")),
    "presidio": ("Presidio (spaCy lg)", _presidio),
    "llm-guard": ("LLM Guard Anonymize", _llm_guard),
}

# The JavaScript and Ruby packages run as subprocesses (detect.mjs, detect.rb)
# on the same documents; their spans are scored here like the others.
BENCH_DIR = Path(__file__).resolve().parent.parent
EXTERNAL: dict[str, tuple[str, list[str], bool]] = {
    # tool: (name, command, offsets are UTF-16)
    "js-fast": (
        "prompt-sanitizer FAST (JS)",
        ["node", str(BENCH_DIR / "javascript" / "detect.mjs"), "fast"],
        True,
    ),
    "js-smart": (
        "prompt-sanitizer SMART (JS)",
        ["node", str(BENCH_DIR / "javascript" / "detect.mjs"), "smart"],
        True,
    ),
    "rb-fast": (
        "prompt-sanitizer FAST (Ruby)",
        ["bundle", "exec", "ruby", str(BENCH_DIR / "ruby" / "detect.rb"), "fast"],
        False,
    ),
    "rb-smart": (
        "prompt-sanitizer SMART (Ruby)",
        ["bundle", "exec", "ruby", str(BENCH_DIR / "ruby" / "detect.rb"), "smart"],
        False,
    ),
}
NAMES = {k: v[0] for k, v in TOOLS.items()} | {k: v[0] for k, v in EXTERNAL.items()}


def _utf16_to_cp(text: str) -> list[int]:
    """Index i of the result is the code-point offset of UTF-16 offset i."""
    out = []
    for i, ch in enumerate(text):
        out.extend([i, i] if ord(ch) > 0xFFFF else [i])
    out.append(len(text))
    return out


def _run_external(tool: str, samples: list[dict]) -> tuple[list[list[Span]], list[float]]:
    _, cmd, utf16 = EXTERNAL[tool]
    env = os.environ | {"BUNDLE_GEMFILE": str(BENCH_DIR / "ruby" / "Gemfile")}
    with tempfile.TemporaryDirectory() as tmp:
        src, dst = Path(tmp) / "in.json", Path(tmp) / "out.json"
        src.write_text(json.dumps([{"id": x["id"], "text": x["text"]} for x in samples]))
        subprocess.run([*cmd, str(src), str(dst)], check=True, env=env)
        rows = json.loads(dst.read_text())
    spans = []
    for sample, row in zip(samples, rows, strict=True):
        conv = _utf16_to_cp(sample["text"]) if utf16 else None
        spans.append([(conv[a], conv[z]) if conv else (a, z) for a, z in row["spans"]])
    return spans, [row["ms"] for row in rows]


# ── Scoring ────────────────────────────────────────────────────────────────


@dataclass
class Score:
    gold: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    masked: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    predicted: int = 0
    correct: int = 0
    docs: int = 0
    leak_free: int = 0
    times_ms: list[float] = field(default_factory=list)

    def recall(self, cats: tuple[str, ...] | None = None) -> float:
        cats = cats or CORE
        g = sum(self.gold[c] for c in cats)
        return sum(self.masked[c] for c in cats) / g if g else float("nan")

    @property
    def precision(self) -> float:
        return self.correct / self.predicted if self.predicted else float("nan")

    @property
    def f1(self) -> float:
        p, r = self.precision, self.recall()
        return 2 * p * r / (p + r) if p + r else 0.0


def _covered(text: str, a: int, z: int, mask: list[bool]) -> bool:
    return all(mask[i] for i in range(a, z) if text[i].isalnum())


def score_doc(sample: dict, spans: list[Span], s: Score) -> None:
    text = sample["text"]
    mask = [False] * len(text)
    for a, z in spans:
        for i in range(max(0, a), min(len(text), z)):
            mask[i] = True
    leak = False
    for g in sample["gold"]:
        s.gold[g["category"]] += 1
        if _covered(text, g["start"], g["end"], mask):
            s.masked[g["category"]] += 1
        elif g["category"] in CORE:
            leak = True
    for a, z in spans:
        if z <= a:
            continue
        s.predicted += 1
        if any(a < g["end"] and g["start"] < z for g in sample["gold"]):
            s.correct += 1
    s.docs += 1
    s.leak_free += not leak


def run(tool: str, samples: list[dict]) -> Score:
    s = Score()
    if tool in EXTERNAL:
        all_spans, s.times_ms = _run_external(tool, samples)
        for sample, spans in zip(samples, all_spans, strict=True):
            score_doc(sample, spans, s)
        return s
    detect = TOOLS[tool][1]()
    for sample in samples:
        t = time.perf_counter()
        spans = detect(sample["text"])
        s.times_ms.append((time.perf_counter() - t) * 1000)
        score_doc(sample, spans, s)
    return s


# ── Output ─────────────────────────────────────────────────────────────────


def _pct(x: float) -> str:
    return "—" if math.isnan(x) else f"{x:.1%}"


def report(dataset: str, samples: list[dict], scores: dict[str, Score]) -> str:
    chars = statistics.mean(len(x["text"]) for x in samples)
    lines = [
        f"### {dataset} — {len(samples)} documents, {chars:.0f} characters on average",
        "",
        "| Tool | Recall | Precision | F1 | Leak-free docs | Median ms/doc |",
        "| ---- | -----: | --------: | -: | -------------: | ------------: |",
    ]
    for tool, s in scores.items():
        lines.append(
            f"| {NAMES[tool]} | {_pct(s.recall())} | {_pct(s.precision)} | {_pct(s.f1)} "
            f"| {_pct(s.leak_free / s.docs)} | {statistics.median(s.times_ms):.1f} |"
        )
    cats = sorted({c for s in scores.values() for c in s.gold}, key=lambda c: (c not in CORE, c))
    lines += ["", "Recall by category (gold values in brackets):", ""]
    lines.append("| Category | " + " | ".join(NAMES[t] for t in scores) + " |")
    lines.append("| -------- |" + " ---: |" * len(scores))
    first = next(iter(scores.values()))
    for c in cats:
        tag = "" if c in CORE else " *"
        lines.append(
            f"| {c}{tag} ({first.gold[c]}) | "
            + " | ".join(_pct(s.recall((c,))) for s in scores.values())
            + " |"
        )
    lines += ["", "\\* not in the overall recall.", ""]
    return "\n".join(lines)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--datasets", default="corpus,nemotron,gretel")
    ap.add_argument("--tools", default=",".join(NAMES), help=f"any of {', '.join(NAMES)}")
    ap.add_argument("--n", type=int, default=500, help="documents sampled from each external dataset")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--json", type=Path, help="also write raw numbers here")
    args = ap.parse_args()
    warnings.filterwarnings("ignore")

    raw: dict[str, dict] = {}
    for dataset in args.datasets.split(","):
        loader = LOADERS[dataset]
        samples = loader() if dataset == "corpus" else loader(n=args.n, seed=args.seed)
        scores: dict[str, Score] = {}
        for tool in args.tools.split(","):
            print(f"[{dataset}] {NAMES[tool]} …", file=sys.stderr, flush=True)
            try:
                scores[tool] = run(tool, samples)
            except (ImportError, OSError, subprocess.CalledProcessError) as err:
                print(f"  skipped: {err}", file=sys.stderr)
        print(report(dataset, samples, scores))
        raw[dataset] = {
            "source": DATASETS.get(dataset, {"file": "benchmarks/corpus/pii_samples.json"}),
            "documents": len(samples),
            "tools": {
                t: {
                    "recall": s.recall(),
                    "precision": s.precision,
                    "f1": s.f1,
                    "leak_free": s.leak_free / s.docs,
                    "median_ms": statistics.median(s.times_ms),
                    "mean_ms": statistics.mean(s.times_ms),
                    "gold": dict(s.gold),
                    "masked": dict(s.masked),
                }
                for t, s in scores.items()
            },
        }
    if args.json:
        args.json.write_text(json.dumps(raw, indent=2))


if __name__ == "__main__":
    main()
