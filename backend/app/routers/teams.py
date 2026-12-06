import uuid
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User
from app.models.team import Team, TeamMembership
from app.models.invite import TeamInvite
from app.models.rbac import Role, RolePermission, Permission, TeamMemberRole, Plan, PlanPermission, UserPlatformRole
from app.routers.auth import get_current_user
from app.schemas.team import TeamCreate, TeamOut, TeamMemberOut, InviteRequest, RoleUpdate
from app.schemas.invite import TeamInviteOut
from app.schemas.rbac import (
    RoleOut, RoleDetailOut, RoleCreate, RoleUpdate as RbacRoleUpdate,
    MemberRoleAssign, MemberRoleOut, PermissionOut,
)
from app.services.audit import log_event
from app.services.email import send_invite_email
from app.services.permissions import require_permission

router = APIRouter()


def require_team_role(db: Session, user: User, team_id: uuid.UUID, roles: list[str]) -> TeamMembership | None:
    """Check that user has one of the required roles on the team. Super admins bypass the check."""
    membership = db.query(TeamMembership).filter(
        TeamMembership.user_id == user.id,
        TeamMembership.team_id == team_id,
    ).first()
    if user.is_super_admin:
        return membership
    if not membership or membership.role not in roles:
        raise HTTPException(status_code=403, detail="Insufficient permissions")
    return membership


def has_team_role(db: Session, user: User, team_id: uuid.UUID, roles: list[str]) -> bool:
    """`require_team_role` as a question rather than a demand.

    A read that reveals more to an admin than to a member needs to ASK, not to
    raise and be caught. Added because `alerts.get_slack_webhook` was using a
    permission key that does not exist as an is-admin proxy.
    """
    if user.is_super_admin:
        return True
    membership = db.query(TeamMembership).filter(
        TeamMembership.user_id == user.id,
        TeamMembership.team_id == team_id,
    ).first()
    return bool(membership and membership.role in roles)


