"""Journey choice and workspace layout per user (local journeys build).

users.journey          — the customer journey chosen at first sign-in (NULL = not chosen)
users.workspace_prefs  — the person's own menu order, hidden items, onboarding progress

Revision ID: jrn1a2b3c4d5e
Revises: nsw1a2b3c4d5e
Create Date: 2026-11-20
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "jrn1a2b3c4d5e"
down_revision: Union[str, None] = "nsw1a2b3c4d5e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("journey", sa.String(32), nullable=True))
    op.add_column("users", sa.Column("workspace_prefs", postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "workspace_prefs")
    op.drop_column("users", "journey")
