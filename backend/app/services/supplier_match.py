"""Which catalogue producer is this team supplier? (consolidation C2)

A team supplier (`suppliers`, one team's row) and a catalogue producer
(`producers`, the platform's company master behind the Library) are different
tables on purpose (see models/producer.py). `suppliers.producer_id` records
that one is the other. This module **suggests** that link from the supplier's
name; a person (owner or admin) or the backfill script sets it.

**Only producers with a Library page are candidates**: the ones the Library
snapshot holds (at least one product link), never a bucket ("Chinese
producers" is a group, not a company). Linking to anything else would give the
supplier page a dead Library link.

Tiers, tried in order; the first tier with a hit is the answer, and the looser
tiers are not consulted:

1. ``alias``     high: the name is a spelling the alias table records for a
                 producer (the existing `resolve_raw_name`, read-only).
2. ``exact``     high: the producer's own name, case and spaces aside.
3. ``company_form`` medium: equal once accents, punctuation and a trailing
                 company form (SE, GmbH, Ltd, Inc, Oyj …) are set aside.
4. ``descriptor`` low: equal once trailing words such as "Group", "Chemical",
                 "Industries" are also set aside. "Westlake Chemical" and
                 "Westlake" are separate producers in the catalogue, so this is
                 never more than a suggestion.
5. ``prefix``    low: one name is the other followed by more words.
6. ``close``     low: spelled almost the same (only when `fuzzy`).

Two or more different producers in the winning tier = ambiguous: no best
match, every candidate is listed for a person to choose. A name naming several
companies (" / ") never has a best match either.

The backfill applies ``high`` only. Nothing here writes: `resolve_raw_name` is
called with `create=False`, which never mints producers or aliases.
"""
from __future__ import annotations

import re
import unicodedata
import uuid
from dataclasses import asdict, dataclass, field
from difflib import SequenceMatcher

from sqlalchemy.orm import Session

from app.models.dimension import normalize_value
from app.services.producers import MULTI_SEPARATOR, resolve_raw_name, split_raw_name

HIGH, MEDIUM, LOW = "high", "medium", "low"
_RANK = {HIGH: 0, MEDIUM: 1, LOW: 2}

# Trailing words that say what kind of company it is, not which one.
COMPANY_FORMS = frozenset("""
    ltd limited inc incorporated corp corporation co company plc llc llp lp
    gmbh mbh ag se sa sas sarl spa srl nv bv oy oyj ab asa as kg kgaa
    pte pty bhd sdn kk holding holdings
""".split())
# Trailing words that describe the business. Stripping them is a guess
# ("Westlake Chemical" is not "Westlake"), so a hit here stays low.
DESCRIPTORS = frozenset("""
    group chemical chemicals chemie chimie chemistry industries industry
    industrial international solutions materials products technologies
    technology specialty specialties global worldwide
""".split())
# Single letters left by "S.A.", "N.V." and the like once the dots are gone.
_LETTER_FORMS = frozenset("a s v b n g".split())

_PUNCT = re.compile(r"[^\w\s]+")
CLOSE_RATIO = 0.9


@dataclass
class Candidate:
    producer_id: str
    name: str
    hq: str | None
    product_count: int
    in_directory: bool
    confidence: str | None
    method: str
    reason: str | None

    def as_dict(self) -> dict:
        return asdict(self)


@dataclass
class MatchResult:
    query: str
    best: Candidate | None
    candidates: list[Candidate] = field(default_factory=list)
    # Why there is no best match, in plain words (None when there is one).
    note: str | None = None

    def as_dict(self) -> dict:
        return {
            "query": self.query,
            "best": self.best.as_dict() if self.best else None,
            "candidates": [c.as_dict() for c in self.candidates],
            "note": self.note,
        }


def _words(name: str) -> list[str]:
    """Accents, case and punctuation folded away; a trailing parenthetical
    ("BASF (Uvinul line)") dropped as `match_form` does."""
    text = str(name or "")
    if " (" in text:
        text = text.split(" (", 1)[0]
    text = unicodedata.normalize("NFKD", text)
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).casefold()
    text = text.replace("&", " and ")
    return _PUNCT.sub(" ", text).split()


