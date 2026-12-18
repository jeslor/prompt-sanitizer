<p align="center">
  <img src="assets/prompt_sanitizer.png" alt="PII and secret sanitization for Python, TypeScript and Ruby LLM pipelines" width="900">
</p>

# prompt sanitizer

[![Python >=3.11](https://img.shields.io/badge/python-%E2%89%A53.11-3776AB?logo=python&logoColor=white)](packages/python/)
[![Node >=22](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](packages/javascript/)
[![Ruby >=3.3](https://img.shields.io/badge/ruby-%E2%89%A53.3-CC342D?logo=ruby&logoColor=white)](packages/ruby/)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](#license)
[![Python CI](https://github.com/jeslor/prompt-sanitizer/actions/workflows/python-publish.yml/badge.svg)](https://github.com/jeslor/prompt-sanitizer/actions/workflows/python-publish.yml)
[![npm CI](https://github.com/jeslor/prompt-sanitizer/actions/workflows/publish-npm.yml/badge.svg)](https://github.com/jeslor/prompt-sanitizer/actions/workflows/publish-npm.yml)
[![Ruby CI](https://github.com/jeslor/prompt-sanitizer/actions/workflows/ruby-publish.yml/badge.svg)](https://github.com/jeslor/prompt-sanitizer/actions/workflows/ruby-publish.yml)

Privacy-first PII sanitization for LLM pipelines — **Python, TypeScript/JavaScript, and Ruby from one monorepo**.

`prompt sanitizer` runs **entirely in-process**: no cloud calls, no telemetry, no outbound dependency on third-party redaction APIs. In FAST mode it stays lean with **zero ML dependencies**. In SMART and FULL modes it adds **fully local NER** for names, addresses and other free-text PII using [OpenAI Privacy Filter](https://huggingface.co/openai/privacy-filter). All three packages run the same model and decoder and return the same results. SMART and FULL also add bidirectional deanonymization, synthetic replacements, and audit logging. The Ruby gem brings the same pipeline to Rails and Rack applications with native integrations and zero required runtime dependencies.

---

## Why teams pick prompt sanitizer

- 🛡️ **Local-only by design** — sanitize prompts before they leave your process
- ⚡ **Sub-millisecond FAST mode** — regex + secrets engine, zero ML deps
- 🧠 **Local NER in SMART/FULL** — OpenAI Privacy Filter (Apache-2.0) on ONNX Runtime: `onnxruntime` in Python, transformers.js 4 in JS, the `onnxruntime` gem in Ruby. No PyTorch, and identical results in all three.
- 🔁 **Bidirectional vault** — anonymize input, send placeholders to the LLM, restore originals in the response
- 🎭 **Synthetic replacements** — realistic fake names, emails, phones, addresses via Faker instead of blunt `[REDACTED]`
- 🔐 **Secrets coverage built in** — OpenAI, Anthropic, GitHub, AWS, JWT, DB URLs, private keys, and more
- 🧾 **Tamper-evident audit logging** — hashed event records with in-memory and SQLite backends
- 🔌 **Framework integrations** — OpenAI SDK, LangChain, LlamaIndex, FastAPI, Django, Vercel AI SDK, Express, Next.js, Rails/Rack, ActionController, ActiveJob
- 🔄 **Three runtimes, one spec** — Python, TypeScript and Ruby share entity names, patterns and conformance tests ([`spec/`](spec/))

---

## What's new

The next release modernises all three packages.
- **New SMART model.** OpenAI Privacy Filter runs locally, with no PyTorch.
- **One shared spec.** The same patterns and conformance tests run in every
  runtime.
- **Agent support.** The OpenAI and Vercel AI SDK wrappers handle tool calls
  and streams.
- **Next.js.** A route-handler wrapper replaces the middleware.
- **Current runtimes only.**

Some changes are breaking. See the changelogs for [Python](packages/python/CHANGELOG.md), [JavaScript](packages/javascript/CHANGELOG.md) and [Ruby](packages/ruby/CHANGELOG.md).

---

## Modes

| Mode      | What runs                                 | Best for                                                               |
| --------- | ----------------------------------------- | ---------------------------------------------------------------------- |
| **FAST**  | Regex + secrets engine                    | High-throughput prompt filtering, edge workloads, low-latency services |
| **SMART** | FAST + local NER                          | User-generated input where names, addresses, and context PII matter    |
| **FULL**  | SMART + synthetic replacement + audit log | Production workflows, compliance, GDPR/HIPAA-sensitive systems         |

### What that means in practice

- **FAST** catches structured PII and secrets with no ML model load.
- **SMART** adds a local model for people, street addresses, and PII that patterns miss (phone numbers and emails written oddly, account numbers, credentials).
- **FULL** is the "ship it" mode: safer replacements, auditability, and reversible vault-based workflows.

---

## Benchmark snapshot

Recall and precision on 500 documents from each of two public PII datasets,
[Nemotron-PII](https://huggingface.co/datasets/nvidia/Nemotron-PII) and
[Gretel PII](https://huggingface.co/datasets/gretelai/gretel-pii-masking-en-v1).
A value counts as caught only if all of it is masked. "Leak-free" is the share
of documents in which nothing personal got through.

| Tool                       | Nemotron recall / precision | Gretel recall / precision | Leak-free docs | Short prompt |
| -------------------------- | --------------------------- | ------------------------- | -------------- | ------------ |
| **prompt sanitizer SMART** | **88.9% / 99.0%**           | **88.8% / 91.5%**         | **71–72%**     | ~25 ms       |
| prompt sanitizer FAST      | 29.4% / 99.7%               | 24.0% / 97.8%             | 5–8%           | 0.04 ms      |
| Presidio (spaCy lg)        | 73.3% / 68.3%               | 69.1% / 84.1%             | 29%            | ~3 ms        |
| LLM Guard Anonymize        | 48.3% / 80.8%               | 37.8% / 95.9%             | 6–7%           | ~50 ms       |

The datasets are mostly names, addresses and record numbers, which FAST
mode's patterns are not meant to find. On the 11 secrets in the hand-written
corpus (keys in config files, code and headers), FAST catches 10 and SMART all
11; Presidio and LLM Guard catch 1 each. Python, JavaScript
and Ruby gave identical results on every document.

Full tables, per-category recall, the method and its limits are in
[`benchmarks/RESULTS.md`](benchmarks/RESULTS.md) and
[`benchmarks/README.md`](benchmarks/README.md).

---

## Installation

### Python

```bash
pip install ai-prompt-sanitizer              # FAST mode — zero ML deps
pip install 'ai-prompt-sanitizer[nlp]'       # + local NER for SMART/FULL
pip install 'ai-prompt-sanitizer[synthetic]' # + realistic fake replacements
pip install 'ai-prompt-sanitizer[all]'       # everything
```

### JavaScript / TypeScript

```bash
npm install prompt-sanitizer

# optional: NER support for SMART/FULL (transformers.js 4.2 or later)
npm install @huggingface/transformers

# optional: synthetic replacement
npm install @faker-js/faker
```

### Ruby

```bash
# Gemfile
gem "prompt-sanitizer"
bundle install

# SMART / FULL mode — local NER (OpenAI Privacy Filter)
gem "onnxruntime"
gem "tokenizers"

# FULL mode — realistic synthetic replacements
gem "faker"
```

### Runtime requirements

- **Python:** `>=3.11`
- **Node.js:** `>=22`
- **Ruby:** `>=3.3`

---

## Quick start — Python

```python
from prompt_sanitizer import Mode, Sanitizer, SQLiteAuditLog

# 1) One-shot sanitize
s = Sanitizer()  # Mode.FAST by default
result = s.sanitize("Hi, I'm Alice. Email me at alice@example.com")
print(result.text)      # redacted / replaced text
print(result.entities)  # list[DetectedEntity]
print(result.tokens)    # original -> placeholder mapping

# 2) Bidirectional session (anonymize -> LLM -> deanonymize)
session = s.session()
clean = session.anonymize("Call Alice at (415) 867-5309")
reply = call_llm(clean)             # model sees placeholders, not raw PII
final = session.deanonymize(reply)  # restore originals in the model output

# 3) Guard a call site
@s.guard(on_detect="redact")
def call_openai(prompt: str) -> str:
    return prompt

# 4) SMART mode with local NER
smart = Sanitizer(mode=Mode.SMART)
result = smart.sanitize("My name is Dr. John Smith")
print([(e.entity_type, e.value) for e in result.entities])

# 5) FULL mode with persistent audit log
audit = SQLiteAuditLog("./prompt-sanitizer-audit.db")
full = Sanitizer(mode=Mode.FULL, audit_log=audit)
full.sanitize("Contact alice@example.com about claim 123-45-6789")
print(audit.export(format="json", since="1d"))
```

### Common Python integrations

- **OpenAI SDK wrapper** — sanitize `messages` before send, deanonymize responses after receive
- **LangChain** — runnable + LLM wrappers
- **LlamaIndex** — node/postprocessor integration
- **FastAPI / Starlette** — request middleware for chat endpoints
- **Django** — middleware for inbound/outbound application flows

Example import paths:

```python
from prompt_sanitizer.integrations.openai import wrap
from prompt_sanitizer.integrations.langchain import PromptSanitizerRunnable, SanitizedLLM
from prompt_sanitizer.integrations.fastapi import SanitizerMiddleware
from prompt_sanitizer.integrations.django import SanitizerMiddleware
from prompt_sanitizer.integrations.llamaindex import PromptSanitizerPostprocessor
```

---

## Quick start — JavaScript / TypeScript

```ts
import { Mode, Sanitizer, AuditLog } from "prompt-sanitizer";

// 1) One-shot sanitize
const s = new Sanitizer();
const result = await s.sanitize("Hi, I'm Alice. Email alice@example.com");
console.log(result.text); // redacted / replaced text
console.log(result.entities); // DetectedEntity[]
console.log(result.tokens); // original -> placeholder mapping

// 2) Bidirectional session
const session = s.session();
const clean = await session.anonymize("Call Alice at (415) 867-5309");
const reply = await callLLM(clean);
const final = session.deanonymize(reply);

// 3) Guard a function
const safeCall = s.guard(async (prompt: string) => {
  return prompt;
});

// 4) SMART mode with local NER
const smart = new Sanitizer({ mode: Mode.SMART });
const smartResult = await smart.sanitize("My name is Dr. John Smith");
console.log(smartResult.entities);

// 5) FULL mode with audit log
const audit = new AuditLog();
const full = new Sanitizer({ mode: Mode.FULL, auditLog: audit });
await full.sanitize("Email alice@example.com and JWT eyJhbGciOi...");
console.log(audit.events());
```

### Common JS/TS integrations

- **Vercel AI SDK** — wrap `generateText` and `streamText`
- **Express / Hono** — sanitize request bodies, restore placeholders in responses
- **Next.js** — middleware helpers for server-side flows
- **LangChain.js** — sanitized wrappers for LLMs and chains
- **LlamaIndex.TS** — post-process nodes before they hit your model stack

Example import paths:

```ts
import {
  createExpressMiddleware,
  createHonoMiddleware,
} from "prompt-sanitizer/integrations/express";
import { createNextjsMiddleware } from "prompt-sanitizer/integrations/nextjs";
import {
  wrapGenerate,
  wrapStream,
} from "prompt-sanitizer/integrations/vercel-ai";
import { SanitizedLLM } from "prompt-sanitizer/integrations/langchain";
import { PromptSanitizerNodePostprocessor } from "prompt-sanitizer/integrations/llamaindex";
```

### Express example

```ts
import express from "express";
import { Sanitizer, Mode } from "prompt-sanitizer";
import { createExpressMiddleware } from "prompt-sanitizer/integrations/express";

const app = express();
app.use(express.json());
app.use(createExpressMiddleware(new Sanitizer({ mode: Mode.SMART })));
```

### Vercel AI SDK example

```ts
import { generateText, streamText } from "ai";
import { openai } from "@ai-sdk/openai";
import { Sanitizer } from "prompt-sanitizer";
import {
  wrapGenerate,
  wrapStream,
} from "prompt-sanitizer/integrations/vercel-ai";

const sanitizer = new Sanitizer();
const safeGenerateText = wrapGenerate(sanitizer, generateText);
const safeStreamText = wrapStream(sanitizer, streamText);

const { text } = await safeGenerateText({
  model: openai("gpt-5.5"),
  prompt: "My email is alice@example.com. Summarize this request.",
});

const result = await safeStreamText({
  model: openai("gpt-5.5"),
  prompt: "Call Alice at 415-867-5309 tomorrow.",
});
```

---

## Quick start — Ruby

```ruby
require "prompt_sanitizer"

# 1) One-shot sanitize
s = PromptSanitizer::Sanitizer.new   # :fast mode by default
result = s.sanitize("Hi, I'm Alice. Email me at alice@example.com")
puts result.text      # "Hi, I'm Alice. Email me at [EMAIL_1]"
puts result.entities  # [#<DetectedEntity entity_type=:email ...>]
puts result.any?      # true

# 2) Bidirectional session (anonymize → LLM → deanonymize)
session = s.session
clean   = session.anonymize("Call Alice at (415) 867-5309")
reply   = call_llm(clean)             # model sees [PHONE_1], not the real number
final   = session.deanonymize(reply)  # originals restored

# Block form — vault cleared automatically
s.session do |sess|
  clean = sess.anonymize(user_prompt)
  sess.deanonymize(llm_client.chat(clean))
end

# 3) SMART mode with NER (requires `gem "onnxruntime"` and `gem "tokenizers"`)
smart  = PromptSanitizer::Sanitizer.new(mode: :smart)
result = smart.sanitize("My name is Dr. John Smith")
puts result.entities.map { |e| [e.entity_type, e.original] }

# 4) FULL mode with audit log + realistic fake replacements
audit = PromptSanitizer::Audit::MemoryAuditLog.new
full  = PromptSanitizer::Sanitizer.new(mode: :full, audit_log: audit)
full.sanitize("Contact alice@example.com about claim 234-56-7890")
puts audit.export(format: :json, since: "1h")

# 5) Block on PII
strict = PromptSanitizer::Sanitizer.new(on_detect: :block)
begin
  strict.sanitize("My SSN is 234-56-7890")
rescue PromptSanitizer::PIIDetectedError => e
  puts e.entities.first.entity_type   # => :ssn
end
```

### Rails quick start

```bash
rails generate prompt_sanitizer:install
# → creates config/initializers/prompt_sanitizer.rb
```

```ruby
# config/initializers/prompt_sanitizer.rb
PromptSanitizer.configure do |config|
  config.mode      = :smart
  config.ner       = { dtype: :q4 }  # NER options for :smart / :full
  config.audit_log = :memory
end

# Sanitize JSON request bodies automatically
Rails.application.config.prompt_sanitizer.middleware = true
```

```ruby
# ActionController concern
class ChatController < ApplicationController
  include PromptSanitizer::Integrations::ActionControllerConcern

  def create
    with_pii_session do |session|
      clean  = session.anonymize(params[:prompt])
      @reply = session.deanonymize(LLMClient.chat(clean))
    end
  end
end
```

```ruby
# ActiveJob concern
class LLMJob < ApplicationJob
  include PromptSanitizer::Integrations::ActiveJobConcern
  sanitize_argument :prompt   # stripped before perform

  def perform(prompt:)
    LLMClient.chat(prompt)
  end
end
```

### Common Ruby / Rails integrations

- **Rack middleware** — sanitizes `prompt`, `messages[].content`, `text`, `query` in JSON bodies
- **ActionController** — `sanitize_params!(*keys)` and `with_pii_session { }` helpers
- **ActiveJob** — `sanitize_argument :field` macro with `around_perform` callback
- **Custom patterns** — add employee IDs, claim numbers, or tenant keys via `add_pattern`

---


---

## How the bidirectional vault works

The core workflow is simple:

1. **Detect** PII and secrets in the prompt
2. **Replace** values with placeholders or realistic synthetic values
3. **Store** the mapping in a session vault
4. **Send** only sanitized text to the model
5. **Restore** originals in the model output when needed

That gives you a cleaner trust boundary:

- your LLM provider never sees the original secret or identifier
- your app keeps the context needed to restore useful output
- multi-turn flows can preserve consistent replacements across a session

Example:

```text
Input:        "Email Alice at alice@example.com"
Anonymized:   "Email [PERSON_1] at [EMAIL_1]"
LLM output:   "I've drafted a reply to [PERSON_1] at [EMAIL_1]"
Deanonymized: "I've drafted a reply to Alice at alice@example.com"
```

### Surviving process restarts (persisted sessions)

By default a session's vault lives only in process memory — fine for a
single long-running process, but gone on a worker restart, redeploy, or
serverless cold start. Pass a `VaultStore` to reattach to the same mapping
later by `sessionId`/`session_id`:

```ts
// TypeScript
import { FileVaultStore } from "prompt-sanitizer";

const store = new FileVaultStore("./vault-data");
const session = await sanitizer.session("user-42", { store });
const clean = await session.anonymize(userPrompt);
await session.persist();

// ...later, possibly in a new process:
const resumed = await sanitizer.session("user-42", { store });
const final = resumed.deanonymize(llmReply);
```

```python
# Python
from prompt_sanitizer import SQLiteVaultStore

store = SQLiteVaultStore("./vault.db")
session = sanitizer.session(session_id="user-42", store=store)
clean = session.anonymize(user_prompt)
session.persist()

# ...later, possibly in a new process:
resumed = sanitizer.session(session_id="user-42", store=store)
final = resumed.deanonymize(llm_reply)
```

```ruby
# Ruby
store = PromptSanitizer::VaultStore::FileVaultStore.new("./vault-data")
session = sanitizer.session(session_id: "user-42", store: store)
clean = session.anonymize(user_prompt)
session.persist

# ...later, possibly in a new process:
resumed = sanitizer.session(session_id: "user-42", store: store)
final = resumed.deanonymize(llm_reply)
```

No store is active unless you pass one — this is opt-in and changes
nothing for existing callers. Each vault owns its own placeholder counters
(the "1" in `[PERSON_1]`), so a reattached session can never reuse a token
that already means something else, even after a restart. The bundled
stores (`InMemoryVaultStore`/`FileVaultStore` in JS, `MemoryVaultStore`/
`SQLiteVaultStore` in Python, `MemoryVaultStore`/`FileVaultStore` in Ruby)
write the *actual original values* — treat the underlying file/db with the
same sensitivity as the source PII. For multi-server production
deployments, implement the store interface (`load`/`save`/`delete`,
three methods) against infrastructure you already run, e.g. Redis or
Postgres.

---

## Supported PII types

Python, JavaScript and Ruby use the same entity names and the same built-in patterns. Both are defined once, in [`spec/entities.json`](spec/entities.json) and [`spec/patterns.json`](spec/patterns.json), and every runtime runs the same conformance cases ([`spec/conformance.json`](spec/conformance.json)) in CI. Python and JavaScript use the names as enum values (`EntityType.EMAIL`); Ruby uses lower-case symbols (`:email`). Placeholders are always `[NAME_N]`, e.g. `[EMAIL_1]`.

**Detected by patterns, in every mode:**

| Entity           | What is matched                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------- |
| `EMAIL`          | Email addresses                                                                                      |
| `PHONE`          | North American numbers with area code; international numbers starting with `+`                       |
| `SSN`            | Formatted US Social Security numbers                                                                 |
| `CREDIT_CARD`    | Visa, Mastercard, Amex, Discover, Diners, JCB (Luhn-checked)                                         |
| `IBAN`           | IBANs (mod-97 checked)                                                                               |
| `CRYPTO_ADDRESS` | Bitcoin (base58, bech32) and Ethereum addresses                                                      |
| `IP_ADDRESS`     | IPv4 and IPv6                                                                                        |
| `MAC_ADDRESS`    | MAC addresses                                                                                        |
| `URL`            | `http(s)://` URLs                                                                                    |
| `DATE_OF_BIRTH`  | A date introduced by `DOB`, `date of birth`, `born on`, …                                            |
| `PASSPORT`       | A number introduced by `passport` / `passport no`                                                    |
| `ZIP_CODE`       | A US ZIP introduced by `zip` / `postal code`, or after a state code (`CA 94105`)                     |
| `API_KEY`        | OpenAI, Anthropic, GitHub, GitLab, Slack, Stripe, Twilio, Google, SendGrid, Mailchimp, Hugging Face, npm, Groq and xAI keys; values assigned to `api_key`, `secret`, `access_token`, `client_secret`, … |
| `JWT`            | JSON Web Tokens                                                                                      |
| `BEARER_TOKEN`   | The token after `Bearer`                                                                             |
| `AWS_ACCESS_KEY` | AWS access key IDs                                                                                   |
| `AWS_SECRET_KEY` | AWS secret keys next to their variable name                                                          |
| `PRIVATE_KEY`    | PEM private key blocks, including truncated ones                                                     |
| `DB_CONNECTION`  | Postgres, MySQL, MongoDB, Redis, SQL Server, … connection strings                                    |
| `PASSWORD`       | Quoted values assigned to `password` / `passphrase`, and `FOO_PASSWORD=value`                        |

Secrets (the second block) are always replaced with placeholders, never with fake values.

**Detected by the local NER model, in SMART and FULL modes:** `PERSON`, `ADDRESS`, `BANK_ACCOUNT`, `SECRET`, plus `EMAIL`, `PHONE`, `URL` and `DATE` that the patterns miss. The model does not tag organisations or locations.

**Dates:** The patterns do not detect `DATE`: ordinary dates, order numbers and ticket IDs are left alone, because rewriting them changes what the model is reasoning about. In SMART and FULL mode the NER model reports dates it reads as personal (appointments, visits, unlabelled dates of birth) as `DATE`. It sometimes also catches dates that are not personal, such as a card expiry or "Q3 2026". To keep every plain date, pass an `entities` list that leaves `DATE` out. Register a pattern if you want every date redacted:

```python
sanitizer.add_entity("DATE", r"\b\d{4}-\d{2}-\d{2}\b")         # Python
```

```ts
sanitizer.addEntity("DATE", /\b\d{4}-\d{2}-\d{2}\b/);           // JavaScript
```

```ruby
sanitizer.add_pattern(:date, /\b\d{4}-\d{2}-\d{2}\b/)           # Ruby
```

**Older JavaScript names** (`PERSON_NAME`, `JWT_TOKEN`, `DATABASE_URL`, `AWS_KEY`, `OAUTH_TOKEN`, `SECRET_KEY`) still work as deprecated aliases with the canonical values.

If your workload has custom identifiers — employee IDs, claim numbers, ticket numbers, tenant keys — add them with custom patterns and keep them in the same sanitize/deanonymize pipeline.

---

## What makes this different from a basic redactor?

A lot of redaction libraries stop at “find a regex, replace with `[REDACTED]`”. That is useful, but incomplete for modern LLM systems.

`prompt sanitizer` is designed around real application flows:

- **Prompt safety** — sanitize before data leaves your process
- **Model utility** — preserve semantics with realistic synthetic replacements when needed
- **Response restoration** — deanonymize after inference so downstream UX stays natural
- **Operational visibility** — export hashed audit events without storing raw PII
- **Cross-runtime consistency** — keep the same patterns in Python backends and JS frontends/edge services

---

## Quality & benchmarks

This repo includes both correctness tests and reproducible benchmarks.

### Tests

Each package has its own test suite, and all three run the shared conformance cases in [`spec/conformance.json`](spec/conformance.json). CI runs them on every push and pull request (see the badges above).

### Benchmarks

[`benchmarks/`](benchmarks/) scores every tool with one runner:
- prompt sanitizer in all three runtimes;
- Presidio;
- LLM Guard.

It runs them on a hand-written corpus and on fixed samples of two public PII
datasets, downloaded at pinned commits.

Scoring ignores labels, and a value is caught only if all of it is masked.
Precision is a lower bound, because datasets do not label every personal
detail. Model loading and warm-up are excluded from timings.

```bash
cd benchmarks/python
pip install -r requirements.txt
python -m spacy download en_core_web_lg
python run_accuracy.py     # recall, precision, leak-free documents, per category
python run_latency.py      # median / p95 on short, medium and long texts
```

---

## Repository structure

```text
prompt-sanitizer/
├── packages/
│   ├── python/           # Python package (ai-prompt-sanitizer on PyPI)
│   ├── javascript/       # npm package (prompt-sanitizer on npm)
│   └── ruby/             # Ruby gem (prompt-sanitizer on RubyGems)
├── spec/                 # shared entity names, patterns and conformance cases
├── scripts/              # generate-patterns.mjs: spec/patterns.json → each runtime
└── benchmarks/           # accuracy + latency benchmarks vs Presidio and LLM Guard
    ├── corpus/           # 47 labeled PII samples
    ├── python/
    ├── javascript/
    └── ruby/
```

---

## When to use which mode

### Choose FAST if you need:

- maximum throughput
- zero ML dependencies
- secret/API key filtering on every request
- edge/serverless-friendly behavior

### Choose SMART if you need:

- names and street addresses in free text
- local NER without cloud APIs
- better coverage on free-form user input

### Choose FULL if you need:

- realistic fake replacements instead of placeholders
- audit export for review/compliance
- reversible multi-turn LLM sessions with safer defaults

---

## FAQ

### Why not just use Presidio?

Presidio is a strong project and a good fit for **Python-only** stacks that want a mature analyzer/anonymizer framework. The trade-offs are practical:

- it does **not** ship with the same built-in API key / secret coverage used here
- it does **not** provide the same bidirectional session vault workflow out of the box
- it is **Python-centric**, while prompt sanitizer ships matching JS/TS and Ruby runtimes
- it runs a spaCy NER model on every call, while FAST mode needs no model at all

If you already use Presidio for broader DLP workflows, prompt sanitizer can still complement it as a fast prompt-boundary sanitizer.

### Why not just use LLM Guard?

LLM Guard is useful when you want a broader LLM policy/security layer, especially in Python. But for prompt sanitization specifically:

- its PII scanner runs a transformer model on every call, while FAST mode needs no model at all
- it does not focus on reversible vault-based anonymize/deanonymize sessions across multi-turn conversations
- it is Python-only, while prompt sanitizer ships matching JS/TS and Ruby runtimes

Use LLM Guard when you need its guardrail surface area. Use prompt sanitizer when you need **fast, local, reversible PII sanitization**.

### Does the gem work without Rails?

Yes. The Ruby gem is Rack-compatible and works in any Ruby >= 3.3 environment. Rails integrations (Railtie, middleware, ActionController/ActiveJob concerns, install generator) auto-load only when Rails is present.

### Is FAST mode enough for production?

Often, yes — especially if your primary concern is structured PII and secrets. But FAST will not magically detect personal names in free text. If names or street addresses matter, use **SMART** or **FULL**.

### Does FULL mode send anything to a third party?

No. FULL mode still runs locally. It adds local NER, synthetic replacement, and audit logging — not cloud processing.

### Does the audit log store raw PII?

No. The audit log stores **hashed event data**, not the original values. Python ships both `MemoryAuditLog` and `SQLiteAuditLog`; JS ships an in-memory `AuditLog`.

### Is this a full DLP or compliance platform?

No. It is a focused sanitizer for **LLM application boundaries**. You may still want upstream storage controls, retention policies, encryption, and provider-side data governance.

### Can I add my own entity types?

Yes. Both runtimes support custom patterns so internal identifiers can go through the same sanitize/deanonymize/audit pipeline.

---

## Design goals

- **Be fast in the default path**
- **Stay local and predictable**
- **Handle secrets as seriously as PII**
- **Preserve developer ergonomics**
- **Make Python, JavaScript, and Ruby feel like the same tool**

If that matches your stack, this repo is built for you.

---

## License

Prompt Sanitizer packages are released under MIT licence [MIT License](https://github.com/jeslor/prompt-sanitizer/blob/main/LICENSE).
