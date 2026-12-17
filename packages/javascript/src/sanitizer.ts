/**
 * Core Sanitizer class — main public API.
 *
 * Orchestrates all detection engines, deduplication, replacement,
 * vault storage, and the @guard decorator pattern.
 */
import { EntityType } from "./entities.js";
import { PIIDetectedError } from "./exceptions.js";
import { RegexEngine } from "./engines/regex-engine.js";
import { SecretsEngine } from "./engines/secrets-engine.js";
import { NerEngine, type NerEngineOptions } from "./engines/ner-engine.js";
import { SyntheticEngine } from "./synthetic.js";
import { Vault } from "./vault.js";
import { Mode } from "./modes.js";
import { Session } from "./session.js";
import type { SessionStoreOptions } from "./session.js";
import { AuditLog, _hashValue, _nowIso } from "./audit.js";
import type { DetectedEntity, SanitizeResult } from "./result.js";

export type OnDetect = "redact" | "warn" | "block";

export interface AddEntityOptions {
  /** Detection confidence (0–1). Default: 0.85. */
  confidence?: number;
  /** Optional validator function called after regex match. */
  validator?: (match: string) => boolean;
}

/** `"employee id"` → `"EMPLOYEE_ID"` (safe inside `[LABEL_1]` tokens). */
function normaliseLabel(name: string): string {
  const label = name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!label) throw new Error(`Invalid custom entity name: ${JSON.stringify(name)}`);
  return label;
}

export interface SanitizerOptions {
  mode?: Mode;
  locale?: string;
  entities?: EntityType[];
  onDetect?: OnDetect;
  /** Provide a custom AuditLog, or pass `true` to use a default MemoryAuditLog. */
  auditLog?: AuditLog | boolean;
  /**
   * NER for Mode.SMART / Mode.FULL: an engine to share between sanitizers
   * (the model loads once), or options for a new one (dtype, device, model).
   */
  ner?: NerEngine | NerEngineOptions;
  /** Hugging Face id or path of a Privacy Filter checkpoint. Shorthand for `ner: { model }`. */
  nerModel?: string;
  /** If true, silently skip NER when @huggingface/transformers is not installed. Default: true. */
  nerSilent?: boolean;
}

// ── Span deduplication ────────────────────────────────────────────────────────

function deduplicate(entities: DetectedEntity[]): DetectedEntity[] {
  if (entities.length === 0) return entities;

  const ranked = [...entities].sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return b.end - b.start - (a.end - a.start);
  });

  const kept: DetectedEntity[] = [];
  const spans: Array<[number, number]> = [];

  for (const entity of ranked) {
    const overlaps = spans.some(
      ([s, e]) => !(entity.end <= s || entity.start >= e),
    );
    if (!overlaps) {
      kept.push(entity);
      spans.push([entity.start, entity.end]);
    }
  }

  return kept.sort((a, b) => a.start - b.start);
}

// ── Risk score ────────────────────────────────────────────────────────────────

function computeScore(entities: DetectedEntity[]): number {
  if (entities.length === 0) return 0;
  const maxConf = Math.max(...entities.map((e) => e.confidence));
  const spread = Math.min(1, entities.length / 5);
  return Math.round(Math.min(1, maxConf * 0.7 + spread * 0.3) * 100) / 100;
}

// ── Sanitizer ─────────────────────────────────────────────────────────────────

export class Sanitizer {
  private readonly _mode: Mode;
  private readonly _entities: Set<EntityType> | null;
  private readonly _onDetect: OnDetect;
  private readonly _regexEngine: RegexEngine;
  private readonly _secretsEngine: SecretsEngine;
  private readonly _nerEngine: NerEngine | null;
  private readonly _syntheticEngine: SyntheticEngine;
  private readonly _audit: AuditLog | null;

