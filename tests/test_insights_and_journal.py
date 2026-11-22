"""Tests for market insights, the economic calendar, and the trade journal."""

import json
from datetime import UTC, datetime

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from vectramark.api.main import app
from vectramark.api.routes.journal import get_journal_service
from vectramark.application.journal_service import JournalService, enrich
from vectramark.application.market_insights_service import MarketInsightsService
from vectramark.core.exceptions import ResearchError
from vectramark.domain.analytics.market_insights import (
    basis,
    confluence_summary,
    indicator_frame,
    multi_timeframe_confluence,
    rolling_correlation,
)
from vectramark.infrastructure.calendar.forexfactory_calendar import (
    ForexFactoryCalendar,
    parse_events,
)
from vectramark.infrastructure.storage.journal_store import JournalStore

CALENDAR = json.dumps(
    [
        {
            "title": "CPI m/m",
            "country": "USD",
            "date": "2026-11-24T08:30:00-05:00",
            "impact": "High",
            "forecast": "0.3%",
            "previous": "0.2%",
        },
        {
            "title": "Retail Sales",
            "country": "USD",
            "date": "2026-11-20T08:30:00-05:00",
            "impact": "High",
            "forecast": "",
            "previous": "0.5%",
        },
        {
            "title": "BOJ Speech",
            "country": "JPY",
            "date": "2026-11-24T01:00:00-05:00",
            "impact": "Medium",
            "forecast": "",
            "previous": "",
        },
        {"title": "Bad row", "country": "USD", "date": "not a date", "impact": "High"},
    ]
).encode()


def daily(values, start="2020-01-01") -> pd.Series:
    index = pd.date_range(start, periods=len(values), freq="D", tz="UTC")
    return pd.Series(values, index=index, dtype=float)


# ---------- Calendar ----------


def test_calendar_parses_to_utc_and_skips_bad_rows() -> None:
    events = parse_events(CALENDAR)

    assert len(events) == 3
    cpi = next(e for e in events if e.title == "CPI m/m")
    assert cpi.time == datetime(2026, 11, 24, 13, 30, tzinfo=UTC)
    assert cpi.forecast == "0.3%"
    assert next(e for e in events if e.title == "Retail Sales").forecast is None


def test_calendar_caches_and_serves_stale_copy_on_failure(tmp_path) -> None:
    calls = {"n": 0}
    now = [1_000_000.0]

    def fetch() -> bytes:
        calls["n"] += 1
        if calls["n"] > 1:
            raise OSError("down")
        return CALENDAR

    calendar = ForexFactoryCalendar(
        cache_dir=tmp_path, fetcher=fetch, clock=lambda: now[0]
    )
    calendar.events()
    calendar.events()
    assert calls["n"] == 1  # cached

    now[0] += 4000  # past TTL; refresh fails, cached copy still served
    events, _ = calendar.events()
    assert calls["n"] == 2
    assert len(events) == 3


def test_calendar_without_any_copy_raises(tmp_path) -> None:
    def fetch() -> bytes:
        raise OSError("down")

    with pytest.raises(ResearchError):
        ForexFactoryCalendar(cache_dir=tmp_path, fetcher=fetch).events()


def test_calendar_filters_and_flags_next_high_impact(tmp_path) -> None:
    service = MarketInsightsService(
        market_data_service=None,  # type: ignore[arg-type]
        calendar=ForexFactoryCalendar(cache_dir=tmp_path, fetcher=lambda: CALENDAR),
    )
    now = datetime(2026, 11, 22, 12, 0, tzinfo=UTC)
    result = service.calendar(now=now)

    assert [e["title"] for e in result["events"]] == ["Retail Sales", "CPI m/m"]
    assert result["events"][0]["status"] == "past"
    assert result["next_high_impact"]["title"] == "CPI m/m"
    assert result["note"] is None


# ---------- Insights ----------


def test_indicator_frame_columns_and_warmup() -> None:
    rng = np.random.default_rng(0)
    close = 100 + rng.normal(0, 1, 300).cumsum()
    data = pd.DataFrame(
        {"Open": close, "High": close + 1, "Low": close - 1, "Close": close},
        index=daily(close).index,
    )
    frame = indicator_frame(data)

    assert {"ema20", "ema200", "bb_upper", "rsi14", "macd", "atr14"} <= set(frame)
    assert frame["ema200"].iloc[:199].isna().all()
    assert (frame["bb_upper"].dropna() >= frame["bb_lower"].dropna()).all()


def test_confluence_on_steady_uptrend_is_bullish_everywhere() -> None:
    close = daily(np.linspace(100, 300, 1800) + np.sin(np.arange(1800)) * 0.5)
    rows = multi_timeframe_confluence(close)

    assert [r.timeframe for r in rows] == ["daily", "weekly", "monthly"]
    assert all(r.bias == "bullish" for r in rows)
    assert confluence_summary(rows) == "All 3 timeframes lean bullish."


def test_correlation_and_basis_align_on_shared_dates() -> None:
    rng = np.random.default_rng(5)
    base = 100 + rng.normal(0, 1, 120).cumsum()
    a = daily(base)
    inverse = daily(200 - base)
    assert rolling_correlation(a, inverse, 90) < -0.9

    spot = daily([10.0, 11.0, 12.0])
    futures = daily([10.5, 11.5], start="2020-01-02")
    gap = basis(spot, futures)
    assert gap["basis"] == pytest.approx(-0.5)  # latest shared day: 11.5 vs 12
    assert gap["spot_close"] == 12.0
    assert gap["futures_close"] == 11.5


