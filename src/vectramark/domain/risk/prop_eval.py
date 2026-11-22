"""Monte Carlo simulator for funded-account evaluations ("prop challenges").

Each simulated trader takes ``trades_per_day`` trades per trading day. Every
trade wins ``reward_risk`` R with probability ``win_rate`` and otherwise loses
1 R, where 1 R is ``risk_pct`` of the current balance. The run ends when:

* passed: balance reaches the profit target and ``min_trading_days`` are done
  (after hitting the target the trader stops risking capital);
* daily loss breach: equity falls ``max_daily_loss_pct`` of the starting
  balance below that day's opening balance;
* drawdown breach: equity falls below the drawdown floor, which is either
  static (start x (1 - max)) or trailing (peak x (1 - max), never above start);
* timeout: ``max_trading_days`` pass without reaching the target.

An optional personal daily stop ends the day early once the day's loss reaches
``daily_stop_pct``. This models the discipline rule most traders use to stay
clear of the firm's daily limit. Results are probabilities, not promises.
"""

from dataclasses import asdict, dataclass
from typing import Literal

import numpy as np

DrawdownType = Literal["static", "trailing"]


@dataclass(frozen=True)
class EvalRules:
    account_size: float = 100_000
    profit_target_pct: float = 10.0
    max_daily_loss_pct: float = 5.0
    max_drawdown_pct: float = 10.0
    drawdown_type: DrawdownType = "static"
    min_trading_days: int = 4
    max_trading_days: int = 60

    def validate(self) -> None:
        if not 1_000 <= self.account_size <= 10_000_000:
            raise ValueError("account_size must be between 1,000 and 10,000,000.")
        if not 0.5 <= self.profit_target_pct <= 50:
            raise ValueError("profit_target_pct must be between 0.5 and 50.")
        if not 0.5 <= self.max_daily_loss_pct <= 50:
            raise ValueError("max_daily_loss_pct must be between 0.5 and 50.")
        if not 1 <= self.max_drawdown_pct <= 50:
            raise ValueError("max_drawdown_pct must be between 1 and 50.")
        if not 0 <= self.min_trading_days <= 60:
            raise ValueError("min_trading_days must be between 0 and 60.")
        if not 1 <= self.max_trading_days <= 250:
            raise ValueError("max_trading_days must be between 1 and 250.")


@dataclass(frozen=True)
class TraderProfile:
    win_rate: float = 0.45
    reward_risk: float = 2.0
    risk_pct: float = 1.0
    trades_per_day: float = 2.0
    daily_stop_pct: float | None = None

    def validate(self) -> None:
        if not 0.01 <= self.win_rate <= 0.99:
            raise ValueError("win_rate must be between 0.01 and 0.99.")
        if not 0.1 <= self.reward_risk <= 20:
            raise ValueError("reward_risk must be between 0.1 and 20.")
        if not 0.05 <= self.risk_pct <= 10:
            raise ValueError("risk_pct must be between 0.05 and 10.")
        if not 0.2 <= self.trades_per_day <= 20:
            raise ValueError("trades_per_day must be between 0.2 and 20.")
        if self.daily_stop_pct is not None and not 0.1 <= self.daily_stop_pct <= 50:
            raise ValueError("daily_stop_pct must be between 0.1 and 50.")


PRESETS: dict[str, dict] = {
    "two_step_phase_1": {
        "name": "Two-step challenge, phase 1",
        "rules": asdict(
            EvalRules(
                profit_target_pct=10,
                max_daily_loss_pct=5,
                max_drawdown_pct=10,
                min_trading_days=4,
                max_trading_days=60,
            )
        ),
    },
    "two_step_phase_2": {
        "name": "Two-step challenge, phase 2",
        "rules": asdict(
            EvalRules(
                profit_target_pct=5,
                max_daily_loss_pct=5,
                max_drawdown_pct=10,
                min_trading_days=4,
                max_trading_days=60,
            )
        ),
    },
    "one_step_trailing": {
        "name": "One-step, trailing drawdown",
        "rules": asdict(
            EvalRules(
                profit_target_pct=10,
                max_daily_loss_pct=4,
                max_drawdown_pct=6,
                drawdown_type="trailing",
                min_trading_days=5,
                max_trading_days=90,
            )
        ),
    },
    "futures_style_trailing": {
        "name": "Futures-style, trailing drawdown",
        "rules": asdict(
            EvalRules(
                profit_target_pct=6,
                max_daily_loss_pct=2,
                max_drawdown_pct=4,
                drawdown_type="trailing",
                min_trading_days=5,
                max_trading_days=60,
            )
        ),
    },
}

RISK_SWEEP = (0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0)


