"""Bar-by-bar backtester with ATR stops and fixed-fractional risk sizing.

Conventions (chosen to avoid flattering results):

* Signals are read on bar ``t``'s close; orders fill at bar ``t+1``'s open.
* The stop is ``stop_atr`` x ATR(14) from entry, measured at signal time.
* If a bar touches both stop and target, the stop is assumed to hit first.
* Gaps through the stop fill at the open, not at the stop price.
* Each trade risks ``risk_pct`` of current equity; costs are charged on
  entry and exit notional.
* One position at a time; an open position at the end is closed at the
  last close and marked as such.
"""

from dataclasses import asdict, dataclass
from typing import Literal

import numpy as np
import pandas as pd

from vectramark.domain.analytics.market_insights import calculate_atr

Direction = Literal["long_only", "short_only", "both"]


@dataclass(frozen=True)
class BacktestConfig:
    starting_balance: float = 100_000.0
    risk_pct: float = 1.0
    stop_atr: float = 2.0
    take_profit_r: float | None = 2.0
    direction: Direction = "both"
    cost_bps: float = 2.0

    def validate(self) -> None:
        if not 1_000 <= self.starting_balance <= 100_000_000:
            raise ValueError("starting_balance must be between 1,000 and 100,000,000.")
        if not 0.05 <= self.risk_pct <= 10:
            raise ValueError("risk_pct must be between 0.05 and 10.")
        if not 0.25 <= self.stop_atr <= 10:
            raise ValueError("stop_atr must be between 0.25 and 10.")
        if self.take_profit_r is not None and not 0.25 <= self.take_profit_r <= 20:
            raise ValueError("take_profit_r must be between 0.25 and 20.")
        if not 0 <= self.cost_bps <= 100:
            raise ValueError("cost_bps must be between 0 and 100.")


@dataclass(frozen=True)
class Trade:
    side: Literal["long", "short"]
    entry_time: str
    entry_price: float
    exit_time: str
    exit_price: float
    stop_price: float
    target_price: float | None
    exit_reason: Literal["stop", "target", "signal", "end_of_data"]
    r_multiple: float
    pnl: float
    bars_held: int


def run_backtest(
    data: pd.DataFrame, signals: pd.DataFrame, config: BacktestConfig
) -> dict:
    config.validate()
    frame = data[["Open", "High", "Low", "Close"]].astype(float).copy()
    frame["atr"] = calculate_atr(frame, 14)
    sig = signals.reindex(frame.index).fillna(False).astype(bool)

    allow_long = config.direction in ("long_only", "both")
    allow_short = config.direction in ("short_only", "both")
    cost_rate = config.cost_bps / 10_000

    equity = config.starting_balance
    equity_curve: list[tuple[pd.Timestamp, float]] = []
    trades: list[Trade] = []
    position: dict | None = None
    index = frame.index
    opens, highs, lows, closes, atrs = (
        frame[c].to_numpy() for c in ("Open", "High", "Low", "Close", "atr")
    )

    def close_position(i: int, price: float, reason: str) -> None:
        nonlocal equity, position
        assert position is not None
        sign = 1 if position["side"] == "long" else -1
        units = position["units"]
        gross = sign * (price - position["entry"]) * units
        costs = cost_rate * units * (position["entry"] + price)
        pnl = gross - costs
        equity += pnl
        trades.append(
            Trade(
                side=position["side"],
                entry_time=index[position["i"]].isoformat(),
                entry_price=round(position["entry"], 6),
                exit_time=index[i].isoformat(),
                exit_price=round(price, 6),
                stop_price=round(position["stop"], 6),
                target_price=None
                if position["target"] is None
                else round(position["target"], 6),
                exit_reason=reason,  # type: ignore[arg-type]
                r_multiple=round(pnl / position["risk_cash"], 3),
                pnl=round(pnl, 2),
                bars_held=i - position["i"],
            )
        )
        position = None

    for i in range(1, len(frame)):
        prev = i - 1
        # 1) Act on yesterday's signals at today's open.
        if position is not None:
            exit_key = "long_exit" if position["side"] == "long" else "short_exit"
            if sig[exit_key].iloc[prev]:
                close_position(i, opens[i], "signal")

        if (
            position is None
            and np.isfinite(atrs[prev])
            and atrs[prev] > 0
            and equity > 0
        ):
            side = None
            if allow_long and sig["long_entry"].iloc[prev]:
                side = "long"
            elif allow_short and sig["short_entry"].iloc[prev]:
                side = "short"
            if side:
                entry = opens[i]
                distance = config.stop_atr * atrs[prev]
                sign = 1 if side == "long" else -1
                risk_cash = equity * config.risk_pct / 100
                position = {
                    "side": side,
                    "i": i,
                    "entry": entry,
                    "stop": entry - sign * distance,
                    "target": (
                        entry + sign * distance * config.take_profit_r
                        if config.take_profit_r
                        else None
                    ),
                    "units": risk_cash / distance,
                    "risk_cash": risk_cash,
                }

        # 2) Check stop and target inside today's bar.
        if position is not None:
            long = position["side"] == "long"
            stop, target = position["stop"], position["target"]
            stop_hit = lows[i] <= stop if long else highs[i] >= stop
            target_hit = target is not None and (
                highs[i] >= target if long else lows[i] <= target
            )
            if stop_hit:
                gapped = opens[i] < stop if long else opens[i] > stop
                close_position(
                    i, opens[i] if gapped and position["i"] != i else stop, "stop"
                )
            elif target_hit:
                close_position(i, target, "target")

        # 3) Mark to market.
        marked = equity
        if position is not None:
            sign = 1 if position["side"] == "long" else -1
            marked += sign * (closes[i] - position["entry"]) * position["units"]
        equity_curve.append((index[i], marked))

    if position is not None:
        close_position(len(frame) - 1, closes[-1], "end_of_data")
        equity_curve[-1] = (index[-1], equity)

    return summarize(frame, trades, equity_curve, config)


