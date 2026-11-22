"""Chart indicators, multi-timeframe confluence, and macro relationships."""

from dataclasses import dataclass

import numpy as np
import pandas as pd

from vectramark.domain.analytics.market_bias import calculate_market_bias
from vectramark.domain.analytics.technical_indicators import (
    calculate_ema,
    calculate_macd,
    calculate_rsi,
)


def calculate_atr(data: pd.DataFrame, window: int = 14) -> pd.Series:
    """Average true range using Wilder smoothing."""
    high, low, close = data["High"], data["Low"], data["Close"]
    previous_close = close.shift(1)
    true_range = pd.concat(
        [high - low, (high - previous_close).abs(), (low - previous_close).abs()],
        axis=1,
    ).max(axis=1)
    return true_range.ewm(alpha=1 / window, adjust=False, min_periods=window).mean()


def indicator_frame(data: pd.DataFrame) -> pd.DataFrame:
    """Compute the overlay and oscillator series the chart can display."""
    close = pd.to_numeric(data["Close"], errors="coerce")
    frame = pd.DataFrame(index=data.index)
    frame["ema20"] = calculate_ema(close, 20)
    frame["ema50"] = calculate_ema(close, 50)
    frame["ema200"] = calculate_ema(close, 200)

    middle = close.rolling(20, min_periods=20).mean()
    deviation = close.rolling(20, min_periods=20).std(ddof=0)
    frame["bb_upper"] = middle + 2 * deviation
    frame["bb_middle"] = middle
    frame["bb_lower"] = middle - 2 * deviation

    frame["rsi14"] = calculate_rsi(close, 14)
    macd = calculate_macd(close)
    frame["macd"] = macd["MACD"]
    frame["macd_signal"] = macd["MACD_signal"]
    frame["macd_histogram"] = macd["MACD_histogram"]
    frame["atr14"] = calculate_atr(data, 14)
    return frame


def series_points(frame: pd.DataFrame) -> dict[str, list[dict[str, object]]]:
    """Convert indicator columns into [{time, value}] lists without gaps."""
    result: dict[str, list[dict[str, object]]] = {}
    for column in frame.columns:
        values = frame[column].dropna()
        result[column] = [
            {"time": pd.Timestamp(index).isoformat(), "value": round(float(v), 6)}
            for index, v in values.items()
            if np.isfinite(v)
        ]
    return result


TIMEFRAME_RULES = {"daily": None, "weekly": "W-FRI", "monthly": "ME"}


@dataclass(frozen=True)
class ConfluenceRow:
    timeframe: str
    bars: int
    bias: str
    score: int
    max_score: int
    latest_close: float
    explanation: str


def resample_close(close: pd.Series, rule: str | None) -> pd.Series:
    if rule is None:
        return close
    return close.resample(rule).last().dropna()


def multi_timeframe_confluence(close: pd.Series) -> list[ConfluenceRow]:
    """Run the same bias rules on daily, weekly, and monthly candles."""
    rows: list[ConfluenceRow] = []
    for timeframe, rule in TIMEFRAME_RULES.items():
        series = resample_close(close, rule)
        try:
            result = calculate_market_bias(closing_prices=series, timeframe="daily")
        except ValueError as exc:
            rows.append(
                ConfluenceRow(
                    timeframe,
                    len(series),
                    "neutral",
                    0,
                    0,
                    float(series.iloc[-1]),
                    f"Not enough {timeframe} history: {exc}",
                )
            )
            continue
        available = sum(1 for s in result.signals if s.direction != "unavailable")
        rows.append(
            ConfluenceRow(
                timeframe=timeframe,
                bars=len(series),
                bias=result.bias,
                score=result.score,
                max_score=available,
                latest_close=float(result.latest_close),
                explanation=result.explanation,
            )
        )
    return rows


def confluence_summary(rows: list[ConfluenceRow]) -> str:
    biases = [row.bias for row in rows if row.max_score > 0]
    if not biases:
        return "Not enough history to compare timeframes."
    for side in ("bullish", "bearish"):
        count = biases.count(side)
        if count == len(biases):
            return f"All {count} timeframes lean {side}."
        if count >= 2:
            return f"{count} of {len(biases)} timeframes lean {side}."
    return "Timeframes disagree; no clear alignment."


def aligned_returns(a: pd.Series, b: pd.Series) -> pd.DataFrame:
    """Daily returns for two close series on shared calendar dates."""
    left = a.copy()
    right = b.copy()
    left.index = pd.DatetimeIndex(left.index).tz_convert("UTC").normalize()
    right.index = pd.DatetimeIndex(right.index).tz_convert("UTC").normalize()
    left = left[~left.index.duplicated(keep="last")]
    right = right[~right.index.duplicated(keep="last")]
    joined = pd.concat({"a": left, "b": right}, axis=1, join="inner").dropna()
    return joined.pct_change().dropna()


def rolling_correlation(a: pd.Series, b: pd.Series, window: int) -> float | None:
    returns = aligned_returns(a, b)
    if len(returns) < max(10, window // 2):
        return None
    tail = returns.tail(window)
    value = tail["a"].corr(tail["b"])
    return None if pd.isna(value) else round(float(value), 3)


def percent_change(close: pd.Series, bars: int) -> float | None:
    if len(close) <= bars:
        return None
    previous = float(close.iloc[-1 - bars])
    return round((float(close.iloc[-1]) - previous) / previous * 100, 3)


def basis(spot: pd.Series, futures: pd.Series) -> dict[str, object] | None:
    """Futures minus spot on the latest date both series share."""
    left = spot.copy()
    right = futures.copy()
    left.index = pd.DatetimeIndex(left.index).tz_convert("UTC").normalize()
    right.index = pd.DatetimeIndex(right.index).tz_convert("UTC").normalize()
    joined = pd.concat({"spot": left, "futures": right}, axis=1, join="inner").dropna()
    if joined.empty:
        return None
    date = joined.index[-1]
    spot_close = float(joined["spot"].iloc[-1])
    futures_close = float(joined["futures"].iloc[-1])
    return {
        "date": date.isoformat(),
        "spot_close": round(spot_close, 4),
        "futures_close": round(futures_close, 4),
        "basis": round(futures_close - spot_close, 4),
        "basis_pct": round((futures_close - spot_close) / spot_close * 100, 3),
    }
