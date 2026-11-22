"""Positioning, volatility regime, expected move, trend regime, seasonality.

All functions are pure and work on pandas objects, so they are easy to test
with synthetic data.
"""

import calendar
from typing import Any

import numpy as np
import pandas as pd

from vectramark.domain.analytics.market_insights import calculate_atr

TRADING_DAYS = 252


# ---------------------------------------------------------------- positioning


def positioning_summary(
    frame: pd.DataFrame, lookback_weeks: int = 156
) -> dict[str, Any]:
    """Net positioning, its 3-year COT index (0-100), and crowding flags.

    ``frame`` has columns date, open_interest, long, short (and optionally
    long_2/short_2 for a second trader group), sorted by date.
    """
    data = frame.tail(lookback_weeks).copy()
    data["net"] = data["long"] - data["short"]
    latest = data.iloc[-1]
    previous = data.iloc[-2] if len(data) > 1 else latest

    low, high = data["net"].min(), data["net"].max()
    index = float((latest["net"] - low) / (high - low) * 100) if high > low else 50.0
    std = data["net"].std(ddof=0)
    zscore = float((latest["net"] - data["net"].mean()) / std) if std > 0 else 0.0

    if index >= 90:
        crowding = "crowded_long"
    elif index <= 10:
        crowding = "crowded_short"
    elif index >= 70:
        crowding = "leaning_long"
    elif index <= 30:
        crowding = "leaning_short"
    else:
        crowding = "neutral"

    result: dict[str, Any] = {
        "as_of": latest["date"].isoformat(),
        "net": int(latest["net"]),
        "net_change_1w": int(latest["net"] - previous["net"]),
        "long": int(latest["long"]),
        "short": int(latest["short"]),
        "net_pct_open_interest": (
            round(float(latest["net"] / latest["open_interest"] * 100), 2)
            if latest.get("open_interest")
            else None
        ),
        "cot_index": round(index, 1),
        "zscore": round(zscore, 2),
        "crowding": crowding,
        "weeks": len(data),
        "history": [
            {"date": row.date.isoformat(), "net": int(row.net)}
            for row in data.tail(52).itertuples()
        ],
    }
    if {"long_2", "short_2"} <= set(data.columns) and data["long_2"].notna().any():
        net_2 = data["long_2"] - data["short_2"]
        result["secondary_net"] = int(net_2.iloc[-1])
        result["secondary_change_1w"] = (
            int(net_2.iloc[-1] - net_2.iloc[-2]) if len(data) > 1 else 0
        )
    return result


# ----------------------------------------------------------------- volatility


def realized_volatility(close: pd.Series, window: int = 20) -> pd.Series:
    returns = np.log(close).diff()
    return (
        returns.rolling(window, min_periods=window).std() * np.sqrt(TRADING_DAYS) * 100
    )


def volatility_regime(percentile: float | None) -> str:
    if percentile is None:
        return "unknown"
    if percentile >= 90:
        return "extreme"
    if percentile >= 70:
        return "elevated"
    if percentile <= 30:
        return "calm"
    return "normal"


def volatility_summary(
    data: pd.DataFrame,
    implied_vol: float | None = None,
    implied_name: str | None = None,
) -> dict[str, Any]:
    """Realized vol, its 1-year percentile, and expected moves.

    Expected moves use one standard deviation: about two days in three should
    close inside the band if volatility stays similar.
    """
    close = pd.to_numeric(data["Close"], errors="coerce").dropna()
    rv = realized_volatility(close).dropna()
    current_rv = float(rv.iloc[-1]) if len(rv) else None
    year = rv.tail(TRADING_DAYS)
    percentile = (
        float((year <= current_rv).mean() * 100)
        if current_rv is not None and len(year) > 20
        else None
    )
    atr = calculate_atr(data, 14).dropna()
    last = float(close.iloc[-1])

    def band(vol_pct: float | None, days: int) -> dict[str, float] | None:
        if vol_pct is None:
            return None
        move = last * vol_pct / 100 * np.sqrt(days / TRADING_DAYS)
        return {
            "move": round(move, 4),
            "move_pct": round(move / last * 100, 3),
            "low": round(last - move, 4),
            "high": round(last + move, 4),
        }

    return {
        "last_close": round(last, 4),
        "realized_vol_20d": round(current_rv, 2) if current_rv is not None else None,
        "realized_vol_percentile_1y": round(percentile, 1)
        if percentile is not None
        else None,
        "regime": volatility_regime(percentile),
        "atr14": round(float(atr.iloc[-1]), 4) if len(atr) else None,
        "atr14_pct": round(float(atr.iloc[-1]) / last * 100, 3) if len(atr) else None,
        "expected_move": {
            "day": band(current_rv, 1),
            "week": band(current_rv, 5),
        },
        "implied": (
            {
                "index": implied_name,
                "value": round(implied_vol, 2),
                "day": band(implied_vol, 1),
                "week": band(implied_vol, 5),
                "premium_vs_realized": (
                    round(implied_vol - current_rv, 2)
                    if current_rv is not None
                    else None
                ),
            }
            if implied_vol is not None
            else None
        ),
    }


