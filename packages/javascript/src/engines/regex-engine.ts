/**
 * Regex Engine — Layer 1 detection of structured PII.
 *
 * The built-in patterns come from `spec/patterns.json` (shared with the
 * Python and Ruby packages) via the generated `builtin-patterns.ts`.
 * Checksums are validated where they exist (Luhn for cards, mod-97 for IBAN).
 */
import type { EntityType } from "../entities.js";
import type { DetectedEntity } from "../result.js";
import { BUILTIN_PATTERNS } from "./builtin-patterns.js";
import { compileBuiltin, scan, withScanFlags, type CompiledPattern } from "./scan.js";

const BUILTIN: readonly CompiledPattern[] = BUILTIN_PATTERNS
  .filter((p) => p.layer === "regex")
  .map(compileBuiltin);

export class RegexEngine {
  private readonly _patterns: CompiledPattern[] = BUILTIN.map((p) => ({
    ...p,
    regex: new RegExp(p.regex),
  }));

  /**
   * Add a custom detection pattern. Matches report the whole match, or
   * capture group 1 when `group` is 1.
   */
  addPattern(
    entityType: EntityType,
    regex: RegExp,
    confidence = 0.75,
    validator?: (match: string) => boolean,
    label?: string,
    group = 0,
  ): void {
    this._patterns.push({
      entityType,
      regex: withScanFlags(regex),
      group,
      confidence,
      ...(validator !== undefined ? { validator } : {}),
      ...(label !== undefined ? { label } : {}),
    });
  }

  /** Detect all PII entities in `text`. */
  detect(text: string): DetectedEntity[] {
    return scan(this._patterns, text, "regex");
  }
}
