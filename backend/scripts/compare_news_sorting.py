#!/usr/bin/env python
"""
Compare two models at sorting the same news items (SCRUM-215). Saves nothing.

The ticket: "Haiku is probably enough for sorting, Sonnet if the judgement
isn't good enough. Trying both on a month of fiberglass would settle it."
This sorts a family's recent items with both and prints them side by side:
relevance, event type and whether they agree on keep-or-hide, plus cost.

How to run (from backend/, with ANTHROPIC_API_KEY set)
------------------------------------------------------
    python scripts/compare_news_sorting.py --family FG
    python scripts/compare_news_sorting.py --family FG --limit 40
    python scripts/compare_news_sorting.py --family FG --models claude-haiku-5-5 claude-sonnet-5-5

Read the disagreements: where the models differ on keep-or-hide, which one
would the editor have agreed with? If Haiku is right most of the time, keep it
(ANTHROPIC_SORT_MODEL); if not, switch to Sonnet.
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.database import SessionLocal, bypass_rls_var  # noqa: E402
from app.models import ChemicalFamily  # noqa: E402,F401  (registers all models)
from app.models.news import NewsItem  # noqa: E402
from app.services import anthropic_client as claude  # noqa: E402
from app.services.news_sort import classify, decide_status, load_family_context  # noqa: E402
from app.services.search_profiles import get_effective_profile  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--family", required=True, help="family code, e.g. FG")
    ap.add_argument("--limit", type=int, default=25, help="how many recent items (default 25)")
    ap.add_argument("--models", nargs=2, default=["claude-haiku-5-5", "claude-sonnet-5-5"])
    args = ap.parse_args()
    if not claude.is_configured():
        print("ANTHROPIC_API_KEY is not set.", file=sys.stderr)
        return 2

    bypass_rls_var.set(True)
    db = SessionLocal()
    try:
        fam = db.query(ChemicalFamily).filter(ChemicalFamily.code == args.family).first()
        if fam is None:
            print(f"No family with code {args.family}.", file=sys.stderr)
            return 1
        items = (db.query(NewsItem).filter(NewsItem.family_id == fam.id)
                 .order_by(NewsItem.found_at.desc()).limit(args.limit).all())
        if not items:
            print("No news items for this family yet: run a sweep first.")
            return 1
        a, b = args.models
        cost = {a: 0.0, b: 0.0}
        agree = 0
        print(f"{'headline':52} | {a[-14:]:>18} | {b[-14:]:>18} | same?")
        for item in items:
            profile = get_effective_profile(db, item.family_id, item.product_line_id)
            ctx = load_family_context(db, item.family_id, profile)
            row = []
            for m in (a, b):
                try:
                    v = classify(db, item, profile, ctx, model=m)
                    cost[m] += v.usage.cost_usd
                    row.append((v.relevance, v.event_type, decide_status(v, profile)))
                except claude.AnthropicError as e:
                    row.append((None, f"error: {e}"[:20], None))
            same = row[0][2] is not None and row[0][2] == row[1][2]
            agree += same

            def cell(r):
                return "error" if r[0] is None else f"{r[0]:.2f} {r[1][:12]}"
            print(f"{item.headline[:52]:52} | {cell(row[0]):>18} | {cell(row[1]):>18} | {'yes' if same else 'NO'}")
        db.rollback()   # classify() writes nothing; this makes sure of it
        print(f"\nAgree on keep-or-hide: {agree}/{len(items)}")
        print(f"Cost: {a} ${cost[a]:.4f} · {b} ${cost[b]:.4f}")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
