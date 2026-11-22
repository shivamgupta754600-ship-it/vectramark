import asyncio
import logging
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse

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
from vectramark.api.security_middleware import (
    BodySizeLimitMiddleware,
    SecurityHeadersMiddleware,
)
from vectramark.config.settings import get_settings
from vectramark.core.logging_config import get_logger, setup_logging

logger = logging.getLogger(__name__)


async def check_alerts_forever(interval: int) -> None:
    """Check price alerts in the background; waits before the first run."""
    _logger = get_logger(__name__)
    while True:
        await asyncio.sleep(interval)
        try:
            fired = await asyncio.to_thread(get_alert_service().check)
            for alert in fired:
                _logger.info(
                    "Alert triggered: %s %s %s",
                    alert["symbol"],
                    alert["direction"],
                    alert["price"],
                )
        except Exception:
            _logger.exception("Background alert check failed")


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Configure application resources during startup and shutdown."""
    setup_logging()

    _logger = get_logger(__name__)
    _logger.info("VectraMark backend starting")

    interval = get_settings().alerts_check_seconds
    task = asyncio.create_task(check_alerts_forever(interval)) if interval > 0 else None

    yield

    if task is not None:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task
    _logger.info("VectraMark backend shutting down")


settings = get_settings()
_is_dev = settings.environment.lower() in {"development", "dev", "local"}

# ── Docs visibility ───────────────────────────────────────────────────────────
# In development the interactive docs at /docs and /redoc are very useful.
# In any non-dev environment we disable them so they don't expose the full API
# schema to anyone who can reach the server.
_docs_url = "/docs" if _is_dev else None
_redoc_url = "/redoc" if _is_dev else None
_openapi_url = "/openapi.json" if _is_dev else None

app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description="VectraMark market intelligence and predictive analytics API.",
    lifespan=lifespan,
    docs_url=_docs_url,
    redoc_url=_redoc_url,
    openapi_url=_openapi_url,
)

# ── Trusted hosts ─────────────────────────────────────────────────────────────
# Only accept requests that arrive on these Host headers.  This blocks HTTP
# Host-header injection attacks where an attacker controls the Host value to
# poison cache entries or generate links that point to their server.
_allowed_hosts = ["localhost", "127.0.0.1", "0.0.0.0"]
app.add_middleware(TrustedHostMiddleware, allowed_hosts=_allowed_hosts)

# ── CORS ──────────────────────────────────────────────────────────────────────
# Without an explicit CORS policy every browser-based origin can call the API.
# We restrict to the Vite dev server and the production dashboard origin so
# that visiting any other web page cannot silently read your trading data.
_cors_origins = [
    "http://localhost:5173",   # Vite dev server
    "http://127.0.0.1:5173",
    "http://localhost:8000",   # FastAPI static (production build)
    "http://127.0.0.1:8000",
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=False,       # No cookies / auth headers involved
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Accept"],
    max_age=600,                   # Cache preflight for 10 minutes
)

# ── Security headers + body-size guard ────────────────────────────────────────
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(BodySizeLimitMiddleware)

# ── Global unhandled-exception handler ────────────────────────────────────────
# If an exception is not caught by any route handler we return a generic 500
# and log the full traceback server-side.  This prevents stack traces, file
# paths, and internal variable names from leaking to clients.
@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.exception(
        "Unhandled exception on %s %s", request.method, request.url.path
    )
    return JSONResponse(
        status_code=500,
        content={"detail": "An internal server error occurred."},
    )


# ── Routers ───────────────────────────────────────────────────────────────────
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
    payload: dict[str, str] = {
        "application": settings.app_name,
        "version": settings.app_version,
        "status": "running",
        "dashboard": "/dashboard",
    }
    # Only advertise docs URL in development; never in production.
    if _is_dev:
        payload["docs"] = "/docs"
    return payload
