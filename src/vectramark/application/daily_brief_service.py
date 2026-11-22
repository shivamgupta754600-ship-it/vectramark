"""Turn a market research snapshot into a short, plain-English daily brief.

The brief is written by an LLM when one is configured, and by deterministic
rules otherwise. Either way it is built only from the snapshot's facts, never
gives trading instructions, and always names the instrument type (spot,
futures, or cash index) so the reader knows exactly what was analyzed.
"""

import json
import logging
import re
from collections.abc import Mapping
from dataclasses import asdict, is_dataclass
from datetime import UTC, date, datetime
from typing import Any, Protocol

from vectramark.data.market_config import get_market
from vectramark.infrastructure.market_data.symbol_mapping import (
    get_provider_instrument,
)

logger = logging.getLogger(__name__)

BRIEF_DISCLAIMER = (
    "Research summary only, not financial advice or a recommendation to buy "
    "or sell. Generated from market data and public headlines that "
    "may be delayed, incomplete, or wrong. Verify independently."
)

MAX_LEVELS = 4
MAX_HEADLINES = 5
MAX_WATCH_ITEMS = 4

# Phrases that turn research into an instruction to trade.
ADVICE_PATTERN = re.compile(
    r"\b(you should (buy|sell|short|go long|enter|exit)|"
    r"(buy|sell|short) (now|here|at)|"
    r"(enter|open) (a )?(long|short) position|"
    r"stop[- ]loss at|take[- ]profit at|target price of|"
    r"guaranteed|risk[- ]free|can't lose|cannot lose)\b",
    re.IGNORECASE,
)


class BriefWriter(Protocol):
    """Writes the narrative part of a brief from structured facts."""

    name: str

    def write(self, facts: dict[str, Any]) -> dict[str, Any]:
        """Return a mapping with headline, summary, and watch_items."""
        ...


def to_plain(value: Any) -> Any:
    """Convert dataclasses, models, and timestamps into JSON-friendly data."""
    if is_dataclass(value) and not isinstance(value, type):
        return to_plain(asdict(value))
    if hasattr(value, "model_dump"):
        return to_plain(value.model_dump())
    if isinstance(value, Mapping):
        return {str(key): to_plain(item) for key, item in value.items()}
    if isinstance(value, list | tuple | set):
        return [to_plain(item) for item in value]
    if isinstance(value, datetime | date):
        return value.isoformat()
    if hasattr(value, "item") and callable(value.item):
        try:
            return value.item()
        except (TypeError, ValueError):
            return str(value)
    return value


def _section_data(snapshot: Mapping[str, Any], name: str) -> Any:
    """Return a successful section's data as plain values, or None."""
    section = snapshot.get(name) or {}
    if section.get("status") != "ok" or section.get("data") is None:
        return None
    data = to_plain(section["data"])
    if name == "news_context":
        return normalize_news_items(data)
    return data if isinstance(data, dict) else None


def normalize_news_items(data: Any) -> list[dict[str, Any]] | None:
    """Flatten news context into one dict per headline.

    The service returns ``[{"article": {...}, "context": {...}}]`` while the
    news-context API returns ``{"data": [{...flat...}]}``; accept both.
    """
    items = data.get("data") if isinstance(data, dict) else data
    if not isinstance(items, list):
        return None
    flattened: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        if "article" in item or "context" in item:
            item = {**(item.get("article") or {}), **(item.get("context") or {})}
        flattened.append(item)
    return flattened


