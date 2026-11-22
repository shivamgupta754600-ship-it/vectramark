"""Free historical spot prices from Dukascopy's public bi5 candle files.

Dukascopy publishes LZMA-compressed binary candle files, one per period:

* ``{SYM}/{YYYY}/BID_candles_day_1.bi5``            daily candles, past years
* ``{SYM}/{YYYY}/{MM}/BID_candles_hour_1.bi5``      hourly candles, past months
* ``{SYM}/{YYYY}/{MM}/{DD}/BID_candles_min_1.bi5``  minute candles, past days

``MM`` is zero-based (January is ``00``). Each record is 24 bytes, big-endian:
seconds since the file's period start, open, close, low, high (integers in
price points), and volume (float). Files for the period in progress do not
exist yet, so the latest candle is the last *completed* UTC day.

The server is free but unreliable (503s and timeouts), so completed files are
cached on disk forever and every download is retried with backoff. A file
that still cannot be downloaded fails the request rather than leaving a gap.
"""

import logging
import lzma
import struct
import threading
import time
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import pandas as pd

from vectramark.core.exceptions import MarketDataError, ProviderUnavailableError
from vectramark.infrastructure.market_data.provider import MarketDataProvider
from vectramark.infrastructure.market_data.symbol_mapping import (
    get_provider_instrument,
)
from vectramark.infrastructure.market_data.twelve_data_provider import (
    drop_weekends,
    period_start,
)

logger = logging.getLogger(__name__)

DATAFEED_URL = "https://datafeed.dukascopy.com/datafeed"
RECORD = struct.Struct(">5if")
MAX_FILE_BYTES = 2_000_000
DEFAULT_MAX_YEARS = 10

# Dukascopy stores prices as integers; divide by this to get USD.
POINT_DIVISORS: dict[str, int] = {"XAGUSD": 1000, "XAUUSD": 1000}

SUPPORTED_INTERVALS = {"1d": None, "1wk": "W-SUN", "1mo": "MS"}

Downloader = Callable[[str, float], bytes | None]


def _download(url: str, timeout: float) -> bytes | None:
    """Return file bytes, or None when the file does not exist (404)."""
    request = Request(url, headers={"User-Agent": "VectraMark/0.1"})
    try:
        with urlopen(request, timeout=timeout) as response:
            body = response.read(MAX_FILE_BYTES + 1)
    except HTTPError as exc:
        if exc.code == 404:
            return None
        raise
    if len(body) > MAX_FILE_BYTES:
        raise MarketDataError("Dukascopy file exceeded the allowed size.")
    return body


def decode_candles(
    payload: bytes, base: datetime, divisor: int, step: timedelta
) -> pd.DataFrame:
    """Decode one bi5 file into OHLC rows, dropping closed-market candles."""
    if not payload:
        return _empty_frame()
    try:
        raw = lzma.decompress(payload)
    except lzma.LZMAError as exc:
        raise MarketDataError("Dukascopy returned a corrupt candle file.") from exc
    if len(raw) % RECORD.size:
        raise MarketDataError("Dukascopy candle file has an invalid length.")

    rows = []
    for offset, open_, close, low, high, volume in RECORD.iter_unpack(raw):
        if volume <= 0:
            continue  # flat filler candle while the market is closed
        rows.append(
            (
                base + timedelta(seconds=offset),
                open_ / divisor,
                high / divisor,
                low / divisor,
                close / divisor,
            )
        )
    if not rows:
        return _empty_frame()

    frame = pd.DataFrame(rows, columns=["timestamp", "Open", "High", "Low", "Close"])
    frame = frame.set_index(pd.DatetimeIndex(frame.pop("timestamp")))
    if step < timedelta(days=1):
        frame = to_daily(frame)
    return frame


def to_daily(frame: pd.DataFrame) -> pd.DataFrame:
    """Aggregate intraday candles into UTC calendar-day candles."""
    if frame.empty:
        return _empty_frame()
    daily = frame.resample("1D").agg(
        {"Open": "first", "High": "max", "Low": "min", "Close": "last"}
    )
    return daily.dropna()


def _empty_frame() -> pd.DataFrame:
    return pd.DataFrame(
        columns=["Open", "High", "Low", "Close"],
        index=pd.DatetimeIndex([], tz=UTC, name="timestamp"),
        dtype=float,
    )


