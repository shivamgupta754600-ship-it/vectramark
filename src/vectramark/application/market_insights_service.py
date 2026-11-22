"""Coordinate indicators, confluence, macro drivers, and the calendar."""

from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from typing import Any

import pandas as pd

from vectramark.application.market_data_service import MarketDataService
from vectramark.domain.analytics.market_insights import (
    basis,
    confluence_summary,
    indicator_frame,
    multi_timeframe_confluence,
    percent_change,
    rolling_correlation,
    series_points,
)
from vectramark.infrastructure.calendar.forexfactory_calendar import (
    ForexFactoryCalendar,
)
from vectramark.infrastructure.market_data.symbol_mapping import (
    get_provider_instrument,
)

SPOT_FUTURES_PAIRS: dict[str, tuple[str, str]] = {
    "XAUUSD": ("XAUUSD", "GOLD_FUT"),
    "GOLD_FUT": ("XAUUSD", "GOLD_FUT"),
    "XAGUSD": ("XAGUSD", "SILVER_FUT"),
    "SILVER_FUT": ("XAGUSD", "SILVER_FUT"),
    "NAS100": ("NAS100", "NASDAQ100"),
    "NASDAQ100": ("NAS100", "NASDAQ100"),
}

MACRO_DRIVERS: dict[str, str] = {
    "DXY": "US Dollar Index",
    "US10Y": "US 10-Year Yield",
}

# All supported markets are priced in, or driven by, US dollars.
MARKET_CURRENCIES = ("USD",)


class MarketInsightsService:
    def __init__(
        self,
        market_data_service: MarketDataService,
        calendar: ForexFactoryCalendar | None = None,
    ) -> None:
        self._data = market_data_service
        self._calendar = calendar

    def _close(self, symbol: str, period: str = "1y") -> pd.Series:
        data = self._data.fetch_and_store(symbol=symbol, period=period, interval="1d")
        return pd.to_numeric(data["Close"], errors="coerce").dropna()

    def indicators(self, symbol: str, period: str = "1y") -> dict[str, Any]:
        # Fetch extra history so long averages are warmed up for the period.
        lookback = {"1mo": "6mo", "3mo": "1y", "6mo": "2y", "1y": "2y"}.get(
            period, period
        )
        data = self._data.fetch_and_store(symbol=symbol, period=lookback, interval="1d")
        frame = indicator_frame(data)
        if lookback != period:
            start = data.index.max() - pd.DateOffset(
                months={"1mo": 1, "3mo": 3, "6mo": 6, "1y": 12}[period]
            )
            frame = frame[frame.index >= start]
        latest = frame.dropna(how="all").iloc[-1] if not frame.empty else None
        return {
            "symbol": symbol,
            "period": period,
            "series": series_points(frame),
            "latest": (
                {
                    k: (None if pd.isna(v) else round(float(v), 6))
                    for k, v in latest.items()
                }
                if latest is not None
                else {}
            ),
        }

    def confluence(self, symbol: str) -> dict[str, Any]:
        rows = multi_timeframe_confluence(self._close(symbol, "5y"))
        return {
            "symbol": symbol,
            "rows": [row.__dict__ for row in rows],
            "summary": confluence_summary(rows),
        }

    def macro(self, symbol: str) -> dict[str, Any]:
        close = self._close(symbol, "1y")
        drivers = []
        for driver, name in MACRO_DRIVERS.items():
            if driver == symbol:
                continue
            try:
                driver_close = self._close(driver, "1y")
            except Exception as exc:  # one driver failing must not hide others
                drivers.append(
                    {"symbol": driver, "name": name, "error": type(exc).__name__}
                )
                continue
            drivers.append(
                {
                    "symbol": driver,
                    "name": name,
                    "last": round(float(driver_close.iloc[-1]), 4),
                    "change_5d_pct": percent_change(driver_close, 5),
                    "correlation_30d": rolling_correlation(close, driver_close, 30),
                    "correlation_90d": rolling_correlation(close, driver_close, 90),
                }
            )

        pair = SPOT_FUTURES_PAIRS.get(symbol)
        basis_info = None
        if pair:
            spot_symbol, futures_symbol = pair
            try:
                spot = close if spot_symbol == symbol else self._close(spot_symbol)
                futures = (
                    close if futures_symbol == symbol else self._close(futures_symbol)
                )
                basis_info = basis(spot, futures)
                if basis_info:
                    basis_info.update(
                        spot_symbol=spot_symbol,
                        futures_symbol=futures_symbol,
                        futures_ticker=get_provider_instrument(
                            futures_symbol
                        ).provider_symbol,
                        note=(
                            "Daily closes are taken at different times (exchange "
                            "settlement vs. UTC day end), so the gap is approximate."
                        ),
                    )
            except Exception as exc:
                basis_info = {"error": type(exc).__name__}

        return {"symbol": symbol, "drivers": drivers, "basis": basis_info}

    def calendar(
        self,
        currencies: Iterable[str] = MARKET_CURRENCIES,
        impacts: Iterable[str] = ("High", "Medium"),
        now: datetime | None = None,
    ) -> dict[str, Any]:
        if self._calendar is None:
            raise RuntimeError("Economic calendar is not configured.")
        events, fetched_at = self._calendar.events()
        now = now or datetime.now(UTC)
        wanted_currencies = {c.upper() for c in currencies}
        wanted_impacts = set(impacts)
        rows = []
        for event in events:
            if (
                event.currency not in wanted_currencies
                or event.impact not in wanted_impacts
            ):
                continue
            minutes = int((event.time - now).total_seconds() // 60)
            rows.append(
                {
                    "title": event.title,
                    "currency": event.currency,
                    "impact": event.impact,
                    "time": event.time.isoformat(),
                    "forecast": event.forecast,
                    "previous": event.previous,
                    "status": "upcoming" if minutes >= 0 else "past",
                    "minutes_until": minutes,
                }
            )
        upcoming = [row for row in rows if row["status"] == "upcoming"]
        next_high = next((row for row in upcoming if row["impact"] == "High"), None)
        return {
            "events": rows,
            "upcoming_count": len(upcoming),
            "next_high_impact": next_high,
            "fetched_at": fetched_at.isoformat(),
            "source": "Forex Factory weekly calendar export",
            "note": (
                None
                if upcoming
                else "No upcoming events in this week's calendar. Next week's "
                "calendar is usually published over the weekend."
            ),
        }

    def upcoming_high_impact(self, hours: int = 48) -> list[dict[str, Any]]:
        """High-impact USD events in the next ``hours`` hours, for the brief."""
        try:
            events = self.calendar(impacts=("High",))["events"]
        except Exception:
            return []
        limit = timedelta(hours=hours).total_seconds() / 60
        return [
            {
                "title": e["title"],
                "time": e["time"],
                "minutes_until": e["minutes_until"],
            }
            for e in events
            if e["status"] == "upcoming" and e["minutes_until"] <= limit
        ]
