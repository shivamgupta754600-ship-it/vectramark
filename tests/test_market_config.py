import pytest

from vectramark.data.market_config import MARKETS, get_market, list_markets

FUTURES = ["GOLD_FUT", "SILVER_FUT", "NASDAQ100", "SP500", "DJIA"]
SPOT = ["XAUUSD", "XAGUSD"]


def test_ten_markets_are_configured():
    assert len(MARKETS) == 10
    assert len(list_markets()) == 10
    assert {"DXY", "US10Y"} <= set(MARKETS)


@pytest.mark.parametrize("symbol", FUTURES)
def test_futures_markets_are_labelled_futures(symbol):
    market = get_market(symbol)

    assert market.symbol == symbol
    assert "futures" in market.name.lower()
    assert "futures" in market.description.lower()


@pytest.mark.parametrize("symbol", SPOT)
def test_spot_markets_are_labelled_spot(symbol):
    market = get_market(symbol)

    assert "spot" in market.name.lower()
    assert "not a futures contract" in market.description.lower()


def test_nas100_is_the_cash_index():
    market = get_market("NAS100")

    assert market.name == "Nasdaq-100 Index"
    assert "^NDX" in market.description
    assert "not the futures contract" in market.description


@pytest.mark.parametrize(
    ("spot", "futures"),
    [("XAUUSD", "GOLD_FUT"), ("XAGUSD", "SILVER_FUT"), ("NAS100", "NASDAQ100")],
)
def test_spot_and_futures_share_a_news_group(spot, futures):
    assert get_market(spot).news_group == get_market(futures).news_group


def test_news_group_defaults_to_symbol():
    assert get_market("SP500").news_group == "SP500"


def test_market_lookup_is_case_insensitive():
    assert get_market("xauusd") == get_market("XAUUSD")


def test_unsupported_market_raises_error():
    with pytest.raises(ValueError, match="Unsupported market"):
        get_market("UNKNOWN")


@pytest.mark.parametrize(
    ("symbol", "provider_ticker"),
    [
        ("GOLD_FUT", "GC=F"),
        ("SILVER_FUT", "SI=F"),
        ("NASDAQ100", "NQ=F"),
        ("SP500", "ES=F"),
        ("DJIA", "YM=F"),
    ],
)
def test_market_description_identifies_futures_ticker(symbol, provider_ticker):
    assert provider_ticker in get_market(symbol).description
