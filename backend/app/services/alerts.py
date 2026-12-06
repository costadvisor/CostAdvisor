"""Scrum 24 — alert evaluation + delivery.

`evaluate_team_alerts` walks a team's active subscriptions, computes each
trigger against real data (index moves, should-cost-vs-actual gaps, buy-window
signals — the same engine outputs the dashboards use), dedups per target/quarter,
writes an `AlertEvent` (the in-app history), and delivers by email or Slack.
Deliberately reuses existing computation so alerts never diverge from the app.
"""
import uuid

import httpx
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models.alerts import AlertSubscription, AlertEvent
from app.models.cost_model import CostModel
from app.models.index_data import CommodityIndex
from app.models.price_data import ActualPrice
from app.models.team import Team
from app.models.user import User
from app.services.thresholds import effective_threshold

settings = get_settings()


def _index_move_trigger(db, commodity_id, threshold):
    # The one "index moved" rule (trigger_radar.index_move). It reads the
    # monthly store too, so an index kept monthly (every series from Laurent's
    # records) can now raise this alert; the quarterly store alone never could.
    from app.services.trigger_radar import index_move

    m = index_move(db, commodity_id)
    if m is None or not m.crosses(threshold):
        return None
    y, q, move = m.to_year, m.to_quarter, m.move_pct
    ci = db.query(CommodityIndex).filter(CommodityIndex.id == commodity_id).first()
    name = ci.name if ci else f"index {commodity_id}"
    direction = m.direction
    return {
        "dedup": f"index_move:{commodity_id}:{y}Q{q}:{direction}",
        "message": f"{name} moved {move:+.1f}% ({direction}) in Q{q} {y} — above the {float(threshold):g}% alert threshold.",
        "detail": {"commodity_id": commodity_id, "commodity": name, "move_pct": round(move, 2),
                   "year": y, "quarter": q},
    }


def _model_name(cm) -> str:
    """Product, supplier and destination: two cost models for one product (one
    per supplier, or per destination) otherwise read identically in alerts
    and radar headlines."""
    name = cm.product.name if cm.product else "product"
    route = " → ".join(x for x in (cm.supplier.name if cm.supplier else None, cm.destination_country) if x)
    return f"{name} ({route})" if route else name


def _gap_trigger(db, cm, threshold):
    from app.services.costing_engine import calculate_should_cost, latest_data_quarter
    if not cm.current_formula:
        return None
    # Should-cost now, at the latest quarter with data, as the Monitor list and
    # the brief price it. With no target quarter the engine evaluates at the
    # formula's base quarter, i.e. the base price.
    sc_y, sc_q = latest_data_quarter(db, cm)
    sc = calculate_should_cost(db, cm, target_year=sc_y, target_quarter=sc_q).should_cost
    latest = (
        db.query(ActualPrice).filter(ActualPrice.cost_model_id == cm.id)
        .order_by(ActualPrice.year.desc(), ActualPrice.quarter.desc()).first()
    )
    if not latest or not sc:
        return None
    gap_pct = (float(latest.price) - sc) / sc * 100
    if abs(gap_pct) < float(threshold):     # any gap beyond the threshold, either direction
        return None
    name = cm.product.name if cm.product else "product"
    direction = "above" if gap_pct > 0 else "below"
    return {
        "dedup": f"gap:{cm.id}:{latest.year}Q{latest.quarter}:{'up' if gap_pct > 0 else 'down'}",
        # The quarter named is the should-cost's; the dedup key stays on the
        # invoice's quarter, so a new invoice is a new alert.
        "message": f"{_model_name(cm)} is {abs(gap_pct):.1f}% {direction} should-cost as of Q{sc_q} {sc_y} "
                   f"— beyond the {float(threshold):g}% alert threshold.",
        "detail": {"cost_model_id": str(cm.id), "product": name, "gap_pct": round(gap_pct, 2),
                   "should_cost": round(sc, 2), "actual": float(latest.price),
                   "year": latest.year, "quarter": latest.quarter},
    }


def _buy_window_trigger(db, cm):
    from app.routers.portfolio import _buy_signal
    sig = _buy_signal(db, cm)
    if sig is None or sig.signal in ("neutral", "insufficient"):
        return None
    name = cm.product.name if cm.product else "product"
    verb = "cheap" if sig.signal == "cheap" else "expensive"
    return {
        "dedup": f"buy_window:{cm.id}:{sig.signal}:{sig.deviation_pct}",
        "message": f"{_model_name(cm)} looks {verb} now ({sig.deviation_pct:+.1f}% vs its 4-quarter average).",
        "detail": {"cost_model_id": str(cm.id), "product": name, "signal": sig.signal,
                   "deviation_pct": sig.deviation_pct},
    }


