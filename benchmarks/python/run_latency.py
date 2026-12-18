"""
Latency benchmark: prompt-sanitizer (FAST, SMART) vs Presidio vs LLM Guard.

Usage:
    python run_latency.py                       # all tools
    python run_latency.py --tools ps-fast,ps-smart --iters 200

Each tool runs through the same adapter as run_accuracy.py (what it would
mask in one text), on three texts. Model loading and warm-up calls are
excluded. Run on an otherwise idle machine: the model-based tools are
CPU-bound and sensitive to other load.
"""

from __future__ import annotations

import argparse
import statistics
import sys
import time
import warnings
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from run_accuracy import TOOLS

SHORT = "My email is alice@example.com and my SSN is 078-05-1120."
MEDIUM = (
    "Hi, my name is Alice Walker. "
    "You can reach me at alice@example.com or call (415) 867-5309. "
    "My SSN is 078-05-1120 and I last used card 4111 1111 1111 1111 "
    "for a payment to account GB29 NWBK 6016 1331 9268 19. "
    "Our server runs at 192.168.1.105."
)
LONG = " ".join([MEDIUM] * 20)
TEXTS = {"short": SHORT, "medium": MEDIUM, "long": LONG}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tools", default=",".join(TOOLS))
    ap.add_argument("--iters", type=int, default=100)
    ap.add_argument("--warmup", type=int, default=5)
    args = ap.parse_args()
    warnings.filterwarnings("ignore")

    sizes = ", ".join(f"{k} = {len(v):,} chars" for k, v in TEXTS.items())
    print(f"Median / p95 milliseconds over {args.iters} calls ({sizes}).\n")
    print("| Tool | " + " | ".join(f"{k} median | {k} p95" for k in TEXTS) + " |")
    print("| ---- |" + " ---: | ---: |" * len(TEXTS))
    for tool in args.tools.split(","):
        name, setup = TOOLS[tool]
        try:
            detect = setup()
        except ImportError as err:
            print(f"  skipped {name}: {err}", file=sys.stderr)
            continue
        cells = []
        for text in TEXTS.values():
            for _ in range(args.warmup):
                detect(text)
            times = []
            for _ in range(args.iters):
                t = time.perf_counter()
                detect(text)
                times.append((time.perf_counter() - t) * 1000)
            times.sort()
            cells.append(f"{statistics.median(times):.2f} | {times[int(0.95 * (len(times) - 1))]:.2f}")
        print(f"| {name} | " + " | ".join(cells) + " |", flush=True)


if __name__ == "__main__":
    main()
