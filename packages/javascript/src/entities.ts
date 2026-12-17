/**
 * All entity types the sanitizer can detect and redact.
 *
 * The names are shared with the Python and Ruby packages; the canonical list
 * lives in `spec/entities.json` at the repository root.
 */
export enum EntityType {
  // ── Personal identifiers ──────────────────────────────────────────────────
  PERSON = "PERSON",
  EMAIL = "EMAIL",
  PHONE = "PHONE",
  DATE_OF_BIRTH = "DATE_OF_BIRTH",
  AGE = "AGE",

  // ── Location ──────────────────────────────────────────────────────────────
  ADDRESS = "ADDRESS",
  ZIP_CODE = "ZIP_CODE",
  LOCATION = "LOCATION",

  // ── Organisation ──────────────────────────────────────────────────────────
  ORGANIZATION = "ORGANIZATION",

  // ── Financial ─────────────────────────────────────────────────────────────
  CREDIT_CARD = "CREDIT_CARD",
  IBAN = "IBAN",
  BANK_ACCOUNT = "BANK_ACCOUNT",
  CRYPTO_ADDRESS = "CRYPTO_ADDRESS",

  // ── Government IDs ────────────────────────────────────────────────────────
  SSN = "SSN",
  PASSPORT = "PASSPORT",
  DRIVING_LICENSE = "DRIVING_LICENSE",

  // ── Network / digital ─────────────────────────────────────────────────────
  IP_ADDRESS = "IP_ADDRESS",
  MAC_ADDRESS = "MAC_ADDRESS",
  URL = "URL",

  // ── Secrets & credentials ─────────────────────────────────────────────────
  API_KEY = "API_KEY",
  JWT = "JWT",
  BEARER_TOKEN = "BEARER_TOKEN",
  AWS_ACCESS_KEY = "AWS_ACCESS_KEY",
  AWS_SECRET_KEY = "AWS_SECRET_KEY",
  PRIVATE_KEY = "PRIVATE_KEY",
  DB_CONNECTION = "DB_CONNECTION",
  PASSWORD = "PASSWORD",
  SECRET = "SECRET",

  // ── Temporal ──────────────────────────────────────────────────────────────
  /** Not detected by default — register a pattern with `addEntity`. */
  DATE = "DATE",

  // ── Other ─────────────────────────────────────────────────────────────────
  /** Other named entity reported by a NER model. */
  MISC = "MISC",
  /** User-defined entity; reported under its own `label`. */
  CUSTOM = "CUSTOM",

  // ── Deprecated aliases (same values as the canonical names) ──────────────
  /** @deprecated Use `EntityType.PERSON`. */
  PERSON_NAME = "PERSON",
  /** @deprecated Use `EntityType.JWT`. */
  JWT_TOKEN = "JWT",
  /** @deprecated Use `EntityType.DB_CONNECTION`. */
  DATABASE_URL = "DB_CONNECTION",
  /** @deprecated Use `EntityType.AWS_ACCESS_KEY` or `EntityType.AWS_SECRET_KEY`. */
  AWS_KEY = "AWS_ACCESS_KEY",
  /** @deprecated Use `EntityType.BEARER_TOKEN` (GitHub and Slack tokens are `API_KEY`). */
  OAUTH_TOKEN = "BEARER_TOKEN",
  /** @deprecated Use `EntityType.API_KEY`. */
  SECRET_KEY = "API_KEY",
  /** @deprecated Never detected; will be removed in 2.0. */
  GENDER = "GENDER",
  /** @deprecated Never detected; will be removed in 2.0. */
  NATIONALITY = "NATIONALITY",
  /** @deprecated Never detected; will be removed in 2.0. */
  RELIGION = "RELIGION",
}
