"""Serve the browser dashboard for the research snapshot API."""

from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import FileResponse

DASHBOARD_FILE = Path(__file__).resolve().parents[2] / "web" / "dashboard.html"

router = APIRouter(tags=["Dashboard"])


@router.get("/dashboard", include_in_schema=False)
def get_dashboard() -> FileResponse:
    """Return the single-page research dashboard."""
    return FileResponse(DASHBOARD_FILE, media_type="text/html")