# ---------- Journal ----------


@pytest.fixture
def journal() -> JournalService:
    return JournalService(JournalStore(":memory:"))


def test_long_trade_pnl_and_r(journal: JournalService) -> None:
    trade = journal.add(
        {
            "symbol": "gold_fut",
            "side": "long",
            "entry_time": "2026-11-18T14:00:00",
            "entry_price": 3600,
            "stop_price": 3580,
            "quantity": 1,
            "point_value": 100,
            "exit_time": "2026-11-19T15:00:00",
            "exit_price": 3640,
            "fees": 10,
        }
    )

    assert trade["symbol"] == "GOLD_FUT"
    assert trade["market_type"] == "futures"
    assert trade["status"] == "closed"
    assert trade["pnl"] == pytest.approx(3990)
    assert trade["risk_amount"] == pytest.approx(2000)
    assert trade["r_multiple"] == pytest.approx(2.0, abs=0.01)
    assert trade["hold_hours"] == pytest.approx(25.0)


def test_short_trade_and_open_trade(journal: JournalService) -> None:
    short = enrich(
        {
            "side": "short",
            "entry_price": 100,
            "exit_price": 90,
            "exit_time": "2026-01-02T00:00:00",
            "entry_time": "2026-01-01T00:00:00",
            "stop_price": 105,
            "quantity": 2,
            "point_value": 1,
            "fees": 0,
            "tags": "breakout,a+",
        }
    )
    assert short["pnl"] == 20
    assert short["r_multiple"] == 2
    assert short["tags"] == ["breakout", "a+"]

    opened = journal.add(
        {
            "symbol": "XAUUSD",
            "side": "long",
            "entry_time": "2026-11-20T10:00:00",
            "entry_price": 3500,
            "quantity": 1,
        }
    )
    assert opened["status"] == "open"
    assert opened["market_type"] == "spot"
    assert opened["pnl"] is None


def test_exit_requires_both_price_and_time(journal: JournalService) -> None:
    with pytest.raises(ValueError):
        journal.add(
            {
                "symbol": "NAS100",
                "side": "long",
                "entry_time": "2026-11-20T10:00:00",
                "entry_price": 25000,
                "quantity": 1,
                "exit_price": 25100,
            }
        )


def test_stats_isolate_market_types(journal: JournalService) -> None:
    base = {
        "side": "long",
        "entry_time": "2026-11-10T10:00:00",
        "quantity": 1,
        "exit_time": "2026-11-11T10:00:00",
        "point_value": 1,
    }
    journal.add(
        {
            **base,
            "symbol": "XAUUSD",
            "entry_price": 100,
            "stop_price": 90,
            "exit_price": 120,
            "strategy": "Breakout",
        }
    )
    journal.add(
        {
            **base,
            "symbol": "GOLD_FUT",
            "entry_price": 100,
            "stop_price": 90,
            "exit_price": 90,
        }
    )
    journal.add(
        {
            **base,
            "symbol": "EURUSD",
            "market_type": "forex",
            "entry_price": 1.1,
            "exit_price": 1.2,
        }
    )

    stats = journal.stats()
    assert stats["overall"]["closed"] == 3
    assert stats["by"]["market_type"]["spot"]["net_pnl"] == 20
    assert stats["by"]["market_type"]["futures"]["win_rate_pct"] == 0
    assert stats["by"]["market_type"]["forex"]["trades"] == 1
    assert stats["by"]["strategy"]["Breakout"]["total_r"] == 2
    assert len(stats["equity_curve"]) == 3

    spot_only = journal.stats(market_type="spot")
    assert spot_only["overall"]["trades"] == 1
    assert [t["symbol"] for t in journal.list(market_type="futures")] == ["GOLD_FUT"]


def test_journal_api_crud() -> None:
    service = JournalService(JournalStore(":memory:"))
    app.dependency_overrides[get_journal_service] = lambda: service
    try:
        with TestClient(app) as client:
            created = client.post(
                "/api/v1/journal/trades",
                json={
                    "symbol": "NAS100",
                    "side": "short",
                    "entry_time": "2026-11-20T15:00:00",
                    "entry_price": 25100,
                    "stop_price": 25200,
                    "quantity": 2,
                    "tags": ["fade"],
                },
            )
            trade_id = created.json()["id"]
            closed = client.patch(
                f"/api/v1/journal/trades/{trade_id}",
                json={"exit_time": "2026-11-20T18:00:00", "exit_price": 24900},
            )
            listed = client.get("/api/v1/journal/trades?market_type=index").json()
            stats = client.get("/api/v1/journal/stats").json()
            bad = client.post(
                "/api/v1/journal/trades", json={"symbol": "X; DROP", "side": "long"}
            )
            deleted = client.delete(f"/api/v1/journal/trades/{trade_id}")
            missing = client.delete(f"/api/v1/journal/trades/{trade_id}")
    finally:
        app.dependency_overrides.clear()

    assert created.status_code == 201
    assert created.json()["market_type"] == "index"
    assert closed.json()["pnl"] == 400
    assert closed.json()["r_multiple"] == 2
    assert [t["id"] for t in listed] == [trade_id]
    assert stats["by"]["market_type"]["index"]["total_r"] == 2
    assert bad.status_code == 422
    assert deleted.status_code == 204
    assert missing.status_code == 404
