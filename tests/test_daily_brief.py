"""Tests for the daily brief service and API endpoint."""

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient

from vectramark.api.analytics_dependencies import get_daily_brief_service
from vectramark.api.main import app
from vectramark.application.daily_brief_service import (
    DailyBriefService,
    contains_trading_advice,
    extract_facts,
    parse_brief_json,
)


@dataclass(frozen=True)
class FakeBias:
    latest_close: float
    as_of: datetime
    bias: str
    score: int
    explanation: str
    signals: tuple[dict[str, Any], ...]


def ok(data: Any) -> dict[str, Any]:
    return {"status": "ok", "generated_at": datetime.now(UTC), "data": data}


def failed() -> dict[str, Any]:
    return {"status": "error", "generated_at": datetime.now(UTC), "data": None}


def make_snapshot(symbol: str = "GOLD_FUT", **overrides: Any) -> dict[str, Any]:
    snapshot = {
        "symbol": symbol,
        "timeframe": "daily",
        "bias": ok(
            FakeBias(
                latest_close=3515.4,
                as_of=datetime(2026, 11, 20, tzinfo=UTC),
                bias="bearish",
                score=-5,
                explanation="Bearish bias: net score of -5.",
                signals=(
                    {
                        "name": "rsi14",
                        "value": 21.6,
                        "unit": "index",
                        "direction": "bearish",
                    },
                ),
            )
        ),
        "support_resistance": ok(
            {
                "latest_close": 3515.4,
                "levels": [
                    {"kind": "resistance", "price": 4095.0, "touch_count": 4},
                    {"kind": "support", "price": 3400.0, "touch_count": 2},
                    {"kind": "resistance", "price": 3600.0, "touch_count": 3},
                ],
            }
        ),
        "news_context": ok(
            {
                "data": [
                    {
                        "title": "Gold slides as rate-hike bets rise",
                        "source": "Reuters",
                        "theme": "interest_rates",
                        "confidence": "high",
                        "interpretation": "Higher rates weigh on gold.",
                    }
                ]
            }
        ),
        "news_safety": ok({"review_required": False, "flags": []}),
        "data_quality": ok({"status": "good", "issues": [], "warnings": []}),
    }
    snapshot.update(overrides)
    return snapshot


class FakeSnapshotService:
    def __init__(self, snapshot: dict[str, Any]) -> None:
        self.snapshot = snapshot
        self.calls: list[tuple[str, str]] = []

    def create_snapshot(self, symbol: str, timeframe: str = "daily") -> dict:
        self.calls.append((symbol, timeframe))
        return self.snapshot


class FakeWriter:
    name = "llm"

    def __init__(self, result: dict[str, Any] | Exception) -> None:
        self.result = result
        self.facts: dict[str, Any] | None = None

    def write(self, facts: dict[str, Any]) -> dict[str, Any]:
        self.facts = facts
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


def test_facts_identify_futures_instrument_not_spot() -> None:
    facts = extract_facts(make_snapshot())

    assert facts["instrument_type"] == "futures"
    assert facts["provider_symbol"] == "GC=F"
    assert facts["market_name"] == "Gold Futures"


@pytest.mark.parametrize(
    ("symbol", "instrument_type", "provider_symbol"),
    [("XAUUSD", "spot", "XAU/USD"), ("NAS100", "index", "^NDX")],
)
def test_facts_identify_spot_and_index(
    symbol: str, instrument_type: str, provider_symbol: str
) -> None:
    facts = extract_facts(make_snapshot(symbol))

    assert facts["instrument_type"] == instrument_type
    assert facts["provider_symbol"] == provider_symbol


def test_facts_order_levels_by_distance_from_price() -> None:
    facts = extract_facts(make_snapshot())

    prices = [level["price"] for level in facts["key_levels"]]
    assert prices == [3600.0, 3400.0, 4095.0]
    assert facts["key_levels"][0]["distance_pct"] == pytest.approx(2.41, abs=0.01)


def test_facts_accept_service_shaped_news_items() -> None:
    news = ok(
        [
            {
                "article": {"title": "Gold slides", "source": "Reuters"},
                "context": {"theme": "interest_rates", "confidence": "high"},
            }
        ]
    )
    facts = extract_facts(make_snapshot(news_context=news))

    assert facts["headlines"][0]["title"] == "Gold slides"
    assert facts["headlines"][0]["theme"] == "interest_rates"
    assert "news_context" not in facts["unavailable_sections"]


