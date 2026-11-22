"""Historical spot prices from the Twelve Data REST API (free tier works)."""

import json
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import pandas as pd

from vectramark.core.exceptions import MarketDataError, ProviderNotConfiguredError
from vectramark.infrastructure.market_data.provider import MarketDataProvider
from vectramark.infrastructure.market_data.symbol_mapping import (
    get_provider_instrument,
)

TWELVE_DATA_URL = "https://api.twelvedata.com/time_series"
MAX_RESPONSE_BYTES = 5_000_000
MAX_OUTPUT_SIZE = 5000

INTERVALS: dict[str, str] = {
    "1m": "1min",
    "5m": "5min",
    "15m": "15min",
    "30m": "30min",
    "60m": "1h",
    "1h": "1h",
    "1d": "1day",
    "1wk": "1week",
    "1mo": "1month",
}

PERIOD_DAYS: dict[str, int] = {
    "1d": 1,
    "5d": 5,
    "1mo": 31,
    "3mo": 92,
    "6mo": 183,
    "1y": 366,
    "2y": 731,
    "5y": 1827,
    "10y": 3653,
}

Fetcher = Callable[[str, dict[str, str], float], bytes]


def _http_get(url: str, headers: dict[str, str], timeout: float) -> bytes:
    request = Request(url, headers=headers)
    with urlopen(request, timeout=timeout) as response:
        body = response.read(MAX_RESPONSE_BYTES + 1)
    if len(body) > MAX_RESPONSE_BYTES:
        raise MarketDataError("Twelve Data response exceeded the allowed size.")
    return body


def drop_weekends(frame: pd.DataFrame) -> pd.DataFrame:
    """Remove Saturday/Sunday daily candles.

    Spot metals reopen on Sunday evening (UTC), which creates a tiny partial
    "Sunday" candle. Keeping it would make "1-day change" compare Sunday's
    few hours with Friday and disagree with exchange-traded markets.
    """
    index = pd.DatetimeIndex(frame.index)
    return frame[index.dayofweek < 5]


def period_start(period: str, now: datetime | None = None) -> datetime | None:
    """Return the first timestamp to request for a yfinance-style period."""
    now = now or datetime.now(UTC)
    if period == "max":
        return None
    if period == "ytd":
        return datetime(now.year, 1, 1, tzinfo=UTC)
    try:
        return now - timedelta(days=PERIOD_DAYS[period])
    except KeyError as exc:
        raise MarketDataError("Unsupported historical data period.") from exc


class TwelveDataProvider(MarketDataProvider):
    """Fetch OHLC candles for spot instruments from Twelve Data."""

    def __init__(
        self,
        api_key: str,
        fetcher: Fetcher | None = None,
        timeout_seconds: float = 15,
    ) -> None:
        self._api_key = api_key.strip() if isinstance(api_key, str) else ""
        self._fetch = fetcher or _http_get
        self._timeout = timeout_seconds

    def get_historical_data(
        self,
        symbol: str,
        period: str = "1y",
        interval: str = "1d",
    ) -> pd.DataFrame:
        instrument = get_provider_instrument(symbol)

        if not self._api_key:
            raise ProviderNotConfiguredError(
                f"{instrument.internal_symbol} needs TWELVE_DATA_API_KEY in .env "
                "(free key at twelvedata.com)."
            )

        td_interval = INTERVALS.get(interval)
        if td_interval is None:
            raise MarketDataError("Unsupported market data interval.")

        params = {
            "symbol": instrument.provider_symbol,
            "interval": td_interval,
            "outputsize": str(MAX_OUTPUT_SIZE),
            "timezone": "UTC",
            "order": "asc",
        }
        start = period_start(period)
        if start is not None:
            params["start_date"] = start.strftime("%Y-%m-%d %H:%M:%S")

        # The key travels in a header so it never appears in URLs or logs.
        headers = {
            "Authorization": f"apikey {self._api_key}",
            "User-Agent": "VectraMark/0.1",
        }

        try:
            body = self._fetch(
                f"{TWELVE_DATA_URL}?{urlencode(params)}", headers, self._timeout
            )
            payload = json.loads(body)
        except MarketDataError:
            raise
        except (HTTPError, URLError, TimeoutError, ValueError) as exc:
            raise MarketDataError(
                f"Historical data provider failed for {instrument.internal_symbol}."
            ) from exc

        frame = self._to_frame(instrument.internal_symbol, payload)
        return drop_weekends(frame) if td_interval == "1day" else frame

    @staticmethod
    def _to_frame(symbol: str, payload: object) -> pd.DataFrame:
        if not isinstance(payload, dict):
            raise MarketDataError("Twelve Data returned an invalid response.")

        if payload.get("status") == "error":
            code = payload.get("code")
            if code in (401, 403):
                raise MarketDataError("Twelve Data rejected the API key.")
            if code == 429:
                raise MarketDataError("Twelve Data rate limit reached; retry soon.")
            raise MarketDataError(f"Twelve Data returned no data for {symbol}.")

        values = payload.get("values")
        if not isinstance(values, list) or not values:
            raise MarketDataError(f"No historical data returned for {symbol}.")

        frame = pd.DataFrame(values)
        missing = {"datetime", "open", "high", "low", "close"} - set(frame.columns)
        if missing:
            raise MarketDataError("Twelve Data response is missing price fields.")

        index = pd.to_datetime(frame["datetime"], utc=True, errors="coerce")
        if index.isna().any():
            raise MarketDataError("Twelve Data returned invalid timestamps.")

        result = pd.DataFrame(
            {
                "Open": pd.to_numeric(frame["open"], errors="coerce"),
                "High": pd.to_numeric(frame["high"], errors="coerce"),
                "Low": pd.to_numeric(frame["low"], errors="coerce"),
                "Close": pd.to_numeric(frame["close"], errors="coerce"),
            }
        )
        result.index = pd.DatetimeIndex(index, name="timestamp")
        # Spot OTC prices have no exchange volume; keep column shape consistent.
        result["Adj Close"] = result["Close"]
        return result.sort_index()
