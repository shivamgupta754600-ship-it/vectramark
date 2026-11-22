"""Pro insights: positioning, volatility, seasonality, overview, alerts."""

import logging
from functools import lru_cache
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Response
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, Field

from vectramark.api.analytics_dependencies import get_brief_writer, get_calendar
from vectramark.api.dependencies import get_market_data_service
from vectramark.api.schemas.market_data import MarketSymbol
from vectramark.application.alert_service import AlertService
from vectramark.application.market_insights_service import MarketInsightsService
from vectramark.application.overview_brief import write_overview
from vectramark.application.pro_insights_service import ProInsightsService
from vectramark.config.settings import get_settings
from vectramark.core.exceptions import (
    MarketDataError,
    ProviderNotConfiguredError,
    ProviderUnavailableError,
    ResearchError,
)
from vectramark.core.row_guard import validate_row_id
from vectramark.infrastructure.macro.cftc_cot import CftcCotClient
from vectramark.infrastructure.macro.treasury_real_yields import TreasuryRealYields
from vectramark.infrastructure.market_data.vol_index import VolIndexClient
from vectramark.infrastructure.storage.alert_store import AlertStore

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1", tags=["Pro Insights"])


@lru_cache(maxsize=1)
def get_pro_service() -> ProInsightsService:
    cache_dir = get_settings().cache_dir
    return ProInsightsService(
        market_data_service=get_market_data_service(),
        cot=CftcCotClient(cache_dir=cache_dir),
        real_yields=TreasuryRealYields(cache_dir=cache_dir),
        vol_index=VolIndexClient(),
    )


@lru_cache(maxsize=1)
def get_alert_service() -> AlertService:
    data = get_market_data_service()
    return AlertService(
        store=AlertStore(get_settings().alerts_db_path),
        prices=lambda symbol: data.fetch_and_store(symbol, period="1mo", interval="1d"),
    )


def _fail(exc: Exception) -> None:
    if isinstance(exc, ProviderNotConfiguredError | ProviderUnavailableError):
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    if isinstance(exc, ResearchError):
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    logger.warning("Pro insight failed: %s", type(exc).__name__)
    raise HTTPException(
        status_code=502, detail="Data is temporarily unavailable."
    ) from exc


@router.get("/analytics/positioning/{symbol}", summary="CFTC COT positioning")
def get_positioning(
    symbol: MarketSymbol, service: ProInsightsService = Depends(get_pro_service)
) -> dict:
    try:
        return jsonable_encoder(service.positioning(symbol))
    except (ResearchError, MarketDataError, ValueError) as exc:
        _fail(exc)


@router.get(
    "/analytics/volatility/{symbol}", summary="Volatility regime and expected move"
)
def get_volatility(
    symbol: MarketSymbol, service: ProInsightsService = Depends(get_pro_service)
) -> dict:
    try:
        return jsonable_encoder(service.volatility(symbol))
    except (MarketDataError, ValueError) as exc:
        _fail(exc)


@router.get("/analytics/seasonality/{symbol}", summary="Monthly seasonality")
def get_seasonality(
    symbol: MarketSymbol, service: ProInsightsService = Depends(get_pro_service)
) -> dict:
    try:
        return jsonable_encoder(service.seasonality(symbol))
    except (MarketDataError, ValueError) as exc:
        _fail(exc)


@router.get("/macro/real-yield", summary="US 10-year real yield (TIPS)")
def get_real_yield(
    symbol: MarketSymbol | None = None,
    service: ProInsightsService = Depends(get_pro_service),
) -> dict:
    try:
        return jsonable_encoder(service.real_yield(symbol))
    except (ResearchError, MarketDataError, ValueError) as exc:
        _fail(exc)


@router.get("/overview", summary="All markets at a glance")
def get_overview(
    fresh: bool = False, service: ProInsightsService = Depends(get_pro_service)
) -> dict:
    return jsonable_encoder(service.overview(fresh=fresh))


@router.get("/overview/brief", summary="Cross-market morning summary")
def get_overview_brief(service: ProInsightsService = Depends(get_pro_service)) -> dict:
    overview = service.overview()
    insights = MarketInsightsService(get_market_data_service(), calendar=get_calendar())
    events = insights.upcoming_high_impact(hours=48)
    result = write_overview(overview, events, get_brief_writer())
    result["generated_at"] = overview["generated_at"]
    result["disclaimer"] = (
        "Research summary only, not financial advice. Built from delayed market data, "
        "weekly CFTC positioning, and the public economic calendar."
    )
    return jsonable_encoder(result)


AlertId = Annotated[int, Path(ge=1, le=2_147_483_647, description="Alert ID")]


class AlertIn(BaseModel):
    symbol: MarketSymbol
    price: float = Field(gt=0, le=10_000_000)
    note: str | None = Field(None, max_length=200)


@router.get("/alerts", summary="List price alerts")
def list_alerts(
    status: Literal["active", "triggered"] | None = None,
    service: AlertService = Depends(get_alert_service),
) -> list[dict]:
    return service.list(status)


@router.post("/alerts", status_code=201, summary="Create a price alert")
def create_alert(
    alert: AlertIn, service: AlertService = Depends(get_alert_service)
) -> dict:
    try:
        return service.create(alert.symbol, alert.price, alert.note)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except MarketDataError as exc:
        _fail(exc)


@router.delete("/alerts/{alert_id}", status_code=204, summary="Delete an alert")
def delete_alert(
    alert_id: AlertId,
    service: AlertService = Depends(get_alert_service),
) -> Response:
    # RLS: validate ID bounds before hitting the DB.
    try:
        safe_id = validate_row_id(alert_id)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    if not service.delete(safe_id):
        raise HTTPException(status_code=404, detail="Alert not found.")
    return Response(status_code=204)


@router.post("/alerts/check", summary="Check alerts now")
def check_alerts(service: AlertService = Depends(get_alert_service)) -> list[dict]:
    return service.check()
