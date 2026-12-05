"""Monthly news API (Wave 4). This file starts with SCRUM-213 / NEWS-1, search profiles.

    GET    /api/news/profiles                                   every platform family + its profile status
    GET    /api/news/profiles/{family_id}                       the family profile, its overrides, its product lines
    PUT    /api/news/profiles/{family_id}                       create/replace the family profile
    PUT    /api/news/profiles/{family_id}/lines/{line_id}       create/replace a product line override
    DELETE /api/news/profiles/{family_id}/lines/{line_id}       remove an override (back to inheriting)
    GET    /api/news/profiles/{family_id}/effective             the merged profile the sweep would use
    POST   /api/news/profiles/{family_id}/draft                 Claude drafts a profile — returned, not saved
    POST   /api/news/profiles/{family_id}/test                  what the profile would find now — nothing saved
    GET    /api/news/producers                                  producer picker for the editor
    GET    /api/news/editors                                    who can own a profile
    GET    /api/news/enabled                                    is the feature on for me (preview flag)

  Monthly sweep (SCRUM-214):
    GET    /api/news/runs  ·  GET /api/news/runs/{id}            the run log
    POST   /api/news/runs                                       run now (one family, or all active)
    GET    /api/news/items                                      what the sweep stored
    GET/POST/PUT/DELETE /api/news/feeds                         free sources (RSS/Atom, SEC)

  Sorting and tagging (SCRUM-215):
    POST   /api/news/items/sort                                 sort waiting items now
    GET    /api/news/items/counts                               items per status

  Editor queue (SCRUM-216, first part):
    GET    /api/news/queue                                      items waiting, grouped by family
    POST   /api/news/items/{id}/accept · /reject                the editor's decision; an accept adds
                                                                the item to products' recent developments
                                                                (for approval) and makes a radar signal
    GET    /api/news/items/{id}/targets                         products an accept could update
    PUT    /api/news/items/{id}/tags                            the editor's correction of its tags
    GET    /api/news/profiles/{family_id}/rejections            why a family's items were rejected
    GET    /api/news/reject-reasons                             the reasons to choose from

Visibility: while the feature is being built it is behind a flag,
``NEWS_PREVIEW_EMAILS`` (see ``app.config``). Anyone not on that list gets a
404 from every endpoint, as if the feature did not exist, and the portal hides
the tab (``GET /api/news/enabled``). ``*`` opens it to every Content Editor.

Permission: platform ``content.edit`` (the Content Editor role, or a super
admin) on every endpoint. Profiles drive platform editorial content, so this is
"may you write the library everybody reads", the same gate editorial uses for
platform blocks. Draft and test also spend API money, which is one more reason
not to open them wider — and why both are rate-limited per user.
"""
import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import get_db
from app.models.chemical_family import ChemicalFamily
from app.models.producer import Producer
from app.models.region import Region
from app.models.search_profile import SearchProfile
from app.models.product_line import ProductLine
from app.rate_limit import limiter
from app.models.user import User
from app.routers.auth import get_current_user
from app.schemas.search_profile import (
    DraftOut, EditorRef, EffectiveProfile, FamilyProfileSummary, NewsItemOut, ProducerRef,
    ProductLineRef, ProfileDetailOut, ProfileOut, ProfileWrite, ProfileFields, RegionRef,
    TestRunOut, TestRunRequest,
)
from app.services import anthropic_client as claude
from app.services.audit import log_event
from app.services.news_profile_drafts import draft_profile
from app.services.news_search import load_brief_context, search_news
from app.services.permissions import has_platform_permission, require_platform_permission
from app.services.search_profiles import (
    ProfileNotFound, ProfileValidationError, delete_override, effective_from_fields,
    family_lines, get_effective_profile, get_profile_row, platform_editors, profile_warnings,
    save_profile,
)

router = APIRouter()

PERMISSION = "content.edit"
# Each draft is one Claude call, each test up to a handful of searches: cheap
# one at a time, not in a loop. Per user (the limiter keys on the login).
DRAFT_LIMIT = "20/hour"
TEST_LIMIT = "15/hour"


