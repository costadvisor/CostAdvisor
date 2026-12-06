"""Narrative generation for negotiation briefs (rule-based + LLM-enhanced)."""

import asyncio
import logging
import re

from app.services.ollama import ollama_generate

logger = logging.getLogger(__name__)

# How long the brief waits for the model before showing the rule-based summary.
# The model call itself keeps running (`ollama.py`'s own timeout) and caches
# its answer, so the next opening of the brief gets it, checked, at once. A
# shared local model took 60-140 s for one brief at night, and every brief
# sat on "Building the answer…" for a minute only to show the rules anyway.
NARRATIVE_WAIT_S = 6.0
# One generation per prompt at a time (the page asks twice under StrictMode).
# asyncio keeps only weak references to tasks, so this also keeps them alive.
_in_flight: dict[tuple, asyncio.Task] = {}


async def _model_answer(prompt: str, system: str) -> str | None:
    """The model's answer within NARRATIVE_WAIT_S, or None. A late answer is
    not lost: the task finishes in the background and `ollama_generate`
    caches it for the next request."""
    loop = asyncio.get_running_loop()
    key = (system, prompt)
    task = _in_flight.get(key)
    if task is None or task.done() or task.get_loop() is not loop:
        task = loop.create_task(ollama_generate(prompt, system=system))
        _in_flight[key] = task

        def _finished(t: asyncio.Task, k=key) -> None:
            if _in_flight.get(k) is t:
                _in_flight.pop(k, None)
            if not t.cancelled() and t.exception() is not None:
                logger.warning("AI brief summary failed in the background", exc_info=t.exception())
        task.add_done_callback(_finished)
    done, _ = await asyncio.wait({task}, timeout=NARRATIVE_WAIT_S)
    if task not in done:
        logger.info("AI brief summary not ready in %.0fs; showing the rule-based one", NARRATIVE_WAIT_S)
        return None
    return task.result()

_SYMBOL = {"EUR": "€", "USD": "$", "GBP": "£"}


def fmt_money(v: float, currency: str | None, unit: str | None = None, signed: bool = False,
              scale: float | None = None) -> str:
    """Money the way the app prints it (frontend utils/currency fmtMoney):
    symbol (or ISO code) first, whole units from 100 up and cents below,
    thousands separators, sign before the symbol. fmt_money(-9.0152, "EUR",
    "t") -> "-€9.02/t". Three-decimal euros read as thousands ("€291.161").
    `scale` takes the decimals from another figure, as the frontend does for a
    gap: fmt_money(34.85, "EUR", "t", scale=3517.41) -> "€35/t", the gap the
    brief prints, not "€34.85/t"."""
    dp = 0 if abs(v if scale is None else scale) >= 100 else 2
    body = f"{abs(v):,.{dp}f}"
    zero = float(body.replace(",", "")) == 0
    sign = "" if zero else "-" if v < 0 else "+" if signed else ""
    sym = _SYMBOL.get(currency or "", f"{currency} " if currency else "")
    return f"{sign}{sym}{body}" + (f"/{unit}" if unit else "")

BRIEF_SYSTEM_PROMPT = (
    "You are a senior procurement cost analyst writing a concise negotiation brief. "
    "Write in third person, use only the numbers in the data provided, exactly as given or "
    "rounded, and focus on actionable insights for the buyer. Keep your response to 3-5 "
    "sentences. Do not use markdown formatting, bullet points, or headers."
)


# ── Checking the model's text before it reaches the page ──────────────────
# A small local model rewrote correct numbers into wrong facts beside the
# brief's tables (QA 2026-11: "€16.4%", "over the next 8 quarters" about a
# past window, -€9/t credited to electricity when it is the HCl line's, a
# "€12/t discrepancy" that is no figure of the brief). The text is used only
# when every money and percentage figure in it is one of the brief's own
# (display rounding allowed) and sits with the right cost line; otherwise the
# page shows the rule-based summary and says so. Cached answers pass through
# the same check, because it runs on whatever `ollama_generate` returns.

_NUMBER = re.compile(r"(?<![\w.])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?!\d)")
_CURRENCY_BEFORE = re.compile(r"(?:([€$£])|\b(EUR|USD|GBP))[\s  ]*[-+−–]?[\s  ]*$")
_MULTIPLIER_AFTER = re.compile(r"[\s ]?([kKmM])(?![A-Za-z])")
_PERCENT_AFTER = re.compile(r"[\s ]?(?:%|percent\b|per cent\b)")
_FUTURE_WINDOW = re.compile(
    r"\b(?:next|coming|upcoming|following|future)\s+(?:\d+\s+|few\s+|several\s+)?"
    r"(?:quarters?|periods?|months?|years?)\b", re.I)
