#!/usr/bin/env python
"""Record which catalogue producer each team supplier is (consolidation C2).

    python scripts/backfill_supplier_producers.py --team <team id>            # dry run: prints, writes nothing
    python scripts/backfill_supplier_producers.py --team <team id> --apply    # writes the links
    python scripts/backfill_supplier_producers.py --team A --team B --apply --actor someone@example.com

Run from backend/. The database is `DATABASE_URL`.

For every supplier of each team named (never all teams: a team must be named):

* already linked                      → kept as it is, whatever it points at;
* one producer at **high** confidence → linked (alias or exact name,
  services/supplier_match.py);
* anything else                       → left for a person, with the reason and
  the candidates, on the supplier page.

Medium and low matches are only printed: a person confirms them on the
supplier page. Re-running is safe: a linked supplier is never touched again.

Each link written is an audit entry ("link_producer", source "backfill") in
the team's log, under `--actor` (an email) or else the team's creator.

Exit 0 when the run finished, 2 on a bad argument or an unknown team.
"""
from __future__ import annotations

import argparse
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.database import SessionLocal, bypass_rls_var  # noqa: E402


def run(team_ids: list[uuid.UUID], *, apply: bool, actor_email: str | None = None, out=print) -> dict:
    """Match and (with `apply`) link every unlinked supplier of the teams.
    Returns counts per team: {team_id: {linked, would_link, kept, left}}."""
    from app.models.team import Team
    from app.models.user import User
    from app.services.supplier_match import link_team_suppliers

    # Suppliers sit behind row-level security; a script has no signed-in user.
    rls_token = bypass_rls_var.set(True)
    db = SessionLocal()
    summary: dict = {}
    try:
        actor = None
        if actor_email:
            actor = db.query(User).filter(User.email.ilike(actor_email)).first()
            if actor is None:
                raise SystemExit(f"error: no user with email {actor_email}")
        for team_id in team_ids:
            team = db.get(Team, team_id)
            if team is None:
                raise SystemExit(f"error: no team {team_id}")
            out(f"\n{team.name} ({team_id}){'' if apply else '  [dry run: nothing is written]'}")
            counts = link_team_suppliers(db, team_id, actor_id=actor.id if actor else team.created_by,
                                         apply=apply, out=out)
            out("  " + ", ".join(f"{k.replace('_', ' ')}: {v}" for k, v in counts.items()))
            summary[str(team_id)] = counts
        if apply:
            db.commit()
        else:
            db.rollback()
    finally:
        db.close()
        bypass_rls_var.reset(rls_token)
    return summary


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--team", action="append", required=True, help="team id (repeat for several)")
    ap.add_argument("--apply", action="store_true", help="write the links (default: dry run)")
    ap.add_argument("--actor", help="email the audit entries are written under (default: the team's creator)")
    args = ap.parse_args(argv)
    try:
        teams = [uuid.UUID(t) for t in args.team]
    except ValueError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    try:
        run(teams, apply=args.apply, actor_email=args.actor)
    except SystemExit as exc:
        print(exc, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