def _strip_tail(words: list[str], drop: frozenset) -> tuple[list[str], list[str]]:
    """Trailing words in `drop` removed (never down to nothing), and which."""
    kept = list(words)
    removed: list[str] = []
    while len(kept) > 1 and (kept[-1] in drop or (drop is COMPANY_FORMS and kept[-1] in _LETTER_FORMS)):
        removed.insert(0, kept.pop())
    if kept and kept[0] == "the" and len(kept) > 1:
        kept = kept[1:]
    return kept, removed


def company_core(name: str) -> tuple[str, list[str]]:
    """The name without its company form: "Kemira Oyj" → "kemira"."""
    kept, removed = _strip_tail(_words(name), COMPANY_FORMS)
    return " ".join(kept), removed


def descriptor_core(name: str) -> tuple[str, list[str]]:
    """The company core without trailing descriptors: "Feralco Group" → "feralco"."""
    core, removed = company_core(name)
    kept, more = _strip_tail(core.split(), COMPANY_FORMS | DESCRIPTORS)
    return " ".join(kept), removed + more


class _Index:
    """Lookup tables over the Library's producers, built once per snapshot."""

    def __init__(self, snap):
        self.snap = snap
        self.by_exact: dict[str, set] = {}
        self.by_company: dict[str, set] = {}
        self.by_descriptor: dict[str, set] = {}
        self.cores: list[tuple[str, uuid.UUID]] = []
        for pid, p in snap.producers.items():
            if p["is_bucket"]:
                continue
            spellings = [p["name"]] + [a for a in snap.aliases.get(pid, []) if MULTI_SEPARATOR not in a]
            self.by_exact.setdefault(normalize_value(p["name"]), set()).add(pid)
            for s in spellings:
                c, _ = company_core(s)
                d, _ = descriptor_core(s)
                if c:
                    self.by_company.setdefault(c, set()).add(pid)
                    self.cores.append((c, pid))
                if d:
                    self.by_descriptor.setdefault(d, set()).add(pid)


_index_cache: dict = {}


def _index(snap) -> _Index:
    key = (id(snap), getattr(snap, "version", None), getattr(snap, "built_at", None))
    hit = _index_cache.get("key") == key and _index_cache.get("index")
    if hit:
        return hit
    idx = _Index(snap)
    _index_cache.clear()
    _index_cache.update(key=key, index=idx)
    return idx


def is_catalogue_producer(snap, producer_id: uuid.UUID) -> bool:
    """A producer a supplier may be linked to: on a Library page, not a bucket."""
    p = snap.producers.get(producer_id)
    return bool(p) and not p["is_bucket"]


def producer_card(snap, producer_id: uuid.UUID | None) -> dict | None:
    """What a supplier row shows about its producer: name, HQ, and how many
    products the Library tracks it on."""
    if not producer_id:
        return None
    p = snap.producers.get(producer_id)
    if p is None:
        return None
    row = snap.supplier_row_by_id.get(producer_id) or {}
    return {
        "id": str(producer_id),
        "name": row.get("name") or p["name"],
        "hq": row.get("hq") or p.get("hq_country"),
        "product_count": row.get("product_count", 0),
        "in_directory": producer_id in snap.supplier_row_by_id,
    }


def _candidate(snap, pid, confidence, method, reason) -> Candidate:
    card = producer_card(snap, pid)
    return Candidate(
        producer_id=card["id"], name=card["name"], hq=card["hq"],
        product_count=card["product_count"], in_directory=card["in_directory"],
        confidence=confidence, method=method, reason=reason,
    )


def _ranked(snap, pids) -> list:
    """Bigger Library presence first, then by name: the usual company first."""
    def key(pid):
        row = snap.supplier_row_by_id.get(pid) or {}
        return (-row.get("product_count", 0), snap.producers[pid]["name"].lower())
    return sorted(pids, key=key)


