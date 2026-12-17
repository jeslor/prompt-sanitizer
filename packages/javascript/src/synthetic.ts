/**
 * Synthetic replacement engine.
 *
 * Generates realistic-looking fake values for each EntityType so that
 * redacted prompts remain semantically coherent for the LLM.
 *
 * Used in Mode.FULL only. Uses @faker-js/faker when available; falls back to
 * [TYPE_N] placeholders.
 */
import { EntityType } from "./entities.js";

let _faker: any = null;

async function _getFaker(): Promise<any> {
  if (_faker) return _faker;
  try {
    const { faker } = await import("@faker-js/faker");
    _faker = faker;
    return faker;
  } catch {
    return null;
  }
}

/**
 * Anything that can hand out the next placeholder index for an entity type.
 * `Vault` satisfies this structurally — passing a vault into `generate()`
 * scopes counters to that vault/session instead of this engine instance,
 * which is what makes a vault's state fully self-contained and safe to
 * persist/restore independently of other sessions.
 */
export interface CounterSource {
  nextCount(entityType: string): number;
}

/**
 * Types that always get a `[TYPE_N]` placeholder, never a fake value
 * (`placeholderOnly` in spec/entities.json).
 */
export const PLACEHOLDER_ONLY_TYPES: ReadonlySet<EntityType> = new Set([
  EntityType.API_KEY,
  EntityType.JWT,
  EntityType.BEARER_TOKEN,
  EntityType.AWS_ACCESS_KEY,
  EntityType.AWS_SECRET_KEY,
  EntityType.PRIVATE_KEY,
  EntityType.DB_CONNECTION,
  EntityType.PASSWORD,
  EntityType.SECRET,
  EntityType.CUSTOM,
]);

/** Counter per entity type within a single engine instance. */
export class SyntheticEngine {
  // Fallback counters, used only when no CounterSource (vault) is passed to
  // generate() — kept for direct/standalone callers of SyntheticEngine.
  private readonly _counters = new Map<string, number>();

  private _next(key: string, counters?: CounterSource): number {
    if (counters) return counters.nextCount(key);
    const n = (this._counters.get(key) ?? 0) + 1;
    this._counters.set(key, n);
    return n;
  }

  private _placeholder(type: EntityType, counters?: CounterSource, label?: string): string {
    const name = label ?? type;
    return `[${name}_${this._next(name, counters)}]`;
  }

  /**
   * Generate a fake replacement for the given entity type.
   *
   * Secrets, credentials and custom entities (those with a `label`) always get
   * a numbered `[TYPE_N]` placeholder: a realistic-looking fake secret is no
   * more useful to a model than a placeholder, and can trip secret scanners.
   * Other types get a Faker value when `@faker-js/faker` is installed.
   */
  async generate(type: EntityType, counters?: CounterSource, label?: string): Promise<string> {
    if (label !== undefined || PLACEHOLDER_ONLY_TYPES.has(type)) {
      return this._placeholder(type, counters, label);
    }
    const faker = await _getFaker();
    if (!faker) return this._placeholder(type, counters);

    switch (type) {
      case EntityType.EMAIL:
        return faker.internet.email();
      case EntityType.PHONE:
        return faker.phone.number({ style: "national" });
      case EntityType.SSN:
        return `${_rnd(100, 665)}-${_rnd(10, 99)}-${_rnd(1000, 9999)}`;
      case EntityType.CREDIT_CARD:
        return _fakeLuhnCard();
      case EntityType.IP_ADDRESS:
        return `${_rnd(1, 254)}.${_rnd(0, 254)}.${_rnd(0, 254)}.${_rnd(1, 254)}`;
      case EntityType.MAC_ADDRESS:
        return Array.from({ length: 6 }, () =>
          Math.floor(Math.random() * 256)
            .toString(16)
            .padStart(2, "0")
        ).join(":");
      case EntityType.URL:
        return faker.internet.url();
      case EntityType.DATE_OF_BIRTH:
        return faker.date
          .birthdate({ min: 18, max: 90, mode: "age" })
          .toISOString()
          .slice(0, 10);
      case EntityType.PERSON:
        return faker.person.fullName();
      case EntityType.LOCATION:
        return faker.location.city();
      case EntityType.ADDRESS:
        return faker.location.streetAddress();
      case EntityType.ZIP_CODE:
        return faker.location.zipCode("#####");
      case EntityType.ORGANIZATION:
        return faker.company.name();
      default:
        // No convincing fake (IBAN, passport, wallet, ...): use a placeholder.
        return this._placeholder(type, counters);
    }
  }

  /** Synchronous fallback — always returns a placeholder token. */
  placeholder(type: EntityType, counters?: CounterSource, label?: string): string {
    return this._placeholder(type, counters, label);
  }

  reset(): void {
    this._counters.clear();
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function _rnd(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/** Generate a Luhn-valid fake Visa card number. */
function _fakeLuhnCard(): string {
  const digits = [4];
  for (let i = 0; i < 14; i++) digits.push(_rnd(0, 9));

  // Luhn check digit: once it is appended, the payload's rightmost digit sits
  // second from the right, so it (and every other digit leftwards) is doubled.
  let sum = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits[i]!;
    if ((digits.length - i) % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  const check = (10 - (sum % 10)) % 10;
  digits.push(check);

  // Format as XXXX XXXX XXXX XXXX
  return [0, 4, 8, 12]
    .map((i) => digits.slice(i, i + 4).join(""))
    .join(" ");
}