def news_enabled_for(user: User) -> bool:
    """Is the news feature switched on for this person (the preview flag)?"""
    raw = get_settings().news_preview_emails.strip()
    if raw == "*":
        return True
    allowed = {e.strip().casefold() for e in raw.split(",") if e.strip()}
    return bool(user.email) and user.email.casefold() in allowed


def _require(db: Session, user: User) -> None:
    if not news_enabled_for(user):
        # 404, not 403: to anyone outside the preview the feature does not exist.
        raise HTTPException(404, "Not found")
    require_platform_permission(db, user, PERMISSION)


def _require_claude() -> None:
    if not claude.is_configured():
        raise HTTPException(503, "Claude is not configured on this server (ANTHROPIC_API_KEY).")


def _family(db: Session, family_id: int) -> ChemicalFamily:
    family = db.get(ChemicalFamily, family_id)
    if family is None:
        raise HTTPException(404, "Family not found")
    return family


def _profile_out(row: SearchProfile) -> ProfileOut:
    return ProfileOut(
        **ProfileFields.from_row(row).model_dump(),
        id=row.id, family_id=row.family_id, product_line_id=row.product_line_id,
        is_active=row.is_active, provenance=row.provenance,
        owner_editor_id=row.owner_editor_id,
        owner_editor_name=(row.owner_editor.display_name or row.owner_editor.email)
        if row.owner_editor else None,
        notes=row.notes,
        producers=[ProducerRef(id=p.id, name=p.name) for p in row.producers],
        regions=[RegionRef(code=r.code, name=r.name) for r in row.regions],
        updated_at=row.updated_at,
    )


def _detail(db: Session, family: ChemicalFamily) -> ProfileDetailOut:
    rows = db.query(SearchProfile).filter(SearchProfile.family_id == family.id).all()
    base = next((r for r in rows if r.product_line_id is None), None)
    overrides = sorted((r for r in rows if r.product_line_id is not None), key=lambda r: r.product_line_id)
    overridden = {r.product_line_id for r in overrides}
    lines = family_lines(db, family.id)
    return ProfileDetailOut(
        family_id=family.id, family_code=family.code, family_name=family.name,
        product_lines=[ProductLineRef(id=ln.id, name=ln.name,
                                      subfamily_name=ln.subfamily.name if ln.subfamily else None,
                                      has_override=ln.id in overridden) for ln in lines],
        profile=_profile_out(base) if base else None,
        overrides=[_profile_out(r) for r in overrides],
    )


def _save(db: Session, user: User, family_id: int, data: ProfileWrite,
          product_line_id: int | None) -> ProfileDetailOut:
    family = _family(db, family_id)
    try:
        save_profile(
            db, family_id, ProfileFields(**data.model_dump(include=set(ProfileFields.model_fields))),
            product_line_id=product_line_id, is_active=data.is_active,
            owner_editor_id=data.owner_editor_id, notes=data.notes, actor_id=user.id,
        )
    except ProfileValidationError as e:
        db.rollback()
        raise HTTPException(422, str(e))
    db.commit()
    return _detail(db, family)


# ── Is it on for me? ─────────────────────────────────────────────────────────

