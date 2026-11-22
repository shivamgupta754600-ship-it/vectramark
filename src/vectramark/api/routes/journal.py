"""Trade journal endpoints."""

from datetime import datetime
from functools import lru_cache
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response
from pydantic import BaseModel, Field, field_validator

from vectramark.application.journal_service import MARKET_TYPES, JournalService
from vectramark.config.settings import get_settings
from vectramark.core.row_guard import validate_row_id
from vectramark.infrastructure.storage.journal_store import JournalStore

router = APIRouter(prefix="/api/v1/journal", tags=["Trade Journal"])

MarketType = Literal["spot", "futures", "index", "forex", "crypto", "stock", "other"]

# Annotated path type so FastAPI documents the bounds and raises 422 before
# the handler is called if the value is out of range.
TradeId = Annotated[int, Path(ge=1, le=2_147_483_647, description="Journal trade ID")]
AlertId = Annotated[int, Path(ge=1, le=2_147_483_647, description="Alert ID")]


@lru_cache(maxsize=1)
def get_journal_service() -> JournalService:
    return JournalService(JournalStore(get_settings().journal_db_path))


class TradeIn(BaseModel):
    symbol: str = Field(min_length=1, max_length=20, pattern=r"^[A-Za-z0-9_./=^-]+$")
    market_type: MarketType | None = None
    side: Literal["long", "short"]
    entry_time: datetime
    entry_price: float = Field(gt=0, le=10_000_000)
    quantity: float = Field(gt=0, le=1_000_000)
    point_value: float = Field(1.0, gt=0, le=100_000)
    stop_price: float | None = Field(None, gt=0, le=10_000_000)
    exit_time: datetime | None = None
    exit_price: float | None = Field(None, gt=0, le=10_000_000)
    fees: float = Field(0.0, ge=0, le=1_000_000)
    strategy: str | None = Field(None, max_length=80)
    tags: list[str] = Field(default_factory=list, max_length=12)
    notes: str | None = Field(None, max_length=4000)

    @field_validator("tags", mode="before")
    @classmethod
    def validate_tags(cls, v: list) -> list:
        if not isinstance(v, list):
            raise ValueError("tags must be a list.")
        for tag in v:
            if not isinstance(tag, str):
                raise ValueError("Each tag must be a string.")
            if len(tag) > 50:
                raise ValueError("Each tag must be at most 50 characters.")
        return v

    @field_validator("exit_time", mode="before")
    @classmethod
    def exit_after_entry(cls, v: datetime | None, info) -> datetime | None:
        """Exit time must be after entry time when both are provided."""
        if v is not None and "entry_time" in (info.data or {}):
            entry = info.data["entry_time"]
            if isinstance(entry, datetime) and isinstance(v, datetime) and v < entry:
                raise ValueError("exit_time must be after entry_time.")
        return v


class TradeUpdate(BaseModel):
    exit_time: datetime | None = None
    exit_price: float | None = Field(None, gt=0, le=10_000_000)
    stop_price: float | None = Field(None, gt=0, le=10_000_000)
    fees: float | None = Field(None, ge=0, le=1_000_000)
    strategy: str | None = Field(None, max_length=80)
    tags: list[str] | None = Field(None, max_length=12)
    notes: str | None = Field(None, max_length=4000)


@router.get("/trades", summary="List journal trades")
def list_trades(
    market_type: MarketType | None = None,
    symbol: str | None = Query(
        None,
        max_length=20,
        pattern=r"^[A-Za-z0-9_./=^-]+$",
        description="Filter by symbol",
    ),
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
    trade_id: TradeId,
    update: TradeUpdate,
    service: JournalService = Depends(get_journal_service),
) -> dict:
    # RLS: validate the ID is in a sane range before hitting the DB.
    try:
        safe_id = validate_row_id(trade_id)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    try:
        result = service.update(safe_id, update.model_dump(exclude_unset=True))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if result is None:
        raise HTTPException(status_code=404, detail="Trade not found.")
    return result


@router.delete("/trades/{trade_id}", status_code=204, summary="Delete a trade")
def delete_trade(
    trade_id: TradeId,
    service: JournalService = Depends(get_journal_service),
) -> Response:
    # RLS: validate the ID before touching the DB.
    try:
        safe_id = validate_row_id(trade_id)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    if not service.delete(safe_id):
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
