"""Send each market to the data provider configured for its instrument."""

import pandas as pd

from vectramark.core.exceptions import MarketDataError
from vectramark.infrastructure.market_data.provider import MarketDataProvider
from vectramark.infrastructure.market_data.symbol_mapping import (
    get_provider_instrument,
)


class RoutingMarketDataProvider(MarketDataProvider):
    """Delegate requests by the instrument's ``provider`` key."""

    def __init__(self, providers: dict[str, MarketDataProvider]) -> None:
        if not providers:
            raise ValueError("At least one market data provider is required.")
        self._providers = dict(providers)

    def get_historical_data(
        self,
        symbol: str,
        period: str = "1y",
        interval: str = "1d",
    ) -> pd.DataFrame:
        instrument = get_provider_instrument(symbol)
        provider = self._providers.get(instrument.provider)
        if provider is None:
            raise MarketDataError(
                f"No data provider is configured for {instrument.internal_symbol}."
            )
        return provider.get_historical_data(symbol, period=period, interval=interval)
