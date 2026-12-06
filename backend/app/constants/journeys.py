"""The starting profiles a person can choose at first sign-in (profiles round,
2 Dec 2026; the journeys build of Nov 2026 before it). The frontend registry
(frontend/src/journeys/registry.js) holds each profile's home, guided start and
setup checklist; the server only needs the keys to validate what it stores.

    manage_products   Manage my products      a category manager's products: prices, indexes, forecasts, news
    buy_new           Buy something new       a new product or a new supplier: discovery to negotiation
    strategic_view    Strategic picture       a head of strategy's whole portfolio and market

People who chose one of the November journeys keep their choice: each old key
reads as the profile that took over its job (LEGACY_JOURNEY_KEYS), on the way
in and on the way out, so no stored value needs a migration."""

PROFILE_KEYS: frozenset[str] = frozenset({"manage_products", "buy_new", "strategic_view"})

LEGACY_JOURNEY_KEYS: dict[str, str] = {
    "price_challenge": "manage_products",
    "market_watch": "manage_products",
    "category_strategy": "strategic_view",
}

# Every key the server accepts on a write (old ones are stored as their profile).
JOURNEY_KEYS: frozenset[str] = PROFILE_KEYS | frozenset(LEGACY_JOURNEY_KEYS)


def normalize_journey(key: str | None) -> str | None:
    """The profile a stored or sent key stands for; None for no choice or an
    unknown key (which brings back the picker)."""
    if not key:
        return None
    key = LEGACY_JOURNEY_KEYS.get(key, key)
    return key if key in PROFILE_KEYS else None


# A saved layout is small: a menu order, a hidden list and onboarding ticks.
MAX_PREFS_BYTES = 16_000
