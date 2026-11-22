import pytest

from vectramark.core.exceptions import MarketDataError
from vectramark.infrastructure.market_data.symbol_mapping import (
    get_provider_instrument,
    list_provider_instruments,
)


@pytest.mark.parametrize(
    ("symbol", "provider_symbol"),
    [
        ("GOLD_FUT", "GC=F"),
        ("SILVER_FUT", "SI=F"),
        ("NASDAQ100", "NQ=F"),
        ("SP500", "ES=F"),
        ("DJIA", "YM=F"),
    ],
)
def test_all_market_mappings_are_futures(symbol, provider_symbol):
    instrument = get_provider_instrument(symbol)

    assert instrument.internal_symbol == symbol
    assert instrument.provider_symbol == provider_symbol
    assert instrument.instrument_type == "futures"
    assert "futures" in instrument.description.lower()


def test_symbol_lookup_is_case_insensitive():
    assert get_provider_instrument("xauusd").internal_symbol == "XAUUSD"


@pytest.mark.parametrize("symbol", ["", "UNKNOWN", "../XAUUSD", None])
def test_unknown_symbol_is_rejected(symbol):
    with pytest.raises(MarketDataError):
        get_provider_instrument(symbol)


@pytest.mark.parametrize(
    ("symbol", "ticker", "provider"),
    [("XAUUSD", "XAU/USD", "twelve_data"), ("XAGUSD", "XAGUSD", "dukascopy")],
)
def test_spot_metal_sources(symbol, ticker, provider):
    instrument = get_provider_instrument(symbol)

    assert instrument.provider_symbol == ticker
    assert instrument.instrument_type == "spot"
    assert instrument.provider == provider


def test_nas100_uses_the_cash_index_ticker():
    instrument = get_provider_instrument("NAS100")

    assert instrument.provider_symbol == "^NDX"
    assert instrument.instrument_type == "index"
    assert instrument.provider == "yahoo"


def test_all_eight_instruments_are_configured():
    instruments = list_provider_instruments()

    assert len(instruments) == 8
    assert sum(item.instrument_type == "futures" for item in instruments) == 5


def test_futures_never_point_at_spot_or_cash_tickers():
    futures_tickers = {
        instrument.provider_symbol
        for instrument in list_provider_instruments()
        if instrument.instrument_type == "futures"
    }

    assert all(ticker.endswith("=F") for ticker in futures_tickers)