def extract_facts(snapshot: Mapping[str, Any]) -> dict[str, Any]:
    """Reduce a snapshot to the compact facts a brief is allowed to use."""
    symbol = str(snapshot["symbol"])
    market = get_market(symbol)
    instrument = get_provider_instrument(symbol)

    facts: dict[str, Any] = {
        "symbol": symbol,
        "market_name": market.name,
        "instrument_type": instrument.instrument_type,
        "provider_symbol": instrument.provider_symbol,
        "timeframe": snapshot.get("timeframe"),
        "unavailable_sections": [],
    }

    for name in (
        "bias",
        "support_resistance",
        "news_context",
        "news_safety",
        "data_quality",
    ):
        if _section_data(snapshot, name) is None:
            facts["unavailable_sections"].append(name)

    bias = _section_data(snapshot, "bias")
    if bias:
        facts["latest_close"] = bias.get("latest_close")
        facts["as_of"] = bias.get("as_of")
        facts["bias"] = bias.get("bias")
        facts["bias_score"] = bias.get("score")
        facts["bias_explanation"] = bias.get("explanation")
        facts["signals"] = [
            {
                "name": signal.get("name"),
                "value": signal.get("value"),
                "unit": signal.get("unit"),
                "direction": signal.get("direction"),
            }
            for signal in bias.get("signals") or []
        ]

    levels = _section_data(snapshot, "support_resistance")
    if levels:
        close = levels.get("latest_close") or facts.get("latest_close")
        facts.setdefault("latest_close", close)
        candidates = [
            level
            for level in levels.get("levels") or []
            if isinstance(level.get("price"), int | float)
        ]
        if close:
            candidates.sort(key=lambda level: abs(level["price"] - close))
        facts["key_levels"] = [
            {
                "kind": level.get("kind"),
                "price": round(float(level["price"]), 2),
                "touch_count": level.get("touch_count"),
                "distance_pct": (
                    round((level["price"] - close) / close * 100, 2) if close else None
                ),
            }
            for level in candidates[:MAX_LEVELS]
        ]

    news = _section_data(snapshot, "news_context")
    if news is not None:
        facts["headlines"] = [
            {
                "title": article.get("title"),
                "source": article.get("source"),
                "theme": article.get("theme"),
                "confidence": article.get("confidence"),
                "interpretation": article.get("interpretation"),
            }
            for article in news[:MAX_HEADLINES]
        ]

    safety = _section_data(snapshot, "news_safety")
    if safety:
        facts["review_required"] = bool(safety.get("review_required"))
        facts["safety_flags"] = list(safety.get("flags") or [])

    quality = _section_data(snapshot, "data_quality")
    if quality:
        facts["data_quality"] = quality.get("status")
        facts["data_quality_notes"] = list(quality.get("issues") or []) + list(
            quality.get("warnings") or []
        )

    return facts


def _fmt_price(value: Any) -> str:
    return f"{value:,.2f}" if isinstance(value, int | float) else "n/a"


class RuleBasedBriefWriter:
    """Deterministic writer used when no LLM is configured or it fails."""

    name = "rule_based"

    def write(self, facts: dict[str, Any]) -> dict[str, Any]:
        market = facts["market_name"]
        bias = facts.get("bias")
        close = _fmt_price(facts.get("latest_close"))

        if bias:
            headline = f"{market}: {bias} technical bias near {close}"
        else:
            headline = f"{market}: technical bias unavailable"

        parts = [
            f"{market} ({facts['provider_symbol']}, {facts['instrument_type']}) "
            f"last closed at {close}."
        ]
        if facts.get("bias_explanation"):
            parts.append(str(facts["bias_explanation"]))

        levels = facts.get("key_levels") or []
        supports = [lvl for lvl in levels if lvl["kind"] == "support"]
        resistances = [lvl for lvl in levels if lvl["kind"] == "resistance"]
        if supports:
            parts.append(
                f"Nearest support is around {_fmt_price(supports[0]['price'])}."
            )
        if resistances:
            parts.append(
                f"Nearest resistance is around {_fmt_price(resistances[0]['price'])}."
            )

        headlines = facts.get("headlines") or []
        if headlines:
            themes = sorted({h["theme"] for h in headlines if h.get("theme")})
            parts.append(
                f"{len(headlines)} recent headlines reviewed"
                + (f", mainly on {', '.join(themes[:3])}." if themes else ".")
            )
        else:
            parts.append("No fresh headlines were found for this market.")

        watch: list[str] = []
        for event in (facts.get("upcoming_events") or [])[:1]:
            hours = max(0, round(event["minutes_until"] / 60))
            watch.append(f"High-impact event: {event['title']} in about {hours}h")
        for level in levels[:2]:
            watch.append(
                f"Reaction at the {level['kind'].replace('_', ' ')} "
                f"near {_fmt_price(level['price'])}"
            )
        if facts.get("review_required"):
            watch.append("News flagged for manual review before relying on it")
        if facts.get("data_quality") not in (None, "good"):
            watch.append(f"Data quality is '{facts['data_quality']}'")

        return {
            "headline": headline,
            "summary": " ".join(parts),
            "watch_items": watch[:MAX_WATCH_ITEMS],
        }


SYSTEM_PROMPT = """You write a short pre-market research brief for a trader. \
Rules:
- Use ONLY the facts in the JSON you are given. Never invent prices, levels, \
events, or numbers.
- instrument_type says what was analyzed: "spot", "futures", or "index" (the \
cash index). Name it correctly using market_name and provider_symbol, and never \
describe spot or index data as futures or the other way round.
- Describe; do not instruct. Never tell the reader to buy, sell, short, enter, \
exit, or set stops or targets. No price predictions.
- If review_required is true or data_quality is not "good", say so plainly.
- If sections are unavailable, say what is missing instead of guessing.
- If upcoming_events lists high-impact economic releases, mention the nearest \
one as a volatility risk (no predictions about its outcome).
Respond with JSON only, matching exactly:
{"headline": "<max 90 chars>", "summary": "<3-5 sentences>", \
"watch_items": ["<max 4 short items>"]}"""


