# Shared spec

The Python, JavaScript and Ruby packages detect the same things, under the same
names, with the same patterns. This folder is where that is defined.

| File                 | What it holds                                                                                      |
| -------------------- | -------------------------------------------------------------------------------------------------- |
| `entities.json`      | The entity names, which types always get placeholders, and the deprecated JavaScript aliases       |
| `patterns.json`      | Every built-in detection pattern                                                                   |
| `conformance.json`   | Cases every runtime must pass in FAST mode: exact detections, and exact output for some            |

Each runtime's test suite reads these files directly (`test_conformance.py`,
`test-conformance.test.ts`, `conformance_spec.rb`), so a change here is tested
in all three.

## Adding or changing a pattern

1. Edit `patterns.json`.
2. Run `node scripts/generate-patterns.mjs`. It validates the file and rewrites
   the three generated tables:
   - `packages/python/prompt_sanitizer/engines/_builtin_patterns.py`
   - `packages/javascript/src/engines/builtin-patterns.ts`
   - `packages/ruby/lib/prompt_sanitizer/engines/builtin_patterns.rb`
3. Add cases to `conformance.json`: at least one that should match, and one
   look-alike that should not. Fake credentials that look real enough to be
   flagged by GitHub push protection (e.g. `glpat-…`) must not appear
   literally: escape one character of the prefix as a JSON `\uXXXX` escape
   (`"glpat-…"`). Every runtime's JSON parser decodes it.
4. Run the three test suites. Commit the spec and generated files together;
   CI fails if the generated tables are out of date
   (`node scripts/generate-patterns.mjs --check`).

### Pattern fields

| Field         | Meaning                                                                                       |
| ------------- | --------------------------------------------------------------------------------------------- |
| `id`          | Unique snake_case name                                                                        |
| `layer`       | `regex` (personal data) or `secrets` (credentials); reported as the entity's `layer`          |
| `entity`      | A name from `entities.json`                                                                   |
| `pattern`     | The regular expression, in the portable subset below                                          |
| `flags`       | `""` or `"i"` (case-insensitive)                                                              |
| `group`       | `0` to report the whole match, `1` to report capture group 1 (e.g. the value after `password=`) |
| `confidence`  | 0–1. When matches overlap, the higher confidence wins, then the longer match                  |
| `validator`   | Optional: `luhn` or `iban`, checked on the reported value                                     |

## Portable regex subset

Each runtime compiles the pattern with its own engine: JavaScript `RegExp`
(flags `gd`), Python `re` (with `re.ASCII`), and Ruby `Regexp` (Onigmo). The
generator rejects constructs they read differently:

- no inline flags such as `(?i)`; use the `flags` field
- no `^` or `$` (Ruby reads them as line anchors); use lookarounds
- no `\b` (Ruby's is Unicode-aware, the others' are not); write the edge as a
  lookaround such as `(?<![A-Za-z0-9])` … `(?![A-Za-z0-9])`
- no `\A`, `\Z`, `\z`, `\G`, `\h`, `\p{…}`
- no named groups, atomic groups or possessive quantifiers
- lookbehind must be fixed-width, e.g. `(?<![A-Za-z0-9])`

`\d` and `\w` are ASCII-only in all three. `\s` is too, except in JavaScript,
where it also matches Unicode spaces such as U+00A0; use `[ \t]` when that matters.
