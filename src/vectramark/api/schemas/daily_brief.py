"""Response schema for the AI daily brief."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from vectramark.api.schemas.market_data import MarketSymbol


class BriefLevel(BaseModel):
    """A nearby support or resistance level referenced by the brief."""

    kind: Literal["support", "resistance", "near_price"]
    price: float = Field(gt=0)
    touch_count: int | None = None
    distance_pct: float | None = None


class DailyBriefResponse(BaseModel):
    """Plain-English research brief built from a market snapshot."""

    symbol: MarketSymbol
    market_name: str
    instrument_type: Literal["spot", "futures", "index"]
    provider_symbol: str
    timeframe: Literal["daily", "weekly", "monthly", "yearly"]
    generated_at: datetime
    as_of: datetime | None = None
    latest_close: float | None = None
    bias: Literal["bullish", "bearish", "neutral"] | None = None
    headline: str = Field(min_length=1)
    summary: str = Field(min_length=1)
    watch_items: list[str]
    key_levels: list[BriefLevel]
    review_required: bool
    data_quality: str | None = None
    unavailable_sections: list[str]
    upcoming_events: list[dict] = Field(default_factory=list)
    writer: Literal["llm", "rule_based"]
    fallback_reason: str | None = None
    disclaimer: str = Field(min_length=1)