def test_empty_news_is_not_reported_unavailable() -> None:
    facts = extract_facts(make_snapshot(news_context=ok([])))

    assert facts["headlines"] == []
    assert facts["unavailable_sections"] == []


def test_facts_record_unavailable_sections() -> None:
    facts = extract_facts(make_snapshot(news_context=failed()))

    assert facts["unavailable_sections"] == ["news_context"]
    assert "headlines" not in facts


def test_rule_based_brief_when_no_llm_configured() -> None:
    service = DailyBriefService(FakeSnapshotService(make_snapshot()))

    brief = service.create_brief("GOLD_FUT")

    assert brief["writer"] == "rule_based"
    assert "bearish" in brief["headline"]
    assert "GC=F" in brief["summary"]
    assert "futures" in brief["summary"]
    assert brief["disclaimer"]
    assert not contains_trading_advice(brief)


def test_llm_brief_is_used_when_valid() -> None:
    writer = FakeWriter(
        {
            "headline": "Gold futures under pressure",
            "summary": "Gold futures closed near 3,515 with a bearish bias.",
            "watch_items": ["Resistance near 3,600"],
        }
    )
    service = DailyBriefService(FakeSnapshotService(make_snapshot()), writer=writer)

    brief = service.create_brief("GOLD_FUT", timeframe="weekly")

    assert brief["writer"] == "llm"
    assert brief["headline"] == "Gold futures under pressure"
    assert brief["fallback_reason"] is None
    assert writer.facts is not None and writer.facts["provider_symbol"] == "GC=F"


def test_llm_failure_falls_back_to_rule_based() -> None:
    writer = FakeWriter(TimeoutError("slow"))
    service = DailyBriefService(FakeSnapshotService(make_snapshot()), writer=writer)

    brief = service.create_brief("GOLD_FUT")

    assert brief["writer"] == "rule_based"
    assert brief["fallback_reason"] == "TimeoutError"


def test_llm_trading_advice_is_rejected() -> None:
    writer = FakeWriter(
        {
            "headline": "Gold is oversold",
            "summary": "You should buy now before it bounces.",
            "watch_items": [],
        }
    )
    service = DailyBriefService(FakeSnapshotService(make_snapshot()), writer=writer)

    brief = service.create_brief("GOLD_FUT")

    assert brief["writer"] == "rule_based"
    assert brief["fallback_reason"] == "ValueError"
    assert "buy now" not in brief["summary"].lower()


def test_review_and_quality_warnings_surface_in_watch_items() -> None:
    snapshot = make_snapshot(
        news_safety=ok({"review_required": True, "flags": ["uncertain_news"]}),
        data_quality=ok({"status": "warning", "issues": [], "warnings": ["stale"]}),
    )
    brief = DailyBriefService(FakeSnapshotService(snapshot)).create_brief("GOLD_FUT")

    assert brief["review_required"] is True
    joined = " ".join(brief["watch_items"])
    assert "manual review" in joined
    assert "warning" in joined


@pytest.mark.parametrize(
    "text",
    [
        "Enter a long position above 3,600.",
        "Set a stop-loss at 3,400.",
        "This is a risk-free setup.",
    ],
)
def test_advice_detection(text: str) -> None:
    assert contains_trading_advice({"headline": "", "summary": text})


def test_parse_brief_json_accepts_wrapped_output() -> None:
    parsed = parse_brief_json(
        'Here you go:\n{"headline": "H", "summary": "S", "watch_items": ["a", " "]}'
    )

    assert parsed == {"headline": "H", "summary": "S", "watch_items": ["a"]}


def test_parse_brief_json_rejects_missing_summary() -> None:
    with pytest.raises(ValueError):
        parse_brief_json('{"headline": "H", "watch_items": []}')


def test_brief_endpoint_returns_futures_brief() -> None:
    fake = FakeSnapshotService(make_snapshot("NASDAQ100"))
    app.dependency_overrides[get_daily_brief_service] = lambda: DailyBriefService(fake)
    try:
        with TestClient(app) as client:
            response = client.get("/api/v1/analytics/brief/NASDAQ100?timeframe=weekly")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["symbol"] == "NASDAQ100"
    assert payload["provider_symbol"] == "NQ=F"
    assert payload["instrument_type"] == "futures"
    assert payload["writer"] == "rule_based"
    assert fake.calls == [("NASDAQ100", "weekly")]


def test_brief_endpoint_rejects_unknown_symbol() -> None:
    with TestClient(app) as client:
        response = client.get("/api/v1/analytics/brief/BTCUSD")

    assert response.status_code == 422
