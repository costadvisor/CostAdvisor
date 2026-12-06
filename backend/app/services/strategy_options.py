"""Strategic options across the portfolio (profiles round, Dec 2026, C2).

GET /api/strategy/options?team_id= answers, for every category the team has
started (a `StrategyRecord`, whatever its status), what a head of strategy
weighs on one page:

- the category: owner, record status, spend (last 4 quarters) and savings
  potential (EUR/yr), open and overdue actions;
- its options: the levers the team has worked on, each with status, applies,
  impact and ease, whether it is chosen, and its open and overdue actions;
- a summary: lever counts by status, the chosen ones, and the top chosen
  levers by impact.

**Which levers.** A playbook ships some 30 levers per category, each with a
pre-filled status; listing them all would bury the team's own work. A lever is
listed when the team touched it: a custom lever, a lever with a saved team
value (`overridden`), or one with actions (`decision` set). Status, applies,
impact and ease are the values the Opportunities tab shows: the team's own
where it saved one, else the playbook's.

**Chosen** is the journeys build's one rule (`services.strategy.lever_decision`
== "yes": Approved or Actioned by the team, or the lever has actions), the
rule behind "chosen" on the category cards. It is never re-derived here.

**No new numbers.** Spend and savings potential are
`TeamContext.category_numbers(slug)`, the call the Portfolio overview makes
per category (services.journey_home_category), so the two pages agree. Levers
come from `services.strategy.merged_levers`; overdue is
`services.strategy.action_is_overdue`.

Rights: `strategy.view` (the Strategy pages' key), checked before the team;
money (spend, savings potential, a lever's own savings value) only with
`costing.view`, else those fields are null and `money` is false. Categories
whose playbook is unpublished are left out, as the Strategy category page
refuses them. Nothing is written.
"""
from __future__ import annotations

import uuid
from collections import Counter, defaultdict
from datetime import date

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models.strategy import LEVER_STATUSES, Playbook, StrategyAction, StrategyRecord
from app.models.team import Team
from app.models.user import User
from app.services import strategy as svc
from app.services.permissions import has_permission, require_permission

TOP_CHOSEN = 5
NO_STATUS = "Not set"


def _lever_key(row: dict) -> str:
    """One id for authored and custom levers alike: `a<lever_id>` or
    `c<custom_lever_id>` (lever numbers repeat across categories)."""
    if row.get("lever_id") is not None:
        return f"a{row['lever_id']}"
    return f"c{row['custom_lever_id']}"


def listed(row: dict) -> bool:
    """The team has worked on this lever (see "Which levers")."""
    return bool(row["custom"] or row["overridden"] or row["decision"] is not None)


def _action_counts(actions: list[StrategyAction], today: date) -> dict[tuple, dict]:
    """(slug, lever key) -> {total, open, overdue}; (slug, None) holds the
    category's totals, actions with no lever included."""
    out: dict[tuple, dict] = defaultdict(lambda: {"total": 0, "open": 0, "overdue": 0})
    for a in actions:
        keys = [(a.playbook_slug, None)]
        if a.lever_id is not None:
            keys.append((a.playbook_slug, f"a{a.lever_id}"))
        elif a.custom_lever_id is not None:
            keys.append((a.playbook_slug, f"c{a.custom_lever_id}"))
        for k in keys:
            c = out[k]
            c["total"] += 1
            if a.status != "Done":
                c["open"] += 1
            if svc.action_is_overdue(a, today):
                c["overdue"] += 1
    return out


def _status_counts(levers: list[dict]) -> list[dict]:
    counts = Counter(r["status"] or NO_STATUS for r in levers)
    out = [{"status": s, "count": counts.get(s, 0)} for s in LEVER_STATUSES]
    extra = sorted(s for s in counts if s not in LEVER_STATUSES)
    return out + [{"status": s, "count": counts[s]} for s in extra]


def _lever_out(row: dict, slug: str, acts: dict, money: bool) -> dict:
    return {
        "key": _lever_key(row),
        "lever_id": row["lever_id"], "custom_lever_id": row["custom_lever_id"],
        "code": row["code"], "number": row["number"], "category_slug": slug,
        "title": row["title"],
        "gemstone": row["gemstone"], "gemstone_name": row["gemstone_name"],
        "status": row["status"], "applies": row["applies"],
        "impact": row["savings_score"], "ease": row["ease"],
        "plotted": row["plotted"], "custom": row["custom"],
        "decision": row["decision"], "chosen": row["decision"] == "yes",
        "savings_value": row["savings_value"] if money else None,
        "actions": {"total": acts["total"], "open": acts["open"], "overdue": acts["overdue"]},
    }


