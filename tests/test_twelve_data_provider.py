"""Tests for the Twelve Data spot provider and provider routing."""

import json
from datetime import UTC, datetime

import pandas as pd
import pytest

from vectramark.core.exceptions import MarketDataError, ProviderNotConfiguredError
from vectramark.infrastructure.market_data.routing_provider import (
    RoutingMarketDataProvider,
)
from vectramark.infrastructure.market_data.twelve_data_provider import (
    TwelveDataProvider,
    period_start,
)

SAMPLE = {
    "meta": {"symbol": "XAU/USD", "interval": "1day"},
    "status": "ok",
    "values": [
        {
            "datetime": "2026-11-19",
            "open": "3690.1",
            "high": "3705.0",
            "low": "3650.2",
            "close": "3685.5",
        },
        {
            "datetime": "2026-11-20",
            "open": "3685.5",
            "high": "3690.0",
            "low": "3505.0",
            "close": "3515.4",
        },
    ],
}


class FakeFetcher:
    def __init__(self, payload: object) -> None:
        self.payload = payload
        self.url: str | None = None
        self.headers: dict[str, str] = {}

    def __call__(self, url: str, headers: dict[str, str], timeout: float) -> bytes:
        self.url = url
        self.headers = headers
        if isinstance(self.payload, Exception):
            raise self.payload
        return json.dumps(self.payload).encode()


def test_spot_gold_request_and_frame_shape() -> None:
    fetcher = FakeFetcher(SAMPLE)
    frame = TwelveDataProvider("secret-key", fetcher=fetcher).get_historical_data(
        "XAUUSD", "1y", "1d"
    )

    assert fetcher.url is not None
    assert "symbol=XAU%2FUSD" in fetcher.url
    assert "interval=1day" in fetcher.url
    assert "secret-key" not in fetcher.url
    assert fetcher.headers["Authorization"] == "apikey secret-key"

    assert list(frame.columns) == ["Open", "High", "Low", "Close", "Adj Close"]
    assert frame.index.tz is not None
    assert frame.index.is_monotonic_increasing
    assert frame["Close"].iloc[-1] == pytest.approx(3515.4)


def test_missing_api_key_explains_how_to_fix() -> None:
    with pytest.raises(MarketDataError, match="TWELVE_DATA_API_KEY"):
        TwelveDataProvider("").get_historical_data("XAGUSD")


@pytest.mark.parametrize(
    ("code", "message"),
    [(401, "API key"), (429, "rate limit"), (400, "no data")],
)
def test_api_errors_are_reported(code: int, message: str) -> None:
    fetcher = FakeFetcher({"status": "error", "code": code, "message": "x"})

    with pytest.raises(MarketDataError, match=message):
        TwelveDataProvider("k", fetcher=fetcher).get_historical_data("XAUUSD")


def test_network_failure_becomes_market_data_error() -> None:
    fetcher = FakeFetcher(TimeoutError("slow"))

    with pytest.raises(MarketDataError, match="provider failed"):
        TwelveDataProvider("k", fetcher=fetcher).get_historical_data("XAUUSD")


def test_unsupported_interval_is_rejected() -> None:
    with pytest.raises(MarketDataError, match="interval"):
        TwelveDataProvider("k", fetcher=FakeFetcher(SAMPLE)).get_historical_data(
            "XAUUSD", "1y", "3mo"
        )


def test_period_start() -> None:
    now = datetime(2026, 11, 22, tzinfo=UTC)

    assert period_start("max", now) is None
    assert period_start("ytd", now) == datetime(2026, 1, 1, tzinfo=UTC)
    assert period_start("1y", now).year == 2025
    with pytest.raises(MarketDataError):
        period_start("7y", now)


class RecordingProvider:
    def __init__(self, name: str) -> None:
        self.name = name
        self.calls: list[str] = []

    def get_historical_data(self, symbol, period="1y", interval="1d"):
        self.calls.append(symbol)
        return pd.DataFrame()


def test_routing_sends_each_market_to_its_provider() -> None:
    yahoo, twelve = RecordingProvider("yahoo"), RecordingProvider("twelve")
    duka = RecordingProvider("dukascopy")
    router = RoutingMarketDataProvider(
        {"yahoo": yahoo, "twelve_data": twelve, "dukascopy": duka}
    )

    for symbol in ("XAUUSD", "XAGUSD", "NAS100", "GOLD_FUT", "NASDAQ100"):
        router.get_historical_data(symbol)

    assert twelve.calls == ["XAUUSD"]
    assert duka.calls == ["XAGUSD"]
    assert yahoo.calls == ["NAS100", "GOLD_FUT", "NASDAQ100"]


def test_routing_without_provider_raises() -> None:
    router = RoutingMarketDataProvider({"yahoo": RecordingProvider("yahoo")})

    with pytest.raises(MarketDataError, match="No data provider"):
        router.get_historical_data("XAUUSD")


def test_missing_key_is_a_provider_configuration_error() -> None:
    with pytest.raises(ProviderNotConfiguredError):
        TwelveDataProvider("").get_historical_data("XAUUSD")
