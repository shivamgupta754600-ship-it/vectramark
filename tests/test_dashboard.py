from fastapi.testclient import TestClient

from vectramark.api.main import app


def test_dashboard_is_served_as_html():
    with TestClient(app) as client:
        response = client.get("/dashboard")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert "VectraMark" in response.text
    assert "/analytics/snapshot/" in response.text


def test_root_links_to_dashboard():
    with TestClient(app) as client:
        payload = client.get("/").json()

    assert payload["dashboard"] == "/dashboard"
