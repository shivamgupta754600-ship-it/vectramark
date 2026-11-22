import threading
import time
from collections.abc import Callable

import pandas as pd

from vectramark.core.exceptions import MarketDataError
from vectramark.data.market_config import get_market
from vectramark.domain.market_data.validator import MarketDataValidator
from vectramark.infrastructure.market_data.provider import (
    MarketDataProvider,
)
from vectramark.infrastructure.storage.market_store import LocalMarketStore


class MarketDataService:
    """Coordinate market data retrieval, validation, and persistence."""

    def __init__(
        self,
        provider: MarketDataProvider,
        store: LocalMarketStore,
        validator: MarketDataValidator | None = None,
        cache_ttl_seconds: float = 300,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._provider = provider
        self._store = store
        self._validator = validator or MarketDataValidator()
        # One page view asks for the same history several times (bias, levels,
        # quality, brief). A short cache keeps free-tier providers in limits.
        self._cache_ttl = cache_ttl_seconds
        self._clock = clock
        self._cache: dict[tuple[str, str, str], tuple[float, pd.DataFrame]] = {}
        self._cache_lock = threading.Lock()

    def fetch_and_store(
        self,
        symbol: str,
        period: str = "1y",
        interval: str = "1d",
    ) -> pd.DataFrame:
        """Fetch, validate, persist, and return historical market data."""
        if not isinstance(symbol, str):
            raise MarketDataError("Market symbol must be a string.")

        normalized_symbol = symbol.strip().upper()

        if not normalized_symbol:
            raise MarketDataError("Market symbol cannot be empty.")

        # Confirm that the symbol is supported by VectraMark.
        get_market(normalized_symbol)

        key = (normalized_symbol, str(period), str(interval))
        cached = self._cached(key)
        if cached is not None:
            return cached

        try:
            raw_data = self._provider.get_historical_data(
                symbol=normalized_symbol,
                period=period,
                interval=interval,
            )

            validated_data = self._validator.validate(raw_data)

            # LocalMarketStore validates again before persistence. This is
            # intentional defense in depth at the storage boundary.
            self._store.save(normalized_symbol, validated_data)

            if self._cache_ttl > 0:
                with self._cache_lock:
                    self._cache[key] = (self._clock(), validated_data.copy())

            return validated_data.copy()

        except MarketDataError:
            raise

        except Exception as exc:
            raise MarketDataError(
                f"Market data processing failed for {normalized_symbol}."
            ) from exc

    def _cached(self, key: tuple[str, str, str]) -> pd.DataFrame | None:
        if self._cache_ttl <= 0:
            return None
        with self._cache_lock:
            entry = self._cache.get(key)
            if entry is None:
                return None
            stored_at, data = entry
            if self._clock() - stored_at > self._cache_ttl:
                del self._cache[key]
                return None
            return data.copy()

    def load_saved_data(self, symbol: str) -> pd.DataFrame:
        """Load previously persisted market data."""
        if not isinstance(symbol, str):
            raise MarketDataError("Market symbol must be a string.")

        normalized_symbol = symbol.strip().upper()

        if not normalized_symbol:
            raise MarketDataError("Market symbol cannot be empty.")

        get_market(normalized_symbol)

        try:
            return self._store.load(normalized_symbol)

        except MarketDataError:
            raise

        except Exception as exc:
            raise MarketDataError(
                f"Could not retrieve saved data for {normalized_symbol}."
            ) from exc
