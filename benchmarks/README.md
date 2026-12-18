# Benchmarks

Accuracy and speed of **prompt-sanitizer** (FAST and SMART mode, in Python,
JavaScript and Ruby) against [Presidio](https://github.com/microsoft/presidio)
and [LLM Guard](https://github.com/protectai/llm-guard)'s Anonymize scanner.
Latest numbers: [RESULTS.md](RESULTS.md).

## Datasets

| Name | What | Documents used |
| ---- | ---- | -------------- |
| `corpus` | [`corpus/pii_samples.json`](corpus/pii_samples.json): short hand-written texts, including secrets in config files and code, tool-call JSON, log lines, and PII-free texts with look-alikes (order numbers, hashes, UUIDs, versions) | all 68 |
| `nemotron` | [nvidia/Nemotron-PII](https://huggingface.co/datasets/nvidia/Nemotron-PII) test split (CC BY 4.0): synthetic documents from 50+ domains, US and international, with character spans for 55 labels | 500, fixed seed |
| `gretel` | [gretelai/gretel-pii-masking-en-v1](https://huggingface.co/datasets/gretelai/gretel-pii-masking-en-v1) test split (Apache-2.0): synthetic business and medical documents; gold values are located in the text | 500, fixed seed |

The external datasets are downloaded from the Hugging Face Hub at pinned
commits (see [`python/bench_data.py`](python/bench_data.py)) and sampled with a
fixed seed, so every run scores the same documents. They are not stored here.

**What this does not measure.** All three datasets are synthetic, and English.
The models compared may have seen similar data in training: the Presidio
model is general-purpose spaCy, but LLM Guard's model was trained on
ai4privacy data, and OpenAI does not list Privacy Filter's training sets.

## Scoring

Labels differ between tools and datasets, and for a sanitizer what matters is
whether a value leaves the process, not what it is called. So scoring ignores
labels:

- A gold value is **masked** when every letter and digit in it is inside
  something the tool would replace. An address with only its house number
  replaced still leaks, so it is not masked.
- **Recall** = masked gold values / gold values, over the core categories:
  person, email, phone, address, ID numbers, financial, secrets, date of birth,
  URL, network identifiers, username.
- **Precision** = replaced spans that overlap some gold value / replaced spans.
  This is a lower bound, because datasets do not label every personal detail.
- **Leak-free docs** = documents in which every core gold value is masked.
- Per-category recall is also shown for categories outside the core
  (organisations, cities and countries, plain dates, demographics).

Dataset labels are grouped into categories by `category()` in
`python/bench_data.py`.

Each tool runs with its default settings:

- **prompt-sanitizer:** `on_detect="warn"`, so entities are reported.
- **Presidio:** `AnalyzerEngine()` with spaCy `en_core_web_lg` and all default
  recognizers.
- **LLM Guard:** `Anonymize(Vault())`. `scan()` returns only rewritten text, so
  the adapter runs the same analysis steps as `scan()` and reads the spans it
  would replace.

## Running

Python 3.12 in a fresh virtualenv:

```bash
cd benchmarks/python
pip install -r requirements.txt
python -m spacy download en_core_web_lg

python run_accuracy.py                                   # all datasets and tools
python run_accuracy.py --datasets corpus --tools ps-fast,ps-smart
python run_accuracy.py --n 1000 --json results.json      # bigger samples, raw numbers
python run_latency.py                                    # fixed texts, median / p95
```

The JavaScript and Ruby packages are scored through the same runner (tools
`js-fast`, `js-smart`, `rb-fast`, `rb-smart`). The runner calls
[`javascript/detect.mjs`](javascript/detect.mjs) and
[`ruby/detect.rb`](ruby/detect.rb), which print the spans each package would
mask. Set them up first:

```bash
(cd packages/javascript && npm install && npm run build)   # includes transformers.js
(cd benchmarks/ruby && bundle install)                     # includes onnxruntime, tokenizers
```

Tools that are not installed are skipped. SMART mode downloads the OpenAI
Privacy Filter model (about 0.9 GB) on first use.
