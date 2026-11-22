"""Educational rule-based strategies expressed as daily entry/exit signals.

Each strategy turns OHLC candles into four boolean columns evaluated on the
bar's close: ``long_entry``, ``long_exit``, ``short_entry``, ``short_exit``.
The backtester acts on them at the next bar's open, so no strategy can see
the bar it trades on.
"""

from collections.abc import Callable
from dataclasses import dataclass, field

import pandas as pd

from vectramark.domain.analytics.technical_indicators import (
    calculate_ema,
    calculate_rsi,
)


@dataclass(frozen=True)
class Strategy:
    id: str
    name: str
    style: str
    summary: str
    rules: tuple[str, ...]
    best_for: str
    risks: str
    signals: Callable[[pd.DataFrame], pd.DataFrame] = field(repr=False)


def _crossed_above(a: pd.Series, b: pd.Series) -> pd.Series:
    return (a > b) & (a.shift(1) <= b.shift(1))


def _crossed_below(a: pd.Series, b: pd.Series) -> pd.Series:
    return (a < b) & (a.shift(1) >= b.shift(1))


def ema_trend_signals(data: pd.DataFrame) -> pd.DataFrame:
    close = data["Close"]
    fast, slow, filter_ = (calculate_ema(close, n) for n in (20, 50, 200))
    up = _crossed_above(fast, slow)
    down = _crossed_below(fast, slow)
    return pd.DataFrame(
        {
            "long_entry": up & (close > filter_),
            "long_exit": down,
            "short_entry": down & (close < filter_),
            "short_exit": up,
        },
        index=data.index,
    )


def donchian_breakout_signals(data: pd.DataFrame) -> pd.DataFrame:
    close = data["Close"]
    upper = data["High"].rolling(20, min_periods=20).max().shift(1)
    lower = data["Low"].rolling(20, min_periods=20).min().shift(1)
    exit_low = data["Low"].rolling(10, min_periods=10).min().shift(1)
    exit_high = data["High"].rolling(10, min_periods=10).max().shift(1)
    return pd.DataFrame(
        {
            "long_entry": close > upper,
            "long_exit": close < exit_low,
            "short_entry": close < lower,
            "short_exit": close > exit_high,
        },
        index=data.index,
    )


def rsi_pullback_signals(data: pd.DataFrame) -> pd.DataFrame:
    close = data["Close"]
    rsi = calculate_rsi(close, 14)
    trend = calculate_ema(close, 200)
    return pd.DataFrame(
        {
            "long_entry": (rsi < 30) & (close > trend),
            "long_exit": rsi > 55,
            "short_entry": (rsi > 70) & (close < trend),
            "short_exit": rsi < 45,
        },
        index=data.index,
    )


def bollinger_reversion_signals(data: pd.DataFrame) -> pd.DataFrame:
    close = data["Close"]
    middle = close.rolling(20, min_periods=20).mean()
    deviation = close.rolling(20, min_periods=20).std(ddof=0)
    upper, lower = middle + 2 * deviation, middle - 2 * deviation
    return pd.DataFrame(
        {
            "long_entry": _crossed_above(close, lower),
            "long_exit": close >= middle,
            "short_entry": _crossed_below(close, upper),
            "short_exit": close <= middle,
        },
        index=data.index,
    )


STRATEGIES: dict[str, Strategy] = {
    s.id: s
    for s in (
        Strategy(
            id="ema_trend",
            name="EMA Trend Follower",
            style="Trend following",
            summary="Rides established trends when fast and slow averages cross "
            "in the direction of the long-term trend.",
            rules=(
                "Long when EMA 20 crosses above EMA 50 and price is above EMA 200.",
                "Short when EMA 20 crosses below EMA 50 and price is below EMA 200.",
                "Exit on the opposite cross, the ATR stop, or the profit target.",
            ),
            best_for="Strong, persistent trends such as multi-week gold moves.",
            risks="Many small losses in sideways markets (whipsaws).",
            signals=ema_trend_signals,
        ),
        Strategy(
            id="donchian_breakout",
            name="20-Day Breakout",
            style="Breakout",
            summary="Classic channel breakout: buys new 20-day highs, sells new "
            "20-day lows, and trails out on a 10-day channel.",
            rules=(
                "Long when the close breaks above the prior 20-day high.",
                "Short when the close breaks below the prior 20-day low.",
                "Exit when price closes through the opposite 10-day channel.",
            ),
            best_for="Volatility expansions after consolidation.",
            risks="False breakouts; win rate is usually below 45%.",
            signals=donchian_breakout_signals,
        ),
        Strategy(
            id="rsi_pullback",
            name="RSI Pullback in Trend",
            style="Mean reversion",
            summary="Buys oversold dips in an uptrend and sells overbought rallies "
            "in a downtrend.",
            rules=(
                "Long when RSI 14 drops below 30 while price is above EMA 200.",
                "Short when RSI 14 rises above 70 while price is below EMA 200.",
                "Exit when RSI recovers past 55 (long) or 45 (short).",
            ),
            best_for="Healthy trends with regular pullbacks.",
            risks="Catching a falling knife when the trend is actually breaking.",
            signals=rsi_pullback_signals,
        ),
        Strategy(
            id="bollinger_reversion",
            name="Bollinger Band Reversion",
            style="Mean reversion",
            summary="Fades closes back inside the Bollinger Bands, targeting a "
            "return to the 20-day average.",
            rules=(
                "Long when price closes back above the lower band.",
                "Short when price closes back below the upper band.",
                "Exit at the 20-day average, the ATR stop, or the target.",
            ),
            best_for="Range-bound markets.",
            risks="Strong trends can run along the band and hit stops repeatedly.",
            signals=bollinger_reversion_signals,
        ),
    )
}


def get_strategy(strategy_id: str) -> Strategy:
    try:
        return STRATEGIES[strategy_id]
    except KeyError as exc:
        raise ValueError("Unknown strategy.") from exc
