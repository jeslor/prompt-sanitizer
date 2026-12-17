/**
 * Secrets Engine — Layer 1 detection of credentials.
 *
 * API keys, tokens, private keys, connection strings and passwords. The
 * built-in patterns come from `spec/patterns.json` (shared with the Python and
 * Ruby packages) via the generated `builtin-patterns.ts`.
 */
import type { DetectedEntity } from "../result.js";
import { BUILTIN_PATTERNS } from "./builtin-patterns.js";
import { compileBuiltin, scan, type CompiledPattern } from "./scan.js";

const BUILTIN: readonly CompiledPattern[] = BUILTIN_PATTERNS
  .filter((p) => p.layer === "secrets")
  .map(compileBuiltin);

export class SecretsEngine {
  private readonly _patterns: CompiledPattern[] = BUILTIN.map((p) => ({
    ...p,
    regex: new RegExp(p.regex),
  }));

  detect(text: string): DetectedEntity[] {
    return scan(this._patterns, text, "secrets");
  }
}
