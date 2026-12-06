"""Scrum 24 — Alerts API.

Subscriptions are per-user, team-scoped (any member may subscribe: costing.view).
Alert history is team-wide. The team Slack webhook and the on-demand evaluate
run are owner/admin only (they configure delivery / send notifications)."""
import uuid

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import get_db
from app.models.user import User
from app.models.team import Team
from app.models.cost_model import CostModel
from app.models.index_data import CommodityIndex
from app.models.alerts import AlertSubscription, AlertEvent
from app.routers.auth import get_current_user
from app.routers.teams import has_team_role, require_team_role
from app.models.contract import Contract
from app.models.supplier import Supplier
from app.schemas.alerts import (
    SubscriptionCreate, SubscriptionUpdate, SubscriptionOut, AlertEventOut,
    SlackWebhookUpdate, SlackWebhookOut, TeamThresholdOut, TeamThresholdUpdate,
    TRIGGER_TYPES, CHANNELS, THRESHOLD_UNITS,
)
from app.services.audit import log_event
from app.services.permissions import require_permission, has_permission
from app.services.thresholds import effective_threshold

router = APIRouter()


def _scope_label(db: Session, sub: AlertSubscription) -> str:
    if sub.contract_id:
        c = db.query(Contract).filter(Contract.id == sub.contract_id).first()
        return (c.reference or "contract") if c else "contract"
    if sub.supplier_id:
        sup = db.query(Supplier).filter(Supplier.id == sub.supplier_id).first()
        return sup.name if sup else "supplier"
    if sub.cost_model_id:
        cm = db.query(CostModel).filter(CostModel.id == sub.cost_model_id).first()
        return (cm.product.name if cm and cm.product else "product")
    if sub.commodity_id:
        ci = db.query(CommodityIndex).filter(CommodityIndex.id == sub.commodity_id).first()
        return ci.name if ci else "index"
    if sub.trigger_type == "negotiation_window":
        return "All negotiation windows"
    return "All products" if sub.trigger_type in ("gap", "buy_window") else "All indexes"


def _out(db, sub) -> SubscriptionOut:
    # Both the raw override and the effective value, from the one accessor — so
    # a UI can render "10% (team default)" without deciding the precedence a
    # second time.
    eff = effective_threshold(db, sub.team_id, sub)
    return SubscriptionOut(
        id=sub.id, trigger_type=sub.trigger_type, cost_model_id=sub.cost_model_id,
        commodity_id=sub.commodity_id, supplier_id=sub.supplier_id,
        contract_id=sub.contract_id,
        threshold_pct=float(sub.threshold_pct) if sub.threshold_pct is not None else None,
        threshold_unit=sub.threshold_unit,
        effective_threshold_pct=eff.value, effective_threshold_unit=eff.unit,
        threshold_source=eff.source,
        channel=sub.channel, active=sub.active, created_at=sub.created_at,
        scope_label=_scope_label(db, sub),
    )


@router.get("/subscriptions", response_model=list[SubscriptionOut])
def list_subscriptions(team_id: uuid.UUID, db: Session = Depends(get_db),
                       current_user: User = Depends(get_current_user)):
    require_permission(db, current_user, team_id, "costing.view")
    subs = (
        db.query(AlertSubscription)
        .filter(AlertSubscription.team_id == team_id, AlertSubscription.user_id == current_user.id)
        .order_by(AlertSubscription.created_at.desc())
        .all()
    )
    return [_out(db, s) for s in subs]


@router.post("/subscriptions", response_model=SubscriptionOut, status_code=201)
def create_subscription(team_id: uuid.UUID, data: SubscriptionCreate,
                        db: Session = Depends(get_db),
                        current_user: User = Depends(get_current_user)):
    require_permission(db, current_user, team_id, "costing.view")
    if data.trigger_type not in TRIGGER_TYPES:
        raise HTTPException(422, f"Invalid trigger_type. Allowed: {sorted(TRIGGER_TYPES)}")
    if data.channel not in CHANNELS:
        raise HTTPException(422, f"Invalid channel. Allowed: {sorted(CHANNELS)}")
    if data.threshold_unit is not None and data.threshold_unit not in THRESHOLD_UNITS:
        raise HTTPException(422, f"Invalid threshold_unit. Allowed: {sorted(THRESHOLD_UNITS)}")
    # index_move scopes an index; gap/buy_window scope a product. A negotiation
    # window may scope any of the four (or none) — which is why the supplier and
    # contract columns had to exist at all.
    if data.trigger_type == "index_move" and data.cost_model_id:
        raise HTTPException(422, "index_move alerts scope an index (commodity_id), not a product")
    if data.trigger_type in ("gap", "buy_window") and data.commodity_id:
        raise HTTPException(422, "gap / buy_window alerts scope a product (cost_model_id), not an index")
    if data.trigger_type != "negotiation_window" and (data.supplier_id or data.contract_id):
        raise HTTPException(422, "supplier / contract scope applies to negotiation_window alerts only")
    if data.supplier_id and not db.query(Supplier).filter(
            Supplier.id == data.supplier_id, Supplier.team_id == team_id).first():
        raise HTTPException(404, "Supplier not found in this team")
    if data.contract_id and not db.query(Contract).filter(
            Contract.id == data.contract_id, Contract.team_id == team_id).first():
        raise HTTPException(404, "Contract not found in this team")
    # Validate the scoped entity belongs to the team.
    if data.cost_model_id:
        cm = db.query(CostModel).filter(CostModel.id == data.cost_model_id,
                                        CostModel.team_id == team_id).first()
        if not cm:
            raise HTTPException(404, "Cost model not found in this team")
    if data.commodity_id and not db.query(CommodityIndex).filter(CommodityIndex.id == data.commodity_id).first():
        raise HTTPException(404, "Commodity index not found")

    sub = AlertSubscription(
        team_id=team_id, user_id=current_user.id, trigger_type=data.trigger_type,
        cost_model_id=data.cost_model_id, commodity_id=data.commodity_id,
        supplier_id=data.supplier_id, contract_id=data.contract_id,
        threshold_pct=data.threshold_pct, threshold_unit=data.threshold_unit,
        channel=data.channel, active=True,
    )
    db.add(sub)
    db.flush()
    out = _out(db, sub)
    log_event(db, team_id, current_user.id, "create", "alert_subscription", str(sub.id),
              new_value={"trigger": data.trigger_type, "channel": data.channel})
    db.commit()
    return out