def _negotiation_window_trigger(db, sub: AlertSubscription):
    """Yield one trigger per OPEN negotiation window in scope (SCRUM-79).

    Delivery still lands in `alert_events` — windows have their own store and
    lifecycle, but this is the existing fired/delivered ledger and a second one
    alongside it would be two histories of the same notification. A closed or
    dismissed window is not returned, which is what makes "a window that has
    already closed does not deliver" true.
    """
    from app.services.trigger_radar import open_windows_for_subscription

    for win in open_windows_for_subscription(db, sub):
        yield {
            "dedup": f"negotiation_window:{win.id}:{win.opens_on.isoformat()}",
            "message": win.headline,
            "detail": {
                "window_id": str(win.id),
                "driver": win.driver,
                "scope_type": win.scope_type,
                "coverage": win.coverage,
                "opens_on": win.opens_on.isoformat(),
                "closes_on": win.closes_on.isoformat() if win.closes_on else None,
                "close_basis": win.close_basis,
            },
        }


def _triggers_for_subscription(db: Session, sub: AlertSubscription):
    """Yield trigger dicts for one subscription, expanding portfolio-wide scope."""
    # SCRUM-79: read through the single accessor, never off the column. This is
    # what makes changing the team default move the fire boundary for every
    # subscription that has not overridden it.
    thr = effective_threshold(db, sub.team_id, sub).value
    if sub.trigger_type == "negotiation_window":
        yield from _negotiation_window_trigger(db, sub)
    elif sub.trigger_type == "index_move":
        if sub.commodity_id:
            t = _index_move_trigger(db, sub.commodity_id, thr)
            if t:
                yield t
        else:  # portfolio-wide: every commodity referenced by the team's formulas
            cids = set()
            for cm in db.query(CostModel).filter(CostModel.team_id == sub.team_id).all():
                fv = cm.current_formula
                if fv:
                    for c in fv.components:
                        if c.commodity_id:
                            cids.add(c.commodity_id)
            for cid in cids:
                t = _index_move_trigger(db, cid, thr)
                if t:
                    yield t
    elif sub.trigger_type in ("gap", "buy_window"):
        models = ([db.query(CostModel).filter(CostModel.id == sub.cost_model_id).first()]
                  if sub.cost_model_id
                  else db.query(CostModel).filter(CostModel.team_id == sub.team_id).all())
        for cm in models:
            if not cm:
                continue
            t = _gap_trigger(db, cm, thr) if sub.trigger_type == "gap" else _buy_window_trigger(db, cm)
            if t:
                yield t


def _deliver(db: Session, sub: AlertSubscription, team: Team, message: str) -> bool:
    """Send one alert over its channel. Returns True if delivered."""
    try:
        if sub.channel == "push":
            # Best-effort like the other two: a device that cannot be reached
            # must not stop the alert being recorded.
            from app.services.push import send_to_user
            url = f"/portfolio/{sub.cost_model_id}" if sub.cost_model_id else "/monitor"
            return send_to_user(db, sub.user_id, "CostAdvisor alert", message, url) > 0
        if sub.channel == "slack":
            if not team.slack_webhook_url:
                return False
            httpx.post(team.slack_webhook_url, json={"text": f":rotating_light: {message}"}, timeout=10)
            return True
        # default: email the subscribing user
        from app.services.email import send_alert_email
        user = db.query(User).filter(User.id == sub.user_id).first()
        if not user:
            return False
        return send_alert_email(user.email, message, f"{settings.app_url}")
    except Exception:
        return False


def next_step(trigger_type: str, detail: dict | None) -> dict | None:
    """The one next step for an alert, from what its detail names (journeys
    build): a gap opens the product home, an index move opens the index page,
    a radar window opens the radar. `also` is a second, optional step."""
    d = detail or {}
    cm = d.get("cost_model_id")
    if trigger_type == "gap" and cm:
        above = (d.get("gap_pct") or 0) > 0
        # "Check this rise" lands on the product home's price check (the
        # FairCheck panel, id="price-check"), not on the top of the page.
        return {
            "label": "Analyse price change" if above else "Product page",
            "to": f"/portfolio/{cm}#price-check" if above else f"/portfolio/{cm}",
            "also": {"label": "Negotiation brief", "to": f"/negotiate/{cm}"} if above else None,
        }
    if trigger_type == "buy_window" and cm:
        return {"label": "Product page", "to": f"/portfolio/{cm}", "also": None}
    if trigger_type == "index_move" and d.get("commodity_id"):
        region = f"?region={d['region']}" if d.get("region") else ""
        return {"label": "Index page", "to": f"/indexes/{d['commodity_id']}{region}",
                "also": None}
    if trigger_type == "negotiation_window":
        return {"label": "Radar", "to": "/monitor#radar", "also": None}
    return None


