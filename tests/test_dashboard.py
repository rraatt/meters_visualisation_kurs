"""Tests of the dashboard microservice with a fake ElectricalAnalysisAPI (httpx.MockTransport)."""
import json
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from dashboard_service.config import Settings
from dashboard_service.demo_data import generate, to_ndjson
from dashboard_service.main import create_app
from dashboard_service.panels import quantiles

DATASET = "11111111-2222-3333-4444-555555555555"


def readings(meter, values, start_hour=0):
    return [{"meter_id": meter, "interval_start": f"2026-01-05T{h:02d}:00:00+00:00", "interval_minutes": 60,
             "received_at": f"2026-01-05T{h:02d}:30:00+00:00", "energy_kwh": v}
            for h, v in enumerate(values, start=start_hour)]


ROWS = readings("UA1", [0.5, 0.7, 0.6]) + readings("UA2", [500.0, 700.0, 600.0])


def fake_api(request: httpx.Request):
    path = request.url.path
    calls.append((request.method, path, dict(request.url.params)))
    if request.method == "POST" and path == "/v1/datasets":
        return httpx.Response(201, json={"dataset_id": DATASET, "counts": {"reading": 6}})
    if path == "/v1/readings/inspection-priority/surface":
        return httpx.Response(200, json={"hours_since_last_reading": [0, 96], "repetition_ratio": [0, 1],
                                         "priority_scores": [[10, 80], [80, 90]]})
    if not path.startswith(f"/v1/datasets/{DATASET}/"):
        return httpx.Response(404, json={"code": "dataset_not_found", "message": "Dataset not found"})
    route = path.split(f"/v1/datasets/{DATASET}/", 1)[1]
    if route == "readings":
        offset, limit = int(request.url.params["offset"]), int(request.url.params["limit"])
        return httpx.Response(200, json={"total": len(ROWS), "readings": ROWS[offset:offset + limit]})
    if route == "readings/summary":
        return httpx.Response(200, json={"reading_count": 6, "total_kwh": sum(r["energy_kwh"] for r in ROWS)})
    if route == "readings/quality":
        return httpx.Response(200, json={
            "counts": {"readings": 7, "deduplicated_readings": 6, "duplicate_readings": 1, "meters_with_readings": 2},
            "thresholds": {"silence_hours": 48, "frozen_ratio": 0.65, "unit_ratio": 100},
            "silent_meters": [], "frozen_meters": [],
            "unit_check": {"evaluated_meters": 2, "suspected_meters": [{"meter_id": "UA2", "customer_type": "household",
                                                                         "meter_median_kwh": 600, "customer_type_median_kwh": 0.6,
                                                                         "ratio": 1000}]}})
    if route == "readings/household-regression":
        return httpx.Response(422, json={"code": "insufficient_regression_data", "message": "too few homes"})
    if route == "readings/inspection-priority":
        meter = request.url.params["meter_id"]
        return httpx.Response(200, json={"meter_id": meter, "priority_score": 20 if meter == "UA1" else 60,
                                         "hours_since_last_reading": 1, "repetition_ratio": 0, "unique_ratio": 1,
                                         "rule_strengths": {"routine": 1, "escalate": 0}})
    return httpx.Response(422, json={"code": "customer_profiles_missing", "message": "no table"})


calls = []


@pytest.fixture()
def client(tmp_path):
    calls.clear()
    settings = Settings(api_url="http://api.test", registry_file=Path(tmp_path) / "registry.json",
                        frame_ancestors=["'self'", "https://portal.example"])
    with TestClient(create_app(settings, transport=httpx.MockTransport(fake_api))) as test_client:
        yield test_client


def test_health_and_readiness(client):
    assert client.get("/healthz").json()["status"] == "ok"
    ready = client.get("/readyz")
    assert ready.status_code == 200 and ready.json()["status"] == "ready"


def test_embedding_header(client):
    response = client.get("/")
    assert response.status_code == 200
    assert response.headers["content-security-policy"] == "frame-ancestors 'self' https://portal.example"
    assert "static/js/dashboard.js" in response.text


