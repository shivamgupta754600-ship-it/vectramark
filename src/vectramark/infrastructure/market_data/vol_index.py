"""Latest value of CBOE volatility indexes (VIX family) from Yahoo Finance."""

import threading
import time
from collections.abc import Callable

import pandas as pd
import yfinance as yf

CACHE_TTL_SECONDS = 900

# Underlying news group -> (Yahoo ticker, display name)
IMPLIED_VOL_INDEX: dict[str, tuple[str, str]] = {
    "GOLD": ("^GVZ", "CBOE Gold Volatility (GVZ)"),
    "NASDAQ": ("^VXN", "CBOE Nasdaq-100 Volatility (VXN)"),
    "SP500": ("^VIX", "CBOE Volatility Index (VIX)"),
    "DJIA": ("^VXD", "CBOE DJIA Volatility (VXD)"),
}

Downloader = Callable[..., pd.DataFrame]


class VolIndexClient:
    def __init__(
        self,
        downloader: Downloader | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._download = downloader or yf.download
        self._clock = clock
        self._cache: dict[str, tuple[float, float | None]] = {}
        self._lock = threading.Lock()

    def latest(self, ticker: str) -> float | None:
        with self._lock:
            hit = self._cache.get(ticker)
            if hit and self._clock() - hit[0] < CACHE_TTL_SECONDS:
                return hit[1]
        value: float | None = None
        try:
            data = self._download(
                tickers=ticker,
                period="5d",
                interval="1d",
                progress=False,
                auto_adjust=False,
                threads=False,
            )
            close = data["Close"]
            if isinstance(close, pd.DataFrame):
                close = close.iloc[:, 0]
            close = close.dropna()
            value = float(close.iloc[-1]) if len(close) else None
        except Exception:
            value = None
        with self._lock:
            self._cache[ticker] = (self._clock(), value)
        return value