class GroqBriefWriter:
    """LLM writer backed by Groq through LangChain."""

    name = "llm"

    def __init__(self, api_key: str, model: str, timeout_seconds: float = 30) -> None:
        if not api_key or not model:
            raise ValueError("Groq API key and model are required.")
        self.model = model
        self._api_key = api_key
        self._timeout = timeout_seconds
        self._client: Any = None

    def _get_client(self) -> Any:
        if self._client is None:
            from langchain_groq import ChatGroq

            self._client = ChatGroq(
                api_key=self._api_key,
                model=self.model,
                temperature=0.2,
                timeout=self._timeout,
                max_retries=1,
            )
        return self._client

    def write(
        self, facts: dict[str, Any], system_prompt: str = SYSTEM_PROMPT
    ) -> dict[str, Any]:
        response = self._get_client().invoke(
            [
                ("system", system_prompt),
                ("human", json.dumps(facts, default=str)),
            ]
        )
        return parse_brief_json(str(response.content))


def parse_brief_json(text: str) -> dict[str, Any]:
    """Extract and validate the brief JSON object from model output."""
    match = re.search(r"\{.*\}", text, re.DOTALL)
    if not match:
        raise ValueError("Model output did not contain a JSON object.")

    data = json.loads(match.group(0))
    headline = data.get("headline")
    summary = data.get("summary")
    watch = data.get("watch_items") or []

    if not isinstance(headline, str) or not headline.strip():
        raise ValueError("Brief headline is missing.")
    if not isinstance(summary, str) or not summary.strip():
        raise ValueError("Brief summary is missing.")
    if not isinstance(watch, list) or not all(isinstance(w, str) for w in watch):
        raise ValueError("Brief watch_items must be a list of strings.")

    return {
        "headline": headline.strip()[:120],
        "summary": summary.strip()[:1500],
        "watch_items": [w.strip()[:200] for w in watch if w.strip()][:MAX_WATCH_ITEMS],
    }


def contains_trading_advice(brief: Mapping[str, Any]) -> bool:
    """Return whether the brief text reads like an instruction to trade."""
    text = " ".join(
        [str(brief.get("headline", "")), str(brief.get("summary", ""))]
        + [str(item) for item in brief.get("watch_items", [])]
    )
    return bool(ADVICE_PATTERN.search(text))


class DailyBriefService:
    """Create a daily brief from a research snapshot."""

    def __init__(
        self,
        snapshot_service: Any,
        writer: BriefWriter | None = None,
        fallback_writer: BriefWriter | None = None,
        events_provider: Any = None,
    ) -> None:
        self._snapshot_service = snapshot_service
        self._events_provider = events_provider
        self._fallback = fallback_writer or RuleBasedBriefWriter()
        self._writer = writer or self._fallback

    def create_brief(
        self,
        symbol: str,
        timeframe: str = "daily",
    ) -> dict[str, Any]:
        snapshot = self._snapshot_service.create_snapshot(
            symbol=symbol,
            timeframe=timeframe,
        )
        facts = extract_facts(snapshot)
        if self._events_provider is not None:
            try:
                facts["upcoming_events"] = list(self._events_provider())[:3]
            except Exception:
                logger.warning("Economic calendar unavailable for brief")

        writer_name = self._writer.name
        fallback_reason: str | None = None

        try:
            narrative = self._writer.write(facts)
            if contains_trading_advice(narrative):
                raise ValueError("Generated brief contained trading instructions.")
        except Exception as exc:
            if self._writer is self._fallback:
                raise
            logger.warning(
                "Brief writer failed; using rule-based fallback",
                extra={"symbol": symbol, "error_type": type(exc).__name__},
            )
            narrative = self._fallback.write(facts)
            writer_name = self._fallback.name
            fallback_reason = type(exc).__name__

        return {
            "symbol": facts["symbol"],
            "market_name": facts["market_name"],
            "instrument_type": facts["instrument_type"],
            "provider_symbol": facts["provider_symbol"],
            "timeframe": timeframe,
            "generated_at": datetime.now(UTC),
            "as_of": facts.get("as_of"),
            "latest_close": facts.get("latest_close"),
            "bias": facts.get("bias"),
            "headline": narrative["headline"],
            "summary": narrative["summary"],
            "watch_items": narrative["watch_items"],
            "key_levels": facts.get("key_levels", []),
            "review_required": facts.get("review_required", False),
            "data_quality": facts.get("data_quality"),
            "unavailable_sections": facts["unavailable_sections"],
            "upcoming_events": facts.get("upcoming_events", []),
            "writer": writer_name,
            "fallback_reason": fallback_reason,
            "disclaimer": BRIEF_DISCLAIMER,
        }