def preview_team_alerts(db: Session, team_id: uuid.UUID) -> list[dict]:
    """What the team's default line catches right now, without writing or
    sending anything (journeys build). Uses the same trigger functions the
    nightly run uses, at the team threshold, portfolio-wide: gaps on every
    cost model, moves on every index in the team's formulas, and open radar
    windows. So the Alerts page is useful before anyone subscribes, and on a
    server where alerts are not delivered at all."""
    from app.models.radar import NegotiationWindow

    thr = effective_threshold(db, team_id).value
    out: list[dict] = []
    models = db.query(CostModel).filter(CostModel.team_id == team_id).all()
    if not models:
        return out
    for cm in models:
        # One "needs an answer" rule (routers.portfolio.needs_answer): a line
        # whose negotiation is Agreed has its answer, so it is not a price gap
        # to act on today. The nightly run (_triggers_for_subscription) is
        # left as it is: a subscription is the person's own choice.
        if (cm.negotiation_state or "none") == "agreed":
            continue
        t = _gap_trigger(db, cm, thr)
        if t:
            out.append({"trigger_type": "gap", **t})
    # Index moves as the J1 home lists them: the one "index moved" rule
    # (trigger_radar.index_move) for each index in the region our lines buy
    # in, with the money effect on our lines. The threshold test is the rule's
    # own (IndexMove.crosses), on the unrounded move.
    from app.services.journey_home_price import index_moves_now
    from app.services.trigger_radar import move_crosses
    for m in index_moves_now(db, team_id):
        move = m.get("move_pct")
        if not move_crosses(m.get("move_pct_exact", move), thr):
            continue
        eff = m.get("effect_per_year") or 0
        sign = "+" if eff > 0 else "−"
        out.append({
            "trigger_type": "index_move",
            "message": (f"{m['name']} moved {move:+.1f}% from {m['from_quarter']} to {m['to_quarter']} "
                        f"— beyond the {thr:g}% threshold. Effect on should-cost: about "
                        f"{sign}€{abs(eff):,.0f} a year across {m['line_count']} supply lines."),
            "detail": {"commodity_id": m["commodity_id"], "commodity": m["name"], "move_pct": move,
                       "region": m["region"], "effect_per_year": eff, "line_count": m["line_count"]},
        })
    for win in (
        db.query(NegotiationWindow)
        .filter(NegotiationWindow.team_id == team_id, NegotiationWindow.state == "open")
        .all()
    ):
        out.append({"trigger_type": "negotiation_window", "dedup": f"negotiation_window:{win.id}",
                    "message": win.headline,
                    "detail": {"window_id": str(win.id), "driver": win.driver,
                               "closes_on": win.closes_on.isoformat() if win.closes_on else None}})
    # Biggest first: gaps by size, then index moves by size.
    def _size(t):
        d = t.get("detail") or {}
        return abs(d.get("gap_pct") or d.get("move_pct") or 0)
    order = {"gap": 0, "negotiation_window": 1, "index_move": 2}
    out.sort(key=lambda t: (order.get(t["trigger_type"], 9), -_size(t)))
    for t in out:
        t["next_step"] = next_step(t["trigger_type"], t.get("detail"))
        t.pop("dedup", None)
    return out


def evaluate_team_alerts(db: Session, team_id: uuid.UUID) -> list[AlertEvent]:
    """Evaluate all active subscriptions for a team; create + deliver new alerts.
    Deduped against existing AlertEvents by dedup_key. Returns created events."""
    subs = (
        db.query(AlertSubscription)
        .filter(AlertSubscription.team_id == team_id, AlertSubscription.active == True)  # noqa: E712
        .all()
    )
    team = db.query(Team).filter(Team.id == team_id).first()
    created: list[AlertEvent] = []
    for sub in subs:
        for trig in _triggers_for_subscription(db, sub):
            exists = (
                db.query(AlertEvent)
                .filter(AlertEvent.team_id == team_id, AlertEvent.dedup_key == trig["dedup"])
                .first()
            )
            if exists:
                continue
            delivered = _deliver(db, sub, team, trig["message"])
            ev = AlertEvent(
                team_id=team_id, subscription_id=sub.id, trigger_type=sub.trigger_type,
                message=trig["message"], detail=trig["detail"], dedup_key=trig["dedup"],
                channel=sub.channel, delivered=delivered,
            )
            db.add(ev)
            db.flush()
            created.append(ev)
    db.commit()
    return created
