#!/usr/bin/env node
/**
 * Generates each runtime's built-in pattern table from spec/patterns.json.
 *
 *   node scripts/generate-patterns.mjs          # write the generated files
 *   node scripts/generate-patterns.mjs --check  # exit 1 if any is out of date
 *
 * Patterns are validated first: entity names must exist in spec/entities.json,
 * and each regex must compile here (JavaScript) and stay inside the portable
 * subset that Python `re` and Ruby Onigmo read the same way (see spec/README.md).
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const check = process.argv.includes("--check");

const entities = JSON.parse(readFileSync(join(root, "spec/entities.json"), "utf8"));
const { patterns } = JSON.parse(readFileSync(join(root, "spec/patterns.json"), "utf8"));
const entityNames = new Set(entities.entities.map((e) => e.name));

// ── Validation ────────────────────────────────────────────────────────────────

const errors = [];
const seen = new Set();
for (const p of patterns) {
  const where = `pattern "${p.id}"`;
  if (!/^[a-z0-9_]+$/.test(p.id)) errors.push(`${where}: id must be snake_case`);
  if (seen.has(p.id)) errors.push(`${where}: duplicate id`);
  seen.add(p.id);
  if (!entityNames.has(p.entity)) errors.push(`${where}: unknown entity ${p.entity}`);
  if (!["regex", "secrets"].includes(p.layer)) errors.push(`${where}: layer must be regex or secrets`);
  if (!["", "i"].includes(p.flags)) errors.push(`${where}: flags must be "" or "i"`);
  if (![0, 1].includes(p.group)) errors.push(`${where}: group must be 0 or 1`);
  if (!(p.confidence > 0 && p.confidence <= 1)) errors.push(`${where}: confidence must be in (0, 1]`);
  if (p.validator !== undefined && !["luhn", "iban"].includes(p.validator)) {
    errors.push(`${where}: unknown validator ${p.validator}`);
  }

  let groups = 0;
  try {
    groups = new RegExp(`${p.pattern}|`, p.flags).exec("").length - 1;
  } catch (err) {
    errors.push(`${where}: does not compile in JavaScript: ${err.message}`);
    continue;
  }
  if (p.group > groups) errors.push(`${where}: group ${p.group} but the regex has ${groups}`);

  // Portable subset: constructs that differ (or do not exist) across
  // JavaScript, Python `re` and Ruby Onigmo.
  if (/\\[AZzGhHRXKpPbB]/.test(p.pattern.replace(/\\\\/g, ""))) {
    errors.push(
      `${where}: uses an escape that is not portable (\\A \\Z \\z \\G \\h \\p, or \\b, which is Unicode-aware in Ruby only; use lookarounds)`,
    );
  }
  // Structure checks run with escapes and character classes blanked out.
  const bare = p.pattern.replace(/\\./g, "e").replace(/\[(?:\\.|[^\]\\])*\]/g, "c");
  const banned = [
    [/\(\?[aiLmsux-]+[):]/, "inline flags such as (?i); use the flags field"],
    [/\(\?P?<[A-Za-z]/, "named groups"],
    [/[\^$]/, "^ or $ (Ruby reads them as line anchors)"],
    [/[*+?}]\+/, "possessive quantifiers"],
    [/\(\?>/, "atomic groups"],
  ];
  for (const [re, what] of banned) {
    if (re.test(bare)) errors.push(`${where}: uses ${what}`);
  }
  // Python and Ruby need fixed-width lookbehind.
  for (const m of p.pattern.matchAll(/\(\?<[!=]((?:\\.|\[(?:\\.|[^\]])*\]|[^)])*)\)/g)) {
    if (/[*+?{|]/.test(m[1].replace(/\[(?:\\.|[^\]])*\]/g, "x").replace(/\\./g, "x"))) {
      errors.push(`${where}: lookbehind (?<${m[0].slice(3)} must be fixed width`);
    }
  }
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}

// ── Emitters ──────────────────────────────────────────────────────────────────

const HEADER = "Generated from spec/patterns.json by scripts/generate-patterns.mjs. Do not edit by hand.";
const str = (s) => JSON.stringify(s); // valid in Python and TypeScript source alike

/** Ruby double-quoted string: escape backslash, quote and "#" (interpolation). */
const rubyStr = (s) =>
  `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/#/g, "\\#")}"`;

