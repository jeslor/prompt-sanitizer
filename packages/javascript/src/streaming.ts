/**
 * Incremental deanonymization for streamed LLM output.
 *
 * LLM responses arrive in arbitrary chunks, so a replacement such as
 * `[EMAIL_1]` — or, with synthetic replacements, a fake value such as
 * `"Maria Lopez"` — can be split across chunks. {@link StreamDeanonymizer}
 * holds back only the shortest tail of the buffer that could still grow into
 * a known replacement, restores everything before it, and releases the rest
 * on {@link StreamDeanonymizer.flush}.
 *
 * Unlike a placeholder-shaped regex, this works for every value in the vault
 * (placeholders *and* synthetic values) and never holds back text that cannot
 * become a replacement — e.g. an ordinary `[` in Markdown.
 */
import type { Session } from "./session.js";
import type { Vault } from "./vault.js";

/** Escape `value` for insertion inside an existing JSON string literal. */
export function jsonStringEscape(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

export class StreamDeanonymizer {
  private readonly _vault: Vault;
  private readonly _transform: ((original: string) => string) | undefined;
  private _buffer = "";

  /**
   * @param source - A `Session` or `Vault` holding the mapping.
   * @param transform - Optional function applied to each original before
   *   insertion (use {@link jsonStringEscape} for streamed tool arguments).
   */
  constructor(source: Session | Vault, transform?: (original: string) => string) {
    this._vault = "vault" in source ? source.vault : source;
    this._transform = transform;
  }

  /** Add `fragment`; return the text that is now safe to emit (may be `""`). */
  feed(fragment: string): string {
    if (!fragment) return "";
    this._buffer += fragment;
    const cut = this._buffer.length - this._heldSuffixLength(this._buffer);
    const ready = this._buffer.slice(0, cut);
    this._buffer = this._buffer.slice(cut);
    return ready ? this._vault.restore(ready, this._transform) : "";
  }

  /** Return all remaining buffered text, restored. Call once at end of stream. */
  flush(): string {
    const ready = this._buffer;
    this._buffer = "";
    return ready ? this._vault.restore(ready, this._transform) : "";
  }

  /** Text currently held back (not yet emitted). */
  get pending(): string {
    return this._buffer;
  }

  /** Length of the longest suffix of `buf` that is a proper prefix of a replacement. */
  private _heldSuffixLength(buf: string): number {
    let hold = 0;
    for (const replacement of this._vault.replacements()) {
      if (replacement.length < 2) continue;
      const first = replacement[0]!;
      let idx = buf.indexOf(first, Math.max(0, buf.length - replacement.length + 1));
      while (idx !== -1) {
        if (replacement.startsWith(buf.slice(idx))) {
          hold = Math.max(hold, buf.length - idx);
          break; // earliest match is the longest suffix for this replacement
        }
        idx = buf.indexOf(first, idx + 1);
      }
    }
    return hold;
  }
}

// ── Structured values (tool inputs/outputs) ──────────────────────────────────

/** Anonymize every string leaf of a JSON-like value. Returns a new value. */
export async function anonymizeDeep(value: unknown, session: Session): Promise<unknown> {
  if (typeof value === "string") return session.anonymize(value);
  if (Array.isArray(value)) return Promise.all(value.map((v) => anonymizeDeep(v, session)));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = await anonymizeDeep(v, session);
    return out;
  }
  return value;
}

/** Restore originals in every string leaf of a JSON-like value. Returns a new value. */
export function deanonymizeDeep(value: unknown, session: Session): unknown {
  if (typeof value === "string") return session.deanonymize(value);
  if (Array.isArray(value)) return value.map((v) => deanonymizeDeep(v, session));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = deanonymizeDeep(v, session);
    return out;
  }
  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
