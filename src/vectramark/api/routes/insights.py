"""Chart indicators, multi-timeframe confluence, macro drivers, calendar."""

import logging
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder

from vectramark.api.analytics_dependencies import get_calendar
from vectramark.api.dependencies import get_market_data_service
from vectramark.api.schemas.market_data import MarketSymbol
from vectramark.application.market_data_service import MarketDataService
from vectramark.application.market_insights_service import MarketInsightsService
from vectramark.core.exceptions import (
    MarketDataError,
    ProviderNotConfiguredError,
    ProviderUnavailableError,
    ResearchError,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1", tags=["Market Insights"])


def get_insights_service(
    market_data_service: MarketDataService = Depends(get_market_data_service),
) -> MarketInsightsService:
    return MarketInsightsService(market_data_service, calendar=get_calendar())


def _raise(symbol: str, exc: Exception) -> None:
    if isinstance(exc, ProviderNotConfiguredError | ProviderUnavailableError):
        raise HTTPException(
        status_code=503,
        detail="Service temporarily unavailable. Please try again.",
    ) from exc
    logger.warning("Insight request failed for %s: %s", symbol, type(exc).__name__)
    raise HTTPException(status_code=502, detail="Market data is unavailable.") from exc


@router.get("/analytics/indicators/{symbol}", summary="Indicator series for charts")
def get_indicators(
    symbol: MarketSymbol,
    period: Literal["1mo", "3mo", "6mo", "1y", "2y", "5y"] = "1y",
    service: MarketInsightsService = Depends(get_insights_service),
) -> dict:
    """EMA 20/50/200, Bollinger Bands, RSI 14, MACD, and ATR 14 series."""
    try:
        return jsonable_encoder(service.indicators(symbol, period))
    except (MarketDataError, ValueError) as exc:
        _raise(symbol, exc)


@router.get(
    "/analytics/confluence/{symbol}", summary="Bias on daily, weekly, monthly candles"
)
def get_confluence(
    symbol: MarketSymbol,
    service: MarketInsightsService = Depends(get_insights_service),
) -> dict:
    try:
        return jsonable_encoder(service.confluence(symbol))
    except (MarketDataError, ValueError) as exc:
        _raise(symbol, exc)


@router.get("/analytics/macro/{symbol}", summary="Dollar, yields, and spot-futures gap")
def get_macro(
    symbol: MarketSymbol,
    service: MarketInsightsService = Depends(get_insights_service),
) -> dict:
    try:
        return jsonable_encoder(service.macro(symbol))
    except (MarketDataError, ValueError) as exc:
        _raise(symbol, exc)


@router.get("/calendar", summary="This week's economic calendar")
def get_economic_calendar(
    currency: list[str] = Query(default=["USD"]),
    impact: list[Literal["High", "Medium", "Low", "Holiday"]] = Query(
        default=["High", "Medium"]
    ),
    service: MarketInsightsService = Depends(get_insights_service),
) -> dict:
    try:
        return jsonable_encoder(service.calendar(currency, impact))
    except ResearchError as exc:
        raise HTTPException(
        status_code=503,
        detail="Service temporarily unavailable. Please try again.",
    ) from exc
