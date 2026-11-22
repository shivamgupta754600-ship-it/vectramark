"""Money management: prop-challenge evaluation simulator."""

from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from vectramark.domain.risk.prop_eval import (
    PRESETS,
    EvalRules,
    TraderProfile,
    recommend,
    risk_sweep,
    simulate,
)

router = APIRouter(prefix="/api/v1/risk", tags=["Risk & Evaluation"])

DISCLAIMER = (
    "Simulated probabilities from your inputs, assuming independent trades. "
    "Real results depend on your actual edge and discipline. Check the exact "
    "rules of any evaluation you take; they vary by provider."
)


class EvalRulesIn(BaseModel):
    account_size: float = Field(100_000, ge=1_000, le=10_000_000)
    profit_target_pct: float = Field(10, ge=0.5, le=50)
    max_daily_loss_pct: float = Field(5, ge=0.5, le=50)
    max_drawdown_pct: float = Field(10, ge=1, le=50)
    drawdown_type: Literal["static", "trailing"] = "static"
    min_trading_days: int = Field(4, ge=0, le=60)
    max_trading_days: int = Field(60, ge=1, le=250)


class TraderIn(BaseModel):
    win_rate: float = Field(0.45, ge=0.01, le=0.99)
    reward_risk: float = Field(2.0, ge=0.1, le=20)
    risk_pct: float = Field(1.0, ge=0.05, le=10)
    trades_per_day: float = Field(2.0, ge=0.2, le=20)
    daily_stop_pct: float | None = Field(None, ge=0.1, le=50)


class PropEvalRequest(BaseModel):
    rules: EvalRulesIn = EvalRulesIn()
    trader: TraderIn = TraderIn()
    simulations: int = Field(5000, ge=100, le=20_000)
    sample_paths: int = Field(30, ge=0, le=100)


@router.get("/prop-eval/presets", summary="Typical evaluation rule sets")
def get_presets() -> dict:
    return PRESETS


@router.post("/prop-eval/simulate", summary="Simulate a funded-account evaluation")
def simulate_prop_eval(request: PropEvalRequest) -> dict:
    rules = EvalRules(**request.rules.model_dump())
    trader = TraderProfile(**request.trader.model_dump())
    try:
        result = simulate(
            rules,
            trader,
            simulations=request.simulations,
            sample_paths=request.sample_paths,
        )
        sweep = risk_sweep(rules, trader)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {
        "result": result,
        "risk_sweep": sweep,
        "recommended": recommend(sweep),
        "inputs": {"rules": request.rules, "trader": request.trader},
        "disclaimer": DISCLAIMER,
    }
