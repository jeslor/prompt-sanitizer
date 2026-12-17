/**
 * prompt-sanitizer — Lightweight, tiered, bidirectional PII sanitizer for LLM pipelines.
 *
 * @example
 * ```ts
 * import { Sanitizer } from "prompt-sanitizer";
 *
 * const s = new Sanitizer();
 * const result = await s.sanitize("Email me at john@example.com");
 * console.log(result.text);    // redacted
 * console.log(result.tokens);  // { "john@example.com": "..." }
 *
 * // Bidirectional session
 * const session = s.session();
 * const clean = await session.anonymize(userPrompt);
 * const reply = await callLLM(clean);
 * const final = session.deanonymize(reply);
 * ```
 */

export { Sanitizer } from "./sanitizer.js";
export type { SanitizerOptions, OnDetect, AddEntityOptions } from "./sanitizer.js";

export { Session } from "./session.js";
export type { SessionStoreOptions } from "./session.js";
export { Vault } from "./vault.js";
export {
  StreamDeanonymizer,
  jsonStringEscape,
  anonymizeDeep,
  deanonymizeDeep,
} from "./streaming.js";
export type { VaultData } from "./vault.js";
export {
  InMemoryVaultStore,
  FileVaultStore,
  toVaultSnapshot,
  assertSupportedVersion,
  VAULT_SNAPSHOT_VERSION,
} from "./vault-store.js";
export type { VaultStore, VaultSnapshot } from "./vault-store.js";
export { Mode } from "./modes.js";
export { EntityType } from "./entities.js";
export {
  PIIDetectedError,
  MissingDependencyError,
  VaultCollisionError,
  VaultStoreError,
} from "./exceptions.js";
export { SyntheticEngine } from "./synthetic.js";
export type { CounterSource } from "./synthetic.js";
export { RegexEngine } from "./engines/regex-engine.js";
export { SecretsEngine } from "./engines/secrets-engine.js";
export { NerEngine, DEFAULT_NER_MODEL } from "./engines/ner-engine.js";
export type { NerEngineOptions } from "./engines/ner-engine.js";
export type { PrivacyFilterDtype } from "./engines/privacy-filter.js";
export { AuditLog } from "./audit.js";
export type { AuditEvent, ExportOptions } from "./audit.js";

export type { SanitizeResult, DetectedEntity } from "./result.js";