# --------------------------------------------------------------------- regime


def efficiency_ratio(close: pd.Series, window: int = 20) -> float | None:
    """Kaufman efficiency ratio: net move / total path length (0 = noise, 1 = trend)."""
    tail = close.tail(window + 1)
    if len(tail) < window + 1:
        return None
    path = tail.diff().abs().sum()
    if path == 0:
        return None
    return float(abs(tail.iloc[-1] - tail.iloc[0]) / path)


def trend_regime(close: pd.Series) -> dict[str, Any]:
    er = efficiency_ratio(close, 20)
    ema50 = close.ewm(span=50, adjust=False, min_periods=50).mean()
    slope = None
    if ema50.notna().sum() > 10:
        slope = float((ema50.iloc[-1] - ema50.iloc[-11]) / ema50.iloc[-11] * 100)
    if er is None or slope is None:
        label = "unknown"
    elif er >= 0.3 and slope > 0.5:
        label = "trending_up"
    elif er >= 0.3 and slope < -0.5:
        label = "trending_down"
    elif er < 0.2:
        label = "ranging"
    else:
        label = "transition"
    return {
        "label": label,
        "efficiency_ratio": round(er, 3) if er is not None else None,
        "ema50_slope_10d_pct": round(slope, 3) if slope is not None else None,
    }


# ---------------------------------------------------------------- seasonality


def seasonality(close: pd.Series, today: pd.Timestamp | None = None) -> dict[str, Any]:
    """Average monthly return and win rate across all complete years."""
    monthly = close.resample("ME").last().dropna()
    returns = monthly.pct_change().dropna() * 100
    today = today or close.index[-1]
    # Exclude the month still in progress.
    current_period = (today.year, today.month)
    returns = returns[[(i.year, i.month) != current_period for i in returns.index]]

    months = []
    for month in range(1, 13):
        values = returns[returns.index.month == month]
        months.append(
            {
                "month": month,
                "name": calendar.month_abbr[month],
                "avg_return_pct": round(float(values.mean()), 2)
                if len(values)
                else None,
                "median_return_pct": round(float(values.median()), 2)
                if len(values)
                else None,
                "win_rate_pct": round(float((values > 0).mean() * 100), 1)
                if len(values)
                else None,
                "years": int(len(values)),
            }
        )

    month_start = close[
        close.index < pd.Timestamp(today.year, today.month, 1, tz=close.index.tz)
    ]
    mtd = (
        round(float((close.iloc[-1] / month_start.iloc[-1] - 1) * 100), 2)
        if len(month_start)
        else None
    )
    return {
        "current_month": today.month,
        "month_to_date_pct": mtd,
        "years_covered": int(returns.index.year.nunique()),
        "months": months,
    }


def period_returns(close: pd.Series) -> dict[str, float | None]:
    last = close.index[-1]

    def change_since(ts: pd.Timestamp) -> float | None:
        before = close[close.index <= ts]
        if before.empty:
            return None
        return round(float((close.iloc[-1] / before.iloc[-1] - 1) * 100), 3)

    one_day = (
        round(float((close.iloc[-1] / close.iloc[-2] - 1) * 100), 3)
        if len(close) > 1
        else None
    )
    return {
        "1d": one_day,
        "1w": change_since(last - pd.Timedelta(days=7)),
        "1m": change_since(last - pd.DateOffset(months=1)),
        "3m": change_since(last - pd.DateOffset(months=3)),
        "ytd": change_since(pd.Timestamp(last.year - 1, 12, 31, tz=close.index.tz)),
    }
