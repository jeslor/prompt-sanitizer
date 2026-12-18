# Changelog — prompt-sanitizer (Ruby)

All notable changes to this project will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Changed
- **Ruby ≥ 3.3 required.** Ruby 3.1 and 3.2 are end-of-life; CI now tests 3.3
  and 3.4.
- **Shared patterns**: the built-in patterns are generated from
  `spec/patterns.json`, shared with the Python and JavaScript packages, and the
  gem runs the shared conformance cases. New detections: Amex and Mastercard
  2-series cards, GitLab, npm, Groq and xAI keys, `:password` (quoted
  `password: "…"` values and `FOO_PASSWORD=…`), AMQP connection strings.
- **Fewer false positives**: bare 5-digit numbers are no longer `:zip_code`,
  bare `A1234567`-style IDs are no longer `:passport`, and plain dates are no
  longer `:date`. ZIP codes, passport numbers and dates of birth are detected
  when labelled (`Zip: 94105`, `CA 94105`, `Passport No: X1234567`,
  `DOB: 04/12/1985`), and only the value is replaced, not the label.
  `:date` is still an entity type; register a pattern with `add_pattern` to
  redact every date.
- `sk-…` matches must contain a digit or be 32+ unbroken letters and digits, so
  hyphenated words such as `sk-learn-…` are no longer API keys.

### Fixed
- **Connection strings with credentials**: the `user:pass@host` part of
  `postgres://user:pass@host/db` was detected as an email, which won the
  overlap and left the username in the prompt. The whole string is now
  `:db_connection`.
- Emails at the end of a sentence (`write to a@b.com.`) are detected.
- URLs no longer swallow trailing punctuation (`(see https://x.com/a).`).
- **PEM private keys**: the whole key block is now detected (or the header plus
  base64 body lines when the END marker is missing). Previously only the
  `-----BEGIN … PRIVATE KEY-----` header was matched and the key body reached
  the LLM. PGP `PRIVATE KEY BLOCK` armour is now covered too.
- **FULL mode crash**: two different JWTs, private keys or DB URLs in one prompt
  no longer raise `VaultCollisionError`. Secrets now always get numbered
  placeholders (`[JWT_1]`, `[PRIVATE_KEY_2]`) instead of fixed fake look-alikes,
  and any fake value that is already taken falls back to a placeholder.

### Added
- `:secret` entity type (placeholder-only), shared with Python and
  JavaScript, for credentials found by the NER model.
- **Rails integrations**: Railtie, Rack middleware, `ActionControllerConcern`,
  `ActiveJobConcern`, and an install generator (`rails g prompt_sanitizer:install`)
- **`Session`** — multi-turn vault with `anonymize` / `deanonymize` / `anonymize_with_result`,
  block form (`session.use { |s| … }`) with automatic vault cleanup
- **`Sanitizer`** — full pipeline: regex → secrets → NER (mode-gated) → dedup →
  on_detect callback → replace → reconstruct → audit
- **`SyntheticEngine`** — Faker-backed realistic replacements for all 27 entity types;
  graceful fallback to `[TYPE_N]` tokens when Faker is not installed
- **`MemoryAuditLog`** — thread-safe, Mutex-backed audit log; JSON/CSV export;
  `since:` / `session_id:` filtering
- **`AuditEvent`** — struct capturing timestamp, session, entity type, confidence,
  mode, and SHA-256 hash of the original value (never stores raw PII)
- **`PIIDetectedError`** — raised in `:block` mode; carries `entities` array
- **`RegexEngine`** — 27 built-in patterns; `add_pattern` accepts String or Regexp
- **`SecretsEngine`** — API keys, JWTs, bearer tokens, AWS credentials, private keys,
  DB connection strings
- **`NEREngine`** — pluggable backend (`informers` distilbert / `mitie`); lazy load

### Technical notes
- Zero runtime dependencies in FAST mode
- Thread-safe throughout (Mutex-backed vault and audit log)
- Ruby ≥ 3.1 required (Ruby ≥ 3.3 needed for `informers` / `mitie` NER backends)