def plan_files(start: date, today: date) -> list[tuple[str, datetime, timedelta]]:
    """List (path suffix, period start, candle step) covering start..yesterday.

    Uses the coarsest completed file for each span: whole past years, then
    whole past months of the current year, then single days of this month.
    """
    files: list[tuple[str, datetime, timedelta]] = []

    for year in range(start.year, today.year):
        files.append(
            (
                f"{year}/BID_candles_day_1.bi5",
                datetime(year, 1, 1, tzinfo=UTC),
                timedelta(days=1),
            )
        )

    first_month = start.month if start.year == today.year else 1
    for month in range(first_month, today.month):
        files.append(
            (
                f"{today.year}/{month - 1:02d}/BID_candles_hour_1.bi5",
                datetime(today.year, month, 1, tzinfo=UTC),
                timedelta(hours=1),
            )
        )

    first_day = (
        start.day if (start.year, start.month) == (today.year, today.month) else 1
    )
    for day in range(first_day, today.day):
        files.append(
            (
                f"{today.year}/{today.month - 1:02d}/{day:02d}/BID_candles_min_1.bi5",
                datetime(today.year, today.month, day, tzinfo=UTC),
                timedelta(minutes=1),
            )
        )

    return files


class DukascopyProvider(MarketDataProvider):
    """Fetch daily spot candles from Dukascopy with caching and retries."""

    def __init__(
        self,
        cache_dir: Path | str | None = None,
        downloader: Downloader | None = None,
        retries: int = 5,
        backoff_seconds: float = 1.5,
        timeout_seconds: float = 20,
        sleep: Callable[[float], None] = time.sleep,
        today: Callable[[], date] | None = None,
    ) -> None:
        self._cache_dir = Path(cache_dir).expanduser() if cache_dir else None
        self._download = downloader or _download
        self._retries = max(1, retries)
        self._backoff = backoff_seconds
        self._timeout = timeout_seconds
        self._sleep = sleep
        self._today = today or (lambda: datetime.now(UTC).date())
        # One download at a time: the server rate-limits bursts with 503s.
        self._lock = threading.Lock()

    def get_historical_data(
        self,
        symbol: str,
        period: str = "1y",
        interval: str = "1d",
    ) -> pd.DataFrame:
        instrument = get_provider_instrument(symbol)
        if interval not in SUPPORTED_INTERVALS:
            raise MarketDataError(
                "Dukascopy data supports 1d, 1wk, and 1mo intervals only."
            )

        divisor = POINT_DIVISORS.get(instrument.provider_symbol)
        if divisor is None:
            raise MarketDataError(
                "No Dukascopy price scale is configured for "
                f"{instrument.internal_symbol}."
            )

        today = self._today()
        start_dt = period_start(
            period, datetime.combine(today, datetime.min.time(), UTC)
        )
        start = (
            start_dt.date()
            if start_dt is not None
            else date(today.year - DEFAULT_MAX_YEARS, 1, 1)
        )

        frames = []
        with self._lock:
            for suffix, base, step in plan_files(start, today):
                payload = self._get_file(instrument.provider_symbol, suffix)
                frames.append(decode_candles(payload or b"", base, divisor, step))

        frames = [frame for frame in frames if not frame.empty]
        if not frames:
            raise MarketDataError(
                f"No historical data returned for {instrument.internal_symbol}."
            )

        data = pd.concat(frames).sort_index()
        data = data[~data.index.duplicated(keep="last")]
        data = data[data.index >= pd.Timestamp(start, tz=UTC)]
        data.index.name = "timestamp"
        data = drop_weekends(data)

        rule = SUPPORTED_INTERVALS[interval]
        if rule:
            data = (
                data.resample(rule)
                .agg({"Open": "first", "High": "max", "Low": "min", "Close": "last"})
                .dropna()
            )

        data["Adj Close"] = data["Close"]
        return data

    def _cache_path(self, symbol: str, suffix: str) -> Path | None:
        if self._cache_dir is None:
            return None
        return self._cache_dir / "dukascopy" / symbol / suffix

    def _get_file(self, symbol: str, suffix: str) -> bytes | None:
        """Return a completed file from cache or the network.

        A missing file (404, e.g. a weekend day) is cached as an empty marker
        so it is not requested again.
        """
        cache_path = self._cache_path(symbol, suffix)
        if cache_path is not None and cache_path.exists():
            return cache_path.read_bytes() or None

        url = f"{DATAFEED_URL}/{symbol}/{suffix}"
        last_error: Exception | None = None
        for attempt in range(self._retries):
            try:
                payload = self._download(url, self._timeout)
                break
            except (HTTPError, URLError, TimeoutError, OSError) as exc:
                last_error = exc
                if attempt + 1 < self._retries:
                    self._sleep(self._backoff * (2**attempt))
        else:
            logger.warning(
                "Dukascopy download failed after retries",
                extra={"file": suffix, "error_type": type(last_error).__name__},
            )
            raise ProviderUnavailableError(
                "Dukascopy is temporarily unavailable; try again in a minute. "
                "Downloaded files are cached, so each retry gets further."
            ) from last_error

        if cache_path is not None:
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = cache_path.with_suffix(".tmp")
            tmp.write_bytes(payload or b"")
            tmp.replace(cache_path)
        return payload