_JARGON = re.compile(r"\bde-?squeeze\b", re.I)
_SENTENCE = re.compile(r"(?<=[.!?])\s+")


def _figures(text: str) -> list[dict]:
    """Every money or percentage figure in `text`: its value, the decimals it
    is shown with (negative for "€68k" or "€68,000"), its kind and position.
    Bare numbers (years, "8 quarters", "Q3-24") are not figures."""
    out = []
    for m in _NUMBER.finditer(text):
        whole, frac = m.group(1), m.group(2)
        value = float(whole.replace(",", "") + (f".{frac}" if frac else ""))
        decimals = len(frac) if frac else 0
        cur = _CURRENCY_BEFORE.search(text[max(0, m.start() - 8):m.start()])
        after = text[m.end():m.end() + 12]
        if cur:
            mult = _MULTIPLIER_AFTER.match(after)
            if mult:
                k = mult.group(1).lower()
                value *= 1e3 if k == "k" else 1e6
                decimals -= 3 if k == "k" else 6
                after = after[mult.end():]
            elif not frac and value >= 10_000:
                # "€68,000": shown to the nearest thousand at most.
                digits = whole.replace(",", "")
                decimals = -min(len(digits) - len(digits.rstrip("0")), 3)
        pct = bool(_PERCENT_AFTER.match(after))
        if not cur and not pct:
            continue
        out.append({
            "value": value, "decimals": decimals, "pos": m.start(),
            "currency": (cur.group(1) or cur.group(2)) if cur else None,
            "kind": "pct" if pct else "money",
        })
    return out


def _matches(fig: dict, values) -> bool:
    """`fig` is one of `values` as displayed: the value rounds to the figure at
    the decimals the figure shows. Signs are not compared (rose/fell carry it)."""
    tol = 0.5 * 10 ** (-fig["decimals"]) + 1e-6
    return any(v is not None and abs(abs(float(v)) - fig["value"]) <= tol for v in values)


def _mentions(sentence: str, drivers: list[dict]) -> list[tuple[int, set]]:
    """Where a sentence names a cost line: by its label, the label's first two
    words ("Iron scrap"), or its index name (which can stand for several lines
    that follow one index). Returns (position, line indexes) in order."""
    low = sentence.lower()
    found = []
    for i, d in enumerate(drivers):
        label = (d.get("component_label") or "").strip()
        names = {label.lower()}
        words = label.split()
        if len(words) > 2 and len(" ".join(words[:2])) >= 8:
            names.add(" ".join(words[:2]).lower())
        for name in names - {""}:
            for m in re.finditer(re.escape(name), low):
                found.append((m.start(), {i}))
    for idx in {(d.get("index_name") or "").strip().lower() for d in drivers} - {""}:
        lines = {i for i, d in enumerate(drivers) if (d.get("index_name") or "").strip().lower() == idx}
        for m in re.finditer(re.escape(idx), low):
            found.append((m.start(), lines))
    return sorted(found, key=lambda x: x[0])


def check_ai_narrative(text: str, *, facts: str, drivers: list[dict], currency: str,
                       gap: float | None = None, gap_pct: float | None = None,
                       total_impact: float | None = None, should_cost: float | None = None,
                       actual_price: float | None = None) -> str | None:
    """Why the model's text cannot be shown, or None when it can.

    `facts` is the prompt the model was given: any figure in it (a product
    name's "40%" included) is one the text may quote. The brief's own numbers
    are allowed unrounded too, so "€9.02/t" passes for a line moved €9.0152."""
    if not text or not text.strip():
        return "empty"
    if _FUTURE_WINDOW.search(text):
        return "describes the past window as the future"
    if _JARGON.search(text):
        return "jargon (desqueeze)"
    sym = _SYMBOL.get(currency or "", currency)
    fact_figs = _figures(facts)
    allowed = {
        "money": [f["value"] for f in fact_figs if f["kind"] == "money"]
        + [gap, total_impact, should_cost, actual_price]
        + [d.get("contribution_to_gap") for d in drivers] + [d.get("component_cost") for d in drivers],
        "pct": [f["value"] for f in fact_figs if f["kind"] == "pct"]
        + [gap_pct] + [d.get("index_change_pct") for d in drivers],
    }
    # A cost line's own figures, and the figures that belong to no line.
    own = [{"money": [d.get("contribution_to_gap"), d.get("component_cost")],
            "pct": [d.get("index_change_pct"), d.get("window_change_pct")]} for d in drivers]
    unlined = {"money": [gap, total_impact, should_cost, actual_price], "pct": [gap_pct]}

    for sentence in _SENTENCE.split(text):
        mentions = _mentions(sentence, drivers)
        for fig in _figures(sentence):
            shown = sentence[max(0, fig["pos"] - 2):fig["pos"] + 8].strip()
            if fig["kind"] == "pct" and fig["currency"]:
                return f"a currency sign on a percentage ({shown})"
            if fig["currency"] and fig["currency"] not in (sym, currency):
                return f"another currency ({shown})"
            if not _matches(fig, allowed[fig["kind"]]):
                return f"a figure that is not the brief's ({shown})"
            before = [lines for pos, lines in mentions if pos <= fig["pos"]]
            if not before:
                continue
            lines = before[-1]
            if any(_matches(fig, own[i][fig["kind"]]) for i in lines) or _matches(fig, unlined[fig["kind"]]):
                continue
            if any(_matches(fig, own[j][fig["kind"]]) for j in range(len(drivers)) if j not in lines):
                return f"a figure given to the wrong cost line ({shown})"
    return None