def build(db: Session, user: User, team_id: uuid.UUID, today: date | None = None) -> dict:
    require_permission(db, user, team_id, "strategy.view")
    if db.query(Team.id).filter(Team.id == team_id).first() is None:
        raise HTTPException(status_code=404, detail="Team not found")
    money = has_permission(db, user, team_id, "costing.view")
    today = today or date.today()

    records = {r.playbook_slug: r for r in db.query(StrategyRecord).filter(
        StrategyRecord.team_id == team_id).all()}
    playbooks = {p.slug: p for p in db.query(Playbook).filter(
        Playbook.slug.in_(list(records))).all()} if records else {}
    slugs = sorted(s for s, pb in playbooks.items() if not svc.playbook_unpublished(db, pb))

    levers = svc.merged_levers(db, team_id, slugs)
    actions = db.query(StrategyAction).filter(
        StrategyAction.team_id == team_id, StrategyAction.playbook_slug.in_(slugs)).all() \
        if slugs else []
    acts = _action_counts(actions, today)
    owners = svc.users_by_id(db, [records[s].owner_user_id for s in slugs])
    empty = {"total": 0, "open": 0, "overdue": 0}

    currency = None
    numbers: dict[str, dict] = {}
    if money and slugs:
        from app.services.data_resolver import index_lookup_cache
        ctx = svc.TeamContext(db, team_id)
        currency = ctx.currency
        # One index memo for the read, as the Portfolio overview does.
        with index_lookup_cache():
            numbers = {s: ctx.category_numbers(s) for s in slugs}

    categories = []
    for slug in slugs:
        pb, rec = playbooks[slug], records[slug]
        rows = [r for r in levers.get(slug, []) if listed(r)]
        out_rows = [_lever_out(r, slug, acts.get((slug, _lever_key(r)), empty), money)
                    for r in rows]
        nums = numbers.get(slug) or {}
        cat_acts = acts.get((slug, None), empty)
        categories.append({
            "slug": slug, "name": pb.name, "family": pb.family,
            "status": rec.status, "owner": svc.user_ref(owners.get(rec.owner_user_id)),
            "mine": rec.owner_user_id == user.id,
            "spend": nums.get("spend") if money else None,
            "above_per_year": nums.get("above_per_year") if money else None,
            "gap_pct": nums.get("gap_pct") if money else None,
            "lever_count": len(levers.get(slug, [])),
            "listed": len(out_rows),
            "chosen": sum(1 for r in out_rows if r["chosen"]),
            "plotted": sum(1 for r in out_rows if r["plotted"]),
            "by_status": _status_counts(out_rows),
            "actions_open": cat_acts["open"],
            "actions_overdue": cat_acts["overdue"],
            "levers": out_rows,
        })

    # Largest savings potential first (the overview's ranking), else by name.
    categories.sort(key=lambda c: (-(c["above_per_year"] or 0), -(c["spend"] or 0), c["name"]))

    all_rows = [r for c in categories for r in c["levers"]]
    name_of = {c["slug"]: c["name"] for c in categories}
    chosen = [r for r in all_rows if r["chosen"]]
    chosen.sort(key=lambda r: (-(r["impact"] or 0), -(r["ease"] or 0),
                               name_of[r["category_slug"]], r["number"]))
    return {
        "team_id": team_id, "today": today, "money": money, "currency": currency,
        "can_edit": has_permission(db, user, team_id, "strategy.edit"),
        "categories": categories,
        "summary": {
            "categories": len(categories),
            "levers": len(all_rows),
            "chosen": len(chosen),
            "plotted": sum(1 for r in all_rows if r["plotted"]),
            "by_status": _status_counts(all_rows),
            "actions_open": sum(c["actions_open"] for c in categories),
            "actions_overdue": sum(c["actions_overdue"] for c in categories),
            "top_chosen": [{**r, "category_name": name_of[r["category_slug"]]}
                           for r in chosen[:TOP_CHOSEN]],
        },
    }