def summarize(
    frame: pd.DataFrame,
    trades: list[Trade],
    equity_curve: list[tuple[pd.Timestamp, float]],
    config: BacktestConfig,
) -> dict:
    curve = pd.Series({t: v for t, v in equity_curve}, dtype=float)
    start = config.starting_balance
    final = float(curve.iloc[-1]) if not curve.empty else start
    peak = curve.cummax()
    drawdown = (curve / peak - 1) * 100 if not curve.empty else pd.Series(dtype=float)
    daily_returns = curve.pct_change().dropna()

    r = np.array([t.r_multiple for t in trades], dtype=float)
    wins = r[r > 0]
    losses = r[r <= 0]
    gross_win = float(sum(t.pnl for t in trades if t.pnl > 0))
    gross_loss = float(-sum(t.pnl for t in trades if t.pnl <= 0))
    years = max((frame.index[-1] - frame.index[0]).days / 365.25, 1 / 365.25)
    months = years * 12

    first_close, last_close = (
        float(frame["Close"].iloc[0]),
        float(frame["Close"].iloc[-1]),
    )
    sharpe = (
        float(daily_returns.mean() / daily_returns.std() * np.sqrt(252))
        if len(daily_returns) > 2 and daily_returns.std() > 0
        else None
    )

    metrics = {
        "trades": len(trades),
        "win_rate_pct": round(len(wins) / len(r) * 100, 1) if len(r) else None,
        "avg_win_r": round(float(wins.mean()), 2) if len(wins) else None,
        "avg_loss_r": round(float(losses.mean()), 2) if len(losses) else None,
        "expectancy_r": round(float(r.mean()), 3) if len(r) else None,
        "profit_factor": round(gross_win / gross_loss, 2) if gross_loss > 0 else None,
        "total_return_pct": round((final / start - 1) * 100, 2),
        "cagr_pct": round(((final / start) ** (1 / years) - 1) * 100, 2)
        if final > 0
        else None,
        "max_drawdown_pct": round(float(drawdown.min()), 2) if len(drawdown) else 0.0,
        "sharpe": round(sharpe, 2) if sharpe is not None else None,
        "best_trade_r": round(float(r.max()), 2) if len(r) else None,
        "worst_trade_r": round(float(r.min()), 2) if len(r) else None,
        "avg_bars_held": round(float(np.mean([t.bars_held for t in trades])), 1)
        if trades
        else None,
        "trades_per_month": round(len(trades) / months, 2) if months > 0 else None,
        "max_consecutive_losses": _max_streak(r <= 0),
        "buy_and_hold_pct": round((last_close / first_close - 1) * 100, 2),
        "final_balance": round(final, 2),
    }
    return {
        "metrics": metrics,
        "equity_curve": [
            {
                "time": t.isoformat(),
                "equity": round(v, 2),
                "drawdown_pct": round(float(d), 2),
            }
            for (t, v), d in zip(curve.items(), drawdown.to_numpy(), strict=False)
        ],
        "trades": [asdict(t) for t in trades],
        "config": asdict(config),
    }


def _max_streak(mask: np.ndarray) -> int:
    best = current = 0
    for flag in mask:
        current = current + 1 if flag else 0
        best = max(best, current)
    return best