@router.put("/subscriptions/{sub_id}", response_model=SubscriptionOut)
def update_subscription(sub_id: uuid.UUID, data: SubscriptionUpdate,
                        db: Session = Depends(get_db),
                        current_user: User = Depends(get_current_user)):
    sub = db.query(AlertSubscription).filter(AlertSubscription.id == sub_id).first()
    if not sub or sub.user_id != current_user.id:
        raise HTTPException(404, "Subscription not found")
    require_permission(db, current_user, sub.team_id, "costing.view")
    if data.channel is not None:
        if data.channel not in CHANNELS:
            raise HTTPException(422, f"Invalid channel. Allowed: {sorted(CHANNELS)}")
        sub.channel = data.channel
    if data.threshold_unit is not None:
        if data.threshold_unit not in THRESHOLD_UNITS:
            raise HTTPException(422, f"Invalid threshold_unit. Allowed: {sorted(THRESHOLD_UNITS)}")
        sub.threshold_unit = data.threshold_unit
    if data.inherit_threshold:
        # Explicit flag, because a null threshold_pct in the body is
        # indistinguishable from "field not supplied".
        sub.threshold_pct = None
        sub.threshold_unit = None
    elif data.threshold_pct is not None:
        sub.threshold_pct = data.threshold_pct
    if data.active is not None:
        sub.active = data.active
    out = _out(db, sub)
    db.commit()
    return out


@router.delete("/subscriptions/{sub_id}")
def delete_subscription(sub_id: uuid.UUID, db: Session = Depends(get_db),
                        current_user: User = Depends(get_current_user)):
    sub = db.query(AlertSubscription).filter(AlertSubscription.id == sub_id).first()
    if not sub or sub.user_id != current_user.id:
        raise HTTPException(404, "Subscription not found")
    require_permission(db, current_user, sub.team_id, "costing.view")
    log_event(db, sub.team_id, current_user.id, "delete", "alert_subscription", str(sub.id))
    db.delete(sub)
    db.commit()
    return {"status": "deleted"}


class AlertHistoryRow(AlertEventOut):
    """A history row with what to do about it (journeys build). Alerts are
    not delivered on every server (no mail locally), so the history is where
    a person reads them: each row says where it went and opens the product,
    index or radar it is about."""
    next_step: dict | None = None
    delivery: str = ""


def _delivery_words(ev: AlertEvent, mail_on: bool) -> str:
    if ev.delivered:
        return {"email": "Sent by e-mail", "slack": "Posted to Slack", "push": "Sent to your device"}.get(
            ev.channel, "Sent")
    if ev.channel == "email" and not mail_on:
        return "Here only: e-mail is off on this server"
    if ev.channel == "slack":
        return "Here only: Slack did not take it"
    return "Here only: not delivered"


@router.get("/history", response_model=list[AlertHistoryRow])
def alert_history(team_id: uuid.UUID, limit: int = 100, db: Session = Depends(get_db),
                  current_user: User = Depends(get_current_user)):
    require_permission(db, current_user, team_id, "costing.view")
    from app.services.alerts import next_step
    settings = get_settings()
    mail_on = bool(settings.smtp_host and settings.smtp_user)
    rows = (
        db.query(AlertEvent).filter(AlertEvent.team_id == team_id)
        .order_by(AlertEvent.triggered_at.desc()).limit(min(limit, 500)).all()
    )
    return [
        AlertHistoryRow(
            id=ev.id, trigger_type=ev.trigger_type, message=ev.message, detail=ev.detail,
            channel=ev.channel, delivered=ev.delivered, triggered_at=ev.triggered_at,
            next_step=next_step(ev.trigger_type, ev.detail),
            delivery=_delivery_words(ev, mail_on),
        )
        for ev in rows
    ]


