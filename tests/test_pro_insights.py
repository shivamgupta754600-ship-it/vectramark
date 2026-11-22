"""Tests for positioning, volatility, seasonality, real yields, alerts, overview."""

import json
from datetime import UTC, datetime

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from vectramark.api.main import app
from vectramark.api.routes.pro import get_alert_service
from vectramark.application.alert_service import AlertService
from vectramark.application.overview_brief import (
    compact_facts,
    rule_based_overview,
    write_overview,
)
from vectramark.core.exceptions import ResearchError
from vectramark.domain.analytics.pro_analytics import (
    efficiency_ratio,
    period_returns,
    positioning_summary,
    seasonality,
    trend_regime,
    volatility_regime,
    volatility_summary,
)
from vectramark.infrastructure.macro.cftc_cot import CONTRACTS, CftcCotClient, build_url
from vectramark.infrastructure.macro.treasury_real_yields import parse_csv
from vectramark.infrastructure.market_data.twelve_data_provider import drop_weekends
from vectramark.infrastructure.storage.alert_store import AlertStore


def candles(close, start="2024-01-01") -> pd.DataFrame:
    close = np.asarray(close, dtype=float)
    index = pd.date_range(start, periods=len(close), freq="D", tz="UTC")
    return pd.DataFrame(
        {"Open": close, "High": close * 1.01, "Low": close * 0.99, "Close": close},
        index=index,
    )


# ---------- COT ----------


def cot_frame(nets) -> pd.DataFrame:
    dates = pd.date_range("2024-01-02", periods=len(nets), freq="7D", tz="UTC")
    return pd.DataFrame(
        {
            "date": dates,
            "open_interest": 100_000,
            "long": [50_000 + n for n in nets],
            "short": [50_000] * len(nets),
        }
    )


def test_positioning_index_and_crowding() -> None:
    summary = positioning_summary(cot_frame(list(range(0, 10_000, 100))))

    assert summary["net"] == 9_900
    assert summary["cot_index"] == 100.0
    assert summary["crowding"] == "crowded_long"
    assert summary["net_change_1w"] == 100
    assert summary["net_pct_open_interest"] == pytest.approx(9.9)
    assert len(summary["history"]) == 52

    low = positioning_summary(cot_frame(list(range(10_000, 0, -100))))
    assert low["crowding"] == "crowded_short"


def test_cot_url_filters_by_contract_code() -> None:
    url = build_url(CONTRACTS["GOLD"], weeks=10)

    assert "72hh-3qpy" in url
    assert "088691" in url
    assert "%24limit=10" in url


def test_cot_client_caches_and_falls_back(tmp_path) -> None:
    rows = [
        {
            "report_date_as_yyyy_mm_dd": f"2026-11-{d:02d}T00:00:00.000",
            "open_interest_all": "1000",
            "m_money_positions_long_all": str(600 + d),
            "m_money_positions_short_all": "400",
        }
        for d in (3, 10, 17)
    ]
    calls = {"n": 0}
    now = [0.0]

    def fetch(url: str) -> bytes:
        calls["n"] += 1
        if calls["n"] > 1:
            raise OSError("down")
        return json.dumps(rows).encode()

    client = CftcCotClient(cache_dir=tmp_path, fetcher=fetch, clock=lambda: now[0])
    contract, history = client.history("GOLD")
    assert contract.trader_label == "Managed money"
    assert list(history["long"]) == [603, 610, 617]  # sorted oldest first

    now[0] += 50_000  # past the 12h TTL; refresh fails, cached copy served
    _, again = client.history("GOLD")
    assert calls["n"] == 2
    assert len(again) == 3


def test_cot_client_without_data_raises(tmp_path) -> None:
    def fetch(url: str) -> bytes:
        raise OSError("down")

    with pytest.raises(ResearchError):
        CftcCotClient(cache_dir=tmp_path, fetcher=fetch).history("SILVER")


# ---------- Treasury ----------


def test_treasury_csv_parsing() -> None:
    payload = b'Date,"5 YR","10 YR"\n11/20/2026,2.53,2.77\n11/19/2026,2.64,N/A\n'
    series = parse_csv(payload)

    assert list(series.values) == [2.77]
    assert series.index[0] == pd.Timestamp("2026-11-20", tz="UTC")
    with pytest.raises(ResearchError):
        parse_csv(b"Date,Other\n11/20/2026,1\n")


# ---------- Volatility, regime, seasonality ----------


def test_volatility_summary_and_expected_move() -> None:
    rng = np.random.default_rng(2)
    close = 100 * np.exp(np.cumsum(rng.normal(0, 0.01, 400)))
    summary = volatility_summary(candles(close), implied_vol=20.0, implied_name="TEST")

    assert 10 < summary["realized_vol_20d"] < 25  # ~1%/day ≈ 16% annualised
    assert 0 <= summary["realized_vol_percentile_1y"] <= 100
    day = summary["expected_move"]["day"]
    assert day["low"] < summary["last_close"] < day["high"]
    assert summary["implied"]["day"]["move_pct"] == pytest.approx(
        20 / np.sqrt(252), rel=0.01
    )
    assert summary["expected_move"]["week"]["move"] > day["move"]


@pytest.mark.parametrize(
    ("pct", "label"),
    [
        (95, "extreme"),
        (75, "elevated"),
        (50, "normal"),
        (10, "calm"),
        (None, "unknown"),
    ],
)
def test_volatility_regime_labels(pct, label) -> None:
    assert volatility_regime(pct) == label


