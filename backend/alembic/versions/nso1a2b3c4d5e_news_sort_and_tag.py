"""News sorting and tagging (Wave 4, SCRUM-215 / NEWS-3).

news_items gains the classifier's verdict (relevance, event type, reason,
model, when, attempts, last error) and its unresolved tags; three join tables
tag an item to product lines, producers and regions (real foreign keys).
news_runs gains how many items each run sorted, failed to sort, and the cost.

Revision ID: nso1a2b3c4d5e
Revises: jrn3a2b3c4d5e
Create Date: 2026-11-17
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "nso1a2b3c4d5e"
down_revision: Union[str, None] = "jrn3a2b3c4d5e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_UUID = postgresql.UUID(as_uuid=True)


def upgrade() -> None:
    op.add_column("news_items", sa.Column("relevance", sa.Float))
    op.add_column("news_items", sa.Column("event_type", sa.String(32)))
    op.add_column("news_items", sa.Column("sort_reason", sa.Text))
    op.add_column("news_items", sa.Column("sorted_at", sa.DateTime(timezone=True)))
    op.add_column("news_items", sa.Column("sort_model", sa.String(64)))
    op.add_column("news_items", sa.Column("sort_attempts", sa.Integer, nullable=False, server_default="0"))
    op.add_column("news_items", sa.Column("sort_error", sa.Text))
    op.add_column("news_items", sa.Column("unresolved_tags", postgresql.JSONB, nullable=False,
                                          server_default=sa.text("'[]'::jsonb")))
    for name in ("items_sorted", "items_sort_failed"):
        op.add_column("news_runs", sa.Column(name, sa.Integer, nullable=False, server_default="0"))
    op.add_column("news_runs", sa.Column("sort_cost_usd", sa.Float, nullable=False, server_default="0"))

    op.create_table(
        "news_item_product_lines",
        sa.Column("item_id", _UUID, sa.ForeignKey("news_items.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("product_line_id", sa.Integer, sa.ForeignKey("product_lines.id", ondelete="CASCADE"), primary_key=True),
    )
    op.create_table(
        "news_item_producers",
        sa.Column("item_id", _UUID, sa.ForeignKey("news_items.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("producer_id", _UUID, sa.ForeignKey("producers.id", ondelete="CASCADE"), primary_key=True),
    )
    op.create_table(
        "news_item_regions",
        sa.Column("item_id", _UUID, sa.ForeignKey("news_items.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("region_code", sa.String(20), sa.ForeignKey("regions.code", ondelete="CASCADE"), primary_key=True),
    )


def downgrade() -> None:
    op.drop_table("news_item_regions")
    op.drop_table("news_item_producers")
    op.drop_table("news_item_product_lines")
    op.drop_column("news_runs", "sort_cost_usd")
    for name in ("items_sort_failed", "items_sorted"):
        op.drop_column("news_runs", name)
    for name in ("unresolved_tags", "sort_error", "sort_attempts", "sort_model", "sorted_at",
                 "sort_reason", "event_type", "relevance"):
        op.drop_column("news_items", name)