@router.get("/now")
def alerts_now(team_id: uuid.UUID, db: Session = Depends(get_db),
               current_user: User = Depends(get_current_user)):
    """What the team's default line catches right now, portfolio-wide, without
    subscribing, writing or sending anything (journeys build). Read-only: safe
    on any team, and the useful half of alerts on a server with no mail."""
    require_permission(db, current_user, team_id, "costing.view")
    from app.services.alerts import preview_team_alerts
    from app.services.data_resolver import index_lookup_cache
    thr = effective_threshold(db, team_id)
    with index_lookup_cache():
        items = preview_team_alerts(db, team_id)
    return {
        "threshold": {"value": thr.value, "unit": thr.unit, "source": thr.source},
        "items": items,
    }


@router.get("/threshold", response_model=TeamThresholdOut)
def get_team_threshold(team_id: uuid.UUID, db: Session = Depends(get_db),
                       current_user: User = Depends(get_current_user)):
    require_permission(db, current_user, team_id, "costing.view")
    team = db.query(Team).filter(Team.id == team_id).first()
    if not team:
        raise HTTPException(404, "Team not found")
    return TeamThresholdOut(
        default_threshold_pct=float(team.default_threshold_pct),
        default_threshold_unit=team.default_threshold_unit,
    )


@router.put("/threshold", response_model=TeamThresholdOut)
def set_team_threshold(team_id: uuid.UUID, data: TeamThresholdUpdate,
                       db: Session = Depends(get_db),
                       current_user: User = Depends(get_current_user)):
    """The team default fire boundary.

    Changing it moves the boundary for every subscription that has not
    overridden it. That reconciliation only holds because the radar and the
    alert layer both read through `services.thresholds.effective_threshold`
    instead of the column.
    """
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    if data.default_threshold_unit not in THRESHOLD_UNITS:
        raise HTTPException(422, f"Invalid unit. Allowed: {sorted(THRESHOLD_UNITS)}")
    team = db.query(Team).filter(Team.id == team_id).first()
    if not team:
        raise HTTPException(404, "Team not found")
    team.default_threshold_pct = data.default_threshold_pct
    team.default_threshold_unit = data.default_threshold_unit
    log_event(db, team_id, current_user.id, "update", "team_alert_threshold", str(team_id),
              new_value={"pct": data.default_threshold_pct,
                         "unit": data.default_threshold_unit})
    db.commit()
    return TeamThresholdOut(
        default_threshold_pct=float(team.default_threshold_pct),
        default_threshold_unit=team.default_threshold_unit,
    )


@router.get("/mail-status")
def get_mail_status(team_id: uuid.UUID, db: Session = Depends(get_db),
                    current_user: User = Depends(get_current_user)):
    """Whether alert e-mail can be delivered at all: the same SMTP check the
    sender makes (services/email._send), so the page can warn before a
    subscriber picks Email and every alert fails silently."""
    require_permission(db, current_user, team_id, "costing.view")
    settings = get_settings()
    return {"configured": bool(settings.smtp_host and settings.smtp_user)}


@router.get("/slack-webhook", response_model=SlackWebhookOut)
def get_slack_webhook(team_id: uuid.UUID, db: Session = Depends(get_db),
                      current_user: User = Depends(get_current_user)):
    require_permission(db, current_user, team_id, "costing.view")
    team = db.query(Team).filter(Team.id == team_id).first()
    if not team:
        raise HTTPException(404, "Team not found")
    # Whoever can SET the webhook may see it — the same rule the PUT below
    # enforces. This used to ask for `costing.edit`, which is not a permission
    # that exists, so on any team with a plan (or for any member holding a
    # custom role) it silently answered False and hid the URL from the owner.
    is_admin = has_team_role(db, current_user, team_id, ["owner", "admin"])
    return SlackWebhookOut(
        configured=bool(team.slack_webhook_url),
        slack_webhook_url=team.slack_webhook_url if is_admin else None,
    )


@router.put("/slack-webhook", response_model=SlackWebhookOut)
def set_slack_webhook(team_id: uuid.UUID, data: SlackWebhookUpdate,
                      db: Session = Depends(get_db),
                      current_user: User = Depends(get_current_user)):
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    team = db.query(Team).filter(Team.id == team_id).first()
    if not team:
        raise HTTPException(404, "Team not found")
    url = (data.slack_webhook_url or "").strip() or None
    if url and not url.startswith("https://"):
        raise HTTPException(422, "Slack webhook must be an https URL")
    team.slack_webhook_url = url
    log_event(db, team_id, current_user.id, "update", "team_slack_webhook", str(team_id),
              new_value={"configured": bool(url)})
    db.commit()
    return SlackWebhookOut(configured=bool(url), slack_webhook_url=url)


@router.post("/evaluate")
def evaluate_now(team_id: uuid.UUID, db: Session = Depends(get_db),
                 current_user: User = Depends(get_current_user)):
    """Run alert evaluation for the team on demand (owner/admin). The nightly
    Celery task does the same; this is for immediate checks/demos."""
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    from app.services.alerts import evaluate_team_alerts
    created = evaluate_team_alerts(db, team_id)
    return {"alerts_created": len(created)}
