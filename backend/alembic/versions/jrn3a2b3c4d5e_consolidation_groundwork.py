"""Consolidation groundwork (local journeys/consolidation build, 23 Nov 2026).

1. suppliers.producer_id — which catalogue producer a team supplier is (C2).
   Nullable; filled by the supplier package's matcher, editable by the team.
2. Light theme by default (M2): new users get 'light'; everyone still on the
   dark default ('default', Mint) moves to 'light' once. 'amber' and
   'staminachem' are kept.

Revision ID: jrn3a2b3c4d5e
Revises: jrn2a2b3c4d5e
Create Date: 2026-11-23
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "jrn3a2b3c4d5e"
down_revision: Union[str, None] = "jrn2a2b3c4d5e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("suppliers", sa.Column("producer_id", postgresql.UUID(as_uuid=True),
                                         sa.ForeignKey("producers.id", ondelete="SET NULL"), nullable=True))
    op.create_index("ix_suppliers_producer_id", "suppliers", ["producer_id"])
    op.alter_column("users", "theme", server_default="light")
    op.execute("UPDATE users SET theme = 'light' WHERE theme = 'default'")


def downgrade() -> None:
    op.alter_column("users", "theme", server_default="default")
    op.drop_index("ix_suppliers_producer_id", table_name="suppliers")
    op.drop_column("suppliers", "producer_id")