def test_consumption_excludes_scale_suspects_but_keeps_api_totals(client):
    data = client.get(f"/api/v1/datasets/{DATASET}/panels/consumption").json()
    assert data["excluded_meters"] == ["UA2"]
    assert data["kpi"]["total_kwh"] == pytest.approx(1.8)
    assert data["api_summary"]["total_kwh"] == pytest.approx(1801.8)
    assert data["regression"]["error"]["code"] == "insufficient_regression_data"  # one panel fails, others render
    raw = client.get(f"/api/v1/datasets/{DATASET}/panels/consumption?exclude_suspect=0").json()
    assert raw["kpi"]["total_kwh"] == pytest.approx(raw["api_summary"]["total_kwh"])
    # local calendar: 00:00 UTC is 02:00 in Kyiv
    assert data["heatmap"]["values"][0][2] == pytest.approx(0.5)


def test_quality_ranks_priorities_and_builds_completeness(client):
    data = client.get(f"/api/v1/datasets/{DATASET}/panels/quality?silence_hours=24").json()
    assert [p["meter_id"] for p in data["priorities"]] == ["UA2", "UA1"]
    assert data["completeness"]["hours"] == [[3.0], [3.0]]
    assert ("GET", f"/v1/datasets/{DATASET}/readings/quality", {"silence_hours": "24"}) in calls


def test_cache_avoids_repeated_upstream_calls(client):
    client.get(f"/api/v1/datasets/{DATASET}/panels/consumption")
    before = len(calls)
    client.get(f"/api/v1/datasets/{DATASET}/panels/consumption")
    assert len(calls) == before


def test_errors_keep_upstream_codes(client):
    assert client.get("/api/v1/datasets/not-a-uuid/panels/quality").status_code == 404
    missing = client.get("/api/v1/datasets/99999999-2222-3333-4444-555555555555/panels/quality")
    assert missing.status_code == 404 and missing.json()["error"]["code"] == "dataset_not_found"
    assert client.get(f"/api/v1/datasets/{DATASET}/panels/unknown").status_code == 404
    customers = client.get(f"/api/v1/datasets/{DATASET}/panels/customers").json()
    assert customers["segmentation"]["error"]["code"] == "customer_profiles_missing"


def test_upload_and_registry(client):
    response = client.post("/api/v1/datasets?label=січень", content=b'{"x":1}',
                           headers={"Content-Type": "application/json"})
    assert response.status_code == 201
    assert client.get("/api/v1/datasets").json()["datasets"][0]["label"] == "січень"
    assert client.post("/api/v1/datasets", content=b"x", headers={"Content-Type": "text/plain"}).status_code == 415
    assert client.delete(f"/api/v1/datasets/{DATASET}").status_code == 200
    assert client.get("/api/v1/datasets").json()["datasets"] == []


def test_register_checks_existence(client):
    ok = client.post("/api/v1/datasets/register", json={"dataset_id": DATASET, "label": "ext"})
    assert ok.status_code == 201
    missing = client.post("/api/v1/datasets/register", json={"dataset_id": "99999999-2222-3333-4444-555555555555"})
    assert missing.status_code == 404


def test_metrics_collapse_dataset_ids(client):
    client.get(f"/api/v1/datasets/{DATASET}/panels/quality")
    text = client.get("/metrics").text
    assert 'path="/api/v1/datasets/{id}/panels/quality"' in text
    assert "dashboard_upstream_requests_total" in text


def test_quantiles():
    box = quantiles([1, 2, 3, 4, 100])
    assert box["median"] == 3 and box["upperfence"] == 4 and box["outlier_count"] == 1


def test_demo_dataset_matches_contract_shape():
    records = generate(1)
    kinds = {r["record_type"] for r in records}
    assert kinds == {"meter", "reading", "customer_profile", "customer_event", "equipment",
                     "equipment_observation", "service_case"}
    first = json.loads(to_ndjson(records[:1]).splitlines()[0])
    assert first == {"record_type": "dataset", "schema_version": "1.0", "source_timezone": "Europe/Kyiv"}
    assert all(r["energy_unit"] in ("Wh", "kWh") for r in records if r["record_type"] == "reading")
