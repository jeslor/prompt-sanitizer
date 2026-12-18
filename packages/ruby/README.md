# prompt-sanitizer — Ruby

**Bidirectional PII sanitizer for LLM pipelines. Zero cloud calls. GDPR & HIPAA ready.**

Strips PII from prompts before they reach any model API, then optionally restores
original values in the response — all in-process, with no third-party telemetry.

---

## Table of contents

- [What's new in the next release](#whats-new-in-the-next-release)
- [Installation](#installation)
- [Quick start](#quick-start)
- [Modes](#modes)
- [SMART mode: local NER](#smart-mode-local-ner)
- [Multi-turn sessions](#multi-turn-sessions)
- [Rails integration](#rails-integration)
  - [Rack middleware](#rack-middleware)
  - [ActionController concern](#actioncontroller-concern)
  - [ActiveJob concern](#activejob-concern)
  - [Install generator](#install-generator)
- [Audit log](#audit-log)
- [Custom patterns](#custom-patterns)
- [Entity types detected](#entity-types-detected)
- [Optional dependencies](#optional-dependencies)
- [License](#license)

---

## What's new in the next release

- **SMART mode now uses [OpenAI Privacy Filter](https://huggingface.co/openai/privacy-filter)**,
  run with ONNX Runtime through the `onnxruntime` and `tokenizers` gems.
  - It finds names, street addresses, account numbers and secrets, plus emails,
    phone numbers, URLs and dates that patterns miss.
  - It returns exactly the same spans and confidences as the Python and
    JavaScript packages.
  - See [SMART mode](#smart-mode-local-ner).
- **The same patterns in Python, JavaScript and Ruby.** They come from one shared
  spec. There are new detections (passwords, more card types and API keys),
  fewer false positives, and full PEM private keys are now redacted.
- **Ruby 3.3 or later.**

Some of these changes are breaking:
- The `informers` and MITIE backends are gone. `ner_backend:` and `ner_model:`
  now only print a deprecation warning.
- SMART no longer reports `:organization` or `:location`.
- FULL mode keeps secrets as placeholders.

Details are in the [changelog](https://github.com/jeslor/prompt-sanitizer/blob/main/packages/ruby/CHANGELOG.md).

---

## Installation

```ruby
# Gemfile
gem "prompt-sanitizer"
```

```bash
bundle install
```

---

## Quick start

```ruby
require "prompt_sanitizer"

sanitizer = PromptSanitizer::Sanitizer.new   # FAST mode — zero dependencies

result = sanitizer.sanitize("Hi, I'm John Doe. Reach me at john@acme.com or 555-867-5309")
puts result.text
# => "Hi, I'm John Doe. Reach me at [EMAIL_1] or [PHONE_1]"

puts result.entities.map { |e| [e.entity_type, e.original] }.inspect
# => [[:email, "john@acme.com"], [:phone, "555-867-5309"]]
```

FAST mode uses patterns only, so it leaves the name alone. Use SMART mode to find
names and addresses:

```ruby
smart = PromptSanitizer::Sanitizer.new(mode: :smart)
smart.sanitize("Hi, I'm John Doe. Reach me at john@acme.com or 555-867-5309").text
# => "Hi, I'm [PERSON_1]. Reach me at [EMAIL_1] or [PHONE_1]"
```

---

## Modes

| Mode | Engines | Latency | Catches |
|------|---------|---------|---------|
| `:fast` *(default)* | Regex + Secrets | < 1 ms | Email, phone, SSN, CC, IBAN, IP, MAC, URL, ZIP, dates, crypto, bank, passport, DL, API keys, JWTs, AWS keys, DB strings |
| `:smart` | Fast + NER | ~40 ms per short prompt | + Names, street addresses, account numbers, secrets |
| `:full` | Smart + Synthetic + Audit | as SMART | + Realistic fake replacements, compliance audit trail |

```ruby
# SMART mode — requires `gem "onnxruntime"` and `gem "tokenizers"`
sanitizer = PromptSanitizer::Sanitizer.new(mode: :smart)

# FULL mode — also requires `gem "faker"`
sanitizer = PromptSanitizer::Sanitizer.new(mode: :full)
```

### on_detect callbacks

```ruby
# :redact (default) — replace PII with tokens
sanitizer = PromptSanitizer::Sanitizer.new(on_detect: :redact)

# :warn — leave the text unchanged and report what was found
sanitizer = PromptSanitizer::Sanitizer.new(on_detect: :warn)
result = sanitizer.sanitize("Email me at a@b.com")
result.text                          # => "Email me at a@b.com"
result.entities.map(&:entity_type)   # => [:email]

# :block — raise PIIDetectedError immediately
sanitizer = PromptSanitizer::Sanitizer.new(on_detect: :block)
begin
  sanitizer.sanitize("SSN: 123-45-6789")
rescue PromptSanitizer::PIIDetectedError => e
  puts e.entities.first.entity_type   # => :ssn
end
```

---

## SMART mode: local NER

SMART and FULL mode run [OpenAI Privacy Filter](https://huggingface.co/openai/privacy-filter)
(Apache-2.0) on the CPU, in-process. Add the two gems:

```ruby
# Gemfile
gem "onnxruntime", ">= 0.11"
gem "tokenizers",  ">= 0.7"
```

**First use downloads the model.**
- The q4 weights are about 0.9 GB.
- They are pinned to a tested revision.
- They go into the Hugging Face cache (`HF_HOME`, default `~/.cache/huggingface`).

That is the same cache the Python package uses, so a copy downloaded by either
package is reused by the other. Set `HF_HUB_OFFLINE=1` to forbid downloads.
A failed download raises `PromptSanitizer::Engines::ModelFiles::DownloadError`.
It does not quietly skip detection.

```ruby
# Load at boot (e.g. in an initializer) instead of on the first request:
engine = PromptSanitizer::Engines::NEREngine.new.load!

# Share one loaded model between sanitizers:
sanitizer = PromptSanitizer::Sanitizer.new(mode: :smart, ner: engine)

# Or pass options:
PromptSanitizer::Sanitizer.new(mode: :smart, ner: {
  dtype: :q4,                         # :q4 (default), :q4f16, :quantized, :fp16, :fp32
  model_dir: "/models/privacy-filter", # local copy, no download (tokenizer.json + onnx/…)
  threads: 4                          # ONNX Runtime intra-op threads
})
```

**What it finds:**
- `:person`, `:address`, `:bank_account` and `:secret`.
- `:email`, `:phone`, `:url` and `:date` written in ways the patterns miss.

When a pattern and the model find the same text, the match with the higher
confidence is kept. Model confidences are capped at 0.9, so checked patterns
such as card numbers, IBANs, SSNs, emails and provider API keys always win. The model does not tag
organisations or locations.

**Speed and memory:**
- About 40 ms per short prompt on a laptop CPU.
- Text of any length runs in 512-token windows; 25,000 characters takes about 8 s.
- The process needs about 1.2–1.5 GB of memory with the model loaded.
- One engine is safe to share across threads (e.g. Puma).

**Without the gems,** SMART mode prints one warning and behaves like FAST mode.

---

## Multi-turn sessions

Sessions share a vault across conversation turns so the original values can be
restored from the model's reply:

```ruby
sanitizer = PromptSanitizer::Sanitizer.new
session   = sanitizer.session

# Turn 1
clean_prompt = session.anonymize("Book a flight for Alice Chen, alice@example.com")
# => "Book a flight for [PERSON_1], [EMAIL_1]"

llm_reply = YourLLMClient.chat(clean_prompt)
# => "Sure! I've booked a flight for [PERSON_1] ([EMAIL_1])."

final_reply = session.deanonymize(llm_reply)
# => "Sure! I've booked a flight for Alice Chen (alice@example.com)."

# Block form — vault is cleared automatically on exit
sanitizer.session do |s|
  clean = s.anonymize(user_prompt)
  s.deanonymize(llm_client.chat(clean))
end
```

### Persisting sessions across restarts

By default a session's vault lives only in process memory. Pass `store:` to reattach to the same mapping later by `session_id` — e.g. after a Puma worker restart:

```ruby
store   = PromptSanitizer::VaultStore::FileVaultStore.new(Rails.root.join("tmp/vault"))
session = sanitizer.session(session_id: "user-42", store: store)
clean   = session.anonymize(user_prompt)
session.persist

# ...later, possibly in a new process:
resumed = sanitizer.session(session_id: "user-42", store: store)
final_reply = resumed.deanonymize(llm_reply)
```

`MemoryVaultStore` is the zero-dependency, same-process reference store; `FileVaultStore` persists one JSON file per session (stdlib only). Pass `auto_persist: true` to persist automatically after every `#anonymize` call instead of calling `#persist` yourself. Configure a default store for every session via `PromptSanitizer.configure { |c| c.vault_store = ... }` — see the Rails initializer template. No store is active unless one is configured.

---

## Rails integration

### Install generator

```bash
rails generate prompt_sanitizer:install
```

This creates `config/initializers/prompt_sanitizer.rb` with all options commented.

### Initializer

```ruby
# config/initializers/prompt_sanitizer.rb
PromptSanitizer.configure do |config|
  config.mode      = :smart              # :fast | :smart | :full
  config.ner       = { dtype: :q4 }      # NER engine options (SMART / FULL)
  config.audit_log = :memory             # :memory (more backends coming)
end
```

### Rack middleware

Automatically sanitizes JSON request bodies before they hit your controllers.
Supports `prompt`, `messages[].content` (OpenAI format), `input`, `text`, `query`.

```ruby
# config/initializers/prompt_sanitizer.rb
PromptSanitizer.configure do |config|
  config.use_middleware     = true
  config.middleware_routes  = ["/api/"]       # only sanitize these path prefixes
  config.restore_response   = false           # set true to deanonymize JSON responses
end
```

Alternatively, insert manually:

```ruby
# config/application.rb
config.middleware.use PromptSanitizer::Integrations::SanitizerMiddleware,
  routes: ["/api/v1/chat"],
  restore_response: false
```

### ActionController concern

Fine-grained control inside individual actions:

```ruby
class ChatController < ApplicationController
  include PromptSanitizer::Integrations::ActionControllerConcern

  def create
    # Sanitize specific params in-place
    sanitize_params!(:prompt, :message)

    # Or use a multi-turn session scoped to this request
    with_pii_session do |session|
      clean   = session.anonymize(params[:prompt])
      raw     = LLMClient.chat(clean)
      @reply  = session.deanonymize(raw)
    end
  end
end
```

### ActiveJob concern

Scrubs PII from job arguments before the job performs:

```ruby
class LLMJob < ApplicationJob
  include PromptSanitizer::Integrations::ActiveJobConcern

  sanitize_argument :prompt   # sanitized in-place before perform

  def perform(prompt:, user_id:)
    LLMClient.chat(prompt)    # prompt is already clean
  end
end
```

---

## Audit log

The audit log records every sanitization event — entity type, confidence, session ID,
and a SHA-256 hash of the original value. **Raw PII is never stored.**

FULL mode keeps an in-memory audit log automatically; pass `audit_log:` to use
your own backend.

```ruby
sanitizer = PromptSanitizer::Sanitizer.new(mode: :full)
sanitizer.sanitize("Call Jane at 555-123-4567")

log = sanitizer.audit
puts log.count                          # => 1
puts log.export(format: :json)          # JSON array of events
puts log.export(since: "1h")            # events in the last hour
```

---

## Custom patterns

```ruby
sanitizer = PromptSanitizer::Sanitizer.new
sanitizer.add_pattern(:employee_id, /EMP-\d{6}/)
sanitizer.sanitize("Assigned to EMP-004821").text
# => "Assigned to [EMPLOYEE_ID_1]"
```

---

## Entity types detected

The names are the same in the Python, JavaScript and Ruby packages; the canonical list is [`spec/entities.json`](https://github.com/jeslor/prompt-sanitizer/blob/main/spec/entities.json).

| Detected by                  | Entities |
| ---------------------------- | -------- |
| patterns (every mode)         | `:email`, `:phone`, `:ssn`, `:credit_card`, `:iban`, `:crypto_address`, `:ip_address`, `:mac_address`, `:url`, `:date_of_birth`, `:passport`, `:zip_code` |
| secret patterns (every mode)  | `:api_key`, `:jwt`, `:bearer_token`, `:aws_access_key`, `:aws_secret_key`, `:private_key`, `:db_connection`, `:password` |
| local NER (SMART, FULL)       | `:person`, `:address`, `:bank_account`, `:secret`, plus `:email`, `:phone`, `:url` and `:date` that the patterns miss |
| your own patterns             | any symbol you pass to `add_pattern` |

Secrets are always replaced with placeholders (`[API_KEY_1]`), never with fake values. Fake values are used in FULL mode only; FAST and SMART use `[TYPE_N]` placeholders.

The patterns do not detect `:date`: ordinary dates, order numbers and ticket IDs are left alone, because rewriting them changes what the model is reasoning about. In SMART and FULL mode the NER model reports dates it reads as personal (appointments, visits, unlabelled dates of birth) as `:date`. It sometimes also catches dates that are not personal, such as a card expiry or "Q3 2026". To keep every plain date, pass an `entities` list that leaves `:date` out. Register a pattern if you want every date redacted:

```ruby
sanitizer.add_pattern(:date, /\b\d{4}-\d{2}-\d{2}\b/)
```

---

## Optional dependencies

| Gem | Version | Required for |
|-----|---------|-------------|
| [`onnxruntime`](https://github.com/ankane/onnxruntime-ruby) | `>= 0.11` | SMART / FULL mode NER |
| [`tokenizers`](https://github.com/ankane/tokenizers-ruby) | `>= 0.7` | SMART / FULL mode NER |
| [`faker`](https://github.com/faker-ruby/faker) | `>= 2.0` | FULL mode synthetic replacements |

Both NER gems ship precompiled for Linux (x86_64, aarch64) and macOS. On other
platforms `tokenizers` builds from source and needs Rust.

---

## License

MIT