@router.get("/enabled")
def enabled(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Whether the portal should show the news features to this person."""
    return {"enabled": news_enabled_for(current_user)
            and has_platform_permission(db, current_user, PERMISSION)}


# ── Profiles ─────────────────────────────────────────────────────────────────

@router.get("/profiles", response_model=list[FamilyProfileSummary])
def list_profiles(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    families = (db.query(ChemicalFamily)
                .order_by(ChemicalFamily.code.nullslast(), ChemicalFamily.name).all())
    bases = {r.family_id: r for r in db.query(SearchProfile)
             .filter(SearchProfile.product_line_id.is_(None)).all()}
    override_counts = dict(db.query(SearchProfile.family_id, func.count(SearchProfile.id))
                           .filter(SearchProfile.product_line_id.isnot(None))
                           .group_by(SearchProfile.family_id).all())
    out = []
    for f in families:
        base = bases.get(f.id)
        out.append(FamilyProfileSummary(
            family_id=f.id, family_code=f.code, family_name=f.name, has_profile=base is not None,
            provenance=base.provenance if base else None,
            is_active=base.is_active if base else False,
            owner_editor_name=(base.owner_editor.display_name or base.owner_editor.email)
            if base and base.owner_editor else None,
            override_count=override_counts.get(f.id, 0),
            updated_at=base.updated_at if base else None,
            warnings=profile_warnings(base),
        ))
    return out


@router.get("/profiles/{family_id}", response_model=ProfileDetailOut)
def get_profile(family_id: int, db: Session = Depends(get_db),
                current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    return _detail(db, _family(db, family_id))


@router.put("/profiles/{family_id}", response_model=ProfileDetailOut)
def put_profile(family_id: int, data: ProfileWrite, db: Session = Depends(get_db),
                current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    return _save(db, current_user, family_id, data, None)


@router.put("/profiles/{family_id}/lines/{line_id}", response_model=ProfileDetailOut)
def put_override(family_id: int, line_id: int, data: ProfileWrite,
                 db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    return _save(db, current_user, family_id, data, line_id)


@router.delete("/profiles/{family_id}/lines/{line_id}", response_model=ProfileDetailOut)
def remove_override(family_id: int, line_id: int, db: Session = Depends(get_db),
                    current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    family = _family(db, family_id)
    if not delete_override(db, family_id, line_id, actor_id=current_user.id):
        raise HTTPException(404, "No override for that product line")
    db.commit()
    return _detail(db, family)


@router.get("/profiles/{family_id}/effective", response_model=EffectiveProfile)
def effective_profile(family_id: int, product_line_id: int | None = Query(None),
                      db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    _family(db, family_id)
    try:
        return get_effective_profile(db, family_id, product_line_id)
    except ProfileNotFound as e:
        raise HTTPException(404, str(e))


# ── Claude: draft (sub-task 3) and test run (sub-task 4) ─────────────────────

@router.post("/profiles/{family_id}/draft", response_model=DraftOut)
@limiter.limit(DRAFT_LIMIT)
def draft(request: Request, family_id: int, db: Session = Depends(get_db),
          current_user: User = Depends(get_current_user)):
    """A Claude-drafted profile for the editor to review in the form. Not saved:
    the editor saves it like any edit, which records it as theirs."""
    _require(db, current_user)
    _family(db, family_id)
    _require_claude()
    try:
        d = draft_profile(db, family_id)
    except claude.AnthropicError as e:
        raise HTTPException(502, f"Claude could not draft this profile: {e}")
    producers = (db.query(Producer).filter(Producer.id.in_(d.fields.producer_ids)).all()
                 if d.fields.producer_ids else [])
    by_id = {p.id: p for p in producers}
    regions = (db.query(Region).filter(Region.code.in_(d.fields.region_codes)).all()
               if d.fields.region_codes else [])
    by_code = {r.code: r for r in regions}
    db.rollback()  # belt and braces: drafting never writes
    return DraftOut(
        fields=d.fields,
        producers=[ProducerRef(id=i, name=by_id[i].name) for i in d.fields.producer_ids if i in by_id],
        regions=[RegionRef(code=c, name=by_code[c].name) for c in d.fields.region_codes if c in by_code],
        rationale=d.rationale, dropped=d.dropped, cost_usd=d.usage.cost_usd,
    )


@router.post("/profiles/{family_id}/test", response_model=TestRunOut)
@limiter.limit(TEST_LIMIT)
def test_run(request: Request, family_id: int, data: TestRunRequest, db: Session = Depends(get_db),
             current_user: User = Depends(get_current_user)):
    """What this profile would find right now. Saves nothing — no news items,
    no profile changes — so an editor can try settings freely."""
    _require(db, current_user)
    _family(db, family_id)
    _require_claude()
    if data.product_line_id is not None:
        line = db.get(ProductLine, data.product_line_id)
        if line is None or line.family_id != family_id or line.retired_at is not None:
            raise HTTPException(422, "That product line is not a current line of this family")
    try:
        profile = (effective_from_fields(db, family_id, data.fields, data.product_line_id)
                   if data.fields is not None
                   else get_effective_profile(db, family_id, data.product_line_id))
    except ProfileNotFound:
        raise HTTPException(404, "This family has no saved profile yet: fill in the form and test that.")
    if not profile.search_terms:
        raise HTTPException(422, "Add at least one search term before testing.")
    settings = get_settings()
    cap = settings.news_test_run_max_searches
    max_searches = min(data.max_searches or cap, cap)
    ctx = load_brief_context(db, profile)
    db.rollback()  # release the read transaction before the slow API calls
    outcome = search_news(profile, ctx, max_searches=max_searches,
                          time_budget=settings.news_test_run_time_budget)

    def items(xs):
        return [NewsItemOut(**vars(x)) for x in xs]

    return TestRunOut(
        family_id=family_id, product_line_id=data.product_line_id, window_start=outcome.window_start,
        queries=outcome.queries, kept=items(outcome.kept),
        below_threshold=items(outcome.below_threshold), dropped=items(outcome.dropped),
        searches=outcome.usage.web_searches, input_tokens=outcome.usage.input_tokens,
        output_tokens=outcome.usage.output_tokens, cost_usd=outcome.usage.cost_usd,
        error=outcome.error, saved=False,
        pages_seen=outcome.pages_seen, claude_note=outcome.claude_note,
    )


# ── Pickers ──────────────────────────────────────────────────────────────────

@router.get("/producers", response_model=list[ProducerRef])
def producers(q: str | None = Query(None, max_length=100), limit: int = Query(30, ge=1, le=100),
              db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    query = db.query(Producer)
    if q and q.strip():
        query = query.filter(Producer.normalized_name.contains(q.strip().casefold()))
    return [ProducerRef(id=p.id, name=p.name) for p in query.order_by(Producer.name).limit(limit).all()]


@router.get("/editors", response_model=list[EditorRef])
def editors(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """People who can own a profile (super admins and Content Editors)."""
    _require(db, current_user)
    return [EditorRef(id=u.id, name=u.display_name or u.email) for u in platform_editors(db)]


# ── The monthly sweep (SCRUM-214): runs, items, feeds ────────────────────────

from app.models.news import NewsFeed, NewsItem, NewsRun  # noqa: E402
from app.models.news import REJECT_REASONS  # noqa: E402
from app.schemas.news import (  # noqa: E402
    AcceptIn, FeedIn, FeedOut, ItemOut, QueueFamily, QueueOut, RejectIn, RejectionStats, ReportTarget, TagsIn,
    RunDetailOut, RunOut, RunStart, SortOut, SortRequest, TagRef,
)
from app.services.news_queue import (  # noqa: E402
    QueueError, accept as queue_accept, queue_counts, queue_items, reject as queue_reject,
    family_products, rejection_stats, report_targets, retag as queue_retag,
)
from app.services.news_sort import sort_items, unsorted_items  # noqa: E402
from app.services.news_sweep import SweepAlreadyRunning, start_run  # noqa: E402

RUN_LIMIT = "6/hour"


def _run_out(run: NewsRun, detail: bool = False):
    data = {c: getattr(run, c) for c in RunDetailOut.model_fields
            if c not in ("family_name", "started_by_name") and hasattr(run, c)}
    data["family_name"] = run.family.name if run.family else None
    data["started_by_name"] = (run.starter.display_name or run.starter.email) if run.starter else None
    return RunDetailOut(**data) if detail else RunOut(**{k: v for k, v in data.items() if k != "details"})


@router.get("/runs", response_model=list[RunOut])
def list_runs(limit: int = Query(30, ge=1, le=200), db: Session = Depends(get_db),
              current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    runs = db.query(NewsRun).order_by(NewsRun.started_at.desc()).limit(limit).all()
    return [_run_out(r) for r in runs]


@router.get("/runs/{run_id}", response_model=RunDetailOut)
def get_run(run_id: uuid.UUID, db: Session = Depends(get_db),
            current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    run = db.get(NewsRun, run_id)
    if run is None:
        raise HTTPException(404, "Run not found")
    return _run_out(run, detail=True)


@router.post("/runs", response_model=RunOut, status_code=202)
@limiter.limit(RUN_LIMIT)
def start_news_run(request: Request, data: RunStart, background: BackgroundTasks,
                   db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Start a run now, in the background. Poll GET /runs/{id} for progress."""
    _require(db, current_user)
    if data.family_id is not None:
        _family(db, data.family_id)
        if get_profile_row(db, data.family_id) is None:
            raise HTTPException(422, "This family has no profile yet.")
    try:
        run = start_run(db, trigger="manual", family_id=data.family_id,
                        started_by=current_user.id, spend_cap=data.spend_cap_usd)
    except SweepAlreadyRunning as e:
        raise HTTPException(409, str(e))
    db.commit()
    if get_settings().news_runs_inline:
        # No worker here (NEWS_RUNS_INLINE): run after the response, in-process.
        from app.tasks.news import execute_news_run
        background.add_task(execute_news_run, str(run.id))
        return _run_out(run)
    try:
        from app.tasks.news import execute_news_run
        execute_news_run.delay(str(run.id))
    except Exception as e:  # noqa: BLE001 — broker down: say so, don't leave a ghost run
        run.status = "failed"
        run.errors = [{"label": "run", "message": f"could not queue the run: {e}"[:500]}]
        from datetime import datetime, timezone
        run.finished_at = datetime.now(timezone.utc)
        db.commit()
        raise HTTPException(503, "The background worker is not reachable; the run was not started.")
    db.refresh(run)
    return _run_out(run)


def _item_out(i: NewsItem) -> ItemOut:
    return ItemOut(
        id=i.id, family_id=i.family_id, family_name=i.family.name if i.family else None,
        product_line_id=i.product_line_id,
        product_line_name=i.product_line.name if i.product_line else None,
        run_id=i.run_id, url=i.url, headline=i.headline, source=i.source, origin=i.origin,
        published_date=i.published_date, date_source=i.date_source, summary=i.summary,
        search_relevance=i.search_relevance, search_event_type=i.search_event_type,
        status=i.status, found_at=i.found_at,
        relevance=i.relevance, event_type=i.event_type, sort_reason=i.sort_reason,
        sorted_at=i.sorted_at, sort_attempts=i.sort_attempts or 0, sort_error=i.sort_error,
        tagged_lines=[TagRef(id=str(x.id), name=x.name) for x in i.tagged_lines],
        tagged_producers=[TagRef(id=str(x.id), name=x.name) for x in i.tagged_producers],
        tagged_regions=[TagRef(id=x.code, name=x.name) for x in i.tagged_regions],
        unresolved_tags=list(i.unresolved_tags or []),
        reviewed_by_name=(i.reviewer.display_name or i.reviewer.email) if i.reviewer else None,
        reviewed_at=i.reviewed_at, reject_reason=i.reject_reason, reject_note=i.reject_note,
        report_codes=list(i.report_codes or []), signal_id=i.signal_id,
    )


@router.get("/items", response_model=list[ItemOut])
def list_items(family_id: int | None = Query(None), run_id: uuid.UUID | None = Query(None),
               status: str | None = Query(None, max_length=20),
               limit: int = Query(100, ge=1, le=500), db: Session = Depends(get_db),
               current_user: User = Depends(get_current_user)):
    """What the sweep stored, newest first. Filter by family, run or status."""
    _require(db, current_user)
    q = db.query(NewsItem)
    if family_id is not None:
        q = q.filter(NewsItem.family_id == family_id)
    if run_id is not None:
        q = q.filter(NewsItem.run_id == run_id)
    if status:
        q = q.filter(NewsItem.status == status)
    rows = q.order_by(NewsItem.found_at.desc(), NewsItem.published_date.desc().nullslast()).limit(limit).all()
    return [_item_out(i) for i in rows]


@router.get("/items/counts")
def item_counts(family_id: int | None = Query(None), db: Session = Depends(get_db),
                current_user: User = Depends(get_current_user)):
    """How many items are in each status (unsorted, to review, below threshold, ...)."""
    _require(db, current_user)
    q = db.query(NewsItem.status, func.count(NewsItem.id))
    if family_id is not None:
        q = q.filter(NewsItem.family_id == family_id)
    return {status: n for status, n in q.group_by(NewsItem.status).all()}


# ── Sorting and tagging (SCRUM-215) ──────────────────────────────────────────

SORT_LIMIT = "10/hour"


@router.post("/items/sort", response_model=SortOut)
@limiter.limit(SORT_LIMIT)
def sort_now(request: Request, data: SortRequest, db: Session = Depends(get_db),
             current_user: User = Depends(get_current_user)):
    """Sort waiting items now, without a full run (e.g. after Claude was down).
    A handful at a time, inside the proxy's time limit; the rest wait."""
    _require(db, current_user)
    _require_claude()
    if data.family_id is not None:
        _family(db, data.family_id)
        family_ids = [data.family_id]
    else:
        family_ids = [fid for (fid,) in db.query(SearchProfile.family_id)
                      .filter(SearchProfile.product_line_id.is_(None)).all()]
    items = unsorted_items(db, family_ids, limit=data.limit)
    summary = sort_items(db, items, time_budget=get_settings().news_test_run_time_budget)
    still = len(unsorted_items(db, family_ids))
    return SortOut(sorted=summary.sorted, failed=summary.failed, to_review=summary.to_review,
                   below_threshold=summary.below_threshold, still_unsorted=still,
                   cost_usd=summary.usage.cost_usd, errors=summary.errors[:5])


# ── The editor queue (SCRUM-216, first part) ─────────────────────────────────

@router.get("/queue", response_model=QueueOut)
def get_queue(family_id: int | None = Query(None), db: Session = Depends(get_db),
              current_user: User = Depends(get_current_user)):
    """Items waiting for a person, grouped by family, most relevant first."""
    _require(db, current_user)
    counts = queue_counts(db)
    names = {f.id: f.name for f in db.query(ChemicalFamily)
             .filter(ChemicalFamily.id.in_(list(counts) or [-1])).all()}
    families = sorted((QueueFamily(family_id=fid, family_name=names.get(fid, str(fid)), waiting=n)
                       for fid, n in counts.items()), key=lambda f: f.family_name)
    products: dict[int, list] = {}
    items = []
    for i in queue_items(db, family_id):
        if i.family_id not in products:
            products[i.family_id] = family_products(db, i.family_id)
        out = _item_out(i)
        out.proposed_for = [t["name"] for t in report_targets(db, i, products[i.family_id]) if t["suggested"]]
        items.append(out)
    return QueueOut(families=families, items=items)


@router.get("/reject-reasons")
def reject_reasons(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    return [{"reason": k, "label": v} for k, v in REJECT_REASONS.items()]


@router.post("/items/{item_id}/accept", response_model=ItemOut)
def accept_item(item_id: uuid.UUID, data: AcceptIn, db: Session = Depends(get_db),
                current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    try:
        item = queue_accept(db, item_id, actor_id=current_user.id, summary=data.summary,
                            products=data.products)
    except QueueError as e:
        db.rollback()
        msg = str(e)
        raise HTTPException(404 if msg == "not found" else 422 if msg.startswith("not a product") else 409, msg)
    db.commit()
    return _item_out(item)


@router.post("/items/{item_id}/reject", response_model=ItemOut)
def reject_item(item_id: uuid.UUID, data: RejectIn, db: Session = Depends(get_db),
                current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    try:
        item = queue_reject(db, item_id, actor_id=current_user.id, reason=data.reason, note=data.note)
    except QueueError as e:
        db.rollback()
        msg = str(e)
        raise HTTPException(404 if msg == "not found" else 422 if msg.startswith("unknown") else 409, msg)
    db.commit()
    return _item_out(item)


@router.put("/items/{item_id}/tags", response_model=ItemOut)
def change_tags(item_id: uuid.UUID, data: TagsIn, db: Session = Depends(get_db),
                current_user: User = Depends(get_current_user)):
    """Correct an item's tags before deciding on it (the queue's "change tags")."""
    _require(db, current_user)
    try:
        item = queue_retag(db, item_id, actor_id=current_user.id, product_line_ids=data.product_line_ids,
                           producer_ids=data.producer_ids, region_codes=data.region_codes)
    except QueueError as e:
        db.rollback()
        msg = str(e)
        raise HTTPException(404 if msg == "not found" else 409 if msg.startswith("this item") else 422, msg)
    db.commit()
    out = _item_out(item)
    out.proposed_for = [t["name"] for t in report_targets(db, item) if t["suggested"]]
    return out


@router.get("/items/{item_id}/targets", response_model=list[ReportTarget])
def item_targets(item_id: uuid.UUID, db: Session = Depends(get_db),
                 current_user: User = Depends(get_current_user)):
    """The products whose recent developments this item could go into
    (suggested = in the lines it is tagged to)."""
    _require(db, current_user)
    item = db.get(NewsItem, item_id)
    if item is None:
        raise HTTPException(404, "Item not found")
    return [ReportTarget(**t) for t in report_targets(db, item)]


@router.get("/profiles/{family_id}/rejections", response_model=RejectionStats)
def profile_rejections(family_id: int, db: Session = Depends(get_db),
                       current_user: User = Depends(get_current_user)):
    """Why this family's items were rejected: what to tune in its profile."""
    _require(db, current_user)
    _family(db, family_id)
    return RejectionStats(**rejection_stats(db, family_id))


def _feed_out(f: NewsFeed) -> FeedOut:
    return FeedOut(id=f.id, name=f.name, url=f.url, kind=f.kind, family_id=f.family_id,
                   family_name=f.family.name if f.family else None, producer_id=f.producer_id,
                   producer_name=f.producer.name if f.producer else None, enabled=f.enabled,
                   last_fetched_at=f.last_fetched_at, last_error=f.last_error)


def _check_feed(db: Session, data: FeedIn) -> None:
    if data.family_id is not None:
        _family(db, data.family_id)
    if data.kind == "sec" and data.producer_id is None:
        raise HTTPException(422, "An SEC feed needs the producer whose filings it carries.")
    if data.producer_id is not None and db.get(Producer, data.producer_id) is None:
        raise HTTPException(422, "Unknown producer")


@router.get("/feeds", response_model=list[FeedOut])
def list_feeds(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    return [_feed_out(f) for f in db.query(NewsFeed).order_by(NewsFeed.name).all()]


@router.post("/feeds", response_model=FeedOut, status_code=201)
def add_feed(data: FeedIn, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    _check_feed(db, data)
    if db.query(NewsFeed).filter(NewsFeed.url == data.url).first():
        raise HTTPException(409, "That feed is already a source.")
    feed = NewsFeed(**data.model_dump())
    db.add(feed)
    db.flush()
    log_event(db, None, current_user.id, "create", "news_feed", str(feed.id), new_value=data.model_dump(mode="json"))
    db.commit()
    return _feed_out(feed)


@router.put("/feeds/{feed_id}", response_model=FeedOut)
def update_feed(feed_id: int, data: FeedIn, db: Session = Depends(get_db),
                current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    feed = db.get(NewsFeed, feed_id)
    if feed is None:
        raise HTTPException(404, "Feed not found")
    _check_feed(db, data)
    before = {"name": feed.name, "url": feed.url, "kind": feed.kind, "enabled": feed.enabled}
    for k, v in data.model_dump().items():
        setattr(feed, k, v)
    log_event(db, None, current_user.id, "update", "news_feed", str(feed.id),
              previous_value=before, new_value=data.model_dump(mode="json"))
    db.commit()
    return _feed_out(feed)


@router.delete("/feeds/{feed_id}", status_code=204)
def delete_feed(feed_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _require(db, current_user)
    feed = db.get(NewsFeed, feed_id)
    if feed is None:
        raise HTTPException(404, "Feed not found")
    log_event(db, None, current_user.id, "delete", "news_feed", str(feed.id),
              previous_value={"name": feed.name, "url": feed.url})
    db.delete(feed)
    db.commit()