  constructor(options: SanitizerOptions = {}) {
    this._mode = options.mode ?? Mode.FAST;
    this._entities = options.entities ? new Set(options.entities) : null;
    this._onDetect = options.onDetect ?? "redact";
    this._regexEngine = new RegexEngine();
    this._secretsEngine = new SecretsEngine();
    this._syntheticEngine = new SyntheticEngine();

    // NER engine is only created for SMART / FULL modes
    if (this._mode === Mode.SMART || this._mode === Mode.FULL) {
      this._nerEngine =
        options.ner instanceof NerEngine
          ? options.ner
          : new NerEngine({
              ...(options.nerModel !== undefined ? { model: options.nerModel } : {}),
              silent: options.nerSilent ?? true,
              ...options.ner,
            });
    } else {
      this._nerEngine = null;
    }

    if (options.auditLog instanceof AuditLog) {
      this._audit = options.auditLog;
    } else if (options.auditLog === true || this._mode === Mode.FULL) {
      this._audit = new AuditLog();
    } else {
      this._audit = null;
    }
  }

  // ── Public API ──────────────────────────────────────────────────────────────

  /** Access the audit log (available when mode=FULL or auditLog was supplied). */
  get audit(): AuditLog | null {
    return this._audit;
  }

  /** Access the NER engine (available when mode=SMART or FULL). */
  get ner(): NerEngine | null {
    return this._nerEngine;
  }

  /** Release the NER model from memory. */
  async dispose(): Promise<void> {
    await this._nerEngine?.dispose();
  }

  /**
   * Register a custom entity type with a regex pattern.
   *
   * @example
   * ```ts
   * sanitizer.addEntity("EMPLOYEE_ID", /EMP-\d{6}/g, { confidence: 0.95 });
   * ```
   */
  addEntity(
    name: string,
    pattern: RegExp,
    options: AddEntityOptions = {},
  ): void {
    const { confidence = 0.85, validator } = options;
    // Matches are reported as CUSTOM with `label` set to the normalised name,
    // and replaced with `[NAME_1]`-style placeholders.
    this._regexEngine.addPattern(
      EntityType.CUSTOM,
      pattern,
      confidence,
      validator,
      normaliseLabel(name),
    );
  }

  /** Sanitize a string, returning a {@link SanitizeResult}. */
  async sanitize(text: string): Promise<SanitizeResult> {
    const vault = new Vault();
    return this._run(text, vault);
  }

  /** Sanitize an array of strings. */
  async sanitizeBatch(texts: string[]): Promise<SanitizeResult[]> {
    return Promise.all(texts.map((t) => this.sanitize(t)));
  }

  /**
   * Create a {@link Session} for multi-turn anonymize/deanonymize workflows.
   * The session maintains a shared vault so tokens are consistent across calls.
   *
   * Pass `{ store }` to reattach to a previously-persisted vault by
   * `sessionId` — this overload is async since loading from the store
   * must complete before the returned Session is safe to use.
   */
  session(sessionId?: string): Session;
  session(sessionId: string, options: SessionStoreOptions): Promise<Session>;
  session(
    sessionId?: string,
    options?: SessionStoreOptions,
  ): Session | Promise<Session> {
    const sess = new Session(this, sessionId, options);
    if (!options) return sess;
    return sess._hydrate().then(() => sess);
  }

  /**
   * Decorator / higher-order function that wraps any async function,
   * sanitizing all string arguments before the function is called.
   *
   * @example
   * ```ts
   * const callLLM = sanitizer.guard(async (prompt: string) => {
   *   return openai.chat.completions.create({ messages: [{ role: "user", content: prompt }] });
   * });
   * ```
   */
  guard<T extends (...args: any[]) => Promise<any>>(
    fn: T,
    onDetect: OnDetect = this._onDetect,
  ): T {
    const self = this;
    return (async (...args: any[]) => {
      const sanitizedArgs = await Promise.all(
        args.map(async (arg) => {
          if (typeof arg !== "string") return arg;
          const result = await self._runWithMode(arg, new Vault(), onDetect);
          return result.text;
        }),
      );
      return fn(...sanitizedArgs);
    }) as T;
  }

  // ── Internal ────────────────────────────────────────────────────────────────

