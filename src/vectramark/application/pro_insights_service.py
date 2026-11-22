"""Positioning, volatility, seasonality, real yields, and the market overview."""

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pandas as pd

from vectramark.application.market_data_service import MarketDataService
from vectramark.data.market_config import get_market
from vectramark.domain.analytics.market_bias import calculate_market_bias
from vectramark.domain.analytics.market_insights import (
    percent_change,
    rolling_correlation,
)
from vectramark.domain.analytics.pro_analytics import (
    period_returns,
    positioning_summary,
    seasonality,
    trend_regime,
    volatility_summary,
)
from vectramark.infrastructure.macro.cftc_cot import CONTRACTS, CftcCotClient
from vectramark.infrastructure.macro.treasury_real_yields import TreasuryRealYields
from vectramark.infrastructure.market_data.symbol_mapping import get_provider_instrument
from vectramark.infrastructure.market_data.vol_index import (
    IMPLIED_VOL_INDEX,
    VolIndexClient,
)

logger = logging.getLogger(__name__)

OVERVIEW_SYMBOLS = (
    "XAUUSD",
    "XAGUSD",
    "NAS100",
    "GOLD_FUT",
    "SILVER_FUT",
    "NASDAQ100",
    "SP500",
    "DJIA",
    "DXY",
    "US10Y",
)
OVERVIEW_TTL_SECONDS = 300


class ProInsightsService:
    def __init__(
        self,
        market_data_service: MarketDataService,
        cot: CftcCotClient,
        real_yields: TreasuryRealYields,
        vol_index: VolIndexClient,
    ) -> None:
        self._data = market_data_service
        self._cot = cot
        self._real_yields = real_yields
        self._vol = vol_index
        self._overview: tuple[float, dict[str, Any]] | None = None
        self._lock = threading.Lock()

    def _frame(self, symbol: str, period: str) -> pd.DataFrame:
        return self._data.fetch_and_store(symbol=symbol, period=period, interval="1d")

    @staticmethod
    def _group(symbol: str) -> str:
        return get_market(symbol).news_group

    def positioning(self, symbol: str) -> dict[str, Any]:
        group = self._group(symbol)
        if group not in CONTRACTS:
            return {
                "symbol": symbol,
                "available": False,
                "reason": "No CFTC futures positioning report covers this market.",
            }
        contract, history = self._cot.history(group)
        summary = positioning_summary(history)
        return {
            "symbol": symbol,
            "available": True,
            "contract": contract.name,
            "trader_group": contract.trader_label,
            "secondary_group": contract.second_label,
            **summary,
            "note": (
                "Weekly CFTC report (positions as of Tuesday, released Friday). "
                "The COT index ranks the latest net position within the last 3 years: "
                "100 = most long, 0 = most short. Extremes can precede reversals but "
                "are not timing signals."
            ),
        }

    def volatility(self, symbol: str) -> dict[str, Any]:
        data = self._frame(symbol, "1y")
        implied = IMPLIED_VOL_INDEX.get(self._group(symbol))
        implied_value = self._vol.latest(implied[0]) if implied else None
        return {
            "symbol": symbol,
            **volatility_summary(
                data,
                implied_vol=implied_value,
                implied_name=implied[1]
                if implied and implied_value is not None
                else None,
            ),
            "trend": trend_regime(
                pd.to_numeric(data["Close"], errors="coerce").dropna()
            ),
        }

    def seasonality(self, symbol: str) -> dict[str, Any]:
        close = pd.to_numeric(
            self._frame(symbol, "10y")["Close"], errors="coerce"
        ).dropna()
        return {"symbol": symbol, **seasonality(close)}

    def real_yield(self, symbol: str | None = None) -> dict[str, Any]:
        series = self._real_yields.ten_year()
        result: dict[str, Any] = {
            "name": "US 10-Year Real Yield (TIPS)",
            "last": round(float(series.iloc[-1]), 3),
            "as_of": series.index[-1].isoformat(),
            "change_5d_bp": (
                round(float((series.iloc[-1] - series.iloc[-6]) * 100), 1)
                if len(series) > 5
                else None
            ),
            "history": [
                {"time": t.isoformat(), "value": round(float(v), 3)}
                for t, v in series.tail(260).items()
            ],
            "source": "US Treasury daily real yield curve",
        }
        if symbol:
            close = pd.to_numeric(
                self._frame(symbol, "1y")["Close"], errors="coerce"
            ).dropna()
            # Yields are levels; correlate price returns with yield changes.
            yield_level = series + 100  # keep pct_change well-defined
            result["correlation_90d"] = rolling_correlation(close, yield_level, 90)
        return result

    def _overview_row(self, symbol: str) -> dict[str, Any]:
        market = get_market(symbol)
        instrument = get_provider_instrument(symbol)
        row: dict[str, Any] = {
            "symbol": symbol,
            "name": market.name,
            "category": market.category,
            "instrument_type": instrument.instrument_type,
            "provider_symbol": instrument.provider_symbol,
        }
        try:
            data = self._frame(symbol, "1y")
            close = pd.to_numeric(data["Close"], errors="coerce").dropna()
            vol = volatility_summary(data)
            bias = calculate_market_bias(close, "daily")
            row.update(
                last=round(float(close.iloc[-1]), 4),
                as_of=close.index[-1].isoformat(),
                returns=period_returns(close),
                trend=trend_regime(close),
                volatility={
                    "regime": vol["regime"],
                    "percentile": vol["realized_vol_percentile_1y"],
                    "realized": vol["realized_vol_20d"],
                    "day_move_pct": (vol["expected_move"]["day"] or {}).get("move_pct"),
                },
                bias={"label": bias.bias, "score": bias.score},
                spark=[round(float(v), 4) for v in close.tail(30)],
                change_5d_pct=percent_change(close, 5),
            )
        except Exception as exc:
            row["error"] = type(exc).__name__
        group = market.news_group
        if group in CONTRACTS:
            try:
                _, history = self._cot.history(group)
                summary = positioning_summary(history)
                row["positioning"] = {
                    "cot_index": summary["cot_index"],
                    "crowding": summary["crowding"],
                    "net_change_1w": summary["net_change_1w"],
                }
            except Exception:
                row["positioning"] = None
        return row

    def overview(self, fresh: bool = False) -> dict[str, Any]:
        with self._lock:
            if (
                not fresh
                and self._overview
                and time.monotonic() - self._overview[0] < OVERVIEW_TTL_SECONDS
            ):
                return self._overview[1]
        # A few workers keep free-tier providers within their rate limits.
        with ThreadPoolExecutor(max_workers=4) as pool:
            rows = list(pool.map(self._overview_row, OVERVIEW_SYMBOLS))
        result = {
            "generated_at": pd.Timestamp.now(tz="UTC").isoformat(),
            "markets": rows,
        }
        with self._lock:
            self._overview = (time.monotonic(), result)
        return result
