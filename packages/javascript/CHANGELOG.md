# Changelog — prompt-sanitizer (JavaScript / TypeScript)

All notable changes to this package are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

## [2.0.0] — 2026-12-18

### Breaking

- **Node.js 22 or later.** Node 18 and 20 are end-of-life. CI tests 22 and 24.
- **New SMART/FULL model.** The NER layer is now
  [OpenAI Privacy Filter](https://huggingface.co/openai/privacy-filter)
  (Apache-2.0). It replaces `Xenova/bert-base-NER`.
  - It detects `PERSON`, `ADDRESS`, `EMAIL`, `PHONE`, `URL`, `DATE`,
    `BANK_ACCOUNT` and the new `SECRET`.
  - It does not tag organisations or locations, so SMART no longer reports
    `ORGANIZATION` or `LOCATION`.
  - The first SMART call downloads the q4 model, about 0.9 GB.
- **Install transformers.js yourself.** `@huggingface/transformers` is no
  longer an optional dependency, because that pulled in v3, which cannot run
  the model. It is now an optional peer dependency: install version 4.2 or
  later to use SMART/FULL. 4.3 is about 1.6× faster on this model.
- **Entity names match Python and Ruby.** For example `PERSON`, `JWT`,
  `DB_CONNECTION`, `AWS_ACCESS_KEY` and `BEARER_TOKEN`. The old names
  (`PERSON_NAME`, `JWT_TOKEN`, `DATABASE_URL`, `AWS_KEY`, `OAUTH_TOKEN`,
  `SECRET_KEY`) still work as deprecated aliases.
- **Placeholders in FAST and SMART.** These modes now always use `[TYPE_N]`
  placeholders. Before, they used Faker values whenever Faker was installed.
  Faker values are FULL-mode only.
- **Secrets are always placeholders.** API keys, JWTs, AWS keys, private keys
  and DB URLs render as `[API_KEY_1]`, `[JWT_1]`, and so on.
- **Numbering follows the text.** Placeholders are numbered in text order.
  Before, they were numbered right to left.
- **Fewer false positives.** ZIP codes, passport numbers and dates of birth
  are detected only when labelled (`Zip: 94105`, `Passport No: X1234567`,
  `DOB: 04/12/1985`), and only the value is replaced.
- **`createNextjsMiddleware` is deprecated.** Middleware cannot rewrite request
  bodies, so it always costs an extra round trip. Use `withSanitizer()` instead.

### Added

- **`NerEngine` options:**
  - `dtype` (default `q4`), `device`, `model`, `revision` and `silent`.
  - The revision of the default model is pinned.
  - Text of any length is processed in 512-token windows.
  - `SanitizerOptions.ner` takes a shared `NerEngine` or engine options.
- **Same output as Python.** Spans and confidences are identical to the Python
  package on the same text. Both are checked against `spec/ner.json`.
- **`SECRET` entity.** Credentials that the NER model finds and no pattern
  matches. Always a placeholder.
- **Shared spec.** Entity names, the 43 built-in patterns and 60 conformance
  cases now come from `spec/`, shared with the Python and Ruby packages.
- **New detections:**
  - `PASSWORD`.
  - Amex and Mastercard 2-series card numbers.
  - GitLab, npm, Groq and xAI API keys.
  - AMQP connection strings.
  - DSA, encrypted and PGP private keys.
- **`withSanitizer(sanitizer, handler, { fields, getSession })`** for Next.js
  App Router route handlers:
  - It anonymizes JSON request bodies.
  - It restores JSON responses and event streams, so
    `toUIMessageStreamResponse()` works.
- **Vercel AI SDK v5 to v7.** The wrapper supports these alongside v4.
  - Tool `execute()` receives real values, and its output is anonymized before
    it returns to the model.
- **OpenAI wrapper:**
  - Tool-call arguments and tool results are anonymized in the history and
    restored in responses, including when streamed.
  - New `wrap(client, sanitizer, { session })`.
- **Streaming that survives split tokens.** `StreamDeanonymizer` restores
  values that the model's stream splits across chunks.
  - Also new: `Vault.restore()`, `Vault.replacements()`, `Session.vault`,
    `anonymizeDeep`, `deanonymizeDeep` and `jsonStringEscape`.
- **`prompt-sanitizer/integrations/openai`** subpath export.
- **Custom names in placeholders.** `addEntity()` keeps the custom name, e.g.
  `[EMPLOYEE_ID_1]`.

### Fixed

- **Integration imports were missing from the 1.1.0 package.** None of the
  `prompt-sanitizer/integrations/*` paths were in the published tarball.
- **The Next.js middleware looped on itself.** A single request re-entered it
  thousands of times, and matched routes returned 500.
- **The Vercel AI wrapper dropped stream results.** It lost `textStream`,
  `text` and `toolCalls` with the real SDK.
- **Connection strings with credentials.** In `postgres://user:pass@host` the
  username reached the model.
- **Emails at the end of a sentence** were missed.
- **URLs swallowed trailing punctuation.**
- **`sk-learn`-style words** were treated as API keys.
- **Fake card numbers** failed the Luhn check.

## [1.1.0] — 2026-07-18

- Vault persistence: snapshot and restore sessions across process restarts.
