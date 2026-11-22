from dataclasses import dataclass


@dataclass(frozen=True)
class Market:
    """Configuration describing a supported market."""

    symbol: str
    name: str
    category: str
    description: str
    # Markets on the same underlying (spot gold and gold futures) share news.
    news_group: str = ""

    def __post_init__(self) -> None:
        if not self.news_group:
            object.__setattr__(self, "news_group", self.symbol)


MARKETS: dict[str, Market] = {
    "XAUUSD": Market(
        symbol="XAUUSD",
        name="Gold Spot",
        category="precious_metal",
        news_group="GOLD",
        description=(
            "Spot gold quoted in US dollars per troy ounce (XAU/USD). "
            "This instrument is not a futures contract."
        ),
    ),
    "XAGUSD": Market(
        symbol="XAGUSD",
        name="Silver Spot",
        category="precious_metal",
        news_group="SILVER",
        description=(
            "Spot silver quoted in US dollars per troy ounce (XAG/USD), "
            "sourced from Dukascopy. "
            "This instrument is not a futures contract."
        ),
    ),
    "NAS100": Market(
        symbol="NAS100",
        name="Nasdaq-100 Index",
        category="equity_index",
        news_group="NASDAQ",
        description=(
            "Nasdaq-100 cash index. Configured Yahoo Finance ticker: ^NDX. "
            "This is the index itself, not the futures contract."
        ),
    ),
    "GOLD_FUT": Market(
        symbol="GOLD_FUT",
        name="Gold Futures",
        category="precious_metal",
        news_group="GOLD",
        description=(
            "Gold futures quoted in US dollars. "
            "Configured Yahoo Finance ticker: GC=F. "
            "This instrument is not spot gold."
        ),
    ),
    "SILVER_FUT": Market(
        symbol="SILVER_FUT",
        name="Silver Futures",
        category="precious_metal",
        news_group="SILVER",
        description=(
            "Silver futures quoted in US dollars. "
            "Configured Yahoo Finance ticker: SI=F. "
            "This instrument is not spot silver."
        ),
    ),
    "NASDAQ100": Market(
        symbol="NASDAQ100",
        name="Nasdaq-100 E-mini Futures",
        category="equity_index",
        news_group="NASDAQ",
        description=(
            "E-mini Nasdaq-100 futures based on the Nasdaq-100 Index. "
            "Configured Yahoo Finance ticker: NQ=F. "
            "This is futures-market data, not the cash index."
        ),
    ),
    "SP500": Market(
        symbol="SP500",
        name="E-mini S&P 500 Futures",
        category="equity_index",
        description=(
            "E-mini S&P 500 index futures. "
            "Configured Yahoo Finance ticker: ES=F. "
            "This is futures-market data, not the cash index."
        ),
    ),
    "DJIA": Market(
        symbol="DJIA",
        name="E-mini Dow Futures",
        category="equity_index",
        description=(
            "Dow Jones index futures. "
            "Configured Yahoo Finance ticker: YM=F. "
            "This is futures-market data, not the cash index."
        ),
    ),
    "DXY": Market(
        symbol="DXY",
        name="US Dollar Index",
        category="macro",
        description=(
            "ICE US Dollar Index. Configured Yahoo Finance ticker: DX-Y.NYB. "
            "Used as a macro driver for metals and indices."
        ),
    ),
    "US10Y": Market(
        symbol="US10Y",
        name="US 10-Year Yield",
        category="macro",
        description=(
            "10-year US Treasury yield in percent. "
            "Configured Yahoo Finance ticker: ^TNX."
        ),
    ),
}

SUPPORTED_SYMBOLS: tuple[str, ...] = tuple(MARKETS)


def get_market(symbol: str) -> Market:
    """Return configuration for a supported internal market symbol."""
    if not isinstance(symbol, str):
        raise ValueError("Market symbol must be a string.")

    normalized_symbol = symbol.strip().upper()

    if not normalized_symbol:
        raise ValueError("Market symbol cannot be empty.")

    try:
        return MARKETS[normalized_symbol]
    except KeyError as exc:
        raise ValueError("Unsupported market symbol.") from exc


def list_markets() -> list[Market]:
    """Return all configured markets."""
    return list(MARKETS.values())
