"""Tests for the Dukascopy free spot-data provider."""

import lzma
import struct
from datetime import UTC, date, datetime, timedelta
from urllib.error import HTTPError

import pytest

from vectramark.core.exceptions import MarketDataError, ProviderUnavailableError
from vectramark.infrastructure.market_data.dukascopy_provider import (
    DukascopyProvider,
    decode_candles,
    plan_files,
)

RECORD = struct.Struct(">5if")


def bi5(*records: tuple[int, int, int, int, int, float]) -> bytes:
    """Build a compressed candle file: (offset, open, close, low, high, volume)."""
    return lzma.compress(b"".join(RECORD.pack(*r) for r in records))


def test_decode_daily_candles_scales_prices_and_skips_closed_days() -> None:
    payload = bi5(
        (0, 40000, 41000, 39500, 41200, 10.0),
        (86400, 41000, 41000, 41000, 41000, 0.0),  # closed-market filler
        (2 * 86400, 41000, 40500, 40100, 41300, 12.0),
    )
    frame = decode_candles(
        payload, datetime(2025, 1, 1, tzinfo=UTC), 1000, timedelta(days=1)
    )

    assert list(frame.index.date) == [date(2025, 1, 1), date(2025, 1, 3)]
    first = frame.iloc[0]
    assert (first.Open, first.High, first.Low, first.Close) == (40.0, 41.2, 39.5, 41.0)


def test_decode_hourly_candles_aggregates_to_utc_days() -> None:
    payload = bi5(
        (0, 40000, 40100, 39900, 40200, 1.0),
        (3600, 40100, 40500, 40000, 40600, 1.0),
        (24 * 3600, 40500, 40700, 40400, 40800, 1.0),
    )
    frame = decode_candles(
        payload, datetime(2026, 10, 1, tzinfo=UTC), 1000, timedelta(hours=1)
    )

    assert len(frame) == 2
    day = frame.iloc[0]
    assert (day.Open, day.High, day.Low, day.Close) == (40.0, 40.6, 39.9, 40.5)


def test_corrupt_file_is_rejected() -> None:
    with pytest.raises(MarketDataError, match="corrupt"):
        decode_candles(
            b"not lzma", datetime(2025, 1, 1, tzinfo=UTC), 1000, timedelta(days=1)
        )


def test_plan_uses_years_then_months_then_days() -> None:
    files = plan_files(date(2025, 11, 22), date(2026, 3, 4))
    names = [suffix for suffix, _, _ in files]

    assert names == [
        "2025/BID_candles_day_1.bi5",
        "2026/00/BID_candles_hour_1.bi5",
        "2026/01/BID_candles_hour_1.bi5",
        "2026/02/01/BID_candles_min_1.bi5",
        "2026/02/02/BID_candles_min_1.bi5",
        "2026/02/03/BID_candles_min_1.bi5",
    ]


def test_plan_on_first_day_of_month_has_no_day_files() -> None:
    names = [s for s, _, _ in plan_files(date(2026, 5, 10), date(2026, 6, 1))]

    assert names == ["2026/04/BID_candles_hour_1.bi5"]


class FakeDownloader:
    def __init__(self, responses: dict[str, list[object]]) -> None:
        self.responses = responses
        self.calls: list[str] = []

    def __call__(self, url: str, timeout: float) -> bytes | None:
        self.calls.append(url)
        suffix = url.split("/XAGUSD/", 1)[1]
        queue = self.responses.get(suffix, [None])
        result = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(result, Exception):
            raise result
        return result


def make_provider(downloader, tmp_path, today=date(2026, 1, 3)) -> DukascopyProvider:
    return DukascopyProvider(
        cache_dir=tmp_path,
        downloader=downloader,
        sleep=lambda _: None,
        today=lambda: today,
    )


def year_file() -> bytes:
    records = []
    for day in range(365):
        price = 30000 + day * 100
        records.append((day * 86400, price, price + 50, price - 80, price + 90, 5.0))
    return bi5(*records)


def test_fetch_retries_503_then_caches(tmp_path) -> None:
    error = HTTPError("u", 503, "busy", None, None)
    downloader = FakeDownloader(
        {
            "2025/BID_candles_day_1.bi5": [error, error, year_file()],
            "2026/00/01/BID_candles_min_1.bi5": [
                bi5((0, 66000, 66500, 65900, 66600, 1.0))
            ],
            "2026/00/02/BID_candles_min_1.bi5": [
                bi5((60, 66500, 67000, 66400, 67100, 1.0))
            ],
        }
    )
    provider = make_provider(downloader, tmp_path)

    frame = provider.get_historical_data("XAGUSD", "1y", "1d")

    assert frame.index.max().date() == date(2026, 1, 2)
    assert frame["Close"].iloc[-1] == pytest.approx(67.0)
    assert list(frame.columns) == ["Open", "High", "Low", "Close", "Adj Close"]
    first_calls = len(downloader.calls)
    assert first_calls == 5  # 3 tries for the year + 2 day files

    provider.get_historical_data("XAGUSD", "1y", "1d")
    assert len(downloader.calls) == first_calls  # all served from cache


def test_missing_files_are_cached_as_empty(tmp_path) -> None:
    downloader = FakeDownloader({"2025/BID_candles_day_1.bi5": [year_file()]})
    provider = make_provider(downloader, tmp_path)

    provider.get_historical_data("XAGUSD", "1y", "1d")
    provider.get_historical_data("XAGUSD", "1y", "1d")

    assert len(downloader.calls) == 3


def test_persistent_failure_raises_without_partial_data(tmp_path) -> None:
    downloader = FakeDownloader({"2025/BID_candles_day_1.bi5": [TimeoutError("slow")]})
    provider = make_provider(downloader, tmp_path)

    with pytest.raises(ProviderUnavailableError, match="temporarily unavailable"):
        provider.get_historical_data("XAGUSD", "1y", "1d")


def test_weekly_interval_is_resampled(tmp_path) -> None:
    downloader = FakeDownloader({"2025/BID_candles_day_1.bi5": [year_file()]})
    frame = make_provider(downloader, tmp_path).get_historical_data(
        "XAGUSD", "1y", "1wk"
    )

    assert 50 <= len(frame) <= 54


def test_intraday_interval_is_rejected(tmp_path) -> None:
    with pytest.raises(MarketDataError, match="1d, 1wk"):
        make_provider(FakeDownloader({}), tmp_path).get_historical_data(
            "XAGUSD", "1y", "1h"
        )
