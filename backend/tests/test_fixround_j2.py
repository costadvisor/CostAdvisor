"""J2 "Run my category" fix round (journeys build, Nov 2026).

Pure checks on services.strategy, no database rows:
- the gap % beside "€x a year above should-cost" is that money as a share of
  the spend compared, so a line under its should-cost never hides one above
  it (the net figure stays available as `net_gap_pct`);
- one lever-count rule for the tab badge, the card and the levers page;
- a second-source action opens the Library's makers tab.
"""
import uuid
from types import SimpleNamespace

import pytest

from app.services import strategy as svc


def _line(*, spend, sc_year, actual_year, supplier_id=1, supplier="Kemira"):
    cm = SimpleNamespace(id=uuid.uuid4(), supplier_id=supplier_id,
                         supplier=SimpleNamespace(name=supplier), currency="EUR")
    ms = svc.ModelSpend(cost_model=cm, value=spend, has_volume=True, prices={(2026, 3): 1.0},
                        volume=1.0)
    gap = svc.ModelGap(cost_model=cm, should_cost=1.0, as_of=(2026, 3), last_price=1.0,
                       last_period=(2026, 3), gap_pct=None, sc_per_year=sc_year,
                       actual_per_year=actual_year)
    return cm, ms, gap


def _ctx(lines):
    """A TeamContext with its spend and gaps already loaded (no database)."""
    ctx = object.__new__(svc.TeamContext)
    ctx.db = None
    ctx._spend = {cm.id: ms for cm, ms, _g in lines}
    ctx._gaps = {cm.id: g for cm, _ms, g in lines}
    return ctx, [(None, cm) for cm, _ms, _g in lines]


def test_gap_pct_is_the_euros_above_as_a_share_of_spend():
    above = _line(spend=110_000, sc_year=100_000, actual_year=110_000)
    under = _line(spend=95_000, sc_year=100_000, actual_year=95_000, supplier_id=2, supplier="SNF")
    ctx, models = _ctx([above, under])

    n = ctx.numbers_for(models)

    assert n["above_per_year"] == 10_000          # the line under should-cost adds nothing
    assert n["spend"] == 205_000
    # The % is the euros: €10k on €205k of spend, not netted against the €5k under.
    assert n["gap_pct"] == pytest.approx(4.9)
    assert n["gap_pct"] == round(100 * n["above_per_year"] / n["spend"], 1)
    # The old money-weighted net figure: (205k paid / 200k should-cost) - 1.
    assert n["net_gap_pct"] == pytest.approx(2.5)


def test_when_every_line_is_above_the_gap_is_still_the_euros_over_spend():
    # Coagulants on the demo data: every line above, €145k on €2.35M -> +6.2%.
    a = _line(spend=1_585_070, sc_year=1_470_000, actual_year=1_590_967)
    b = _line(spend=764_931, sc_year=740_000, actual_year=764_428, supplier_id=2, supplier="Feralco")
    ctx, models = _ctx([a, b])

    n = ctx.numbers_for(models)

    assert n["gap_pct"] == round(100 * n["above_per_year"] / n["spend"], 1)
    assert n["gap_pct"] > 0 and n["net_gap_pct"] > 0


def test_no_should_cost_means_no_gap_pct():
    cm = SimpleNamespace(id=uuid.uuid4(), supplier_id=1, supplier=None, currency="EUR")
    ms = svc.ModelSpend(cost_model=cm, value=50_000, has_volume=True, prices={}, volume=1.0)
    g = svc.ModelGap(cost_model=cm, should_cost=None, as_of=None, last_price=None,
                     last_period=None, gap_pct=None, sc_per_year=None, actual_per_year=None)
    ctx, models = _ctx([(cm, ms, g)])

    n = ctx.numbers_for(models)

    assert n["spend"] == 50_000
    assert n["above_per_year"] == 0
    assert n["gap_pct"] is None and n["net_gap_pct"] is None


def test_a_line_without_should_cost_is_left_out_of_the_share():
    priced = _line(spend=100_000, sc_year=95_000, actual_year=100_000)
    cm = SimpleNamespace(id=uuid.uuid4(), supplier_id=3, supplier=None, currency="EUR")
    unpriced = (cm, svc.ModelSpend(cost_model=cm, value=100_000, has_volume=True, prices={},
                                   volume=1.0),
                svc.ModelGap(cost_model=cm, should_cost=None, as_of=None, last_price=None,
                             last_period=None, gap_pct=None, sc_per_year=None,
                             actual_per_year=None))
    ctx, models = _ctx([priced, unpriced])

    n = ctx.numbers_for(models)

    assert n["spend"] == 200_000                   # the headline spend is every line
    assert n["gap_pct"] == pytest.approx(5.0)      # €5k on the €100k that has a should-cost


