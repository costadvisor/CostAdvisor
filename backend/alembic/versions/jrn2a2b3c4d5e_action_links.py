"""Strategy actions can name the cost model (product line) and supplier they are about.

Plan → Negotiate join (journeys build): an action like "challenge Kemira on
ferric chloride" links to that supplier line, so Strategy, the product page
and the brief can show one thread.

Revision ID: jrn2a2b3c4d5e
Revises: jrn1a2b3c4d5e
Create Date: 2026-11-20
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "jrn2a2b3c4d5e"
down_revision: Union[str, None] = "jrn1a2b3c4d5e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_UUID = postgresql.UUID(as_uuid=True)


def upgrade() -> None:
    op.add_column("strategy_actions", sa.Column("cost_model_id", _UUID, sa.ForeignKey("cost_models.id", ondelete="SET NULL"), nullable=True))
    op.add_column("strategy_actions", sa.Column("supplier_id", sa.Integer, sa.ForeignKey("suppliers.id", ondelete="SET NULL"), nullable=True))
    op.create_index("ix_strategy_actions_cost_model", "strategy_actions", ["cost_model_id"])


def downgrade() -> None:
    op.drop_index("ix_strategy_actions_cost_model", table_name="strategy_actions")
    op.drop_column("strategy_actions", "supplier_id")
    op.drop_column("strategy_actions", "cost_model_id")
