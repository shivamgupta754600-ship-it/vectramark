import asyncio
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI

from vectramark.api.routes.analytics import router as analytics_router
from vectramark.api.routes.backtesting import router as backtesting_router
from vectramark.api.routes.dashboard import router as dashboard_router
from vectramark.api.routes.forecasting import router as forecasting_router
from vectramark.api.routes.health import router as health_router
from vectramark.api.routes.insights import router as insights_router
from vectramark.api.routes.journal import router as journal_router
from vectramark.api.routes.market_data import router as market_data_router
from vectramark.api.routes.pro import get_alert_service
from vectramark.api.routes.pro import router as pro_router
from vectramark.api.routes.risk import router as risk_router
from vectramark.api.routes.strategies import router as strategies_router
from vectramark.config.settings import get_settings
from vectramark.core.logging_config import get_logger, setup_logging


async def check_alerts_forever(interval: int) -> None:
    """Check price alerts in the background; waits before the first run."""
    logger = get_logger(__name__)
    while True:
        await asyncio.sleep(interval)
        try:
            fired = await asyncio.to_thread(get_alert_service().check)
            for alert in fired:
                logger.info(
                    "Alert triggered: %s %s %s",
                    alert["symbol"],
                    alert["direction"],
                    alert["price"],
                )
        except Exception:
            logger.exception("Background alert check failed")


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Configure application resources during startup and shutdown."""
    setup_logging()

    logger = get_logger(__name__)
    logger.info("VectraMark backend starting")

    interval = get_settings().alerts_check_seconds
    task = asyncio.create_task(check_alerts_forever(interval)) if interval > 0 else None

    yield

    if task is not None:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task
    logger.info("VectraMark backend shutting down")


settings = get_settings()

app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description=("VectraMark market intelligence and predictive analytics API."),
    lifespan=lifespan,
)

app.include_router(market_data_router)
app.include_router(analytics_router)
app.include_router(forecasting_router)
app.include_router(health_router)
app.include_router(backtesting_router)
app.include_router(dashboard_router)
app.include_router(insights_router)
app.include_router(strategies_router)
app.include_router(risk_router)
app.include_router(journal_router)
app.include_router(pro_router)


@app.get("/", tags=["Root"])
def root() -> dict[str, str]:
    """Return basic API information."""
    return {
        "application": settings.app_name,
        "version": settings.app_version,
        "status": "running",
        "dashboard": "/dashboard",
        "docs": "/docs",
    }