def simulate(
    rules: EvalRules,
    trader: TraderProfile,
    simulations: int = 5000,
    seed: int | None = 7,
    sample_paths: int = 0,
) -> dict:
    """Vectorised Monte Carlo over ``simulations`` independent challenges."""
    rules.validate()
    trader.validate()
    if not 100 <= simulations <= 50_000:
        raise ValueError("simulations must be between 100 and 50,000.")

    rng = np.random.default_rng(seed)
    n = simulations
    start = rules.account_size
    target = start * (1 + rules.profit_target_pct / 100)
    daily_limit = start * rules.max_daily_loss_pct / 100
    risk = trader.risk_pct / 100
    personal_stop = (
        start * trader.daily_stop_pct / 100 if trader.daily_stop_pct else None
    )

    balance = np.full(n, start, dtype=float)
    peak = balance.copy()
    status = np.zeros(n, dtype=np.int8)  # 0 active, 1 pass, 2 daily, 3 dd, 4 timeout
    days_done = np.zeros(n, dtype=np.int32)
    target_hit = np.zeros(n, dtype=bool)
    end_day = np.zeros(n, dtype=np.int32)
    whole, fraction = divmod(trader.trades_per_day, 1)
    paths = np.full((min(sample_paths, n), rules.max_trading_days + 1), np.nan)
    if len(paths):
        paths[:, 0] = start

    for day in range(1, rules.max_trading_days + 1):
        active = status == 0
        if not active.any():
            break
        day_open = balance.copy()
        trading_today = active & ~target_hit
        trades_today = int(whole) + (rng.random(n) < fraction).astype(int)
        max_trades = int(trades_today.max()) if trading_today.any() else 0

        for k in range(max_trades):
            live = trading_today & (k < trades_today) & (status == 0)
            if personal_stop is not None:
                live &= (day_open - balance) < personal_stop
            if not live.any():
                break
            wins = rng.random(n) < trader.win_rate
            r = np.where(wins, trader.reward_risk, -1.0)
            balance = np.where(live, balance + balance * risk * r, balance)
            peak = np.maximum(peak, balance)

            floor = (
                np.full(n, start * (1 - rules.max_drawdown_pct / 100))
                if rules.drawdown_type == "static"
                else np.minimum(peak * (1 - rules.max_drawdown_pct / 100), start)
            )
            daily_breach = live & (day_open - balance >= daily_limit)
            dd_breach = live & ~daily_breach & (balance <= floor)
            status[daily_breach] = 2
            status[dd_breach] = 3
            end_day[daily_breach | dd_breach] = day
            target_hit |= live & (status == 0) & (balance >= target)

        still = status == 0
        days_done[still] = day
        passed = still & target_hit & (days_done >= rules.min_trading_days)
        status[passed] = 1
        end_day[passed] = day
        if len(paths):
            paths[:, day] = np.where(
                status[: len(paths)] == 0, balance[: len(paths)], np.nan
            )
            ended = (status[: len(paths)] != 0) & (end_day[: len(paths)] == day)
            paths[ended, day] = balance[: len(paths)][ended]

    timeout = status == 0
    status[timeout] = 4
    end_day[timeout] = rules.max_trading_days

    pass_days = end_day[status == 1]
    expectancy = trader.win_rate * trader.reward_risk - (1 - trader.win_rate)
    return {
        "pass_rate": round(float((status == 1).mean()), 4),
        "fail_daily_loss_rate": round(float((status == 2).mean()), 4),
        "fail_drawdown_rate": round(float((status == 3).mean()), 4),
        "timeout_rate": round(float((status == 4).mean()), 4),
        "median_days_to_pass": int(np.median(pass_days)) if len(pass_days) else None,
        "p25_days_to_pass": int(np.percentile(pass_days, 25))
        if len(pass_days)
        else None,
        "p75_days_to_pass": int(np.percentile(pass_days, 75))
        if len(pass_days)
        else None,
        "expectancy_r": round(expectancy, 3),
        "breakeven_win_rate": round(1 / (1 + trader.reward_risk), 4),
        "trades_to_target_estimate": (
            round(
                np.log(1 + rules.profit_target_pct / 100)
                / np.log(1 + risk * expectancy),
                1,
            )
            if expectancy > 0
            else None
        ),
        "simulations": n,
        "sample_paths": [
            [None if np.isnan(v) else round(float(v), 2) for v in row] for row in paths
        ],
    }


def risk_sweep(
    rules: EvalRules,
    trader: TraderProfile,
    simulations: int = 2000,
    seed: int | None = 11,
) -> list[dict]:
    """Pass probability across common risk-per-trade settings."""
    rows = []
    for risk in RISK_SWEEP:
        profile = TraderProfile(
            win_rate=trader.win_rate,
            reward_risk=trader.reward_risk,
            risk_pct=risk,
            trades_per_day=trader.trades_per_day,
            daily_stop_pct=trader.daily_stop_pct,
        )
        result = simulate(rules, profile, simulations=simulations, seed=seed)
        rows.append(
            {
                "risk_pct": risk,
                "pass_rate": result["pass_rate"],
                "fail_rate": round(
                    result["fail_daily_loss_rate"] + result["fail_drawdown_rate"], 4
                ),
                "timeout_rate": result["timeout_rate"],
                "median_days_to_pass": result["median_days_to_pass"],
            }
        )
    return rows


def recommend(sweep: list[dict]) -> dict | None:
    """Pick the risk with the best pass rate; prefer lower risk on near-ties."""
    if not sweep:
        return None
    best = max(row["pass_rate"] for row in sweep)
    if best <= 0:
        return None
    for row in sweep:  # ascending risk
        if row["pass_rate"] >= best - 0.02:
            return row
    return None