async def generate_enhanced_narrative(
    product_name: str,
    supplier_name: str | None,
    drivers: list[dict],
    gap: float | None,
    gap_pct: float | None,
    total_impact: float | None,
    currency: str,
    period_label: str,
    num_periods: int,
    base_period_label: str = "",
    unit: str | None = None,
    scale: float | None = None,
    actual_price: float | None = None,
) -> tuple[str, str]:
    """Attempt LLM-enhanced narrative; fall back to rule-based on any failure.
    `scale` is the should-cost: per-unit figures take its decimals (fmt_money).
    `actual_price` is the last price paid at the as-of quarter.

    Returns `(text, source)`, source "ai" or "rules", so the page can say
    honestly who wrote the paragraph (a cached model answer is still "ai").
    The model's text is used only when `check_ai_narrative` finds nothing
    wrong with it."""
    base = generate_narrative(
        product_name, supplier_name, drivers, gap, gap_pct,
        total_impact, currency, period_label, num_periods, base_period_label, unit, scale,
    )
    since = f"since {base_period_label}" if base_period_label else "since the formula's base quarter"
    sym = _SYMBOL.get(currency or "", f"{currency} ")
    as_of = period_label.split(" to ")[-1] if period_label else "the latest quarter"

    # Build structured prompt for the LLM. A driver's figure is how far the
    # should-cost moved on that line since the base quarter, not a share of
    # the supplier gap, and is labelled so.
    driver_lines = []
    for d in sorted(drivers, key=lambda x: abs(x["contribution_to_gap"]), reverse=True)[:5]:
        idx = d["index_name"] or d["component_label"]
        driver_lines.append(
            f"- {d['component_label']}: linked to {idx}, "
            f"index {'up' if d['index_change_pct'] >= 0 else 'down'} {abs(d['index_change_pct']):.1f}% {since}, "
            f"moving the should-cost by {fmt_money(d['contribution_to_gap'], currency, unit, signed=True, scale=scale)} {since} "
            f"({d['direction']})"
        )

    gap_str = (f"{fmt_money(gap, currency, unit, signed=True, scale=scale)} ({gap_pct:+.1f}% of should-cost)"
               if gap is not None and gap_pct is not None else "N/A")
    # One money figure (C6): the page shows "€ a year at today's gap" and
    # Spend beside this text, so the model is given no period total
    # (`total_impact`) to quote as a third one. It speaks per unit only.
    prices = ""
    if scale is not None:
        prices += f"Should-cost in {as_of}: {fmt_money(scale, currency, unit, scale=scale)}\n"
    if actual_price is not None:
        prices += f"Last price paid, {as_of}: {fmt_money(actual_price, currency, unit, scale=scale)}\n"

    # The rules at the end change the prompt, and with it the cache key, so an
    # answer cached before them is not served again (and would be checked).
    prompt = (
        f"Product: {product_name}\n"
        f"Supplier: {supplier_name or 'Unknown'}\n"
        f"Period: {period_label} ({num_periods} quarters, all in the past)\n"
        f"Currency: {currency}\n\n"
        f"Should-cost movement per cost line {since} (not a split of the price gap):\n"
        + "\n".join(driver_lines) + "\n\n"
        + prices
        + f"Price gap today (last price paid vs should-cost): {gap_str}\n\n"
        f"Base analysis: {base}\n\n"
        f"Rewrite this analysis in a more insightful way. Highlight which cost driver "
        f"matters most and why, whether the buyer has negotiation leverage, and what "
        f"action they should consider. Be specific with the numbers provided.\n\n"
        f"Rules:\n"
        f"- {period_label} is in the past: it ends at the latest quarter with prices. "
        f"Never call it the next, coming or future quarters.\n"
        f"- A percentage never carries a currency sign: write 16.4%, never {sym}16.4%.\n"
        f"- Use only the figures above, as given or rounded. Do not add, subtract or "
        f"invent figures.\n"
        f"- Every {sym} move you mention names the cost line it belongs to, as listed above.\n"
        f"- The price is the last price paid, not a quote or an ask.\n"
        f"- Plain words: no 'squeeze' or 'desqueeze'."
    )

    try:
        enhanced = await _model_answer(prompt, BRIEF_SYSTEM_PROMPT)
    except Exception:
        logger.warning("LLM narrative enhancement failed", exc_info=True)
        return base, "rules"
    if not enhanced:
        return base, "rules"
    # The period total is not one of the brief's figures any more: a summary
    # that states it anyway is refused like any other figure it invents.
    problem = check_ai_narrative(
        enhanced, facts=prompt, drivers=drivers, currency=currency, gap=gap, gap_pct=gap_pct,
        total_impact=None, should_cost=scale, actual_price=actual_price,
    )
    if problem:
        logger.info("AI brief summary not used (%s); showing the rule-based one", problem)
        return base, "rules"
    return enhanced, "ai"


