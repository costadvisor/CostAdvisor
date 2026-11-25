"""News editor queue: the editor's decision on an item (Wave 4, SCRUM-216 / NEWS-4).

news_items gains who reviewed it and when, and, for a rejection, a reason
code and an optional note (reasons are counted per profile to tune it).

Revision ID: nsq1a2b3c4d5e
Revises: nso1a2b3c4d5e
Create Date: 2026-11-17
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "nsq1a2b3c4d5e"
down_revision: Union[str, None] = "nso1a2b3c4d5e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("news_items", sa.Column("reviewed_by", postgresql.UUID(as_uuid=True),
                                          sa.ForeignKey("users.id", ondelete="SET NULL")))
    op.add_column("news_items", sa.Column("reviewed_at", sa.DateTime(timezone=True)))
    op.add_column("news_items", sa.Column("reject_reason", sa.String(32)))
    op.add_column("news_items", sa.Column("reject_note", sa.Text))


def downgrade() -> None:
    for name in ("reject_note", "reject_reason", "reviewed_at", "reviewed_by"):
        op.drop_column("news_items", name)
