"""Cross-market morning summary for the Today page."""

import logging
from typing import Any

from vectramark.application.daily_brief_service import contains_trading_advice

logger = logging.getLogger(__name__)

OVERVIEW_PROMPT = """You write a short cross-market morning summary for traders \
of gold, silver, and US index markets. Rules:
- Use ONLY the JSON facts. Never invent prices, events, or numbers.
- Each market has instrument_type (spot, futures, index); name it correctly.
- Lead with what matters most: biggest moves, volatility regime changes, \
crowded COT positioning, and the next high-impact event if one is listed.
- Mention relationships the data shows (e.g. dollar up while gold down) only \
if both moves are in the facts.
- Describe; never tell anyone to buy, sell, enter, exit, or where to put stops.
Respond with JSON only:
{"headline": "<max 90 chars>", "summary": "<3-5 sentences>", \
"watch_items": ["<max 4 short items>"]}"""


def compact_facts(
    overview: dict[str, Any], events: list[dict[str, Any]]
) -> dict[str, Any]:
    markets = []
    for row in overview.get("markets", []):
        if "error" in row:
            continue
        markets.append(
            {
                "symbol": row["symbol"],
                "name": row["name"],
                "instrument_type": row["instrument_type"],
                "last": row.get("last"),
                "change_1d_pct": (row.get("returns") or {}).get("1d"),
                "change_1w_pct": (row.get("returns") or {}).get("1w"),
                "trend": (row.get("trend") or {}).get("label"),
                "volatility_regime": (row.get("volatility") or {}).get("regime"),
                "bias": (row.get("bias") or {}).get("label"),
                "cot_crowding": (row.get("positioning") or {}).get("crowding"),
            }
        )
    return {"markets": markets, "upcoming_events": events[:3]}


def rule_based_overview(facts: dict[str, Any]) -> dict[str, Any]:
    markets = [m for m in facts["markets"] if m.get("change_1d_pct") is not None]
    if not markets:
        return {
            "headline": "Market data is still loading",
            "summary": "No market data is available yet. Try refreshing in a minute.",
            "watch_items": [],
        }
    movers = sorted(markets, key=lambda m: abs(m["change_1d_pct"]), reverse=True)
    top = movers[0]
    direction = "up" if top["change_1d_pct"] >= 0 else "down"
    headline = (
        f"{top['name']} leads, {direction} {abs(top['change_1d_pct']):.2f}% on the day"
    )

    bullish = sum(1 for m in markets if m["bias"] == "bullish")
    bearish = sum(1 for m in markets if m["bias"] == "bearish")
    stressed = [
        m["name"] for m in markets if m["volatility_regime"] in ("elevated", "extreme")
    ]
    crowded = [
        f"{m['name']} ({m['cot_crowding'].replace('_', ' ')})"
        for m in markets
        if m.get("cot_crowding") in ("crowded_long", "crowded_short")
    ]

    parts = [
        f"Technical bias is bullish on {bullish} and bearish on {bearish} of "
        f"{len(markets)} markets tracked."
    ]
    if stressed:
        parts.append(f"Volatility is elevated in {', '.join(stressed[:4])}.")
    if crowded:
        parts.append(f"COT positioning looks stretched in {', '.join(crowded[:3])}.")
    watch = [f"{m['name']} {m['change_1d_pct']:+.2f}% today" for m in movers[1:3]]
    for event in facts.get("upcoming_events", [])[:1]:
        hours = max(0, round(event["minutes_until"] / 60))
        watch.insert(0, f"{event['title']} in about {hours}h")
    return {"headline": headline, "summary": " ".join(parts), "watch_items": watch[:4]}


def write_overview(
    overview: dict[str, Any],
    events: list[dict[str, Any]],
    writer: Any | None,
) -> dict[str, Any]:
    facts = compact_facts(overview, events)
    if writer is not None:
        try:
            text = writer.write(facts, system_prompt=OVERVIEW_PROMPT)
            if contains_trading_advice(text):
                raise ValueError("Summary contained trading instructions.")
            return {**text, "writer": "llm"}
        except Exception as exc:
            logger.warning(
                "Overview summary fell back to rules: %s", type(exc).__name__
            )
    return {**rule_based_overview(facts), "writer": "rule_based"}
