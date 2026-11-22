from dataclasses import dataclass
from typing import Literal

from vectramark.core.exceptions import MarketDataError

InstrumentType = Literal["spot", "futures", "index"]
ProviderKey = Literal["yahoo", "twelve_data", "dukascopy"]

PROVIDER_DISPLAY_NAMES: dict[str, str] = {
    "yahoo": "Yahoo Finance via yfinance",
    "twelve_data": "Twelve Data",
    "dukascopy": "Dukascopy (free historical feed)",
}

# Kept for callers that only deal with Yahoo-sourced instruments.
DATA_PROVIDER_NAME = PROVIDER_DISPLAY_NAMES["yahoo"]


@dataclass(frozen=True)
class ProviderInstrument:
    """Provider-specific identity for an internal market."""

    internal_symbol: str
    provider_symbol: str
    instrument_type: InstrumentType
    description: str
    provider: ProviderKey = "yahoo"

    @property
    def provider_name(self) -> str:
        return PROVIDER_DISPLAY_NAMES[self.provider]


PROVIDER_INSTRUMENTS: dict[str, ProviderInstrument] = {
    # Spot precious metals (OTC, quoted in USD per troy ounce).
    "XAUUSD": ProviderInstrument(
        internal_symbol="XAUUSD",
        provider_symbol="XAU/USD",
        instrument_type="spot",
        provider="twelve_data",
        description=(
            "Spot gold in US dollars per troy ounce from Twelve Data (XAU/USD). "
            "This is not a futures contract."
        ),
    ),
    # Twelve Data's free plan excludes XAG/USD, so silver uses Dukascopy.
    "XAGUSD": ProviderInstrument(
        internal_symbol="XAGUSD",
        provider_symbol="XAGUSD",
        instrument_type="spot",
        provider="dukascopy",
        description=(
            "Spot silver in US dollars per troy ounce from Dukascopy's free "
            "historical feed (bid prices, daily UTC candles). "
            "This is not a futures contract."
        ),
    ),
    # Cash index.
    "NAS100": ProviderInstrument(
        internal_symbol="NAS100",
        provider_symbol="^NDX",
        instrument_type="index",
        description=(
            "Nasdaq-100 cash index from Yahoo Finance using ^NDX. "
            "This is not the futures contract."
        ),
    ),
    # Futures.
    "GOLD_FUT": ProviderInstrument(
        internal_symbol="GOLD_FUT",
        provider_symbol="GC=F",
        instrument_type="futures",
        description=(
            "Gold futures from Yahoo Finance using GC=F. This is not spot gold."
        ),
    ),
    "SILVER_FUT": ProviderInstrument(
        internal_symbol="SILVER_FUT",
        provider_symbol="SI=F",
        instrument_type="futures",
        description=(
            "Silver futures from Yahoo Finance using SI=F. This is not spot silver."
        ),
    ),
    "NASDAQ100": ProviderInstrument(
        internal_symbol="NASDAQ100",
        provider_symbol="NQ=F",
        instrument_type="futures",
        description=(
            "E-mini Nasdaq-100 futures based on the Nasdaq-100 Index, "
            "using Yahoo Finance ticker NQ=F. "
            "This is not the cash index."
        ),
    ),
    "SP500": ProviderInstrument(
        internal_symbol="SP500",
        provider_symbol="ES=F",
        instrument_type="futures",
        description=(
            "E-mini S&P 500 futures using Yahoo Finance ticker ES=F. "
            "This is not the cash index."
        ),
    ),
    "DJIA": ProviderInstrument(
        internal_symbol="DJIA",
        provider_symbol="YM=F",
        instrument_type="futures",
        description=(
            "Dow Jones futures using Yahoo Finance ticker YM=F. "
            "This is not the cash index."
        ),
    ),
    # Macro drivers.
    "DXY": ProviderInstrument(
        internal_symbol="DXY",
        provider_symbol="DX-Y.NYB",
        instrument_type="index",
        description=(
            "ICE US Dollar Index from Yahoo Finance using DX-Y.NYB. "
            "Used as the dollar-strength driver for metals and indices."
        ),
    ),
    "US10Y": ProviderInstrument(
        internal_symbol="US10Y",
        provider_symbol="^TNX",
        instrument_type="index",
        description=(
            "CBOE 10-year US Treasury yield index from Yahoo Finance using ^TNX, "
            "quoted in percent."
        ),
    ),
}


def get_provider_instrument(internal_symbol: str) -> ProviderInstrument:
    """Resolve an internal market symbol to its configured provider ticker."""
    if not isinstance(internal_symbol, str):
        raise MarketDataError("Market symbol must be a string.")

    normalized_symbol = internal_symbol.strip().upper()

    if not normalized_symbol:
        raise MarketDataError("Market symbol cannot be empty.")

    try:
        return PROVIDER_INSTRUMENTS[normalized_symbol]
    except KeyError as exc:
        raise MarketDataError("Unsupported provider instrument.") from exc


def list_provider_instruments() -> list[ProviderInstrument]:
    """Return all configured provider instruments."""
    return list(PROVIDER_INSTRUMENTS.values())
