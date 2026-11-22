"""Serve the React dashboard built into ``frontend/dist``."""

from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse

from vectramark.config.settings import PROJECT_ROOT

FRONTEND_DIST = PROJECT_ROOT / "frontend" / "dist"

NOT_BUILT_PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>VectraMark dashboard</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#07090d;
color:#e6ebf2;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{max-width:560px;padding:24px}
code{background:#151b25;padding:2px 6px;border-radius:6px}
pre{background:#10151d;border:1px solid #1e2632;padding:14px;border-radius:10px;
overflow:auto}
</style></head><body><main>
<h1>Dashboard not built yet</h1>
<p>Build the React frontend once, then reload this page:</p>
<pre>cd frontend
npm install
npm run build</pre>
<p>For live development run <code>npm run dev</code> and open
<code>http://localhost:5173/dashboard/</code>.</p>
</main></body></html>"""

router = APIRouter(tags=["Dashboard"])


def resolve_asset(dist: Path, path: str) -> Path | None:
    """Return a file inside ``dist`` for ``path``, refusing traversal."""
    root = dist.resolve()
    candidate = (root / path).resolve()
    if candidate != root and root not in candidate.parents:
        return None
    return candidate if candidate.is_file() else None


@router.get("/dashboard", include_in_schema=False)
def dashboard_redirect() -> RedirectResponse:
    return RedirectResponse(url="/dashboard/", status_code=307)


@router.get("/dashboard/{path:path}", include_in_schema=False, response_model=None)
def get_dashboard(path: str = "") -> FileResponse | HTMLResponse:
    """Serve built assets, falling back to index.html for client routes."""
    index = FRONTEND_DIST / "index.html"
    if not index.is_file():
        return HTMLResponse(NOT_BUILT_PAGE, status_code=503)

    asset = resolve_asset(FRONTEND_DIST, path) if path else None
    if asset is not None:
        return FileResponse(asset)
    return FileResponse(index, media_type="text/html")
