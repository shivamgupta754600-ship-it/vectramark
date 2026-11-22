from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from vectramark.api.main import app
from vectramark.api.routes import dashboard


@pytest.fixture
def built_dist(tmp_path, monkeypatch) -> Path:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html><body>VectraMark app</body></html>")
    (dist / "assets" / "app.js").write_text("console.log('ok')")
    (tmp_path / "secret.txt").write_text("nope")
    monkeypatch.setattr(dashboard, "FRONTEND_DIST", dist)
    return dist


def test_dashboard_redirects_to_trailing_slash():
    with TestClient(app) as client:
        response = client.get("/dashboard", follow_redirects=False)

    assert response.status_code == 307
    assert response.headers["location"] == "/dashboard/"


def test_dashboard_serves_built_index_and_assets(built_dist):
    with TestClient(app) as client:
        index = client.get("/dashboard/")
        asset = client.get("/dashboard/assets/app.js")
        client_route = client.get("/dashboard/markets/XAUUSD")

    assert index.status_code == 200
    assert "VectraMark app" in index.text
    assert asset.status_code == 200
    assert "console.log" in asset.text
    assert client_route.status_code == 200
    assert "VectraMark app" in client_route.text


def test_dashboard_refuses_path_traversal(built_dist):
    assert dashboard.resolve_asset(built_dist, "../secret.txt") is None
    assert dashboard.resolve_asset(built_dist, "assets/app.js") is not None


def test_dashboard_explains_how_to_build_when_missing(tmp_path, monkeypatch):
    monkeypatch.setattr(dashboard, "FRONTEND_DIST", tmp_path / "missing")

    with TestClient(app) as client:
        response = client.get("/dashboard/")

    assert response.status_code == 503
    assert "npm run build" in response.text


def test_root_links_to_dashboard():
    with TestClient(app) as client:
        payload = client.get("/").json()

    assert payload["dashboard"] == "/dashboard"
