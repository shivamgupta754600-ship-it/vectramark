"""Trade journal endpoints."""

from datetime import datetime
from functools import lru_cache
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field

from vectramark.application.journal_service import MARKET_TYPES, JournalService
from vectramark.config.settings import get_settings
from vectramark.infrastructure.storage.journal_store import JournalStore

router = APIRouter(prefix="/api/v1/journal", tags=["Trade Journal"])

MarketType = Literal["spot", "futures", "index", "forex", "crypto", "stock", "other"]


@lru_cache(maxsize=1)
def get_journal_service() -> JournalService:
    return JournalService(JournalStore(get_settings().journal_db_path))


class TradeIn(BaseModel):
    symbol: str = Field(min_length=1, max_length=20, pattern=r"^[A-Za-z0-9_./=^-]+$")
    market_type: MarketType | None = None
    side: Literal["long", "short"]
    entry_time: datetime
    entry_price: float = Field(gt=0)
    quantity: float = Field(gt=0)
    point_value: float = Field(1.0, gt=0)
    stop_price: float | None = Field(None, gt=0)
    exit_time: datetime | None = None
    exit_price: float | None = Field(None, gt=0)
    fees: float = Field(0.0, ge=0)
    strategy: str | None = Field(None, max_length=80)
    tags: list[str] = Field(default_factory=list, max_length=12)
    notes: str | None = Field(None, max_length=4000)


class TradeUpdate(BaseModel):
    exit_time: datetime | None = None
    exit_price: float | None = Field(None, gt=0)
    stop_price: float | None = Field(None, gt=0)
    fees: float | None = Field(None, ge=0)
    strategy: str | None = Field(None, max_length=80)
    tags: list[str] | None = Field(None, max_length=12)
    notes: str | None = Field(None, max_length=4000)


@router.get("/trades", summary="List journal trades")
def list_trades(
    market_type: MarketType | None = None,
    symbol: str | None = Query(None, max_length=20),
    service: JournalService = Depends(get_journal_service),
) -> list[dict]:
    return service.list(market_type=market_type, symbol=symbol)


@router.post("/trades", status_code=201, summary="Log a trade")
def add_trade(
    trade: TradeIn, service: JournalService = Depends(get_journal_service)
) -> dict:
    try:
        return service.add(trade.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.patch("/trades/{trade_id}", summary="Close or edit a trade")
def update_trade(
    trade_id: int,
    update: TradeUpdate,
    service: JournalService = Depends(get_journal_service),
) -> dict:
    try:
        result = service.update(trade_id, update.model_dump(exclude_unset=True))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if result is None:
        raise HTTPException(status_code=404, detail="Trade not found.")
    return result


@router.delete("/trades/{trade_id}", status_code=204, summary="Delete a trade")
def delete_trade(
    trade_id: int, service: JournalService = Depends(get_journal_service)
) -> Response:
    if not service.delete(trade_id):
        raise HTTPException(status_code=404, detail="Trade not found.")
    return Response(status_code=204)


@router.get("/stats", summary="Performance by market type, symbol, and strategy")
def get_stats(
    market_type: MarketType | None = None,
    service: JournalService = Depends(get_journal_service),
) -> dict:
    return service.stats(market_type=market_type)


@router.get("/market-types", summary="Allowed market types")
def get_market_types() -> list[str]:
    return list(MARKET_TYPES)
