# Changelog — ai-prompt-sanitizer (Python)

All notable changes to this package are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

## [2.0.0] — 2026-12-18

### Breaking

- **Python 3.11 or later.** Python 3.10 is end-of-life. CI tests 3.11 to 3.14.
- **New SMART/FULL model.** The NER layer is now
  [OpenAI Privacy Filter](https://huggingface.co/openai/privacy-filter)
  (Apache-2.0), run with ONNX Runtime. It replaces Piiranha on
  transformers + PyTorch.
  - The `[nlp]` extra installs `onnxruntime`, `tiktoken`, `numpy` and
    `huggingface_hub`. It no longer installs `transformers` or `torch`.
  - The model detects `PERSON`, `ADDRESS`, `EMAIL`, `PHONE`, `URL`, `DATE`,
    `BANK_ACCOUNT` and the new `SECRET`. It does not tag organisations or
    locations, so SMART no longer reports `ORGANIZATION` or `LOCATION`.
    The old engine never reported anything in practice: it looked for
    `B-`/`I-` labels that the aggregated pipeline output does not contain.
  - The first SMART call downloads the q4 model, about 0.9 GB, into the
    Hugging Face cache.
- **Placeholders in FAST and SMART.** These modes now always use `[TYPE_N]`
  placeholders. Before, they used Faker values whenever Faker was installed.
  Faker values are FULL-mode only.
- **Secrets are always placeholders.** In FULL mode, API keys, JWTs, AWS keys,
  private keys and DB URLs render as `[API_KEY_1]`, `[JWT_1]`, and so on,
  not as fake `sk-…`/`AKIA…` look-alikes.
- **Custom patterns are case-sensitive by default.** Pass
  `flags=re.IGNORECASE` to `add_entity()` for the old behaviour.
- **Fewer false positives.** These now need a label:
  - ZIP codes: `Zip: 94105`, `CA 94105`.
  - Passport numbers: `Passport No: X1234567`.
  - Dates of birth: `DOB: 04/12/1985`.

  Bare 5-digit numbers, 9-digit numbers, `A1234567`-style IDs and plain dates
  are no longer redacted. Only the value is replaced, not the label.

### Added

- **`NEREngine` options.** `NEREngine(dtype=..., model_dir=..., revision=...,
  cache_dir=..., threads=...)`. Pass a configured engine with
  `Sanitizer(ner=...)`.
  - `model_dir` loads a local copy and works offline.
  - The model revision is pinned.
  - Text of any length is processed in 512-token windows.
- **`SECRET` entity.** Credentials that the NER model finds and no pattern
  matches. Always a placeholder.
- **Shared spec.** Entity names, the 43 built-in patterns and 60 conformance
  cases now come from `spec/`, shared with the JavaScript and Ruby packages.
- **New detections:**
  - `PASSWORD`: quoted `password: "…"` values and `FOO_PASSWORD=…`.
  - Amex and Mastercard 2-series card numbers.
  - GitLab, npm, Groq and xAI API keys.
  - AMQP connection strings.
- **Streaming that survives split tokens.** `StreamDeanonymizer` restores
  placeholders and FULL-mode fake values even when the model's stream splits
  them across chunks. `Sanitizer.stream()` uses it.
  - Also new: `Vault.restore(text, transform=None)`,
    `Vault.replacements()` and `json_string_escape`.
- **OpenAI wrapper:**
  - Works with `AsyncOpenAI`.
  - Works with `stream=True`.
  - Handles tool calls in both directions: arguments are anonymized in the
    history and restored in responses.
  - New `wrap(client, sanitizer, session=...)` shares one vault across turns.
- **`add_entity()`:**
  - Accepts `validator=` and `flags=`.
  - Keeps the custom name in placeholders, e.g. `[EMPLOYEE_ID_1]`.

### Fixed

- **SMART mode never reported anything.** See the new model above.
- **PEM private keys.** Only the `BEGIN` header was redacted, so the key body
  reached the model. Now the whole block is redacted.
- **`VaultCollisionError` in FULL mode.** It was raised when a prompt
  contained two secrets of the same type.
- **Connection strings with credentials.** In `postgres://user:pass@host` the
  `user:pass@host` part was detected as an email, and the username reached
  the model. The whole string is now one `DB_CONNECTION`.
- **Emails at the end of a sentence** (`a@b.com.`) were missed.
- **URLs swallowed trailing punctuation.**
- **`sk-learn`-style words** were treated as API keys.
- **Fake card numbers** failed the Luhn check.
- **AsyncOpenAI replies** were never deanonymized.
- **`wrap(session=...)` with an empty session** started a new session instead
  of using the one passed in.
- **`from prompt_sanitizer import *`** raised an error.

## [1.1.0] — 2026-07-18

- Vault persistence: snapshot and restore sessions across process restarts.
