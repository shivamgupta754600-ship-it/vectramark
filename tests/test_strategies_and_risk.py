"""Tests for the strategy backtester and the prop-evaluation simulator."""

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from vectramark.api.dependencies import get_market_data_service
from vectramark.api.main import app
from vectramark.domain.risk.prop_eval import (
    EvalRules,
    TraderProfile,
    recommend,
    risk_sweep,
    simulate,
)
from vectramark.domain.strategies.backtest import BacktestConfig, run_backtest
from vectramark.domain.strategies.catalog import STRATEGIES


def candles(closes, spread=1.0) -> pd.DataFrame:
    closes = np.asarray(closes, dtype=float)
    index = pd.date_range("2024-01-01", periods=len(closes), freq="D", tz="UTC")
    return pd.DataFrame(
        {
            "Open": closes,
            "High": closes + spread,
            "Low": closes - spread,
            "Close": closes,
        },
        index=index,
    )


def one_signal(data: pd.DataFrame, at: int, side: str = "long") -> pd.DataFrame:
    sig = pd.DataFrame(
        False,
        index=data.index,
        columns=["long_entry", "long_exit", "short_entry", "short_exit"],
    )
    sig.iloc[at, sig.columns.get_loc(f"{side}_entry")] = True
    return sig


def test_entry_fills_next_open_and_target_hits() -> None:
    closes = [100.0] * 30 + [100.0 + i * 3 for i in range(1, 21)]
    data = candles(closes)
    result = run_backtest(
        data, one_signal(data, 29), BacktestConfig(stop_atr=1, take_profit_r=2)
    )

    trade = result["trades"][0]
    assert trade["entry_time"] == data.index[30].isoformat()  # bar after signal
    assert trade["entry_price"] == pytest.approx(data["Open"].iloc[30])
    assert trade["exit_reason"] == "target"
    assert trade["r_multiple"] == pytest.approx(2.0, abs=0.05)


def test_stop_wins_when_bar_touches_both() -> None:
    closes = [100.0] * 31
    data = candles(closes, spread=1.0)
    data.iloc[30, data.columns.get_loc("High")] = 200  # touches target
    data.iloc[30, data.columns.get_loc("Low")] = 1  # and stop
    result = run_backtest(
        data,
        one_signal(data, 29),
        BacktestConfig(stop_atr=1, take_profit_r=1, cost_bps=0),
    )

    assert result["trades"][0]["exit_reason"] == "stop"
    assert result["trades"][0]["r_multiple"] == pytest.approx(-1.0, abs=0.01)


def test_losing_trade_risks_configured_fraction() -> None:
    data = candles([100.0] * 30 + [100.0 - i * 0.5 for i in range(1, 11)])
    config = BacktestConfig(starting_balance=50_000, risk_pct=2, stop_atr=1, cost_bps=0)
    result = run_backtest(data, one_signal(data, 29), config)

    assert result["trades"][0]["exit_reason"] == "stop"
    assert result["trades"][0]["pnl"] == pytest.approx(-1_000, rel=0.02)
    assert result["metrics"]["final_balance"] == pytest.approx(49_000, rel=0.01)


def test_gap_through_stop_fills_at_open() -> None:
    data = candles([100.0] * 31 + [90.0] * 3)  # day 31 gaps far below the stop
    config = BacktestConfig(stop_atr=1, cost_bps=0)
    trade = run_backtest(data, one_signal(data, 29), config)["trades"][0]

    assert trade["exit_reason"] == "stop"
    assert trade["exit_price"] == pytest.approx(90.0)
    assert trade["r_multiple"] < -1  # worse than planned, like a real gap


def test_short_only_ignores_long_signals() -> None:
    data = candles([100.0] * 40)
    result = run_backtest(
        data, one_signal(data, 29, "long"), BacktestConfig(direction="short_only")
    )

    assert result["metrics"]["trades"] == 0


def test_invalid_config_is_rejected() -> None:
    data = candles([100.0] * 40)
    with pytest.raises(ValueError):
        run_backtest(data, one_signal(data, 29), BacktestConfig(risk_pct=50))


@pytest.mark.parametrize("strategy_id", sorted(STRATEGIES))
def test_every_strategy_produces_boolean_signals(strategy_id: str) -> None:
    rng = np.random.default_rng(1)
    data = candles(100 + rng.normal(0, 1, 400).cumsum())
    signals = STRATEGIES[strategy_id].signals(data)

    assert list(signals.columns) == [
        "long_entry",
        "long_exit",
        "short_entry",
        "short_exit",
    ]
    assert signals.fillna(False).astype(bool).shape == (400, 4)
    run_backtest(data, signals, BacktestConfig())  # must not raise