def _single_company_tiers(db: Session, snap, idx: _Index, name: str, fuzzy: bool):
    """(confidence, method, reason-maker, producer ids) of the first tier that
    finds anything, or None."""
    # 1. A spelling the alias table records (read-only: create=False).
    hits = {r.producer.id for r in resolve_raw_name(db, name, create=False)
            if is_catalogue_producer(snap, r.producer.id)}
    if hits:
        return HIGH, "alias", (
            lambda p: "Same name as the Library producer." if normalize_value(p) == normalize_value(name)
            else f"The Library records “{name}” as another name of {p}."), hits
    # 2. The producer's own name.
    hits = {pid for pid in idx.by_exact.get(normalize_value(name), ()) if is_catalogue_producer(snap, pid)}
    if hits:
        return HIGH, "exact", lambda p: "Same name as the Library producer.", hits
    # 3. Without the company form.
    core, removed = company_core(name)
    if core and (hits := idx.by_company.get(core)):
        return MEDIUM, "company_form", (
            lambda p: "Same name once the company form is set aside"
            + (f" ({' '.join(removed)})." if removed else ".")), set(hits)
    # 4. Without descriptors too.
    dcore, dremoved = descriptor_core(name)
    if dcore and (hits := idx.by_descriptor.get(dcore)):
        return LOW, "descriptor", (
            lambda p: f"Same core name as {p} once words like “{' '.join(dremoved) or 'Group'}” are set aside. "
                      "Check it is the same company."), set(hits)
    # 5. One name is the other followed by more words.
    if core and len(core) >= 3:
        hits = {pid for c, pid in idx.cores
                if c != core and (c.startswith(core + " ") or core.startswith(c + " ")) and len(c) >= 3}
        if hits:
            return LOW, "prefix", (lambda p: f"{p}'s name starts the same way. Check it is the same company."), hits
    # 6. Spelled almost the same.
    if fuzzy and core and len(core) >= 5:
        hits = set()
        for c, pid in idx.cores:
            if abs(len(c) - len(core)) > 3:
                continue
            sm = SequenceMatcher(None, core, c)
            if sm.quick_ratio() >= CLOSE_RATIO and sm.ratio() >= CLOSE_RATIO:
                hits.add(pid)
        if hits:
            return LOW, "close", (lambda p: f"Spelled almost like {p}. Check it is the same company."), hits
    return None


def match_supplier_name(db: Session, name: str, *, fuzzy: bool = True, limit: int = 6) -> MatchResult:
    """The catalogue producer a supplier name most likely is.

    `best` is set only when the winning tier names exactly one producer at
    high or medium confidence. Every candidate of the winning tier is listed
    (biggest Library presence first), up to `limit`."""
    from app.services.intel_reference import get_snapshot

    name = str(name or "").strip()
    out = MatchResult(query=name, best=None)
    if not name:
        out.note = "No name to match."
        return out
    snap = get_snapshot(db)
    idx = _index(snap)

    parts = split_raw_name(name)
    if len(parts) > 1:
        # Several companies in one name: list each one's exact match, pick none.
        seen: dict = {}
        for part in parts:
            tier = _single_company_tiers(db, snap, idx, part, fuzzy=False)
            if tier and tier[0] in (HIGH, MEDIUM):
                conf, method, why, pids = tier
                for pid in _ranked(snap, pids):
                    seen.setdefault(pid, (conf, method, why(snap.producers[pid]["name"])))
        out.candidates = [_candidate(snap, pid, LOW, method, reason)
                          for pid, (_c, method, reason) in list(seen.items())[:limit]]
        out.note = "The name lists several companies. Pick the one this supplier is."
        return out

    tier = _single_company_tiers(db, snap, idx, name, fuzzy=fuzzy)
    if tier is None:
        out.note = "No producer in the Library has this name or a close one. Search for it by another name."
        return out
    conf, method, why, pids = tier
    ranked = _ranked(snap, pids)
    out.candidates = [_candidate(snap, pid, conf, method, why(snap.producers[pid]["name"]))
                      for pid in ranked[:limit]]
    if len(ranked) == 1 and conf in (HIGH, MEDIUM):
        out.best = out.candidates[0]
    elif len(ranked) > 1:
        out.note = f"{len(ranked)} producers in the Library fit this name. Pick the one this supplier is."
    else:
        out.note = "Only a loose match: check it is the same company before linking."
    return out


