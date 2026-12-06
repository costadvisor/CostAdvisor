"""New sourcing (profiles round, Phase B): sourcing requests and supplier records.

Six team tables, each strict-tenant under forced RLS (the supplier_claims
shape: `team_id` NOT NULL, the caller must be a member of the row's team, and
`app.bypass_rls` is the only escape):

    sourcing_requests            the requirement and its status
    sourcing_request_suppliers   one invited supplier: stage, quote, decision
    supplier_approvals           approval state by product and site
    supplier_documents           documents checklist (expiry is read, not stored)
    supplier_contacts            people at the supplier
    supplier_interactions        contact log with follow-ups

Staging runs this by hand (Railway's dev deploy does not run alembic).

Revision ID: src1a2b3c4d5e
Revises: jrn3a2b3c4d5e
Create Date: 2026-12-02
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "src1a2b3c4d5e"
down_revision: Union[str, None] = "jrn3a2b3c4d5e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_UID = "NULLIF(current_setting('app.current_user_id', true), '')::uuid"
_BYPASS = "current_setting('app.bypass_rls', true) = 'on'"
_MEMBER_OF = f"team_id IN (SELECT team_id FROM team_memberships WHERE user_id = {_UID})"

# Frozen copies of the vocabularies in app/models/sourcing.py at this revision.
_REQUEST_STATUS = ("draft", "open", "comparing", "decided", "closed", "cancelled")
_STAGE = ("invited", "info_requested", "info_received", "sample_requested", "sample_received",
          "quote_requested", "quote_received", "declined", "no_response")
_DECISION = ("shortlisted", "awarded", "not_awarded")
_APPROVAL_STATE = ("not_engaged", "in_qualification", "conditionally_approved", "approved", "rejected")
_DOC_TYPE = ("sds", "tds", "coa", "iso_9001", "iso_14001", "reach", "gmp", "halal", "kosher", "other")
_DOC_STATUS = ("missing", "requested", "received")
_INTERACTION_KIND = ("call", "email", "meeting", "sample_shipped", "lab_result", "note")

TABLES = ("sourcing_requests", "sourcing_request_suppliers", "supplier_approvals",
          "supplier_documents", "supplier_contacts", "supplier_interactions")


def _in(column: str, values) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


def _team():
    return sa.Column("team_id", postgresql.UUID(as_uuid=True),
                     sa.ForeignKey("teams.id", ondelete="CASCADE"), nullable=False)


def _user(name: str):
    return sa.Column(name, postgresql.UUID(as_uuid=True),
                     sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True)


def _stamps():
    return (sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")))


def _supplier():
    return sa.Column("supplier_id", sa.Integer(),
                     sa.ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False)


def upgrade() -> None:
    op.create_table(
        "sourcing_requests",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        _team(),
        _user("created_by"),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True),
                  sa.ForeignKey("products.id", ondelete="SET NULL"), nullable=True),
        sa.Column("pid", sa.String(64), nullable=True),
        sa.Column("region", sa.String(20), nullable=True),
        sa.Column("grade", sa.String(200), nullable=True),
        sa.Column("quantity", sa.Numeric(14, 3), nullable=True),
        sa.Column("quantity_unit", sa.String(10), nullable=True),
        sa.Column("incoterm", sa.String(8), nullable=True),
        sa.Column("destination", sa.String(128), nullable=True),
        sa.Column("needed_by", sa.Date(), nullable=True),
        sa.Column("target_price", sa.Numeric(14, 4), nullable=True),
        sa.Column("target_currency", sa.String(3), nullable=True),
        sa.Column("status", sa.String(16), nullable=False, server_default="draft"),
        sa.Column("notes", sa.Text(), nullable=True),
        *_stamps(),
        sa.CheckConstraint(_in("status", _REQUEST_STATUS), name="ck_sourcing_request_status"),
    )
    op.create_index("ix_sourcing_requests_team_status", "sourcing_requests", ["team_id", "status"])

    op.create_table(
        "sourcing_request_suppliers",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        _team(),
        sa.Column("request_id", postgresql.UUID(as_uuid=True),
                  sa.ForeignKey("sourcing_requests.id", ondelete="CASCADE"), nullable=False),
        sa.Column("supplier_id", sa.Integer(),
                  sa.ForeignKey("suppliers.id", ondelete="SET NULL"), nullable=True),
        sa.Column("producer_id", postgresql.UUID(as_uuid=True),
                  sa.ForeignKey("producers.id", ondelete="SET NULL"), nullable=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("stage", sa.String(20), nullable=False, server_default="invited"),
        sa.Column("quote_price", sa.Numeric(14, 4), nullable=True),
        sa.Column("quote_currency", sa.String(3), nullable=True),
        sa.Column("quote_unit", sa.String(10), nullable=True),
        sa.Column("quote_incoterm", sa.String(8), nullable=True),
        sa.Column("quote_named_place", sa.String(128), nullable=True),
        sa.Column("quote_lead_time_days", sa.Integer(), nullable=True),
        sa.Column("quote_moq", sa.Numeric(14, 3), nullable=True),
        sa.Column("quote_valid_until", sa.Date(), nullable=True),
        sa.Column("delivered_price", sa.Numeric(14, 4), nullable=True),
        sa.Column("decision", sa.String(16), nullable=True),
        sa.Column("award_share_pct", sa.Numeric(5, 2), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        *_stamps(),
        sa.CheckConstraint(_in("stage", _STAGE), name="ck_sourcing_supplier_stage"),
        sa.CheckConstraint(f"decision IS NULL OR {_in('decision', _DECISION)}",
                           name="ck_sourcing_supplier_decision"),
        sa.CheckConstraint("award_share_pct IS NULL OR (award_share_pct > 0 AND award_share_pct <= 100)",
                           name="ck_sourcing_supplier_award_share"),
    )
    op.create_index("ix_sourcing_request_suppliers_team_id", "sourcing_request_suppliers", ["team_id"])
    op.create_index("ix_sourcing_request_suppliers_request_id", "sourcing_request_suppliers", ["request_id"])
    op.create_index("ix_sourcing_request_suppliers_supplier_id", "sourcing_request_suppliers", ["supplier_id"])

    op.create_table(
        "supplier_approvals",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        _team(),
        _supplier(),
        sa.Column("product_id", postgresql.UUID(as_uuid=True),
                  sa.ForeignKey("products.id", ondelete="SET NULL"), nullable=True),
        sa.Column("pid", sa.String(64), nullable=True),
        sa.Column("site", sa.String(200), nullable=True),
        sa.Column("state", sa.String(24), nullable=False, server_default="not_engaged"),
        sa.Column("condition", sa.Text(), nullable=True),
        sa.Column("review_date", sa.Date(), nullable=True),
        sa.Column("order_cap", sa.Numeric(14, 3), nullable=True),
        sa.Column("order_cap_unit", sa.String(10), nullable=True),
        _user("decided_by"),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        *_stamps(),
        sa.CheckConstraint(_in("state", _APPROVAL_STATE), name="ck_supplier_approval_state"),
        sa.CheckConstraint("state <> 'conditionally_approved' OR "
                           "(condition IS NOT NULL AND length(trim(condition)) > 0)",
                           name="ck_supplier_approval_condition"),
    )
    op.create_index("ix_supplier_approvals_team_id", "supplier_approvals", ["team_id"])
    op.create_index("ix_supplier_approvals_supplier_id", "supplier_approvals", ["supplier_id"])

    op.create_table(
        "supplier_documents",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        _team(),
        _supplier(),
        sa.Column("doc_type", sa.String(16), nullable=False),
        sa.Column("title", sa.String(200), nullable=True),
        sa.Column("status", sa.String(16), nullable=False, server_default="missing"),
        sa.Column("reference", sa.String(500), nullable=True),
        sa.Column("issued", sa.Date(), nullable=True),
        sa.Column("expires", sa.Date(), nullable=True),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=True),
        *_stamps(),
        sa.CheckConstraint(_in("doc_type", _DOC_TYPE), name="ck_supplier_document_type"),
        sa.CheckConstraint(_in("status", _DOC_STATUS), name="ck_supplier_document_status"),
    )
    op.create_index("ix_supplier_documents_team_id", "supplier_documents", ["team_id"])
    op.create_index("ix_supplier_documents_supplier_id", "supplier_documents", ["supplier_id"])

    op.create_table(
        "supplier_contacts",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        _team(),
        _supplier(),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("role", sa.String(200), nullable=True),
        sa.Column("email", sa.String(254), nullable=True),
        sa.Column("phone", sa.String(64), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        *_stamps(),
    )
    op.create_index("ix_supplier_contacts_team_id", "supplier_contacts", ["team_id"])
    op.create_index("ix_supplier_contacts_supplier_id", "supplier_contacts", ["supplier_id"])

    op.create_table(
        "supplier_interactions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        _team(),
        _supplier(),
        sa.Column("request_id", postgresql.UUID(as_uuid=True),
                  sa.ForeignKey("sourcing_requests.id", ondelete="SET NULL"), nullable=True),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("summary", sa.Text(), nullable=False),
        sa.Column("occurred_on", sa.Date(), nullable=False, server_default=sa.text("CURRENT_DATE")),
        sa.Column("follow_up", sa.Text(), nullable=True),
        sa.Column("due_date", sa.Date(), nullable=True),
        _user("owner_id"),
        sa.Column("done_at", sa.DateTime(timezone=True), nullable=True),
        _user("created_by"),
        *_stamps(),
        sa.CheckConstraint(_in("kind", _INTERACTION_KIND), name="ck_supplier_interaction_kind"),
    )
    op.create_index("ix_supplier_interactions_team_id", "supplier_interactions", ["team_id"])
    op.create_index("ix_supplier_interactions_supplier_id", "supplier_interactions", ["supplier_id"])
    op.create_index("ix_supplier_interactions_team_due", "supplier_interactions", ["team_id", "due_date"])

    for table in TABLES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
        op.execute(f"""
            CREATE POLICY tenant_isolation ON {table} AS PERMISSIVE FOR ALL
            USING ({_BYPASS} OR {_MEMBER_OF})
            WITH CHECK ({_BYPASS} OR {_MEMBER_OF})
        """)


def downgrade() -> None:
    for table in reversed(TABLES):
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation ON {table}")
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY")
    op.drop_table("supplier_interactions")
    op.drop_table("supplier_contacts")
    op.drop_table("supplier_documents")
    op.drop_table("supplier_approvals")
    op.drop_table("sourcing_request_suppliers")
    op.drop_table("sourcing_requests")