function python() {
  const rows = patterns.map((p) =>
    [
      "    BuiltinPattern(",
      `        id=${str(p.id)},`,
      `        layer=${str(p.layer)},`,
      `        entity_type=EntityType.${p.entity},`,
      `        pattern=${str(p.pattern)},`,
      `        ignore_case=${p.flags.includes("i") ? "True" : "False"},`,
      `        group=${p.group},`,
      `        confidence=${p.confidence},`,
      `        validator=${p.validator ? str(p.validator) : "None"},`,
      "    ),",
    ].join("\n"),
  );
  return `# ${HEADER}
# ruff: noqa: E501
from __future__ import annotations

from typing import NamedTuple

from ..entities import EntityType


class BuiltinPattern(NamedTuple):
    id: str
    layer: str
    entity_type: EntityType
    pattern: str
    ignore_case: bool
    group: int
    confidence: float
    validator: str | None


BUILTIN_PATTERNS: tuple[BuiltinPattern, ...] = (
${rows.join("\n")}
)
`;
}

function typescript() {
  const rows = patterns.map((p) =>
    [
      "  {",
      `    id: ${str(p.id)},`,
      `    layer: ${str(p.layer)},`,
      `    entityType: EntityType.${p.entity},`,
      `    source: ${str(p.pattern)},`,
      `    flags: ${str(p.flags)},`,
      `    group: ${p.group},`,
      `    confidence: ${p.confidence},`,
      ...(p.validator ? [`    validator: ${str(p.validator)},`] : []),
      "  },",
    ].join("\n"),
  );
  return `// ${HEADER}
import { EntityType } from "../entities.js";

export interface BuiltinPattern {
  id: string;
  layer: "regex" | "secrets";
  entityType: EntityType;
  source: string;
  flags: "" | "i";
  group: 0 | 1;
  confidence: number;
  validator?: "luhn" | "iban";
}

export const BUILTIN_PATTERNS: readonly BuiltinPattern[] = [
${rows.join("\n")}
];
`;
}

function ruby() {
  const rows = patterns.map((p) =>
    [
      "      BuiltinPattern.new(",
      `        id: ${rubyStr(p.id)},`,
      `        layer: :${p.layer},`,
      `        entity_type: EntityType::${p.entity},`,
      `        source: ${rubyStr(p.pattern)},`,
      `        ignore_case: ${p.flags.includes("i")},`,
      `        group: ${p.group},`,
      `        confidence: ${p.confidence},`,
      `        validator: ${p.validator ? `:${p.validator}` : "nil"}`,
      "      )",
    ].join("\n"),
  );
  return `# frozen_string_literal: true

# ${HEADER}
# rubocop:disable Layout/LineLength, Metrics/ModuleLength

module PromptSanitizer
  module Engines
    BuiltinPattern = Struct.new(
      :id, :layer, :entity_type, :source, :ignore_case, :group, :confidence, :validator,
      keyword_init: true
    )

    BUILTIN_PATTERNS = [
${rows.join(",\n")}
    ].freeze
  end
end
# rubocop:enable Layout/LineLength, Metrics/ModuleLength
`;
}

const outputs = [
  ["packages/python/prompt_sanitizer/engines/_builtin_patterns.py", python()],
  ["packages/javascript/src/engines/builtin-patterns.ts", typescript()],
  ["packages/ruby/lib/prompt_sanitizer/engines/builtin_patterns.rb", ruby()],
];

let stale = 0;
for (const [path, content] of outputs) {
  const file = join(root, path);
  const current = existsSync(file) ? readFileSync(file, "utf8") : null;
  if (current === content) continue;
  if (check) {
    console.error(`out of date: ${relative(root, file)}`);
    stale++;
  } else {
    writeFileSync(file, content);
    console.log(`wrote ${relative(root, file)}`);
  }
}
if (stale) {
  console.error("Run `node scripts/generate-patterns.mjs` and commit the result.");
  process.exit(1);
}
if (check) console.log(`${patterns.length} patterns; generated files are up to date.`);