  /** Internal run — used by both sanitize() and Session. */
  async _run(
    text: string,
    vault: Vault,
    onDetect?: OnDetect,
    sessionId?: string,
  ): Promise<SanitizeResult> {
    return this._runWithMode(
      text,
      vault,
      onDetect ?? this._onDetect,
      sessionId,
    );
  }

  private async _runWithMode(
    text: string,
    vault: Vault,
    onDetect: OnDetect,
    _sessionId?: string,
  ): Promise<SanitizeResult> {
    // Collect entities from all active engines
    let entities: DetectedEntity[] = [
      ...this._regexEngine.detect(text),
      ...this._secretsEngine.detect(text),
    ];

    // Layer 2: NER (Mode.SMART / Mode.FULL)
    if (this._nerEngine) {
      const nerEntities = await this._nerEngine.detect(text);
      entities = [...entities, ...nerEntities];
    }

    // Filter to requested entity types
    if (this._entities) {
      entities = entities.filter((e) => this._entities!.has(e.entityType));
    }

    // Deduplicate overlapping spans
    entities = deduplicate(entities);

    const score = computeScore(entities);

    // "warn" mode: return original text + entity list
    if (onDetect === "warn") {
      return { text, original: text, entities, tokens: {}, score };
    }

    // "block" mode: raise if any PII found
    if (onDetect === "block") {
      if (entities.length > 0) {
        throw new PIIDetectedError(
          `PII detected: ${entities.map((e) => e.entityType).join(", ")}`,
          entities,
        );
      }
      return { text, original: text, entities: [], tokens: {}, score: 0 };
    }

    // "redact" mode: replace PII(Personal Identifiable Information) with synthetic values
    const tokens: Record<string, string> = {};
    let result = text;

    // Assign replacements in text order, so numbering reads naturally
    // ([EMAIL_1] is the first email) as in the Python and Ruby packages.
    for (const entity of entities) {
      let replacement = vault.getReplacement(entity.value);
      if (!replacement) {
        // Double-checked lock: re-verify inside the lock in case a
        // concurrent call already registered this value while we were
        // generating/waiting, then use add()'s return value as the
        // canonical replacement (it wins any dedup race).
        replacement = await vault.withLock(async () => {
          const existing = vault.getReplacement(entity.value);
          if (existing) return existing;
          // Fake values are a FULL-mode feature; FAST and SMART use
          // numbered placeholders, as in the Python and Ruby packages.
          let generated =
            this._mode === Mode.FULL
              ? await this._syntheticEngine.generate(entity.entityType, vault, entity.label)
              : this._syntheticEngine.placeholder(entity.entityType, vault, entity.label);
          const claimedBy = vault.getOriginal(generated);
          if (
            generated === entity.value ||
            (claimedBy !== undefined && claimedBy !== entity.value)
          ) {
            // Fake value already taken (or equal to the original) — fall back
            // to a numbered placeholder, unique per vault, instead of throwing.
            generated = this._syntheticEngine.placeholder(
              entity.entityType,
              vault,
              entity.label,
            );
          }
          return vault.add(entity.value, generated);
        });
      }
      tokens[entity.value] = replacement;
    }

    // Rebuild right-to-left so earlier offsets stay valid.
    for (const entity of [...entities].reverse()) {
      result =
        result.slice(0, entity.start) + tokens[entity.value] + result.slice(entity.end);
    }

    // Record audit events
    if (this._audit) {
      for (const entity of entities) {
        const replacement = tokens[entity.value] ?? "";
        const event: import("./audit.js").AuditEvent = {
          timestamp: _nowIso(),
          entityType: entity.label ?? entity.entityType,
          confidence: entity.confidence,
          layer: entity.layer,
          redactionMethod: replacement.startsWith("[")
            ? "placeholder"
            : "synthetic",
          valueHash: _hashValue(entity.value),
        };
        if (_sessionId !== undefined) event.sessionId = _sessionId;
        this._audit.record(event);
      }
    }

    return { text: result, original: text, entities, tokens, score };
  }
}
