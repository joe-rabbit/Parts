"""API tests: the real server app, in-process, against a temporary data folder."""
import os
import tempfile
from pathlib import Path

import pytest

os.environ["OPTISENSE_DATA"] = tempfile.mkdtemp(prefix="optisense_test_")

from fastapi.testclient import TestClient  # noqa: E402

from backend.server import app  # noqa: E402

PHOTOS = Path(__file__).resolve().parents[2] / "sample-images" / "photos"


@pytest.fixture(scope="module")
def c():
    with TestClient(app) as client:
        yield client


def test_health_and_seed(c):
    h = c.get("/api/health").json()
    assert h["ok"] and h["programs"] == 3 and h["library"] >= 17
    progs = c.get("/api/programs").json()
    assert {p["id"] for p in progs} == {"mp60", "sg24", "photos"}
    assert all(p["ref"] for p in progs if p["master"])


def test_frontend_and_samples_served(c):
    assert c.get("/").status_code == 200
    assert c.get("/samples/production/plate_01.png").status_code == 200


def test_inspect_and_record(c):
    r = c.post("/api/inspect", json={"program_id": "mp60", "src": "production/plate_04_missing_hole.png", "record": True}).json()
    assert r["ok"] is False and r["frame"].startswith("data:image/jpeg")
    assert r["expected_ok"] is False and r["result_id"] > 0
    r = c.post("/api/inspect", json={"program_id": "mp60", "src": "production/plate_02.png", "record": True}).json()
    assert r["ok"] is True and r["serial"] == "MP60-261126-0002"
    s = c.get("/api/stats", params={"program": "mp60"}).json()
    assert s["total"] == 2 and s["ok"] == 1 and s["agree"] == 2
    ng = c.get("/api/results", params={"program": "mp60", "ok": False}).json()
    assert ng[0]["image_url"] and c.get(ng[0]["image_url"]).status_code == 200
    assert "Mounting holes" in c.get("/api/results.csv", params={"program": "mp60"}).text
    assert len(c.get("/api/trend", params={"program": "mp60", "tool": "mp-dim"}).json()) == 2


def test_binary_view(c):
    r = c.post("/api/inspect", json={"program_id": "mp60", "src": "production/plate_02.png", "view": "binary:mp-bore"})
    assert r.status_code == 200 and r.json()["frame"].startswith("data:image/jpeg")


def test_live_edit_inline_program(c):
    prog = c.get("/api/programs/mp60").json()
    next(t for t in prog["tools"] if t["id"] == "mp-holes")["p"]["min"] = 3
    r = c.post("/api/inspect", json={"program_id": "mp60", "src": "production/plate_04_missing_hole.png", "program": prog}).json()
    assert next(t for t in r["tools"] if t["id"] == "mp-holes")["ok"]


def test_program_crud(c):
    p = c.post("/api/programs", json={"copy_from": "mp60"}).json()
    p["name"] = "Copy test"
    assert c.put(f"/api/programs/{p['id']}", json=p).json()["name"] == "Copy test"
    bad = dict(p, tools=[{"id": "x", "type": "nope", "roi": {"x": 0, "y": 0, "w": 9, "h": 9}}])
    assert c.put(f"/api/programs/{p['id']}", json=bad).status_code == 422
    exp = c.get(f"/api/programs/{p['id']}/export").json()
    imp = c.post("/api/programs/import", json=exp).json()
    assert imp["id"] != p["id"]
    assert c.delete(f"/api/programs/{p['id']}").status_code == 200
    assert c.get(f"/api/programs/{p['id']}").status_code == 404


def test_samples_and_reference(c):
    prog = c.post("/api/programs", json={"copy_from": "mp60", "name": "samples"}).json()
    prog["tools"].append({"id": "m1", "type": "match", "name": "Identify", "roi": {"x": 0, "y": 0, "w": 640, "h": 480},
                          "p": {"threshold": 70}, "follow": False})
    assert c.put(f"/api/programs/{prog['id']}", json=prog).status_code == 200
    p2 = c.post(f"/api/programs/{prog['id']}/tools/m1/samples", json={"src": "production/plate_02.png", "kind": "masters"}).json()
    assert len(next(t for t in p2["tools"] if t["id"] == "m1")["masters"]) == 1
    r = c.post("/api/inspect", json={"program_id": prog["id"], "src": "production/plate_02.png"}).json()
    assert next(t for t in r["tools"] if t["id"] == "m1")["ok"]
    p3 = c.post(f"/api/programs/{prog['id']}/reference", json={"src": "production/plate_05.png"}).json()
    assert p3["ref"]["cx"] != prog["ref"]["cx"]
    # tools stay on the part after the reference change
    r = c.post("/api/inspect", json={"program_id": prog["id"], "src": "production/plate_02.png"}).json()
    assert all(t["ok"] for t in r["tools"])


def test_upload_and_library(c):
    up = c.post("/api/upload", files=[("files", ("my part.jpg", (PHOTOS / "hex-nut.jpg").read_bytes(), "image/jpeg"))]).json()
    src = up[0]["src"]
    assert src.startswith("uploads/") and c.get(up[0]["url"]).status_code == 200
    n = len(c.get("/api/library").json())
    assert len(c.post("/api/library", json={"src": src, "name": "My nut"}).json()) == n + 1
    assert len(c.delete(f"/api/library/{n}").json()) == n
    assert c.post("/api/upload", files=[("files", ("x.jpg", b"not an image", "image/jpeg"))]).status_code == 415


def test_path_traversal_blocked(c):
    for src in ["../backend/server.py", "uploads/../../server.py", "production/../../README.md"]:
        assert c.post("/api/inspect", json={"program_id": "mp60", "src": src}).status_code == 404


def test_camera_without_device(c):
    assert c.get("/api/camera").json()["connected"] is False
    assert c.post("/api/inspect", json={"program_id": "mp60", "src": "camera"}).status_code == 409
