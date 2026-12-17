"""
Synthetic Replacement Engine.

Generates realistic fake values per EntityType using the Faker library.
If Faker is not installed, falls back to sequential placeholder tokens
like ``[EMAIL_1]``, ``[PERSON_2]``, etc.

The vault ensures that within a session the same original always maps
to the same fake value (determinism).
"""
from __future__ import annotations

from collections import defaultdict
from typing import Protocol

from .entities import EntityType


class CounterSource(Protocol):
    """Anything that can hand out the next placeholder index for an entity type."""

    def next_count(self, entity_type: str) -> int: ...


try:
    from faker import Faker as _Faker  # type: ignore[import]
    _HAS_FAKER = True
except ImportError:
    _HAS_FAKER = False


#: Entity types that are never replaced with a Faker value
#: (``placeholderOnly`` in spec/entities.json).
PLACEHOLDER_ONLY_TYPES: frozenset[EntityType] = frozenset({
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
})


class SyntheticEngine:
    """
    Generates context-appropriate fake replacement values.

    Usage::

        engine = SyntheticEngine(locale="en_US")
        fake_email = engine.generate(EntityType.EMAIL, "john.doe@acme.com")
        # → "xavier.chen@mailnull.net"
    """

    def __init__(self, locale: str = "en_US") -> None:
        self._locale = locale
        self._fake = _Faker(locale) if _HAS_FAKER else None
        # Fallback counters, used only when no CounterSource (vault) is
        # passed to generate() — kept for direct/standalone callers.
        self._counters: dict[str, int] = defaultdict(int)

    # ── Public ───────────────────────────────────────────────────────────────

    def generate(
        self,
        entity_type: EntityType,
        original: str = "",
        counters: CounterSource | None = None,
        label: str | None = None,
    ) -> str:
        """
        Return a fake value for *entity_type*.

        Secrets/credentials and custom entities always get a numbered
        placeholder (``[API_KEY_1]``, ``[EMPLOYEE_ID_1]``): a realistic-looking
        fake secret is no more useful to a model than a placeholder, can trip
        downstream secret scanners, and a fixed fake value would collide in the
        vault when one prompt contains two different secrets.
        """
        if self._fake is not None and entity_type not in PLACEHOLDER_ONLY_TYPES:
            return self._faker_value(entity_type, original, counters)
        return self._placeholder(entity_type, counters, label=label)

    def placeholder(
        self,
        entity_type: EntityType,
        counters: CounterSource | None = None,
        label: str | None = None,
    ) -> str:
        """Return a numbered placeholder token regardless of Faker availability."""
        return self._placeholder(entity_type, counters, label=label)

    # ── Faker-backed generation ───────────────────────────────────────────────

    def _faker_value(
        self, entity_type: EntityType, original: str, counters: CounterSource | None = None
    ) -> str:
        f = self._fake
        assert f is not None

        match entity_type:
            case EntityType.PERSON:
                return f.name()
            case EntityType.EMAIL:
                return f.ascii_safe_email()
            case EntityType.PHONE:
                return f.phone_number()
            case EntityType.SSN:
                # Structurally valid but fake SSN (area 666 and 900+ are never issued)
                area, group, serial = (
                    f.random_int(100, 665), f.random_int(10, 99), f.random_int(1000, 9999)
                )
                return f"{area:03d}-{group:02d}-{serial:04d}"
            case EntityType.CREDIT_CARD:
                return _fake_luhn_card(f)
            case EntityType.IBAN:
                check = f.random_int(10, 99)
                sort_code = f.random_int(10000000, 99999999)
                account = f.random_int(100000000000, 999999999999)
                return f"GB{check:02d}MOCK{sort_code:08d}{account:012d}"
            case EntityType.IP_ADDRESS:
                octets = (f.random_int(1, 254), f.random_int(0, 255),
                          f.random_int(0, 255), f.random_int(1, 254))
                return ".".join(str(o) for o in octets)
            case EntityType.MAC_ADDRESS:
                return ":".join(f"{f.random_int(0,255):02x}" for _ in range(6))
            case EntityType.URL:
                return f"https://{f.domain_name()}/{f.uri_path()}"
            case EntityType.ADDRESS:
                return f.address().replace("\n", ", ")
            case EntityType.LOCATION:
                return f.city()
            case EntityType.ORGANIZATION:
                return f.company()
            case EntityType.ZIP_CODE:
                return f.postcode()
            case EntityType.DATE:
                return f.date(pattern="%m/%d/%Y")
            case EntityType.DATE_OF_BIRTH:
                return f.date_of_birth(minimum_age=18, maximum_age=80).strftime("%m/%d/%Y")
            case EntityType.CRYPTO_ADDRESS:
                # Fake-looking ETH address (not valid on chain)
                return "0x" + "".join(f"{f.random_int(0,15):x}" for _ in range(40))
            case EntityType.PASSPORT:
                return f"{chr(f.random_int(65,90))}{f.random_int(10000000, 99999999)}"
            case EntityType.DRIVING_LICENSE:
                return f"{chr(f.random_int(65,90))}{f.random_int(100000, 999999)}"
            case _:
                return self._placeholder(entity_type, counters)

    # ── Placeholder fallback (no Faker) ──────────────────────────────────────

    def _placeholder(
        self,
        entity_type: EntityType,
        counters: CounterSource | None = None,
        label: str | None = None,
    ) -> str:
        name = label or entity_type.value
        if counters is not None:
            n = counters.next_count(name)
        else:
            self._counters[name] += 1
            n = self._counters[name]
        return f"[{name}_{n}]"


# ---------------------------------------------------------------------------
# Luhn-valid fake credit card generator
# ---------------------------------------------------------------------------

def _fake_luhn_card(f: object) -> str:  # type: ignore[type-arg]
    """Generate a 16-digit Luhn-valid fake card number (Visa prefix)."""
    import random
    prefix = [4]  # Visa
    digits = prefix + [random.randint(0, 9) for _ in range(14)]
    # Check digit: once it is appended, the payload's rightmost digit sits
    # second from the right, so every other digit from the right is doubled.
    doubled = digits[-1::-2]
    kept = digits[-2::-2]
    total = sum(kept) + sum(sum(divmod(d * 2, 10)) for d in doubled)
    check = (10 - (total % 10)) % 10
    digits.append(check)
    raw = "".join(str(d) for d in digits)
    return f"{raw[:4]} {raw[4:8]} {raw[8:12]} {raw[12:]}"
