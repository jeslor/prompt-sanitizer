# Benchmark results

Recorded 2026-12-18 with the code in this repository; method and setup in
[README.md](README.md). Rerun with `python run_accuracy.py` and
`python run_latency.py` in `benchmarks/python`.

**Environment:**
- Apple M1 Pro, 16 GB, macOS 27.2.
- Python 3.12.13 with onnxruntime 1.32.0, presidio-analyzer 2.2.358 (spaCy
  3.8, `en_core_web_lg`), llm-guard 0.3.16 (torch 2.7.1).
- Node 26.15 with transformers.js 4.3.2.
- Ruby 3.4.3 with the onnxruntime 0.11.9 and tokenizers 0.7.0 gems.

prompt-sanitizer and Presidio ran on the CPU. LLM Guard used the Apple GPU
(MPS), its default here. The machine had other, unrelated load, so timings are
indicative only. Accuracy does not depend on load.

## Summary

| Dataset | Tool | Recall | Precision | Leak-free docs | Median ms/doc |
| ------- | ---- | -----: | --------: | -------------: | ------------: |
| Nemotron-PII (500 docs, ~965 chars) | **prompt-sanitizer SMART** | **88.9%** | **99.0%** | **72.0%** | 104 |
| | prompt-sanitizer FAST | 29.4% | 99.7% | 8.2% | 0.6 |
| | Presidio | 73.3% | 68.3% | 29.2% | 18 |
| | LLM Guard | 48.3% | 80.8% | 7.0% | 371 |
| Gretel PII (500 docs, ~217 chars) | **prompt-sanitizer SMART** | **88.8%** | **91.5%** | **70.8%** | 48 |
| | prompt-sanitizer FAST | 24.0% | 97.8% | 5.0% | 0.1 |
| | Presidio | 69.1% | 84.1% | 28.8% | 6.7 |
| | LLM Guard | 37.8% | 95.9% | 6.2% | 85 |
| Corpus (68 texts, ~70 chars) | **prompt-sanitizer SMART** | **97.4%** | 88.2% | **97.1%** | 24 |
| | prompt-sanitizer FAST | 74.0% | **98.3%** | 77.9% | 0.1 |
| | Presidio | 77.9% | 76.6% | 76.5% | 3.6 |
| | LLM Guard | 75.3% | 97.6% | 73.5% | 73 |

