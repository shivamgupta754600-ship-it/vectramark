"""Strategy catalog and backtests."""

import logging
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder

from vectramark.api.dependencies import get_market_data_service
from vectramark.api.schemas.market_data import MarketSymbol
from vectramark.application.market_data_service import MarketDataService
from vectramark.core.exceptions import (
    MarketDataError,
    ProviderNotConfiguredError,
    ProviderUnavailableError,
)
from vectramark.domain.strategies.backtest import BacktestConfig, run_backtest
from vectramark.domain.strategies.catalog import STRATEGIES, get_strategy

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/strategies", tags=["Strategies"])

DISCLAIMER = (
    "Historical simulation for education only. Past results do not predict "
    "future returns; real fills, slippage, and costs differ."
)


@router.get("", summary="List the built-in strategies")
def list_strategies() -> list[dict]:
    return [
        {
            "id": s.id,
            "name": s.name,
            "style": s.style,
            "summary": s.summary,
            "rules": list(s.rules),
            "best_for": s.best_for,
            "risks": s.risks,
        }
        for s in STRATEGIES.values()
    ]


@router.get("/{strategy_id}/backtest/{symbol}", summary="Backtest a strategy")
def backtest_strategy(
    strategy_id: str,
    symbol: MarketSymbol,
    period: Literal["1y", "2y", "5y", "10y"] = "2y",
    direction: Literal["long_only", "short_only", "both"] = "both",
    risk_pct: float = Query(default=1.0, ge=0.05, le=10),
    stop_atr: float = Query(default=2.0, ge=0.25, le=10),
    take_profit_r: float | None = Query(default=2.0, ge=0.25, le=20),
    starting_balance: float = Query(default=100_000, ge=1_000, le=100_000_000),
    cost_bps: float = Query(default=2.0, ge=0, le=100),
    market_data_service: MarketDataService = Depends(get_market_data_service),
) -> dict:
    try:
        strategy = get_strategy(strategy_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail="Unknown strategy.") from exc

    try:
        data = market_data_service.fetch_and_store(symbol, period=period, interval="1d")
    except (ProviderNotConfiguredError, ProviderUnavailableError) as exc:
        raise HTTPException(
            status_code=503,
            detail="Market data service is temporarily unavailable.",
        ) from exc
    except MarketDataError as exc:
        raise HTTPException(
            status_code=502, detail="Market data is unavailable."
        ) from exc

    if len(data) < 260:
        raise HTTPException(
            status_code=422,
            detail="About one year of daily data is needed; try a longer period.",
        )

    config = BacktestConfig(
        starting_balance=starting_balance,
        risk_pct=risk_pct,
        stop_atr=stop_atr,
        take_profit_r=take_profit_r,
        direction=direction,
        cost_bps=cost_bps,
    )
    result = run_backtest(data, strategy.signals(data), config)
    result.update(
        strategy={"id": strategy.id, "name": strategy.name},
        symbol=symbol,
        period=period,
        candles=len(data),
        disclaimer=DISCLAIMER,
    )
    return jsonable_encoder(result)
