"""Price alerts: create, list, and check against the latest daily candle.

An alert fires when price crosses its level after the alert was created:
"above" alerts need the candle high to reach the level, "below" alerts need
the candle low to reach it. Only candles dated on or after the creation day
count, and the level must be on the correct side of the price at creation,
so an alert never fires instantly.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

import numpy as np
import pandas as pd

from vectramark.data.market_config import get_market
from vectramark.infrastructure.storage.alert_store import AlertStore

logger = logging.getLogger(__name__)

PriceLoader = Callable[[str], pd.DataFrame]


class AlertService:
    def __init__(
        self,
        store: AlertStore,
        prices: PriceLoader,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._store = store
        self._prices = prices
        self._clock = clock

    def create(
        self, symbol: str, price: float, note: str | None = None
    ) -> dict[str, Any]:
        symbol = symbol.strip().upper()
        get_market(symbol)
        if not price > 0:
            raise ValueError("Alert price must be positive.")
        data = self._prices(symbol)
        last = data.iloc[-1]
        reference = float(last["Close"])
        if abs(price - reference) / reference < 0.0001:
            raise ValueError(
                "Alert price is the current price; pick a level above or below it."
            )
        direction = "above" if price > reference else "below"
        return self._store.add(
            {
                "symbol": symbol,
                "direction": direction,
                "price": float(price),
                "reference_price": reference,
                # Today's range so far: only a fresh move beyond it counts today.
                "created_day_high": float(last["High"]),
                "created_day_low": float(last["Low"]),
                "note": (note or "").strip()[:200] or None,
                "created_at": self._clock().isoformat(),
            }
        )

    def list(self, status: str | None = None) -> list[dict[str, Any]]:
        return self._store.list(status)

    def delete(self, alert_id: int) -> bool:
        return self._store.delete(alert_id)

    def check(self) -> list[dict[str, Any]]:
        """Evaluate active alerts; return the ones that fired this run."""
        active = self._store.list("active")
        fired: list[dict[str, Any]] = []
        by_symbol: dict[str, list[dict[str, Any]]] = {}
        for alert in active:
            by_symbol.setdefault(alert["symbol"], []).append(alert)

        for symbol, alerts in by_symbol.items():
            try:
                data = self._prices(symbol)
            except Exception as exc:
                logger.warning("Alert check skipped %s: %s", symbol, type(exc).__name__)
                continue
            for alert in alerts:
                created = pd.Timestamp(alert["created_at"]).normalize()
                if created.tzinfo is None:
                    created = created.tz_localize(UTC)
                index = pd.DatetimeIndex(data.index)
                if index.tz is None:
                    index = index.tz_localize(UTC)
                days = index.normalize()
                window = data[days >= created]
                if window.empty:
                    continue
                same_day = np.asarray(days[days >= created] == created, dtype=bool)
                highs = window["High"].to_numpy(dtype=float)
                lows = window["Low"].to_numpy(dtype=float)
                if alert["direction"] == "above":
                    floor = alert.get("created_day_high") or alert["reference_price"]
                    crossed = highs >= alert["price"]
                    fresh = ~same_day | (highs > floor)
                else:
                    ceiling = alert.get("created_day_low") or alert["reference_price"]
                    crossed = lows <= alert["price"]
                    fresh = ~same_day | (lows < ceiling)
                if not (crossed & fresh).any():
                    continue
                when = self._clock().isoformat()
                self._store.mark_triggered(alert["id"], when, float(alert["price"]))
                fired.append(
                    {
                        **alert,
                        "status": "triggered",
                        "triggered_at": when,
                        "triggered_price": float(alert["price"]),
                    }
                )
        return fired
