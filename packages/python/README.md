# prompt sanitizer

PII and secret sanitization for Python LLM pipelines.

`prompt sanitizer` provides a typed API for detecting, redacting, anonymizing, and restoring sensitive values before they reach a model, tool, middleware layer, log sink, or SDK wrapper. FAST mode has zero required dependencies. SMART and FULL add optional NLP, synthetic replacement, and audit logging.

## What's new in the next release

- **SMART mode now uses [OpenAI Privacy Filter](https://huggingface.co/openai/privacy-filter)**,
  run with ONNX Runtime. PyTorch is no longer needed.
  - It finds names, addresses, emails, phone numbers, URLs, dates, account numbers
    and other secrets.
  - Short prompts take about 26 ms on a laptop CPU.
  - See [SMART mode](#smart-mode).
- **The same patterns in Python, JavaScript and Ruby.** They come from one shared
  spec. There are new detections (passwords, more card types and API keys) and
  fewer false positives on order numbers and dates.
- **The OpenAI wrapper handles more:** `AsyncOpenAI`, streaming and tool calls.
  Values that a stream splits across chunks are now restored correctly.
- **Python 3.11 or later.**

Some of these changes are breaking:
- SMART no longer reports `ORGANIZATION` or `LOCATION`.
- FAST and SMART always use placeholders.
- FULL mode keeps secrets as placeholders.

Details are in the [changelog](https://github.com/jeslor/prompt-sanitizer/blob/main/packages/python/CHANGELOG.md).

## Install

Python 3.11+.

```bash
pip install ai-prompt-sanitizer
pip install "ai-prompt-sanitizer[nlp]"
pip install "ai-prompt-sanitizer[synthetic]"
pip install "ai-prompt-sanitizer[integrations]"
pip install "ai-prompt-sanitizer[all]"
```

### Optional extras

| Extra          | Adds                     | Typical use                                    |
| -------------- | ------------------------ | ---------------------------------------------- |
| `nlp`          | `onnxruntime`, `tiktoken`, `numpy`, `huggingface_hub` | NER in SMART/FULL mode (no PyTorch) |
| `synthetic`    | `faker`                  | realistic fake replacements                    |
| `integrations` | framework / SDK adapters | LangChain, LlamaIndex, OpenAI, FastAPI, Django |
| `all`          | all extras               | full feature set                               |

## Quick start

```python
from prompt_sanitizer import Sanitizer, Mode

s = Sanitizer(mode=Mode.FAST)
result = s.sanitize("Contact Jane Doe at jane@example.com or 415-555-0112.")

print(result.text)
print(result.has_pii)
print(result.risk_score)
print(result.tokens)
for entity in result.entities:
    print(entity.entity_type, entity.value, entity.replacement)
```

## Modes

| Mode         | Pipeline                                  | Dependencies                | Notes                              |
| ------------ | ----------------------------------------- | --------------------------- | ---------------------------------- |
| `Mode.FAST`  | regex + secret detectors                  | none                        | sub-ms, stdlib only                |
| `Mode.SMART` | FAST + OpenAI Privacy Filter (local NER)  | `ai-prompt-sanitizer[nlp]`  | lazy-loads on first call           |
| `Mode.FULL`  | SMART + synthetic replacement + audit log | usually `nlp` + `synthetic` | best for compliance-oriented flows |

### FAST mode

```python
from prompt_sanitizer import Sanitizer, Mode

s = Sanitizer(mode=Mode.FAST)
text = "SSN 078-05-1120, card 4111 1111 1111 1111, token sk-proj-xxxxxxxxxxxxxxxxxxxxxxxx"
result = s.sanitize(text)

print(result.text)
print(result.entities)
print(result.tokens)
```

Use FAST for prompt pre-processing, log scrubbing, middleware guards, CI checks, and zero-dependency CLI tooling.

### SMART mode

```python
from prompt_sanitizer import Sanitizer, Mode

s = Sanitizer(mode=Mode.SMART)
result = s.sanitize("Hi, I'm Alice Walker and I live at 221B Baker Street, London NW1 6XE.")

print(result.text)
# Hi, I'm [PERSON_1] and I live at [ADDRESS_1].
```

SMART adds [OpenAI Privacy Filter](https://huggingface.co/openai/privacy-filter)
(Apache-2.0), a token classifier for PII, run on the CPU with ONNX Runtime.
It finds what patterns cannot: names, street addresses, private dates,
account numbers and secrets written in prose, plus emails, phone numbers and
URLs. Pattern matches still win where both fire, because validated patterns
outrank the model (model confidences are capped at 0.9).

- **Download:** the q4 weights (about 0.9 GB) come from the Hugging Face Hub on
  the first SMART call, at a pinned revision, into the normal Hugging Face
  cache (`HF_HOME`). Later runs load from disk; `HF_HUB_OFFLINE=1` works once
  the files are cached.
- **Speed and memory:** about 20–100 ms for a short prompt on a laptop CPU;
  long inputs run in 512-token windows, so memory stays around 1.3 GB.
- **Scope:** the model does not tag organizations or public places, so
  `ORGANIZATION` and `LOCATION` are not reported. It is trained mainly on
  English.

Configure it with `NEREngine` and pass it in; share one engine to load the
model once:

```python
from prompt_sanitizer import Mode, NEREngine, Sanitizer

ner = NEREngine(
    dtype="q4",           # "q4" (default), "q4f16", "quantized", "fp16", "fp32"
    model_dir=None,       # or a local copy of the model repo (tokenizer.json + onnx/)
    threads=None,         # ONNX Runtime intra-op threads
)
s = Sanitizer(mode=Mode.SMART, ner=ner)
```

If the `[nlp]` extra is not installed, SMART warns once and runs as FAST.

### FULL mode

```python
from prompt_sanitizer import Sanitizer, Mode, SQLiteAuditLog

audit = SQLiteAuditLog("prompt_sanitizer_audit.db")
s = Sanitizer(mode=Mode.FULL, locale="en_US", on_detect="redact", audit_log=audit)

result = s.sanitize("Customer Jane Doe uses jane@example.com and 415-555-0112.")
print(result.text)
print(result.tokens)
print(s.audit.export(format="json"))
```

Use FULL when you want synthetic replacement plus an audit trail.

## Public API

### `Sanitizer`

```python
Sanitizer(
    mode: Mode = Mode.FAST,
    locale: str = "en_US",
    entities: list[EntityType] | None = None,
    on_detect: str = "redact",
    audit_log: BaseAuditLog | None = None,
    ner: NEREngine | None = None,
)
```

| Parameter   | Type                       | Description                                 |
| ----------- | -------------------------- | ------------------------------------------- |
| `mode`      | `Mode`                     | detection pipeline                          |
| `locale`    | `str`                      | locale for synthetic replacement generation |
| `entities`  | `list[EntityType] \| None` | optional allowlist of entity types          |
| `on_detect` | `str`                      | `"redact"`, `"warn"`, or `"block"`          |
| `audit_log` | `BaseAuditLog \| None`     | optional audit backend                      |
| `ner`       | `NEREngine \| None`        | configured NER engine for SMART / FULL      |

| Method           | Signature                                                               | Description                                 |
| ---------------- | ----------------------------------------------------------------------- | ------------------------------------------- | --------------------------------------- |
| `sanitize`       | `sanitize(text: str, session_id: str                                    | None = None) -> SanitizeResult`             | sanitize one string                     |
| `sanitize_batch` | `sanitize_batch(texts: list[str]) -> list[SanitizeResult]`              | sanitize multiple inputs                    |
| `session`        | `session(session_id: str                                                | None = None) -> Session`                    | create a reusable anonymization session |
| `add_entity`     | `add_entity(name: str, pattern: str, confidence: float = 0.85) -> None` | register a custom entity                    |
| `stream`         | `stream(source: AsyncIterable, session: Session                         | None) -> AsyncGenerator[str, None]`         | restore streamed chunks                 |
| `guard`          | `guard(on_detect: str) -> decorator`                                    | decorate a function with sanitization logic |
| `audit`          | `.audit -> BaseAuditLog                                                 | None`                                       | access the configured audit log         |

### Detection policy

| `on_detect` value | Behavior                                               |
| ----------------- | ------------------------------------------------------ |
| `"redact"`        | rewrite the returned text                              |
| `"warn"`          | return original text, but populate entities and scores |
| `"block"`         | raise instead of returning sanitized text              |

```python
results = s.sanitize_batch(["Email a@example.com", "No sensitive data here"])

@s.guard(on_detect="redact")
def call_model(prompt: str) -> str:
    return prompt
```

---

## `Mode`, `SanitizeResult`, and `DetectedEntity`

| `Mode` value | Meaning                                       |
| ------------ | --------------------------------------------- |
| `Mode.FAST`  | regex + secrets, zero deps, sub-ms            |
| `Mode.SMART` | FAST + local NER, lazy loads on first call    |
| `Mode.FULL`  | SMART + synthetic replacement + audit log     |

| `SanitizeResult` attribute | Type                   | Description                         |
| -------------------------- | ---------------------- | ----------------------------------- |
| `text`                     | `str`                  | sanitized text                      |
| `entities`                 | `list[DetectedEntity]` | detected spans                      |
| `tokens`                   | `dict[str, str]`       | `{original_value: replacement}` map |
| `risk_score`               | `float`                | composite score from `0.0` to `1.0` |
| `has_pii`                  | `bool`                 | whether sensitive data was found    |

| `DetectedEntity` attribute | Type          | Description                     |
| -------------------------- | ------------- | ------------------------------- |
| `entity_type`              | `EntityType`  | entity classification           |
| `value`                    | `str`         | original matched value          |
| `start`                    | `int`         | inclusive start offset          |
| `end`                      | `int`         | exclusive end offset            |
| `confidence`               | `float`       | detection confidence            |
| `replacement`              | `str \| None` | replacement value, if generated |

```python
result = s.sanitize("Contact me at sam@example.com")
assert result.has_pii is True
assert 0.0 <= result.risk_score <= 1.0
for entity in result.entities:
    print(entity.entity_type, entity.value, entity.replacement)
```

## Sessions and vaults

Use sessions when the model should never see raw values, but the final response should restore them.

```python
from prompt_sanitizer import Sanitizer

s = Sanitizer()
session = s.session(session_id="support-chat-001")
clean_prompt = session.anonymize("My name is Elena Ruiz and my email is elena@company.com")
llm_reply = "Confirmed. I will email [EMAIL_1] shortly."
final_reply = session.deanonymize(llm_reply)

print(clean_prompt)
print(final_reply)
```

| `Session` API                           | Description                      |
| --------------------------------------- | -------------------------------- |
| `session.anonymize(text: str) -> str`   | replace PII with vault tokens    |
| `session.deanonymize(text: str) -> str` | restore originals from the vault |
| `session.vault: Vault`                  | access the underlying vault      |

| `Vault` API                                         | Description                     |
| --------------------------------------------------- | ------------------------------- |
| `vault.store(value: str, replacement: str) -> None` | store a mapping                 |
| `vault.lookup(replacement: str) -> str \| None`     | resolve token to original       |
| `vault.reverse(value: str) -> str \| None`          | resolve original to replacement |
| `vault.clear() -> None`                             | clear all mappings              |

```python
vault = session.vault
vault.store("alice@example.com", "[EMAIL_1]")
print(vault.lookup("[EMAIL_1]"))
print(vault.reverse("alice@example.com"))
vault.clear()
```

### Persisting sessions across restarts

By default a session's vault lives only in process memory. Pass `store=` to reattach to the same mapping later by `session_id` — e.g. after a worker restart:

```python
from prompt_sanitizer import SQLiteVaultStore

store = SQLiteVaultStore("./vault.db")
session = s.session(session_id="support-chat-001", store=store)
clean_prompt = session.anonymize("My name is Elena Ruiz and my email is elena@company.com")
session.persist()

# ...later, possibly in a new process:
resumed = s.session(session_id="support-chat-001", store=store)
final_reply = resumed.deanonymize(llm_reply)
```

`MemoryVaultStore` is the zero-dependency, same-process reference store; `SQLiteVaultStore` persists to a local SQLite file (stdlib only). Pass `auto_persist=True` to persist automatically after every `anonymize()` call instead of calling `persist()` yourself. No store is active unless you pass one.

## Custom entities

Use `add_entity()` for internal identifiers, tenant-specific secrets, or domain-specific formats.

```python
from prompt_sanitizer import Sanitizer

s = Sanitizer()
s.add_entity(name="customer_id", pattern=r"\bCUS-\d{8}\b", confidence=0.90)
s.add_entity(name="invoice_no", pattern=r"\bINV-\d{6}-[A-Z]{2}\b", confidence=0.88)

result = s.sanitize("Customer CUS-12345678 opened invoice INV-882211-US")
print(result.text)
print(result.entities)
```

## Filtering by entity type

```python
from prompt_sanitizer import Sanitizer, EntityType

s = Sanitizer(entities=[EntityType.EMAIL, EntityType.API_KEY])
result = s.sanitize("Email a@b.com and SSN 123-45-6789")
print(result.text)
```

## Audit logging

Audit backends are optional. Use them when you want structured records of detections.

### `MemoryAuditLog`

```python
from prompt_sanitizer import MemoryAuditLog, Mode, Sanitizer

audit = MemoryAuditLog()
s = Sanitizer(mode=Mode.FULL, audit_log=audit)
s.sanitize("Email finance@example.com")

print(audit.events())
print(audit.export(format="json"))
```

### `SQLiteAuditLog`

```python
from prompt_sanitizer import SQLiteAuditLog, Mode, Sanitizer

audit = SQLiteAuditLog("audit.db")
s = Sanitizer(mode=Mode.FULL, audit_log=audit)
s.sanitize("Call +1 415 555 0112", session_id="request-17")

print(audit.events())
print(audit.export(format="csv"))
```

### Audit API

| API                                       | Description                    |
| ----------------------------------------- | ------------------------------ |
| `MemoryAuditLog()`                        | in-memory list of `AuditEvent` |
| `SQLiteAuditLog(path: str)`               | SQLite-backed persisted log    |
| `.events() -> list[AuditEvent]`           | return recorded events         |
| `.export(format: "json" \| "csv") -> str` | export audit records           |

## Integrations

Install integration dependencies first:

```bash
pip install "ai-prompt-sanitizer[integrations]"
```

### LangChain

```python
from prompt_sanitizer import Sanitizer
from prompt_sanitizer.integrations.langchain import PromptSanitizerRunnable, SanitizedLLM

s = Sanitizer()
# As a runnable step in a chain
chain = PromptSanitizerRunnable(sanitizer=s) | llm | OutputParser()
result = chain.invoke("My email is dev@example.com")

# Or wrap the LLM directly
safe_llm = SanitizedLLM(llm, s)
reply = safe_llm.invoke("Contact alice@example.com with the summary.")
```

### LlamaIndex

```python
from prompt_sanitizer import Sanitizer
from prompt_sanitizer.integrations.llamaindex import PromptSanitizerPostprocessor

s = Sanitizer()
postprocessor = PromptSanitizerPostprocessor(sanitizer=s)
query_engine = index.as_query_engine(node_postprocessors=[postprocessor])
response = query_engine.query("Summarize the contract for jane@example.com")
```

### OpenAI SDK wrapper

```python
import openai
from prompt_sanitizer import Sanitizer
from prompt_sanitizer.integrations.openai import wrap

s = Sanitizer()
client = wrap(openai.OpenAI(), sanitizer=s)
response = client.chat.completions.create(
    model="gpt-5.5",
    messages=[{"role": "user", "content": "My card is 4111 1111 1111 1111"}],
)
```

What the wrapper covers:

- **Request:** message `content` (strings and text parts), plus the arguments
  of earlier assistant `tool_calls` and `tool` results in the history.
- **Response:** message `content` **and tool-call arguments** — the model only
  ever sees placeholders, but your tool function receives the real values.
  Arguments stay valid JSON even when a restored value contains quotes or
  newlines.
- **Async and streaming:** `wrap(openai.AsyncOpenAI(), s)` and `stream=True`
  work as with the plain SDK. Values split across stream chunks (placeholders
  and FULL-mode synthetic values) are restored correctly.
- **Multi-turn:** pass `session=s.session()` to `wrap()` to share one vault
  across calls; otherwise each call uses a fresh session.

For any other SDK, `StreamDeanonymizer` gives you the same chunk-safe restore:

```python
from prompt_sanitizer import StreamDeanonymizer

restorer = StreamDeanonymizer(session)
for piece in my_llm_stream:
    print(restorer.feed(piece), end="")
print(restorer.flush())
```

### FastAPI middleware

```python
from fastapi import FastAPI
from prompt_sanitizer import Sanitizer
from prompt_sanitizer.integrations.fastapi import SanitizerMiddleware

s = Sanitizer()
app = FastAPI()
app.add_middleware(SanitizerMiddleware, sanitizer=s, fields=["prompt", "message"])
```

### Django middleware

```python
MIDDLEWARE = ["prompt_sanitizer.integrations.django.SanitizerMiddleware"]
```

```python
from prompt_sanitizer import Sanitizer

PROMPT_SANITIZER = {
    "sanitizer": Sanitizer(),
    "fields": ["prompt", "message"],
}
```

## Entity types

The names are the same in the Python, JavaScript and Ruby packages; the canonical list is [`spec/entities.json`](https://github.com/jeslor/prompt-sanitizer/blob/main/spec/entities.json).

| Detected by                  | Entities |
| ---------------------------- | -------- |
| patterns (every mode)         | `EMAIL`, `PHONE`, `SSN`, `CREDIT_CARD`, `IBAN`, `CRYPTO_ADDRESS`, `IP_ADDRESS`, `MAC_ADDRESS`, `URL`, `DATE_OF_BIRTH`, `PASSPORT`, `ZIP_CODE` |
| secret patterns (every mode)  | `API_KEY`, `JWT`, `BEARER_TOKEN`, `AWS_ACCESS_KEY`, `AWS_SECRET_KEY`, `PRIVATE_KEY`, `DB_CONNECTION`, `PASSWORD` |
| local NER (SMART, FULL)       | `PERSON`, `ADDRESS`, `BANK_ACCOUNT`, `DATE`, `SECRET`, and also `EMAIL`, `PHONE`, `URL` |
| your own patterns             | `CUSTOM`, reported under your label (`add_entity`) |

Secrets are always replaced with placeholders (`[API_KEY_1]`), never with fake values. Fake values are used in FULL mode only; FAST and SMART use `[TYPE_N]` placeholders.

The patterns do not detect `DATE`: ordinary dates, order numbers and ticket IDs are left alone, because rewriting them changes what the model is reasoning about. In SMART and FULL mode the NER model reports dates it reads as personal (appointments, visits, unlabelled dates of birth) as `DATE`. It sometimes also catches dates that are not personal, such as a card expiry or "Q3 2026". To keep every plain date, pass an `entities` list that leaves `DATE` out. Register a pattern if you want every date redacted:

```python
sanitizer.add_entity("DATE", r"\b\d{4}-\d{2}-\d{2}\b")
```

---

## Operational notes

- FAST mode is stdlib-only.
- SMART lazy-loads the NER model on first use (a one-time ~0.9 GB download).
- FULL is the best fit for synthetic replacement plus audit.
- `sanitize()` is for one-shot calls.
- `session()` is for reversible multi-turn workflows.
- `sanitize_batch()` treats each input independently.

## License

MIT.
