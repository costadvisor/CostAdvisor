"""FIX-L (consolidation fix round): the index page says in words why a series
counts as late, with no internal rule codes ("content drop", "default")."""
from __future__ import annotations

import uuid

from sqlalchemy import text

from app.database import bypass_rls_var
from app.models.index_data import CommodityIndex
from app.models.index_layer import IndexMonthlyValue
from app.services.index_page import rule_words


def test_each_rule_code_reads_as_words():
    assert rule_words("content drop") == "the Library updates it with each content release"
    assert rule_words("content drop, annual") == "the Library updates it with each content release"
    assert rule_words("monthly") == "a monthly series"
    assert rule_words("quarterly, Eurostat publishes 3 months behind") == (
        "a quarterly series; Eurostat publishes 3 months behind")
    assert "default" not in rule_words("default")


def _series(db, *, commodity_key=None) -> CommodityIndex:
    ci = CommodityIndex(name=f"fix-l-{uuid.uuid4().hex[:8]}", unit="t", currency="USD",
                        commodity_key=commodity_key)
    db.add(ci)
    db.flush()
    for m in range(1, 7):
        db.add(IndexMonthlyValue(commodity_id=ci.id, year=2026, month=m, value=100 + m, kind="actual"))
    db.commit()
    return ci


def _drop(db, *ids):
    db.rollback()
    bypass_rls_var.set(True)
    for i in ids:
        db.execute(text("DELETE FROM index_monthly_values WHERE commodity_id = :i"), {"i": i})
        db.execute(text("DELETE FROM commodity_indexes WHERE id = :i"), {"i": i})
    db.commit()


def test_the_health_text_names_no_rule_code(client_as, tenant_a, db):
    plain = _series(db)
    library = _series(db, commodity_key=f"fix-l-key-{uuid.uuid4().hex[:6]}")
    try:
        for s, expected in ((plain, "the usual allowance"), (library, "each content release")):
            body = client_as(tenant_a).get(f"/api/indexes/{s.id}/page").json()
            health_text = body["health"]["text"]
            assert expected in health_text, health_text
            for code in ("content drop", "(default)", "content reload"):
                assert code not in health_text, health_text
    finally:
        _drop(db, plain.id, library.id)
