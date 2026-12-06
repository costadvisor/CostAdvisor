"""Company watchlist (profiles round, Phase C1): watched companies and their events.

Two team tables, each strict-tenant under forced RLS (the sourcing tables'
shape: `team_id` NOT NULL, the caller must be a member of the row's team, and
`app.bypass_rls` is the only escape):

    watched_companies        a company the team follows: Library producer
                             (optional), name, kind, website, notes
    watched_company_events   a dated fact about one followed company

One row per (team, Library producer) and per (team, normalised name).

Staging runs this by hand (Railway's dev deploy does not run alembic).

Revision ID: wch1a2b3c4d5e
Revises: src1a2b3c4d5e
Create Date: 2026-12-02
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "wch1a2b3c4d5e"
down_revision: Union[str, None] = "src1a2b3c4d5e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_UID = "NULLIF(current_setting('app.current_user_id', true), '')::uuid"
_BYPASS = "current_setting('app.bypass_rls', true) = 'on'"
_MEMBER_OF = f"team_id IN (SELECT team_id FROM team_memberships WHERE user_id = {_UID})"

# Frozen copies of the vocabularies in app/models/watchlist.py at this revision.
_KIND = ("producer", "competitor", "startup", "other")
_EVENT_TYPE = ("new_plant", "capacity", "closure", "merger_acquisition", "funding",
               "product_technology", "regulation", "other")

TABLES = ("watched_companies", "watched_company_events")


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


def upgrade() -> None:
    op.create_table(
        "watched_companies",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        _team(),
        sa.Column("producer_id", postgresql.UUID(as_uuid=True),
                  sa.ForeignKey("producers.id", ondelete="SET NULL"), nullable=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("name_key", sa.String(200), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("website", sa.String(500), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        _user("created_by"),
        *_stamps(),
        sa.CheckConstraint(_in("kind", _KIND), name="ck_watched_company_kind"),
        sa.UniqueConstraint("team_id", "name_key", name="uq_watched_company_team_name"),
    )
    op.create_index("ix_watched_companies_team_id", "watched_companies", ["team_id"])
    op.create_index("uq_watched_company_team_producer", "watched_companies", ["team_id", "producer_id"],
                    unique=True, postgresql_where=sa.text("producer_id IS NOT NULL"))

    op.create_table(
        "watched_company_events",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        _team(),
        sa.Column("company_id", postgresql.UUID(as_uuid=True),
                  sa.ForeignKey("watched_companies.id", ondelete="CASCADE"), nullable=False),
        sa.Column("event_date", sa.Date(), nullable=False),
        sa.Column("event_type", sa.String(24), nullable=False),
        sa.Column("headline", sa.String(300), nullable=False),
        sa.Column("source_url", sa.String(1000), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        _user("created_by"),
        *_stamps(),
        sa.CheckConstraint(_in("event_type", _EVENT_TYPE), name="ck_watched_event_type"),
    )
    op.create_index("ix_watched_company_events_team_id", "watched_company_events", ["team_id"])
    op.create_index("ix_watched_company_events_company_id", "watched_company_events", ["company_id"])
    op.create_index("ix_watched_company_events_team_date", "watched_company_events", ["team_id", "event_date"])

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
    op.drop_table("watched_company_events")
    op.drop_table("watched_companies")