@router.post("/", response_model=TeamOut)
def create_team(
    data: TeamCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    team = Team(name=data.name, created_by=current_user.id)
    db.add(team)
    db.flush()
    membership = TeamMembership(user_id=current_user.id, team_id=team.id, role="owner")
    db.add(membership)
    db.commit()
    db.refresh(team)
    return team


# ── Scrum 16: self-serve onboarding ────────────────────────────────────────────

@router.post("/{team_id}/load-example-data")
def load_example_data(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Seed a runnable demo (products, suppliers, cost models, actuals) into ANY
    team, not just the hardcoded staminachem team seed_all.py provisions. Idempotent —
    seed_staminachem.run()'s existing name-based lookups skip rows that already exist
    for this team_id, so re-clicking the button is safe.

    The demo resolves its commodity indexes by name; a database without the
    reference indexes answers 409 and writes nothing."""
    require_permission(db, current_user, team_id, "products.edit")

    import seed_staminachem
    try:
        seed_staminachem.run(team_id=str(team_id), created_by=str(current_user.id))
    except seed_staminachem.MissingReferenceData as exc:
        raise HTTPException(status_code=409, detail=str(exc))

    log_event(db, team_id, current_user.id, "load_example_data", "team", str(team_id))
    db.commit()
    return {"status": "ok"}


@router.post("/sample-company")
def create_sample_company(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Journeys build: "explore with a sample company". Creates a team owned by
    the caller and fills it with the catalogue-linked demo buyer (Aquaverde: 10
    catalogue products, 21 supplier lines, 12 quarters of prices and volumes,
    strategy categories, levers and actions), so every journey opens on real
    screens instead of a blank page. The self-serve "Load example data" seed is
    not catalogue-linked, so Strategy stays empty on it.

    One sample team per person (a second call returns the first). The seed's
    fictional colleagues get per-person addresses on the reserved .example
    domain, so they can never sign in. Writes run with row security bypassed for
    the seed only: every row it writes belongs to the new team the caller owns.
    SECURITY REVIEW before production."""
    from dataclasses import replace
    from app.database import bypass_rls_var
    from app.services import demo_buyer

    tag = current_user.id.hex[:8]
    name = f"Sample: Aquaverde ({(current_user.display_name or current_user.email).split('@')[0]})"
    config = replace(
        demo_buyer.DEFAULT_CONFIG,
        team_name=name,
        owner_email=current_user.email,
        colleagues=tuple(
            replace(c, email=f"{c.key}.{tag}@aquaverde.example") for c in demo_buyer.COLLEAGUES
        ),
        google_id_prefix=f"demo-aquaverde-{tag}-",
    )
    token = bypass_rls_var.set(True)
    try:
        result = demo_buyer.seed(db, config=config)
        # Link the sample's suppliers to their Library producers (high-confidence
        # name matches only), so the sample opens with its supplier pages whole.
        from app.services.supplier_match import link_team_suppliers
        link_team_suppliers(db, result.team_id, actor_id=current_user.id, source="sample_company")
        log_event(db, result.team_id, current_user.id, "create_sample_company", "team", str(result.team_id))
        db.commit()
    except demo_buyer.DemoSeedError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail=str(exc))
    finally:
        bypass_rls_var.reset(token)
    return {"team_id": str(result.team_id), "team_name": name}


@router.get("/{team_id}/onboarding-status")
def onboarding_status(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Four real-progress signals for the onboarding checklist, computed live from
    existing data — no new persisted state. `has_brief` reads the existing
    "brief_generated" AuditLog event (routers/costing.py) as an aggregate boolean,
    not raw audit rows, so it doesn't need the admin-only audit endpoint."""
    require_permission(db, current_user, team_id, "products.view")

    from app.models.product import Product
    from app.models.cost_model import CostModel, FormulaVersion
    from app.models.price_data import ActualPrice
    from app.models.audit_log import AuditLog

    has_product = db.query(Product.id).filter(Product.team_id == team_id).first() is not None
    has_priced_model = (
        db.query(CostModel.id)
        .join(FormulaVersion, FormulaVersion.cost_model_id == CostModel.id)
        .filter(CostModel.team_id == team_id)
        .first() is not None
    )
    has_actual_price = (
        db.query(ActualPrice.id)
        .join(CostModel, CostModel.id == ActualPrice.cost_model_id)
        .filter(CostModel.team_id == team_id)
        .first() is not None
    )
    has_brief = (
        db.query(AuditLog.id)
        .filter(AuditLog.team_id == team_id, AuditLog.event_type == "brief_generated")
        .first() is not None
    )
    return {
        "has_product": has_product,
        "has_priced_model": has_priced_model,
        "has_actual_price": has_actual_price,
        "has_brief": has_brief,
        **_journey_progress(db, current_user, team_id, has_brief=has_brief),
    }


def _journey_progress(db: Session, user: User, team_id: uuid.UUID, *, has_brief: bool) -> dict:
    """Journeys build: the first-week checklist of each journey, read from the
    team's own data (no stored ticks). `journeys` answers "is this step done?",
    `targets` names the exact record each step's button opens, so the
    checklist never sends someone to a list when one row is the answer.
    Steps with no server trace (opening a page) are ticked in the person's
    prefs by the checklist itself."""
    from sqlalchemy import func
    from app.models.alerts import AlertSubscription
    from app.models.cost_model import CostModel
    from app.models.negotiation_prep import SupplierClaim
    from app.models.price_data import ActualPrice
    from app.models.product import Product
    from app.models.strategy import LeverScore, Playbook, PlaybookLever, StrategyAction, StrategyRecord

    # J1 — a supply line (product + supplier) with at least two prices is
    # what "is this rise fair?" needs; the line to open is the one already
    # in negotiation, else the one priced most recently.
    price_counts = dict(
        db.query(ActualPrice.cost_model_id, func.count(ActualPrice.id))
        .join(CostModel, CostModel.id == ActualPrice.cost_model_id)
        .filter(CostModel.team_id == team_id)
        .group_by(ActualPrice.cost_model_id)
        .all()
    )
    lines = (
        db.query(CostModel)
        .filter(CostModel.team_id == team_id, CostModel.supplier_id.isnot(None))
        .all()
    )
    priced = [cm for cm in lines if price_counts.get(cm.id, 0) >= 2]
    last_price = dict(
        db.query(ActualPrice.cost_model_id, func.max(ActualPrice.year * 10 + ActualPrice.quarter))
        .join(CostModel, CostModel.id == ActualPrice.cost_model_id)
        .filter(CostModel.team_id == team_id)
        .group_by(ActualPrice.cost_model_id)
        .all()
    )
    pool = priced or lines
    line = None
    if pool:
        line = sorted(pool, key=lambda cm: (
            cm.negotiation_state != "in_negotiation",
            -(last_price.get(cm.id) or 0),
            cm.created_at,
        ))[0]
    has_claims = db.query(SupplierClaim.id).filter(SupplierClaim.team_id == team_id).first() is not None
    has_outcome = any(cm.negotiation_state == "agreed" for cm in lines)
    has_alert = (
        db.query(AlertSubscription.id)
        .filter(AlertSubscription.team_id == team_id, AlertSubscription.user_id == user.id,
                AlertSubscription.active.is_(True))
        .first() is not None
    )

    # J2 — "mine" is the existing category owner field.
    mine = (
        db.query(StrategyRecord.playbook_slug, Playbook.name)
        .join(Playbook, Playbook.slug == StrategyRecord.playbook_slug)
        .filter(StrategyRecord.team_id == team_id, StrategyRecord.owner_user_id == user.id)
        .order_by(StrategyRecord.created_at)
        .all()
    )
    adopted = (
        db.query(StrategyRecord.playbook_slug, Playbook.name)
        .join(Playbook, Playbook.slug == StrategyRecord.playbook_slug)
        .filter(StrategyRecord.team_id == team_id)
        .order_by(StrategyRecord.created_at)
        .all()
    )
    my_slugs = [s for s, _ in mine]
    scope = my_slugs or [s for s, _ in adopted]
    has_lever_choice = bool(scope) and (
        db.query(LeverScore.id)
        .join(PlaybookLever, PlaybookLever.id == LeverScore.lever_id)
        .filter(LeverScore.team_id == team_id,
                PlaybookLever.playbook_slug.in_(scope),
                (LeverScore.applies.isnot(None)) | (LeverScore.status.isnot(None)))
        .first() is not None
    )
    has_action = bool(scope) and (
        db.query(StrategyAction.id)
        .filter(StrategyAction.team_id == team_id, StrategyAction.playbook_slug.in_(scope))
        .first() is not None
    )
    category = (mine or adopted or [None])[0]

    # J3 — a chemical becomes the team's when a product linked to its
    # catalogue recipe has a working cost model (a formula version): a
    # product left behind by a failed "Track it" is not tracked yet.
    from app.models.cost_model import FormulaVersion
    from app.models.formula_template import FormulaTemplate
    linked = (
        db.query(Product.id, FormulaTemplate.code, FormulaTemplate.name)
        .join(FormulaTemplate, FormulaTemplate.id == Product.formula_template_id)
        .filter(Product.team_id == team_id, FormulaTemplate.code.isnot(None))
        .order_by(Product.created_at)
        .all()
    )
    has_catalogue_product = bool(linked) and (
        db.query(CostModel.id)
        .join(FormulaVersion, FormulaVersion.cost_model_id == CostModel.id)
        .filter(CostModel.team_id == team_id,
                CostModel.product_id.in_([row[0] for row in linked]))
        .first() is not None
    )
    # The chemical to open: the J1 line's product when it is catalogue-linked
    # (a platform template's code is its catalogue id), else the first one.
    chem = next((row for row in linked if line is not None and row[0] == line.product_id), None) \
        or (linked[0] if linked else None)

    # What this person may do, asked up front so a guided start never lets
    # someone type a price their role cannot save.
    from app.services.permissions import has_permission

    def can(*keys: str) -> bool:
        return all(has_permission(db, user, team_id, k) for k in keys)

    # Buy something new — a supplier added from the Library's producers, and
    # a quote recorded (Quotes & price lists).
    from app.models.quote import QuoteRecord
    from app.models.supplier import Supplier
    has_library_supplier = (
        db.query(Supplier.id)
        .filter(Supplier.team_id == team_id, Supplier.producer_id.isnot(None))
        .first() is not None
    )
    has_quote = db.query(QuoteRecord.id).filter(QuoteRecord.team_id == team_id).first() is not None

    return {
        "rights": {
            "add_lines": can("products.edit", "suppliers.edit", "cost_models.edit", "prices.edit"),
            "add_suppliers": can("suppliers.edit"),
            "own_categories": can("strategy.edit"),
        },
        # One entry per starting profile (constants/journeys.py).
        "journeys": {
            "manage_products": {
                "has_line": bool(lines),
                "has_two_prices": bool(priced),
                "has_brief": has_brief,
                "has_claims": has_claims,
                "has_outcome": has_outcome,
                "has_alert": has_alert,
                "has_catalogue_product": has_catalogue_product,
            },
            "buy_new": {
                "has_catalogue_product": has_catalogue_product,
                "has_library_supplier": has_library_supplier,
                "has_quote": has_quote,
            },
            "strategic_view": {
                "owns_category": bool(my_slugs),
                "has_category": bool(adopted),
                "has_lever_choice": has_lever_choice,
                "has_action": has_action,
            },
        },
        "targets": {
            "line": ({
                "id": str(line.id),
                "product": line.product.name if line.product else None,
                "supplier": line.supplier.name if line.supplier else None,
            } if line else None),
            "category": ({"slug": category[0], "name": category[1]} if category else None),
            "chemical": ({"pid": chem[1], "name": chem[2]} if chem else None),
        },
    }


@router.get("/", response_model=list[TeamOut])
def list_teams(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    team_ids = [m.team_id for m in current_user.memberships]
    return db.query(Team).filter(Team.id.in_(team_ids)).all()


@router.get("/{team_id}", response_model=TeamOut)
def get_team(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin", "member"])
    team = db.query(Team).filter(Team.id == team_id).first()
    if not team:
        raise HTTPException(status_code=404, detail="Team not found")
    return team


@router.get("/{team_id}/members", response_model=list[TeamMemberOut])
def list_members(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin", "member"])
    memberships = db.query(TeamMembership).filter(TeamMembership.team_id == team_id).all()
    # Batch-load custom role assignments to avoid N+1
    member_ids = [m.user_id for m in memberships]
    role_rows = db.query(TeamMemberRole).filter(
        TeamMemberRole.team_id == team_id,
        TeamMemberRole.user_id.in_(member_ids),
    ).all()
    role_ids = {r.role_id for r in role_rows}
    roles_by_id = {r.id: r.name for r in db.query(Role).filter(Role.id.in_(role_ids)).all()} if role_ids else {}
    roles_by_user: dict = {}
    for row in role_rows:
        roles_by_user.setdefault(row.user_id, []).append({"id": row.role_id, "name": roles_by_id.get(row.role_id, "?")})
    # Batch-load platform roles for these members
    platform_role_rows = db.query(UserPlatformRole).filter(
        UserPlatformRole.user_id.in_(member_ids)
    ).all()
    plat_role_ids = {r.role_id for r in platform_role_rows}
    plat_roles_by_id = {r.id: r.name for r in db.query(Role).filter(
        Role.id.in_(plat_role_ids), Role.team_id == None  # noqa: E711
    ).all()} if plat_role_ids else {}
    plat_roles_by_user: dict = {}
    for row in platform_role_rows:
        plat_roles_by_user.setdefault(row.user_id, []).append(
            plat_roles_by_id.get(row.role_id, "?")
        )

    result = []
    for m in memberships:
        u = db.query(User).filter(User.id == m.user_id).first()
        result.append(TeamMemberOut(
            user_id=m.user_id,
            role=m.role,
            joined_at=m.joined_at,
            email=u.email if u else None,
            display_name=u.display_name if u else None,
            custom_roles=[{"id": r["id"], "name": r["name"]} for r in roles_by_user.get(m.user_id, [])],
            platform_role_names=plat_roles_by_user.get(m.user_id, []),
        ))
    return result


@router.post("/{team_id}/invite")
def invite_member(
    team_id: uuid.UUID,
    data: InviteRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin"])

    team = db.query(Team).filter(Team.id == team_id).first()
    if not team:
        raise HTTPException(status_code=404, detail="Team not found")

    role = data.role if data.role in ("admin", "member") else "member"
    email = data.email.strip().lower()

    # Block inviting someone already on the team
    existing_user = db.query(User).filter(User.email == email).first()
    if existing_user:
        existing_membership = db.query(TeamMembership).filter(
            TeamMembership.user_id == existing_user.id,
            TeamMembership.team_id == team_id,
        ).first()
        if existing_membership:
            raise HTTPException(status_code=400, detail="User is already a member of this team")

    # Block duplicate pending invite
    existing_invite = db.query(TeamInvite).filter(
        TeamInvite.team_id == team_id,
        TeamInvite.invited_email == email,
        TeamInvite.status == "pending",
        TeamInvite.expires_at > datetime.now(timezone.utc),
    ).first()
    if existing_invite:
        raise HTTPException(status_code=400, detail="A pending invite has already been sent to this email")

    invite = TeamInvite(
        team_id=team_id,
        invited_email=email,
        invited_by_id=current_user.id,
        role=role,
    )
    db.add(invite)
    db.flush()  # populate invite.id before sending email

    email_sent = send_invite_email(
        to_email=email,
        team_name=team.name,
        role=role,
        invited_by_name=current_user.display_name or "",
        invited_by_email=current_user.email,
    )

    log_event(db, team_id, current_user.id, "invite", "team_member", str(invite.id),
              new_value={"email": email, "role": role, "email_sent": email_sent})
    db.commit()
    return {"status": "invited", "email": email, "email_sent": email_sent}


@router.get("/{team_id}/invites", response_model=list[TeamInviteOut])
def list_team_invites(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    invites = db.query(TeamInvite).filter(
        TeamInvite.team_id == team_id,
        TeamInvite.status == "pending",
    ).order_by(TeamInvite.created_at.desc()).all()
    result = []
    for inv in invites:
        inviter = inv.invited_by
        result.append(TeamInviteOut(
            id=inv.id,
            invited_email=inv.invited_email,
            role=inv.role,
            invited_by_name=inviter.display_name if inviter else None,
            invited_by_email=inviter.email if inviter else "",
            created_at=inv.created_at,
            expires_at=inv.expires_at,
            status=inv.status,
        ))
    return result


@router.delete("/{team_id}/invites/{invite_id}")
def revoke_invite(
    team_id: uuid.UUID,
    invite_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    invite = db.query(TeamInvite).filter(
        TeamInvite.id == invite_id,
        TeamInvite.team_id == team_id,
    ).first()
    if not invite:
        raise HTTPException(status_code=404, detail="Invite not found")
    if invite.status != "pending":
        raise HTTPException(status_code=400, detail="Invite is not pending")

    invite.status = "revoked"
    log_event(db, team_id, current_user.id, "invite_revoked", "team_member", str(invite_id),
              new_value={"email": invite.invited_email, "role": invite.role})
    db.commit()
    return {"status": "revoked"}


@router.patch("/{team_id}/members/{user_id}")
def update_member_role(
    team_id: uuid.UUID,
    user_id: uuid.UUID,
    data: RoleUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    caller = require_team_role(db, current_user, team_id, ["owner", "admin"])
    if data.role not in ("owner", "admin", "member"):
        raise HTTPException(status_code=400, detail="Role must be owner, admin, or member")

    membership = db.query(TeamMembership).filter(
        TeamMembership.user_id == user_id,
        TeamMembership.team_id == team_id,
    ).first()
    if not membership:
        raise HTTPException(status_code=404, detail="Membership not found")
    if membership.role == data.role:
        return {"status": "no change"}

    # Admins may only toggle between admin and member — never touch owner
    if caller and caller.role == "admin":
        if data.role == "owner" or membership.role == "owner":
            raise HTTPException(status_code=403, detail="Only the owner can transfer ownership or change the owner's role")

    if data.role == "owner":
        # Transfer: demote current owner to admin first
        current_owner = db.query(TeamMembership).filter(
            TeamMembership.team_id == team_id,
            TeamMembership.role == "owner",
        ).first()
        if current_owner and current_owner.user_id != user_id:
            current_owner.role = "admin"
            log_event(db, team_id, current_user.id, "update_role", "team_member",
                      str(current_owner.user_id),
                      previous_value={"role": "owner"}, new_value={"role": "admin"})
    elif membership.role == "owner":
        raise HTTPException(status_code=400, detail="Transfer ownership to another member before changing the owner's role")

    previous_role = membership.role
    membership.role = data.role
    log_event(db, team_id, current_user.id, "update_role", "team_member", str(user_id),
              previous_value={"role": previous_role}, new_value={"role": data.role})
    db.commit()
    return {"status": "updated"}


@router.delete("/{team_id}/members/{user_id}")
def remove_member(
    team_id: uuid.UUID,
    user_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    membership = db.query(TeamMembership).filter(
        TeamMembership.user_id == user_id,
        TeamMembership.team_id == team_id,
    ).first()
    if not membership:
        raise HTTPException(status_code=404, detail="Membership not found")
    if membership.role == "owner":
        raise HTTPException(status_code=400, detail="Transfer ownership before removing the owner")
    log_event(db, team_id, current_user.id, "remove", "team_member", str(user_id),
              previous_value={"role": membership.role})
    db.delete(membership)
    db.commit()
    return {"status": "removed"}


# ── Team-scoped roles ─────────────────────────────────────────────────────────

@router.get("/{team_id}/available-permissions", response_model=list[PermissionOut])
def get_available_permissions(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Return permissions available to this team based on their plan.
    If team has no plan, return all permissions."""
    require_team_role(db, current_user, team_id, ["owner", "admin", "member"])
    team = db.query(Team).filter(Team.id == team_id).first()
    if not team or not team.plan_id:
        return db.query(Permission).order_by(Permission.category, Permission.action).all()
    # Return only plan-allowed permissions
    return (
        db.query(Permission)
        .join(PlanPermission, PlanPermission.permission_id == Permission.id)
        .filter(PlanPermission.plan_id == team.plan_id)
        .order_by(Permission.category, Permission.action)
        .all()
    )


def _get_plan_permission_ids(db: Session, team_id: uuid.UUID) -> set | None:
    """Returns set of allowed permission IDs for the team's plan, or None if no plan."""
    team = db.query(Team).filter(Team.id == team_id).first()
    if not team or not team.plan_id:
        return None
    rows = db.query(PlanPermission).filter(PlanPermission.plan_id == team.plan_id).all()
    return {r.permission_id for r in rows}


@router.get("/{team_id}/roles", response_model=list[RoleOut])
def list_team_roles(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin", "member"])
    roles = db.query(Role).filter(Role.team_id == team_id).order_by(Role.name).all()
    return [
        RoleOut(id=r.id, team_id=r.team_id, name=r.name, description=r.description,
                permission_count=len(r.permissions))
        for r in roles
    ]


@router.post("/{team_id}/roles", response_model=RoleDetailOut, status_code=201)
def create_team_role(
    team_id: uuid.UUID,
    data: RoleCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    if db.query(Role).filter(Role.team_id == team_id, Role.name == data.name).first():
        raise HTTPException(400, detail="Role name already exists in this team")
    allowed_ids = _get_plan_permission_ids(db, team_id)
    if allowed_ids is not None:
        denied = [str(p) for p in data.permission_ids if p not in allowed_ids]
        if denied:
            raise HTTPException(400, detail=f"Permissions not included in team plan: {', '.join(denied)}")
    role = Role(team_id=team_id, name=data.name, description=data.description)
    db.add(role)
    db.flush()
    for perm_id in data.permission_ids:
        perm = db.query(Permission).filter(Permission.id == perm_id).first()
        if perm:
            db.add(RolePermission(role_id=role.id, permission_id=perm_id))
    db.commit()
    db.refresh(role)
    return _role_detail_out(role)


@router.get("/{team_id}/roles/{role_id}", response_model=RoleDetailOut)
def get_team_role(
    team_id: uuid.UUID,
    role_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin", "member"])
    role = db.query(Role).filter(Role.id == role_id, Role.team_id == team_id).first()
    if not role:
        raise HTTPException(404, detail="Role not found")
    return _role_detail_out(role)


@router.put("/{team_id}/roles/{role_id}", response_model=RoleDetailOut)
def update_team_role(
    team_id: uuid.UUID,
    role_id: uuid.UUID,
    data: RbacRoleUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    role = db.query(Role).filter(Role.id == role_id, Role.team_id == team_id).first()
    if not role:
        raise HTTPException(404, detail="Role not found")

    if data.name is not None and data.name != role.name:
        if db.query(Role).filter(Role.team_id == team_id, Role.name == data.name).first():
            raise HTTPException(400, detail="Role name already exists in this team")
        role.name = data.name
    if data.description is not None:
        role.description = data.description

    allowed_ids = _get_plan_permission_ids(db, team_id)
    if allowed_ids is not None:
        denied = [str(p) for p in data.permission_ids if p not in allowed_ids]
        if denied:
            raise HTTPException(400, detail=f"Permissions not included in team plan: {', '.join(denied)}")
    db.query(RolePermission).filter(RolePermission.role_id == role_id).delete()
    for perm_id in data.permission_ids:
        if db.query(Permission).filter(Permission.id == perm_id).first():
            db.add(RolePermission(role_id=role_id, permission_id=perm_id))

    db.commit()
    db.refresh(role)
    log_event(db, team_id, current_user.id, "update_role_permissions", "role", str(role_id),
              new_value={"name": role.name, "permission_count": len(data.permission_ids)})
    return _role_detail_out(role)


@router.delete("/{team_id}/roles/{role_id}")
def delete_team_role(
    team_id: uuid.UUID,
    role_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    role = db.query(Role).filter(Role.id == role_id, Role.team_id == team_id).first()
    if not role:
        raise HTTPException(404, detail="Role not found")
    if role.name in ("Owner", "Admin", "Member"):
        raise HTTPException(400, detail="Cannot delete the default team roles")
    assignments = db.query(TeamMemberRole).filter(TeamMemberRole.role_id == role_id).count()
    if assignments > 0:
        raise HTTPException(400,
            detail=f"Cannot delete role with {assignments} active assignment(s). Remove assignments first.")
    db.delete(role)
    db.commit()
    return {"status": "deleted"}


# ── Member-role assignments ───────────────────────────────────────────────────

@router.get("/{team_id}/member-roles", response_model=list[MemberRoleOut])
def list_member_roles(
    team_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    memberships = db.query(TeamMembership).filter(TeamMembership.team_id == team_id).all()
    result = []
    for m in memberships:
        user = db.query(User).filter(User.id == m.user_id).first()
        role_rows = db.query(TeamMemberRole).filter(
            TeamMemberRole.user_id == m.user_id,
            TeamMemberRole.team_id == team_id,
        ).all()
        assigned_roles = []
        for rr in role_rows:
            r = db.query(Role).filter(Role.id == rr.role_id).first()
            if r:
                assigned_roles.append(RoleOut(
                    id=r.id, team_id=r.team_id, name=r.name, description=r.description,
                    permission_count=len(r.permissions),
                ))
        result.append(MemberRoleOut(
            user_id=m.user_id,
            display_name=user.display_name if user else None,
            email=user.email if user else None,
            membership_role=m.role,
            assigned_roles=assigned_roles,
        ))
    return result


@router.post("/{team_id}/member-roles")
def assign_member_role(
    team_id: uuid.UUID,
    data: MemberRoleAssign,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    # Validate target user is a team member
    m = db.query(TeamMembership).filter(
        TeamMembership.user_id == data.user_id,
        TeamMembership.team_id == team_id,
    ).first()
    if not m:
        raise HTTPException(404, detail="User is not a member of this team")
    # Validate role belongs to this team
    role = db.query(Role).filter(Role.id == data.role_id, Role.team_id == team_id).first()
    if not role:
        raise HTTPException(404, detail="Role not found in this team")
    # Check for existing assignment
    existing = db.query(TeamMemberRole).filter(
        TeamMemberRole.user_id == data.user_id,
        TeamMemberRole.team_id == team_id,
        TeamMemberRole.role_id == data.role_id,
    ).first()
    if existing:
        raise HTTPException(409, detail="Role already assigned to this member")
    db.add(TeamMemberRole(user_id=data.user_id, team_id=team_id, role_id=data.role_id))
    db.commit()
    return {"status": "assigned"}


@router.delete("/{team_id}/member-roles")
def remove_member_role(
    team_id: uuid.UUID,
    data: MemberRoleAssign,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_team_role(db, current_user, team_id, ["owner", "admin"])
    row = db.query(TeamMemberRole).filter(
        TeamMemberRole.user_id == data.user_id,
        TeamMemberRole.team_id == team_id,
        TeamMemberRole.role_id == data.role_id,
    ).first()
    if not row:
        raise HTTPException(404, detail="Assignment not found")
    db.delete(row)
    db.commit()
    return {"status": "removed"}


# ── Helper ────────────────────────────────────────────────────────────────────

def _role_detail_out(role: Role) -> RoleDetailOut:
    return RoleDetailOut(
        id=role.id, team_id=role.team_id, name=role.name, description=role.description,
        permissions=[
            PermissionOut(id=p.id, key=p.key, label=p.label,
                          category=p.category, action=p.action)
            for p in role.permissions
        ],
    )