def test_strategy_endpoints() -> None:
    rng = np.random.default_rng(3)
    data = candles(1000 + rng.normal(0, 8, 600).cumsum())

    class FakeService:
        def fetch_and_store(self, symbol, period="1y", interval="1d"):
            return data

    app.dependency_overrides[get_market_data_service] = lambda: FakeService()
    try:
        with TestClient(app) as client:
            listing = client.get("/api/v1/strategies").json()
            ok = client.get("/api/v1/strategies/donchian_breakout/backtest/GOLD_FUT")
            missing = client.get("/api/v1/strategies/nope/backtest/GOLD_FUT")
    finally:
        app.dependency_overrides.clear()

    assert {s["id"] for s in listing} == set(STRATEGIES)
    assert ok.status_code == 200
    body = ok.json()
    assert {"metrics", "equity_curve", "trades", "disclaimer"} <= body.keys()
    assert missing.status_code == 404


def test_certain_winner_passes_and_certain_loser_fails() -> None:
    rules = EvalRules(min_trading_days=0)
    winner = simulate(
        rules, TraderProfile(win_rate=0.99, reward_risk=3), simulations=500
    )
    loser = simulate(
        rules, TraderProfile(win_rate=0.01, reward_risk=1), simulations=500
    )

    assert winner["pass_rate"] > 0.95
    assert loser["pass_rate"] < 0.01
    assert loser["fail_drawdown_rate"] + loser["fail_daily_loss_rate"] > 0.95


def test_daily_loss_limit_is_enforced() -> None:
    rules = EvalRules(max_daily_loss_pct=2, max_drawdown_pct=20)
    trader = TraderProfile(win_rate=0.05, reward_risk=1, risk_pct=1.5, trades_per_day=4)
    result = simulate(rules, trader, simulations=500)

    assert result["fail_daily_loss_rate"] > 0.5


def test_personal_daily_stop_reduces_daily_breaches() -> None:
    rules = EvalRules(max_daily_loss_pct=3, max_drawdown_pct=10)
    base = TraderProfile(win_rate=0.4, reward_risk=2, risk_pct=1, trades_per_day=5)
    disciplined = TraderProfile(
        win_rate=0.4, reward_risk=2, risk_pct=1, trades_per_day=5, daily_stop_pct=2
    )

    reckless = simulate(rules, base, simulations=2000)
    careful = simulate(rules, disciplined, simulations=2000)

    assert careful["fail_daily_loss_rate"] < reckless["fail_daily_loss_rate"]


def test_min_trading_days_delays_pass() -> None:
    rules = EvalRules(profit_target_pct=1, min_trading_days=10)
    result = simulate(
        rules, TraderProfile(win_rate=0.99, reward_risk=3), simulations=300
    )

    assert result["median_days_to_pass"] == 10


def test_negative_expectancy_has_no_trade_estimate() -> None:
    result = simulate(
        EvalRules(), TraderProfile(win_rate=0.3, reward_risk=1), simulations=200
    )

    assert result["expectancy_r"] < 0
    assert result["trades_to_target_estimate"] is None


def test_sweep_and_recommendation_prefer_lower_risk_on_ties() -> None:
    sweep = risk_sweep(
        EvalRules(), TraderProfile(win_rate=0.5, reward_risk=2), simulations=300
    )
    pick = recommend(sweep)

    assert len(sweep) == 9
    assert pick is not None
    best = max(row["pass_rate"] for row in sweep)
    assert pick["pass_rate"] >= best - 0.02
    assert recommend([{"risk_pct": 1, "pass_rate": 0.0}]) is None


def test_prop_eval_endpoint() -> None:
    with TestClient(app) as client:
        presets = client.get("/api/v1/risk/prop-eval/presets").json()
        response = client.post(
            "/api/v1/risk/prop-eval/simulate",
            json={"trader": {"win_rate": 0.5, "reward_risk": 1.5}, "simulations": 500},
        )
        bad = client.post(
            "/api/v1/risk/prop-eval/simulate", json={"trader": {"win_rate": 2}}
        )

    assert "two_step_phase_1" in presets
    assert response.status_code == 200
    body = response.json()
    assert 0 <= body["result"]["pass_rate"] <= 1
    assert len(body["risk_sweep"]) == 9
    assert body["disclaimer"]
    assert bad.status_code == 422
