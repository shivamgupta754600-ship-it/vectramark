"""Dependencies for the analytics API."""

from functools import lru_cache

from fastapi import Depends

from vectramark.api.dependencies import (
    get_market_data_quality_service,
    get_market_data_service,
)
from vectramark.application.daily_brief_service import (
    BriefWriter,
    DailyBriefService,
    GroqBriefWriter,
)
from vectramark.application.market_bias_service import MarketBiasService
from vectramark.application.market_data_quality_service import (
    MarketDataQualityService,
)
from vectramark.application.market_data_service import (
    MarketDataService,
)
from vectramark.application.market_insights_service import MarketInsightsService
from vectramark.application.market_research_snapshot_service import (
    MarketResearchSnapshotService,
)
from vectramark.application.market_safety_service import MarketSafetyService
from vectramark.application.news_context_service import NewsContextService
from vectramark.application.support_resistance_service import (
    SupportResistanceService,
)
from vectramark.config.settings import get_settings
from vectramark.domain.analytics.analytics_service import AnalyticsService
from vectramark.infrastructure.calendar.forexfactory_calendar import (
    ForexFactoryCalendar,
)


@lru_cache(maxsize=1)
def get_analytics_service() -> AnalyticsService:
    """Return a reusable analytics service."""
    return AnalyticsService()


def get_market_research_snapshot_service(
    market_data_service: MarketDataService = Depends(get_market_data_service),
    market_data_quality_service: MarketDataQualityService = Depends(
        get_market_data_quality_service
    ),
) -> MarketResearchSnapshotService:
    """Build the service that coordinates market research sections."""
    context_service = NewsContextService()

    return MarketResearchSnapshotService(
        bias_service=MarketBiasService(market_data_service),
        support_resistance_service=SupportResistanceService(market_data_service),
        news_context_service=context_service,
        market_safety_service=MarketSafetyService(context_service=context_service),
        market_data_quality_service=market_data_quality_service,
    )


@lru_cache(maxsize=1)
def get_calendar() -> ForexFactoryCalendar:
    """Return the shared, cached economic calendar."""
    return ForexFactoryCalendar(cache_dir=get_settings().cache_dir)


@lru_cache(maxsize=1)
def get_brief_writer() -> BriefWriter | None:
    """Return the configured LLM brief writer, or None for rule-based briefs."""
    settings = get_settings()
    if not settings.groq_api_key or not settings.groq_model:
        return None
    return GroqBriefWriter(
        api_key=settings.groq_api_key,
        model=settings.groq_model,
    )


def get_daily_brief_service(
    snapshot_service: MarketResearchSnapshotService = Depends(
        get_market_research_snapshot_service
    ),
    market_data_service: MarketDataService = Depends(get_market_data_service),
) -> DailyBriefService:
    """Build the daily brief service on top of the research snapshot."""
    insights = MarketInsightsService(market_data_service, calendar=get_calendar())
    return DailyBriefService(
        snapshot_service=snapshot_service,
        writer=get_brief_writer(),
        events_provider=insights.upcoming_high_impact,
    )