def search_producers(db: Session, q: str, *, limit: int = 10) -> list[Candidate]:
    """Library producers whose name or a recorded spelling holds every word of
    `q`, for picking a link by hand. Exact names first, then names that start
    with the search, then the biggest Library presence."""
    from app.services.intel_reference import get_snapshot

    words = _words(q)
    if not words:
        return []
    snap = get_snapshot(db)
    whole = " ".join(words)
    scored = []
    for pid, p in snap.producers.items():
        if p["is_bucket"]:
            continue
        spellings = [p["name"]] + snap.aliases.get(pid, [])
        folded = [" ".join(_words(s)) for s in spellings]
        if not any(all(w in f for w in words) for f in folded):
            continue
        own = folded[0]
        rank = 0 if own == whole else 1 if own.startswith(whole) else 2
        row = snap.supplier_row_by_id.get(pid) or {}
        scored.append((rank, -row.get("product_count", 0), p["name"].lower(), pid))
    scored.sort()
    return [_candidate(snap, pid, None, "search", None) for *_k, pid in scored[:limit]]


def team_suggestions(db: Session, suppliers) -> dict[int, Candidate]:
    """`supplier_id -> best match` for the unlinked suppliers that have one
    (high or medium). Cheap tiers only: this runs on every list read."""
    out: dict[int, Candidate] = {}
    for s in suppliers:
        if s.producer_id is not None or not s.name:
            continue
        res = match_supplier_name(db, s.name, fuzzy=False)
        if res.best is not None:
            out[s.id] = res.best
    return out


def link_team_suppliers(db: Session, team_id: uuid.UUID, *, actor_id: uuid.UUID, apply: bool = True,
                        source: str = "backfill", out=None) -> dict:
    """Link every unlinked supplier of one team whose name has one
    high-confidence producer. Never overwrites a stored link; medium and low
    matches are left for a person. Each link is an audit entry under
    `actor_id`. Flushes, never commits: the caller owns the transaction (the
    backfill script, or a seed that creates suppliers, e.g. the sample
    company). The caller's session must see the team's suppliers (RLS).

    Returns {linked, would_link, kept, left}; `out` gets one line per supplier."""
    from app.models.supplier import Supplier
    from app.services.audit import log_event
    from app.services.intel_reference import get_snapshot

    say = out or (lambda _line: None)
    snap = get_snapshot(db)
    counts = {"linked": 0, "would_link": 0, "kept": 0, "left": 0}
    for s in db.query(Supplier).filter(Supplier.team_id == team_id).order_by(Supplier.name):
        if s.producer_id is not None:
            card = producer_card(snap, s.producer_id)
            say(f"  kept      {s.name}  →  {card['name'] if card else s.producer_id} (already linked)")
            counts["kept"] += 1
            continue
        res = match_supplier_name(db, s.name)
        best = res.best
        if best is not None and best.confidence == HIGH:
            if apply:
                s.producer_id = uuid.UUID(best.producer_id)
                log_event(db, team_id, actor_id, "link_producer", "supplier", str(s.id),
                          previous_value={"producer_id": None},
                          new_value={"producer_id": best.producer_id, "source": source, "method": best.method})
                counts["linked"] += 1
                verb = "linked   "
            else:
                counts["would_link"] += 1
                verb = "would link"
            say(f"  {verb} {s.name}  →  {best.name}  ({best.method}: {best.reason})")
            continue
        counts["left"] += 1
        why = f"{best.confidence} match only" if best else (res.note or "no match")
        cands = ", ".join(f"{c.name} ({c.confidence or c.method})" for c in res.candidates) or "none"
        say(f"  left      {s.name}  —  {why}. Candidates: {cands}")
    if apply:
        db.flush()
    return counts


__all__ = [
    "Candidate", "MatchResult", "HIGH", "MEDIUM", "LOW", "company_core", "descriptor_core",
    "is_catalogue_producer", "link_team_suppliers", "match_supplier_name", "producer_card",
    "search_producers", "team_suggestions",
]
