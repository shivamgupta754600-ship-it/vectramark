from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

MarketSymbol = Literal[
    "XAUUSD",
    "XAGUSD",
    "NAS100",
    "GOLD_FUT",
    "SILVER_FUT",
    "NASDAQ100",
    "SP500",
    "DJIA",
    "DXY",
    "US10Y",
]


class MarketRequest(BaseModel):
    """Validated request for market information."""

    model_config = ConfigDict(extra="forbid")

    symbol: MarketSymbol = Field(
        ...,
        description="Internal VectraMark market identifier.",
        examples=["XAUUSD"],
    )


class MarketResponse(BaseModel):
    """Structured response containing market metadata."""

    symbol: MarketSymbol
    name: str
    category: str
    description: str
