/**
 * Shared matching loop for the regex and secrets engines.
 */
import type { EntityType } from "../entities.js";
import type { DetectedEntity } from "../result.js";
import type { BuiltinPattern } from "./builtin-patterns.js";

/** Luhn checksum, used for payment card numbers. */
export function luhnValid(card: string): boolean {
  const digits = card.replace(/\D/g, "");
  if (digits.length < 13) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** IBAN mod-97 check. */
export function ibanValid(iban: string): boolean {
  const raw = iban.replace(/[\s-]/g, "").toUpperCase();
  if (raw.length < 15 || raw.length > 34 || !/^[A-Z0-9]+$/.test(raw)) return false;
  const rearranged = raw.slice(4) + raw.slice(0, 4);
  const numeric = rearranged.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  return BigInt(numeric) % 97n === 1n;
}

const VALIDATORS: Record<NonNullable<BuiltinPattern["validator"]>, (v: string) => boolean> = {
  luhn: luhnValid,
  iban: ibanValid,
};

/** A pattern ready to run. */
export interface CompiledPattern {
  entityType: EntityType;
  regex: RegExp;
  group: number;
  confidence: number;
  validator?: (value: string) => boolean;
  label?: string;
}

/** Compile a built-in pattern from the generated table. */
export function compileBuiltin(p: BuiltinPattern): CompiledPattern {
  return {
    entityType: p.entityType,
    regex: new RegExp(p.source, p.flags + "gd"),
    group: p.group,
    confidence: p.confidence,
    ...(p.validator ? { validator: VALIDATORS[p.validator] } : {}),
  };
}

/** Make a user regex global with indices, keeping its own flags. */
export function withScanFlags(regex: RegExp): RegExp {
  let flags = regex.flags;
  if (!flags.includes("g")) flags += "g";
  if (!flags.includes("d")) flags += "d";
  return new RegExp(regex.source, flags);
}

/**
 * Run each pattern over `text`. When a pattern has `group: 1` and that group
 * took part in the match, only the group is reported (e.g. the value of
 * `password = "..."`, not the whole assignment).
 */
export function scan(
  patterns: readonly CompiledPattern[],
  text: string,
  layer: string,
): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  for (const p of patterns) {
    const re = p.regex;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m[0] === "") {
        re.lastIndex++;
        continue;
      }
      const useGroup = p.group > 0 && m[p.group] !== undefined;
      const value = useGroup ? m[p.group]! : m[0];
      const start = useGroup ? m.indices![p.group]![0] : m.index;
      if (!value || (p.validator && !p.validator(value))) continue;
      entities.push({
        entityType: p.entityType,
        value,
        start,
        end: start + value.length,
        confidence: p.confidence,
        layer,
        ...(p.label !== undefined ? { label: p.label } : {}),
      });
    }
  }
  return entities;
}