def generate_narrative(
    product_name: str,
    supplier_name: str | None,
    drivers: list[dict],
    gap: float | None,
    gap_pct: float | None,
    total_impact: float | None,
    currency: str,
    period_label: str,
    num_periods: int,
    base_period_label: str = "",
    unit: str | None = None,
    scale: float | None = None,
) -> str:
    """
    Generate a rule-based negotiation narrative. `scale` is the should-cost:
    per-unit figures take its decimals, as on the brief (fmt_money).

    drivers: list of dicts with keys:
        component_label, index_name, index_change_pct, contribution_to_gap, direction
    """
    parts = []

    # Opening
    supplier_str = f" from {supplier_name}" if supplier_name else ""
    parts.append(
        f"Analysis of {product_name}{supplier_str} over {period_label} "
        f"({num_periods} periods)."
    )

    # Top drivers. Each figure is the should-cost's movement on that line
    # since the formula's base quarter, so the sentence says "since", not
    # "over the period" (the brief's window is a different, shorter span).
    since = f"since {base_period_label}" if base_period_label else "since the formula's base quarter"
    top = sorted(drivers, key=lambda d: abs(d["contribution_to_gap"]), reverse=True)[:3]
    for d in top:
        direction = "rose" if d["direction"] == "up" else "fell" if d["direction"] == "down" else "remained flat"
        change = abs(d["index_change_pct"])

        idx_name = d["index_name"] or d["component_label"]
        contribution = fmt_money(abs(d["contribution_to_gap"]), currency, unit, scale=scale)

        impact_word = "adding" if d["contribution_to_gap"] >= 0 else "taking"
        to_from = "to" if d["contribution_to_gap"] >= 0 else "off"

        parts.append(
            f"{d['component_label']} is linked to {idx_name}, which {direction} "
            f"{change:.1f}% {since}, {impact_word} {contribution} {to_from} the should-cost."
        )

    # Verdict
    if gap is not None and total_impact is not None:
        # Plain words, and the total's own sign: the window can add up the
        # other way from today's gap.
        # One money figure (C6): the yearly "€ a year at today's gap" sits on
        # the page beside this text, so the summary speaks per unit only and
        # never adds a period total of its own.
        if gap > 0.001:
            parts.append(
                f"Prices paid have not followed these cost movements: today's price is "
                f"{fmt_money(abs(gap), currency, unit, scale=scale)} ({abs(gap_pct or 0):.1f}%) "
                f"above the should-cost."
            )
        elif gap < -0.001:
            parts.append(
                "The supplier has absorbed cost increases: today's price is below the should-cost."
            )
        else:
            parts.append(
                "Pricing has tracked should-cost within tolerance over the period."
            )
    elif gap is not None:
        if gap > 0.001:
            parts.append(
                f"Current actual price exceeds should-cost by "
                f"{fmt_money(abs(gap), currency, unit, scale=scale)} ({abs(gap_pct or 0):.1f}%), "
                f"suggesting potential for negotiation."
            )
        elif gap < -0.001:
            parts.append(
                f"Current actual price is below should-cost by "
                f"{fmt_money(abs(gap), currency, unit, scale=scale)}, indicating supplier margin compression."
            )

    return " ".join(parts)