def _lever(decision, applies=True, status="Identified"):
    return {"decision": decision, "applies": applies, "status": status}


def test_lever_counts_match_the_levers_page():
    # Coagulants on the demo data: 19 levers, 6 chosen, the rest unanswered -
    # two of them pre-filled "does not apply" by the playbook.
    levers = ([_lever("yes", status="Approved")] * 6
              + [_lever(None)] * 11
              + [_lever(None, applies=False, status="Rejected")] * 2)

    c = svc.lever_counts(levers)

    assert c["lever_count"] == 19
    assert c["chosen_levers"] == 6
    assert c["decided_levers"] == 6
    # "13 of 19 still to decide": a pre-fill is a hint, not the team's answer.
    assert c["to_decide"] == 13
    assert c["chosen_levers"] + c["to_decide"] == c["lever_count"]


def test_lever_counts_split_later_and_no_out_of_to_decide():
    levers = [_lever("yes"), _lever("later"), _lever("no", applies=False), _lever(None)]

    c = svc.lever_counts(levers)

    assert (c["chosen_levers"], c["decided_levers"], c["to_decide"]) == (1, 3, 1)


def test_a_second_source_action_opens_the_makers_tab():
    t = svc.action_target("coagulants", "GS", uuid.uuid4(), None, "PAM-C-PWD", None)

    assert t["kind"] == "makers"
    assert t["href"] == "/intelligence/products/PAM-C-PWD?tab=makers"


def test_a_pricing_action_still_opens_the_brief():
    cm = uuid.uuid4()
    t = svc.action_target("coagulants", "PC", cm, None, "BCI-FECL3-LIQ", None)

    assert t == {"kind": "brief", "href": f"/negotiate/{cm}", "label": "Negotiation brief"}


class _FakeQuery:
    def __init__(self, rows):
        self.rows = rows

    def filter(self, *_a):
        return self

    def all(self):
        return self.rows


class _FakeDb:
    """Answers the two lookups suggestable_slugs makes: family names and
    playbook families."""

    def __init__(self, families, playbooks):
        self.families, self.playbooks = families, playbooks

    def query(self, *cols):
        from app.models.chemical_family import ChemicalFamily
        from app.models.strategy import Playbook
        if cols[0] is ChemicalFamily.id:
            return _FakeQuery(list(self.families.items()))
        if cols[0] is Playbook.slug:
            return _FakeQuery(list(self.playbooks.items()))
        raise AssertionError(f"unexpected query {cols}")


def _portfolio_ctx(products, families, playbooks):
    ctx = object.__new__(svc.TeamContext)
    ctx.db = _FakeDb(families, playbooks)
    ctx.portfolio = [SimpleNamespace(family_id=f, slugs=set(s)) for f, s in products]
    return ctx


def test_suggestions_skip_a_playbook_reached_only_outside_the_products_family():
    families = {1: "Inorganic Chemicals", 2: "Water-Soluble Polymers"}
    playbooks = {"coagulants": "Inorganic Chemicals",
                 "polycarboxylate_resins": "Plastics & Resins",
                 "inorganic_acids": "Inorganic Chemicals",
                 "electronic_and_high_purity_chemicals": "Inorganic Chemicals",
                 "odd_one": "Plastics & Resins"}
    ctx = _portfolio_ctx([
        (1, {"coagulants", "polycarboxylate_resins"}),                     # aluminium sulphate
        (1, {"inorganic_acids", "electronic_and_high_purity_chemicals"}),  # HCl: both match
        (2, {"odd_one"}),                                                  # no match at all
        (None, set()),                                                     # no family, no line
    ], families, playbooks)

    s = ctx.suggestable_slugs()

    assert "polycarboxylate_resins" not in s
    assert {"coagulants", "inorganic_acids", "electronic_and_high_purity_chemicals"} <= s
    # A product none of whose playbooks share its family keeps them all.
    assert "odd_one" in s


def test_a_playbook_also_reached_inside_its_family_is_kept():
    families = {1: "Inorganic Chemicals", 3: "Plastics & Resins"}
    playbooks = {"coagulants": "Inorganic Chemicals",
                 "polycarboxylate_resins": "Plastics & Resins"}
    ctx = _portfolio_ctx([
        (1, {"coagulants", "polycarboxylate_resins"}),
        (3, {"polycarboxylate_resins"}),          # a resin the team really buys
    ], families, playbooks)

    assert ctx.suggestable_slugs() == {"coagulants", "polycarboxylate_resins"}