**Recall** counts a value as caught only if all of it is masked.
**Precision** is a lower bound, because datasets do not label every personal
detail. **Leak-free docs** is the share of documents in which nothing from the
core categories got through. See [README.md](README.md#scoring).

**The three runtimes give the same results.** Python, JavaScript and Ruby
returned identical recall, precision and leak-free counts in both modes on all
1,068 documents. Median time per document, SMART mode:

| Dataset | Python | Ruby | JavaScript |
| ------- | -----: | ---: | ---------: |
| Nemotron-PII | 104 ms | 107 ms | 221 ms |
| Gretel PII | 48 ms | 50 ms | 120 ms |
| Corpus | 30 ms | 31 ms | 71 ms |

FAST mode takes under 1 ms per document in every runtime.

## Recall by category

Nemotron-PII:

| Category (gold values) | SMART | FAST | Presidio | LLM Guard |
| ---------------------- | ----: | ---: | -------: | --------: |
| Person (735) | 88.4% | 0.0% | 89.3% | 78.8% |
| ID numbers (434) | 91.2% | 16.1% | 53.9% | 15.2% |
| Email (254) | 99.2% | 98.8% | 99.2% | 99.2% |
| Financial (236) | 77.1% | 7.2% | 55.1% | 33.5% |
| URL (182) | 88.5% | 86.8% | 85.7% | 0.0% |
| Phone (127) | 92.1% | 65.4% | 89.8% | 96.1% |
| Date of birth (101) | 100.0% | 67.3% | 100.0% | 1.0% |
| Secrets (99) | 83.8% | 7.1% | 35.4% | 6.1% |
| Address (93) | 77.4% | 2.2% | 15.1% | 1.1% |
| Username (74) | 77.0% | 0.0% | 35.1% | 20.3% |
| Network IDs (57) | 98.2% | 84.2% | 61.4% | 61.4% |
| *Plain dates (622)* | 54.5% | 2.1% | 86.3% | 14.8% |
| *Cities, states, countries (399)* | 16.3% | 0.0% | 78.7% | 0.0% |
| *Organisations (277)* | 1.8% | 0.0% | 6.5% | 0.4% |
| *Other: occupation, age, gender, … (625)* | 1.3% | 0.0% | 20.0% | 0.6% |

Gretel PII:

| Category (gold values) | SMART | FAST | Presidio | LLM Guard |
| ---------------------- | ----: | ---: | -------: | --------: |
| ID numbers (744) | 84.5% | 13.0% | 57.9% | 13.8% |
| Person (312) | 97.1% | 0.0% | 84.9% | 85.3% |
| Date of birth (217) | 94.9% | 46.5% | 100.0% | 0.0% |
| Address (148) | 67.6% | 0.0% | 12.2% | 0.0% |
| Email (114) | 100.0% | 100.0% | 100.0% | 100.0% |
| Phone (104) | 84.6% | 32.7% | 86.5% | 93.3% |
| Financial (99) | 93.9% | 29.3% | 65.7% | 49.5% |
| Network IDs (93) | 98.9% | 78.5% | 100.0% | 78.5% |
| Username (37) | 94.6% | 0.0% | 10.8% | 18.9% |
| Secrets (11) | 72.7% | 18.2% | 9.1% | 18.2% |
| *Plain dates (170)* | 84.1% | 0.6% | 78.2% | 0.0% |
| *Cities, states, countries (44)* | 56.8% | 0.0% | 40.9% | 2.3% |
| *Organisations (17)* | 11.8% | 0.0% | 5.9% | 0.0% |

Categories in *italics* are not counted in overall recall. Corpus per-category
numbers are in the `run_accuracy.py` output. The corpus is small, but it is
where secrets show up most clearly (11 of them): SMART 100%, FAST 91%, Presidio and LLM
Guard 9%.

## Latency

Median / p95 milliseconds per call, 50 calls after warm-up, Python. The texts
are short (56 characters), medium (241) and long (4,839, about 1,300 tokens).

| Tool | Short | Medium | Long |
| ---- | ----: | -----: | ---: |
| prompt-sanitizer FAST | 0.04 / 0.05 | 0.21 / 0.21 | 4.5 / 4.7 |
| prompt-sanitizer SMART | 23 / 28 | 60 / 62 | 1,119 / 1,179 |
| Presidio (spaCy lg) | 3.4 / 3.9 | 10 / 13 | 167 / 183 |
| LLM Guard Anonymize (GPU) | 52 / 58 | 65 / 93 | 684 / 722 |

## What the numbers say

- **SMART catches the most.** It has the highest recall on every dataset, and
  leaves no core PII in 71–72% of the external documents, against 29% for
  Presidio and 7% for LLM Guard. The biggest gaps between tools are in ID
  numbers, addresses, account details, usernames and secrets.
- **FAST is for structured values and secrets only.** It catches emails, URLs,
  IP addresses and secrets with almost no false positives, in under a
  millisecond. It does not find names or street addresses, and it misses most
  of the record numbers, international phone formats and unlabelled dates of
  birth in these datasets.
- **Where SMART still leaks.** About a quarter of addresses and financial
  values, and about 10% of names and ID numbers in Nemotron, are not fully
  masked; a value counts as leaked even if only one token survives. SMART does
  not mask organisations, and masks cities and countries only when they are
  part of an address. Presidio masks those, if you need them.
- **Precision costs.** On Gretel, 174 of the 2,037 spans SMART masks (8.5%)
  overlap no labelled value:
  - 72 are dates the dataset does not label.
  - Some are personal values the dataset missed: names, emails, IP addresses,
    password hashes.
  - Others are plain mistakes: "Hydrogen peroxide" and "Bill Statement" tagged
    as people, Unix timestamps as bank accounts, "gasLimit" as a secret.

  On the hand-written corpus, SMART also masks some non-personal values: a card
  expiry, "Q3 2026", a request UUID, an order number.
- **Speed.** SMART costs about 25 ms for a short prompt on the CPU, and about
  0.25 ms per character for long text.
  - It is several times slower than Presidio.
  - It is faster than LLM Guard on short and medium prompts and on both datasets.
  - It is slower than LLM Guard on the 4,800-character text, where LLM Guard's
    GPU helps.