def test_trend_regime_detects_trend_and_range() -> None:
    up = pd.Series(np.linspace(100, 160, 120), index=candles([1] * 120).index)
    flat = pd.Series(100 + np.sin(np.arange(120)) * 2, index=up.index)

    assert trend_regime(up)["label"] == "trending_up"
    assert trend_regime(-up + 300)["label"] == "trending_down"
    assert trend_regime(flat)["label"] == "ranging"
    assert efficiency_ratio(up) == pytest.approx(1.0)


def test_seasonality_excludes_current_month() -> None:
    index = pd.date_range("2020-01-01", "2026-11-20", freq="D", tz="UTC")
    # Price rises only in December.
    increments = np.where(index.month == 12, 0.5, 0.0)
    close = pd.Series(100 + np.cumsum(increments), index=index)
    result = seasonality(close, today=pd.Timestamp("2026-11-20", tz="UTC"))

    december = result["months"][11]
    june = result["months"][5]
    assert december["avg_return_pct"] > 5
    assert december["win_rate_pct"] == 100
    assert june["avg_return_pct"] == 0
    assert result["months"][10]["years"] == 6  # Nov 2026 is in progress
    assert result["current_month"] == 11


def test_period_returns() -> None:
    close = pd.Series(
        np.linspace(100, 200, 400), index=candles([1] * 400, start="2025-01-01").index
    )
    returns = period_returns(close)

    assert returns["1d"] > 0
    assert returns["ytd"] > returns["1m"] > returns["1w"] > 0


def test_drop_weekends_removes_sunday_fragment() -> None:
    frame = candles([1, 2, 3], start="2026-11-20")  # Fri, Sat, Sun
    assert list(drop_weekends(frame)["Close"]) == [1]


# ---------- Alerts ----------


class FakePrices:
    def __init__(self) -> None:
        self.frame = candles([100, 101, 102], start="2026-11-18")

    def __call__(self, symbol: str) -> pd.DataFrame:
        return self.frame


@pytest.fixture
def alerts() -> tuple[AlertService, FakePrices]:
    prices = FakePrices()
    service = AlertService(
        AlertStore(":memory:"),
        prices,
        clock=lambda: datetime(2026, 11, 20, 12, 0, tzinfo=UTC),
    )
    return service, prices


def test_alert_direction_comes_from_current_price(alerts) -> None:
    service, _ = alerts
    above = service.create("GOLD_FUT", 110)
    below = service.create("GOLD_FUT", 95, note="support")

    assert above["direction"] == "above"
    assert below["direction"] == "below"
    assert below["note"] == "support"
    with pytest.raises(ValueError):
        service.create("GOLD_FUT", 102)


def test_alert_fires_only_on_fresh_cross(alerts) -> None:
    service, prices = alerts
    # Today's high (102 * 1.01 = 103.02) already exceeds 103 before creation.
    service.create("GOLD_FUT", 103)
    assert service.check() == []  # no instant trigger from earlier today

    nxt = candles([104], start="2026-11-21")
    prices.frame = pd.concat([prices.frame, nxt])
    fired = service.check()
    assert [a["price"] for a in fired] == [103]
    assert service.list("active") == []
    assert service.check() == []  # fires once


def test_alert_api() -> None:
    prices = FakePrices()
    service = AlertService(AlertStore(":memory:"), prices)
    app.dependency_overrides[get_alert_service] = lambda: service
    try:
        with TestClient(app) as client:
            created = client.post(
                "/api/v1/alerts", json={"symbol": "NAS100", "price": 120}
            )
            listed = client.get("/api/v1/alerts?status=active").json()
            bad = client.post("/api/v1/alerts", json={"symbol": "NOPE", "price": 1})
            removed = client.delete(f"/api/v1/alerts/{created.json()['id']}")
    finally:
        app.dependency_overrides.clear()

    assert created.status_code == 201
    assert created.json()["direction"] == "above"
    assert len(listed) == 1
    assert bad.status_code == 422
    assert removed.status_code == 204


# ---------- Overview brief ----------

OVERVIEW = {
    "markets": [
        {
            "symbol": "GOLD_FUT",
            "name": "Gold Futures",
            "instrument_type": "futures",
            "last": 3500,
            "returns": {"1d": -4.6, "1w": -9},
            "trend": {"label": "trending_down"},
            "volatility": {"regime": "elevated"},
            "bias": {"label": "bearish"},
            "positioning": {"crowding": "crowded_long"},
        },
        {
            "symbol": "DXY",
            "name": "US Dollar Index",
            "instrument_type": "index",
            "last": 104,
            "returns": {"1d": 0.3, "1w": 1},
            "trend": {"label": "trending_up"},
            "volatility": {"regime": "normal"},
            "bias": {"label": "bullish"},
        },
        {
            "symbol": "XAGUSD",
            "error": "ProviderUnavailableError",
            "name": "Silver Spot",
            "instrument_type": "spot",
        },
    ]
}


def test_rule_based_overview_mentions_leader_and_crowding() -> None:
    facts = compact_facts(OVERVIEW, [{"title": "CPI", "minutes_until": 125}])
    text = rule_based_overview(facts)

    assert len(facts["markets"]) == 2  # errored market skipped
    assert "Gold Futures" in text["headline"]
    assert "crowded long" in text["summary"]
    assert text["watch_items"][0].startswith("CPI in about 2h")


def test_overview_rejects_llm_trading_advice() -> None:
    class Advice:
        def write(self, facts, system_prompt=""):
            return {
                "headline": "Gold",
                "summary": "You should buy now.",
                "watch_items": [],
            }

    result = write_overview(OVERVIEW, [], Advice())
    assert result["writer"] == "rule_based"
