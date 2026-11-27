"""OptiSense Part Inspector: HTTP API + web UI host.

    python -m backend                 # http://localhost:8080
    python -m backend --port 9000 --host 0.0.0.0

The frontend is a thin client. All image analysis runs here, in cpu_render.
"""
from __future__ import annotations

import base64
import copy
import csv
import io
import json
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime

import cv2
import numpy as np
from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.responses import JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import cpu_render as E
from . import presets
from .camera import Camera, probe
from .storage import ROOT, SAMPLES, Store

VERSION = "2.0.0"
FRONTEND = ROOT / "frontend"
MAX_UPLOAD = 25 * 1024 * 1024

store = Store()
camera = Camera()
_cache: dict[str, tuple[float, np.ndarray]] = {}
_cache_lock = threading.Lock()


# ----------------------------------------------------------------------------- image access
def load_raw(src: str) -> np.ndarray:
    if src == "camera":
        try:
            return camera.read()
        except RuntimeError as e:
            raise HTTPException(409, str(e))
    try:
        path = store.resolve(src)
    except FileNotFoundError:
        raise HTTPException(404, f"Image not found: {src}")
    mt = path.stat().st_mtime
    key = str(path)
    with _cache_lock:
        hit = _cache.get(key)
        if hit and hit[0] == mt:
            return hit[1]
    img = cv2.imread(str(path), cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(415, f"Cannot decode image: {src}")
    with _cache_lock:
        if len(_cache) > 128:
            _cache.pop(next(iter(_cache)))
        _cache[key] = (mt, img)
    return img


def data_url(img: np.ndarray, q: int = 88) -> str:
    return "data:image/jpeg;base64," + base64.b64encode(E.encode_jpeg(img, q)).decode()


def catalog_entry(src: str) -> dict | None:
    return next((c for c in store.catalog() if c["src"] == src), None)


# ----------------------------------------------------------------------------- programs
def validate_program(p: dict, pid: str | None = None) -> dict:
    if not isinstance(p, dict):
        raise HTTPException(422, "program must be an object")
    p = copy.deepcopy(p)
    if pid:
        p["id"] = pid
    for k in ("id", "name", "tools"):
        if k not in p:
            raise HTTPException(422, f"program.{k} is required")
    try:
        p["pxmm"] = float(p.get("pxmm", 7.0))
    except (TypeError, ValueError):
        raise HTTPException(422, "pxmm must be a number")
    if not 0.01 <= p["pxmm"] <= 1000:
        raise HTTPException(422, "pxmm out of range")
    p.setdefault("capture", dict(presets.DEFAULT_CAPTURE))
    p.setdefault("position", {"enabled": False, "useAngle": False})
    p.setdefault("outputs", {})
    p.setdefault("ref", None)
    ids = set()
    for t in p["tools"]:
        if t.get("type") not in E.TOOL_TYPES:
            raise HTTPException(422, f"unknown tool type: {t.get('type')}")
        if not t.get("id") or t["id"] in ids:
            raise HTTPException(422, "every tool needs a unique id")
        ids.add(t["id"])
        r = t.get("roi") or {}
        try:
            t["roi"] = {k: int(round(float(r[k]))) for k in ("x", "y", "w", "h")}
        except (KeyError, TypeError, ValueError):
            raise HTTPException(422, f"tool {t['id']}: roi needs numeric x, y, w, h")
        t.setdefault("p", {})
        t.setdefault("name", t["type"])
        t.setdefault("enabled", True)
        t.setdefault("follow", True)
    return p


def get_program(pid: str, inline: dict | None = None) -> dict:
    if inline is not None:
        return validate_program(inline, pid)
    p = store.get_program(pid)
    if p is None:
        raise HTTPException(404, f"Program not found: {pid}")
    return p


def library_for_engine() -> list[dict]:
    return [{"name": l["name"], "f": l["f"]} for l in store.library()]


def seed(force: bool = False) -> None:
    """First start (or factory reset): install programs, position references and part library."""
    if force:
        store.clear_programs()
    if not store.list_programs():
        for p in presets.factory_programs():
            store.save_program(p)
    for p in store.list_programs():
        if p.get("ref") or not p.get("master"):
            continue
        try:
            fr = E.make_frame(load_raw(p["master"]), p["capture"])
        except HTTPException:
            continue
        ps = E.pose(fr.gray)
        if ps:
            p["ref"] = {"cx": ps["cx"], "cy": ps["cy"], "angle": ps["angle"]}
            store.save_program(p)
    if force or not store.library_exists():
        lib = []
        for c in store.catalog():
            if c["group"] == "photos" or c["src"] in ("production/plate_01.png", "production/gear_01.png"):
                fr = E.make_frame(load_raw(c["src"]), presets.DEFAULT_CAPTURE)
                full = fr.full_roi()
                lib.append({"name": c["part"], "source": c["src"], "f": E.feature(fr, full),
                            "thumb": "data:image/jpeg;base64," + base64.b64encode(E.thumbnail(fr, full)).decode()})
        store.save_library(lib)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    seed()
    yield
    camera.close()


app = FastAPI(title="OptiSense Part Inspector API", version=VERSION, lifespan=lifespan)


# ----------------------------------------------------------------------------- request models
class InspectReq(BaseModel):
    program_id: str
    src: str
    record: bool = False
    program: dict | None = None      # unsaved edits from the UI, for live preview
    view: str | None = None          # "binary:<toolId>"
    frame: bool = True


class SrcReq(BaseModel):
    src: str
    program: dict | None = None


class SampleReq(BaseModel):
    src: str
    kind: str
    program: dict | None = None


class LibReq(BaseModel):
    src: str
    name: str


class NewProgReq(BaseModel):
    name: str | None = None
    copy_from: str | None = None


class CamReq(BaseModel):
    index: int = 0


# ----------------------------------------------------------------------------- system
@app.get("/api/health")
def health():
    return {"ok": True, "version": VERSION, "opencv": cv2.__version__, "camera": camera.status(),
            "programs": len(store.list_programs()), "library": len(store.library())}


@app.get("/api/tool-types")
def tool_types():
    return E.TOOL_TYPES


# ----------------------------------------------------------------------------- images
@app.get("/api/images")
def images():
    return store.catalog()


@app.post("/api/upload")
async def upload(files: list[UploadFile] = File(...)):
    out = []
    for f in files:
        data = await f.read()
        if len(data) > MAX_UPLOAD:
            raise HTTPException(413, f"{f.filename}: larger than 25 MB")
        img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        if img is None:
            raise HTTPException(415, f"{f.filename}: not an image")
        ok, buf = cv2.imencode(".png", img)
        src = store.save_upload(f.filename or "image", buf.tobytes(), ".png")
        out.append(catalog_entry(src))
    return out


@app.get("/api/frame.jpg")
def frame_jpg(src: str, program: str | None = None):
    cap = get_program(program)["capture"] if program else None
    return Response(E.encode_jpeg(E.make_frame(load_raw(src), cap).bgr), media_type="image/jpeg")


# ----------------------------------------------------------------------------- inspection
@app.post("/api/inspect")
def inspect(req: InspectReq):
    prog = get_program(req.program_id, req.program)
    fr = E.make_frame(load_raw(req.src), prog["capture"])
    res = E.run_program(fr, prog, library_for_engine())
    res["program_id"] = prog["id"]
    res["src"] = req.src
    if req.record:
        entry = catalog_entry(req.src) if req.src != "camera" else None
        expected = None
        if entry and entry["truth"] and prog.get("line") in ("plate", "gear") and entry["group"] in ("plate", "gear"):
            expected = entry["group"] == prog["line"] and entry["truth"] == "OK"
        ng = None if res["ok"] else E.encode_jpeg(E.render(fr, res, prog["name"]), 85)
        res["result_id"] = store.add_result(prog["id"], req.src, res, expected, ng)
        res["expected_ok"] = expected
    if req.frame:
        img = fr.bgr
        if req.view and req.view.startswith("binary:"):
            tr = next((t for t in res["tools"] if t["id"] == req.view[7:] and not t.get("skip")), None)
            if tr:
                img = E.binary_view(fr, tr["roi"], tr.get("level"))
        res["frame"] = data_url(img)
    return res


@app.get("/api/render.jpg")
def render_jpg(src: str, program: str):
    prog = get_program(program)
    fr = E.make_frame(load_raw(src), prog["capture"])
    res = E.run_program(fr, prog, library_for_engine())
    return Response(E.encode_jpeg(E.render(fr, res, prog["name"])), media_type="image/jpeg")


# ----------------------------------------------------------------------------- programs
@app.get("/api/programs")
def list_programs():
    return store.list_programs()


@app.get("/api/programs/{pid}")
def read_program(pid: str):
    return get_program(pid)


@app.put("/api/programs/{pid}")
def write_program(pid: str, body: dict):
    if store.get_program(pid) is None:
        raise HTTPException(404, f"Program not found: {pid}")
    return store.save_program(validate_program(body, pid))


@app.post("/api/programs")
def create_program(req: NewProgReq):
    progs = store.list_programs()
    if req.copy_from:
        p = copy.deepcopy(get_program(req.copy_from))
        p["name"] = req.name or p["name"] + " (copy)"
    else:
        p = {"name": req.name or "New program", "line": "custom", "pxmm": 7.0, "master": None,
             "capture": dict(presets.DEFAULT_CAPTURE), "position": {"enabled": False, "useAngle": False},
             "outputs": {"OUT1": "overall-ok", "OUT2": "overall-ng"}, "ref": None, "tools": []}
    p["id"] = store.new_program_id()
    p["order"] = max([q.get("order", 0) for q in progs] + [0]) + 1
    return store.save_program(validate_program(p))


@app.delete("/api/programs/{pid}")
def delete_program(pid: str):
    get_program(pid)
    if len(store.list_programs()) <= 1:
        raise HTTPException(409, "Cannot delete the last program")
    store.delete_program(pid)
    return {"deleted": pid}


@app.post("/api/programs/reset")
def reset_programs():
    seed(force=True)
    return store.list_programs()


@app.get("/api/programs/{pid}/export")
def export_program(pid: str):
    p = get_program(pid)
    body = json.dumps({"format": "optisense-program", "version": 1, "program": p, "library": store.library()}, indent=1)
    fname = "".join(ch if ch.isalnum() else "_" for ch in p["name"]) + ".json"
    return Response(body, media_type="application/json", headers={"Content-Disposition": f'attachment; filename="{fname}"'})


@app.post("/api/programs/import")
def import_program(body: dict):
    p = body.get("program", body)
    p = validate_program({**p, "id": store.new_program_id()})
    p["order"] = max([q.get("order", 0) for q in store.list_programs()] + [0]) + 1
    store.save_program(p)
    if isinstance(body.get("library"), list):
        lib = store.library()
        names = {l["name"] for l in lib}
        lib += [l for l in body["library"] if isinstance(l, dict) and l.get("name") not in names and "f" in l]
        store.save_library(lib)
    return p


@app.post("/api/programs/{pid}/reference")
def set_reference(pid: str, req: SrcReq):
    """Make the current part the position reference without moving any tool on screen."""
    prog = get_program(pid, req.program)
    fr = E.make_frame(load_raw(req.src), prog["capture"])
    ps = E.pose(fr.gray)
    if not ps:
        raise HTTPException(422, "No part found in the image")
    for t in prog["tools"]:
        if t.get("follow", True):
            t["roi"] = E.tool_roi(t, prog, ps)
    prog["ref"] = {"cx": ps["cx"], "cy": ps["cy"], "angle": ps["angle"]}
    return store.save_program(prog)


@app.post("/api/programs/{pid}/autotune")
def autotune(pid: str, req: SrcReq):
    prog = get_program(pid, req.program)
    prog["capture"] = E.auto_tune(load_raw(req.src), prog["capture"])
    return store.save_program(prog)


@app.post("/api/programs/{pid}/tools/{tid}/samples")
def add_sample(pid: str, tid: str, req: SampleReq):
    if req.kind not in ("masters", "ok", "ng"):
        raise HTTPException(422, "kind must be masters, ok or ng")
    prog = get_program(pid, req.program)
    t = next((t for t in prog["tools"] if t["id"] == tid), None)
    if not t:
        raise HTTPException(404, "Tool not found")
    fr = E.make_frame(load_raw(req.src), prog["capture"])
    roi = E.tool_roi(t, prog, E.pose(fr.gray))
    entry = catalog_entry(req.src)
    t.setdefault(req.kind, []).append({
        "name": entry["label"] if entry else req.src, "f": E.feature(fr, roi),
        "thumb": "data:image/jpeg;base64," + base64.b64encode(E.thumbnail(fr, roi)).decode()})
    return store.save_program(prog)


@app.delete("/api/programs/{pid}/tools/{tid}/samples/{kind}/{i}")
def delete_sample(pid: str, tid: str, kind: str, i: int):
    prog = get_program(pid)
    t = next((t for t in prog["tools"] if t["id"] == tid), None)
    if not t or kind not in t or not 0 <= i < len(t[kind]):
        raise HTTPException(404, "Sample not found")
    t[kind].pop(i)
    return store.save_program(prog)


# ----------------------------------------------------------------------------- part library
@app.get("/api/library")
def get_library():
    return [{"i": i, "name": l["name"], "thumb": l.get("thumb"), "source": l.get("source")} for i, l in enumerate(store.library())]


@app.post("/api/library")
def add_library(req: LibReq):
    name = req.name.strip()
    if not name:
        raise HTTPException(422, "name is required")
    fr = E.make_frame(load_raw(req.src), presets.DEFAULT_CAPTURE)
    full = fr.full_roi()
    lib = store.library()
    lib.append({"name": name, "source": req.src, "f": E.feature(fr, full),
                "thumb": "data:image/jpeg;base64," + base64.b64encode(E.thumbnail(fr, full)).decode()})
    store.save_library(lib)
    return get_library()


@app.delete("/api/library/{i}")
def delete_library(i: int):
    lib = store.library()
    if not 0 <= i < len(lib):
        raise HTTPException(404, "No such library entry")
    lib.pop(i)
    store.save_library(lib)
    return get_library()


# ----------------------------------------------------------------------------- results
@app.get("/api/results")
def results(program: str | None = None, limit: int = 100, ok: bool | None = None):
    return store.results(program, limit, ok)


@app.get("/api/results.csv")
def results_csv(program: str | None = None, limit: int = 5000):
    rows = store.results(program, limit)
    buf = io.StringIO()
    w = csv.writer(buf)
    tool_names = []
    for r in rows:
        for t in r["tools"]:
            if t["name"] not in tool_names:
                tool_names.append(t["name"])
    w.writerow(["id", "time", "program", "image", "result", "part", "serial", "cycle_ms", "expected"] +
               [f"{n} value" for n in tool_names] + [f"{n} result" for n in tool_names])
    for r in rows:
        tv = {t["name"]: t for t in r["tools"]}
        w.writerow([r["id"], datetime.fromtimestamp(r["ts"]).isoformat(timespec="seconds"), r["program_id"], r["src"],
                    "OK" if r["ok"] else "NG", r["part"] or "", r["serial"] or "", r["cycle_ms"],
                    "" if r["expected_ok"] is None else ("OK" if r["expected_ok"] else "NG")] +
                   [("" if n not in tv or tv[n]["value"] is None else tv[n]["value"]) for n in tool_names] +
                   [("" if n not in tv else "OFF" if tv[n]["skip"] else "OK" if tv[n]["ok"] else "NG") for n in tool_names])
    return Response(buf.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="results_{program or "all"}.csv"'})


@app.delete("/api/results")
def clear_results(program: str | None = None):
    return {"deleted": store.clear_results(program)}


@app.get("/api/stats")
def stats(program: str):
    return store.stats(program)


@app.get("/api/trend")
def trend(program: str, tool: str, limit: int = Query(60, ge=1, le=1000)):
    return store.trend(program, tool, limit)


# ----------------------------------------------------------------------------- camera
@app.get("/api/camera")
def camera_status():
    return camera.status()


@app.get("/api/camera/probe")
def camera_probe():
    return {"available": probe()}


@app.post("/api/camera/open")
def camera_open(req: CamReq):
    try:
        return camera.open(req.index)
    except RuntimeError as e:
        raise HTTPException(409, str(e))


@app.post("/api/camera/close")
def camera_close():
    return camera.close()


@app.get("/api/camera/stream.mjpg")
def camera_stream(program: str | None = None, fps: float = 15):
    cap = get_program(program)["capture"] if program else None

    def gen():
        delay = 1 / max(1, min(30, fps))
        while True:
            try:
                img = E.make_frame(camera.read(), cap).bgr
            except RuntimeError:
                break
            yield b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + E.encode_jpeg(img, 80) + b"\r\n"
            time.sleep(delay)

    return StreamingResponse(gen(), media_type="multipart/x-mixed-replace; boundary=frame")


@app.exception_handler(ValueError)
def value_error(_req, exc):
    return JSONResponse({"detail": str(exc)}, status_code=422)


# ----------------------------------------------------------------------------- static files (last)
app.mount("/samples", StaticFiles(directory=SAMPLES), name="samples")
app.mount("/uploads", StaticFiles(directory=store.upload_dir), name="uploads")
app.mount("/ng", StaticFiles(directory=store.ng_dir), name="ng")
app.mount("/", StaticFiles(directory=FRONTEND, html=True), name="frontend")
