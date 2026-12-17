/**
 * Cross-runtime conformance: the shared spec/ files at the repository root.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EntityType, Sanitizer } from "../src/index.js";
import { PLACEHOLDER_ONLY_TYPES } from "../src/synthetic.js";

const SPEC = join(dirname(fileURLToPath(import.meta.url)), "../../../spec");
const available = existsSync(SPEC);
const load = (name: string) => JSON.parse(readFileSync(join(SPEC, name), "utf8"));

interface Case {
  id: string;
  text: string;
  entities: Array<{ type: string; value: string }>;
  sanitized?: string;
}

const cases: Case[] = available ? load("conformance.json").cases : [];

/** Deprecated enum members that are not in the spec (see entities.ts). */
const LEGACY_ONLY = new Set(["GENDER", "NATIONALITY", "RELIGION"]);

describe.skipIf(!available)("conformance with spec/", () => {
  it.each(cases.map((c) => [c.id, c] as const))("detects %s", async (_id, c) => {
    const result = await new Sanitizer({ onDetect: "warn" }).sanitize(c.text);
    const got = result.entities.map((e) => ({ type: e.label ?? e.entityType, value: e.value }));
    expect(got).toEqual(c.entities);
  });

  it.each(cases.filter((c) => c.sanitized !== undefined).map((c) => [c.id, c] as const))(
    "sanitizes %s",
    async (_id, c) => {
      expect((await new Sanitizer().sanitize(c.text)).text).toBe(c.sanitized);
    },
  );

  it("has exactly the spec's entity names (plus deprecated aliases)", () => {
    const spec = load("entities.json");
    const names: string[] = spec.entities.map((e: { name: string }) => e.name);
    const values = new Set<string>(Object.values(EntityType));
    for (const legacy of LEGACY_ONLY) values.delete(legacy);
    expect([...values].sort()).toEqual([...names].sort());

    // Every legacy alias is an enum key whose value is the canonical name.
    for (const [alias, canonical] of Object.entries(spec.legacyAliases)) {
      if (alias.startsWith("$")) continue;
      expect(EntityType[alias as keyof typeof EntityType]).toBe(canonical);
    }
  });

  it("has the spec's placeholder-only types", () => {
    expect([...PLACEHOLDER_ONLY_TYPES].sort()).toEqual(
      [...load("entities.json").placeholderOnly].sort(),
    );
  });
});
