from functools import lru_cache

from fastapi import Depends

from vectramark.application.market_data_quality_service import (
    MarketDataQualityService,
)
from vectramark.application.market_data_service import MarketDataService
from vectramark.config.settings import get_settings
from vectramark.infrastructure.market_data.dukascopy_provider import (
    DukascopyProvider,
)
from vectramark.infrastructure.market_data.routing_provider import (
    RoutingMarketDataProvider,
)
from vectramark.infrastructure.market_data.twelve_data_provider import (
    TwelveDataProvider,
)
from vectramark.infrastructure.market_data.yfinance_provider import (
    YahooFinanceProvider,
)
from vectramark.infrastructure.storage.market_store import LocalMarketStore


@lru_cache(maxsize=1)
def get_market_data_service() -> MarketDataService:
    """Return the shared market-data application service."""

    settings = get_settings()
    provider = RoutingMarketDataProvider(
        {
            "yahoo": YahooFinanceProvider(),
            "twelve_data": TwelveDataProvider(settings.twelve_data_api_key),
            "dukascopy": DukascopyProvider(cache_dir=settings.cache_dir),
        }
    )
    store = LocalMarketStore()

    return MarketDataService(
        provider=provider,
        store=store,
    )


def get_market_data_quality_service(
    market_data_service: MarketDataService = Depends(get_market_data_service),
) -> MarketDataQualityService:
    """Build the quality service using the shared market-data service."""

    return MarketDataQualityService(
        market_data_service=market_data_service,
    )
