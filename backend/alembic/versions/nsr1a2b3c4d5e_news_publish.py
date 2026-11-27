"""Accepted news reaches the report and the radar (Wave 4, SCRUM-216 / NEWS-4, part 2).

* editorial_blocks.as_of_date — the date a recent-developments (current_events)
  text is current as of. The block had expires_at but no as-of; an accepted
  news item sets it to the news' own date.
* market_signals.severity (low / medium / high) and .news_item_id — an accepted
  item becomes a signal (origin 'connector') that remembers where it came from;
  unique, so one item never makes two signals. (SCRUM-184 folds in here.)
* news_items.report_codes / .signal_id — which products' recent developments
  the item went into, and the signal it made.

Revision ID: nsr1a2b3c4d5e
Revises: nsq1a2b3c4d5e
Create Date: 2026-11-24
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "nsr1a2b3c4d5e"
down_revision: Union[str, None] = "nsq1a2b3c4d5e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_UUID = postgresql.UUID(as_uuid=True)


def upgrade() -> None:
    op.add_column("editorial_blocks", sa.Column("as_of_date", sa.Date))
    op.add_column("market_signals", sa.Column("severity", sa.String(8)))
    op.create_check_constraint("ck_market_signals_severity", "market_signals",
                               "severity IS NULL OR severity IN ('low', 'medium', 'high')")
    op.add_column("market_signals", sa.Column("news_item_id", _UUID,
                                              sa.ForeignKey("news_items.id", ondelete="SET NULL")))
    op.create_index("uq_market_signals_news_item", "market_signals", ["news_item_id"], unique=True,
                    postgresql_where=sa.text("news_item_id IS NOT NULL"))
    op.add_column("news_items", sa.Column("report_codes", postgresql.JSONB, nullable=False,
                                          server_default=sa.text("'[]'::jsonb")))
    op.add_column("news_items", sa.Column("signal_id", _UUID,
                                          sa.ForeignKey("market_signals.id", ondelete="SET NULL")))


def downgrade() -> None:
    op.drop_column("news_items", "signal_id")
    op.drop_column("news_items", "report_codes")
    op.drop_index("uq_market_signals_news_item", table_name="market_signals")
    op.drop_column("market_signals", "news_item_id")
    op.drop_constraint("ck_market_signals_severity", "market_signals", type_="check")
    op.drop_column("market_signals", "severity")
    op.drop_column("editorial_blocks", "as_of_date")
