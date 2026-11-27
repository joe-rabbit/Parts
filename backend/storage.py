"""Persistence: programs (JSON files), part library (JSON), inspection results (SQLite),
NG image archive and uploaded images. Everything lives under backend/data/."""
from __future__ import annotations

import json
import os
import re
import sqlite3
import threading
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SAMPLES = ROOT / "sample-images"
DEFAULT_DATA = Path(__file__).resolve().parent / "data"
IMG_EXT = {".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".webp"}
SAFE_ID = re.compile(r"^[A-Za-z0-9_\-]{1,64}$")


def _atomic_write(path: Path, obj) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, indent=1, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


class Store:
    def __init__(self, data_dir: Path | None = None):
        self.data = Path(data_dir or os.environ.get("OPTISENSE_DATA") or DEFAULT_DATA)
        self.prog_dir = self.data / "programs"
        self.ng_dir = self.data / "ng"
        self.upload_dir = self.data / "uploads"
        for d in (self.prog_dir, self.ng_dir, self.upload_dir):
            d.mkdir(parents=True, exist_ok=True)
        self.lib_path = self.data / "library.json"
        self.lock = threading.RLock()
        self.db = sqlite3.connect(self.data / "results.sqlite", check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS results (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              ts REAL NOT NULL,
              program_id TEXT NOT NULL,
              src TEXT,
              ok INTEGER NOT NULL,
              part TEXT, serial TEXT,
              cycle_ms REAL,
              expected_ok INTEGER,
              tools TEXT NOT NULL,
              ng_image TEXT
            );
            CREATE INDEX IF NOT EXISTS ix_results_prog ON results(program_id, id);
        """)
        self.db.commit()

    # ------------------------------------------------------------------ programs
    def list_programs(self) -> list[dict]:
        out = []
        for f in self.prog_dir.glob("*.json"):
            try:
                out.append(json.loads(f.read_text(encoding="utf-8")))
            except (OSError, json.JSONDecodeError):
                continue
        return sorted(out, key=lambda p: (p.get("order", 999), p.get("name", "")))

    def get_program(self, pid: str) -> dict | None:
        if not SAFE_ID.match(pid):
            return None
        f = self.prog_dir / f"{pid}.json"
        return json.loads(f.read_text(encoding="utf-8")) if f.exists() else None

    def save_program(self, prog: dict) -> dict:
        if not SAFE_ID.match(prog.get("id", "")):
            raise ValueError("invalid program id")
        with self.lock:
            _atomic_write(self.prog_dir / f"{prog['id']}.json", prog)
        return prog

    def delete_program(self, pid: str) -> None:
        if SAFE_ID.match(pid):
            (self.prog_dir / f"{pid}.json").unlink(missing_ok=True)

    def new_program_id(self) -> str:
        return "p" + uuid.uuid4().hex[:8]

    def clear_programs(self) -> None:
        for f in self.prog_dir.glob("*.json"):
            f.unlink()

    # ------------------------------------------------------------------ library
    def library(self) -> list[dict]:
        if not self.lib_path.exists():
            return []
        return json.loads(self.lib_path.read_text(encoding="utf-8"))

    def save_library(self, lib: list[dict]) -> None:
        with self.lock:
            _atomic_write(self.lib_path, lib)

    def library_exists(self) -> bool:
        return self.lib_path.exists()

    # ------------------------------------------------------------------ results
    def add_result(self, program_id: str, src: str, res: dict, expected_ok: bool | None, ng_jpeg: bytes | None) -> int:
        tools = [{"id": t["id"], "name": t["name"], "type": t["type"], "ok": t["ok"], "skip": bool(t.get("skip")),
                  "value": t.get("value"), "text": t.get("text", "")} for t in res["tools"]]
        with self.lock:
            cur = self.db.execute(
                "INSERT INTO results(ts, program_id, src, ok, part, serial, cycle_ms, expected_ok, tools) VALUES (?,?,?,?,?,?,?,?,?)",
                (time.time(), program_id, src, int(res["ok"]), res.get("part"), res.get("serial"), res.get("ms"),
                 None if expected_ok is None else int(expected_ok), json.dumps(tools)))
            rid = cur.lastrowid
            if ng_jpeg:
                name = f"{rid}.jpg"
                (self.ng_dir / name).write_bytes(ng_jpeg)
                self.db.execute("UPDATE results SET ng_image=? WHERE id=?", (name, rid))
            self.db.commit()
        return rid

    def _row(self, r: sqlite3.Row) -> dict:
        d = dict(r)
        d["ok"] = bool(d["ok"])
        d["tools"] = json.loads(d["tools"])
        d["image_url"] = f"/ng/{d['ng_image']}" if d.get("ng_image") else None
        return d

    def results(self, program_id: str | None = None, limit: int = 100, ok: bool | None = None) -> list[dict]:
        q, args = "SELECT * FROM results WHERE 1=1", []
        if program_id:
            q += " AND program_id=?"; args.append(program_id)
        if ok is not None:
            q += " AND ok=?"; args.append(int(ok))
        q += " ORDER BY id DESC LIMIT ?"; args.append(max(1, min(5000, limit)))
        with self.lock:
            return [self._row(r) for r in self.db.execute(q, args)]

    def stats(self, program_id: str) -> dict:
        with self.lock:
            rows = self.db.execute("SELECT ok, cycle_ms, expected_ok, tools FROM results WHERE program_id=?", (program_id,)).fetchall()
        total = len(rows)
        ok = sum(r["ok"] for r in rows)
        ng_by_tool: dict[str, int] = {}
        agree = truth_n = 0
        for r in rows:
            for t in json.loads(r["tools"]):
                if not t["skip"] and not t["ok"]:
                    ng_by_tool[t["id"]] = ng_by_tool.get(t["id"], 0) + 1
            if r["expected_ok"] is not None:
                truth_n += 1
                agree += int(bool(r["expected_ok"]) == bool(r["ok"]))
        cyc = [r["cycle_ms"] for r in rows if r["cycle_ms"] is not None]
        return {"total": total, "ok": ok, "ng": total - ok, "yield": (100.0 * ok / total) if total else None,
                "ng_by_tool": ng_by_tool, "truth_n": truth_n, "agree": agree,
                "avg_ms": sum(cyc) / len(cyc) if cyc else None}

    def trend(self, program_id: str, tool_id: str, limit: int = 60) -> list[dict]:
        out = []
        for r in reversed(self.results(program_id, limit)):
            t = next((t for t in r["tools"] if t["id"] == tool_id and not t["skip"]), None)
            if t:
                out.append({"id": r["id"], "ts": r["ts"], "value": t["value"], "ok": t["ok"]})
        return out

    def clear_results(self, program_id: str | None = None) -> int:
        with self.lock:
            q = "SELECT ng_image FROM results" + (" WHERE program_id=?" if program_id else "")
            for (img,) in self.db.execute(q, (program_id,) if program_id else ()):
                if img:
                    (self.ng_dir / img).unlink(missing_ok=True)
            n = self.db.execute("DELETE FROM results" + (" WHERE program_id=?" if program_id else ""), (program_id,) if program_id else ()).rowcount
            self.db.commit()
        return n

    # ------------------------------------------------------------------ images
    def catalog(self) -> list[dict]:
        """All images the sensor can 'see': production line, photos, uploads."""
        items = []
        man = SAMPLES / "production" / "manifest.json"
        if man.exists():
            names = {"MP-60": "MP-60 Mounting plate", "SG-24": "SG-24 Spur gear"}
            for it in json.loads(man.read_text(encoding="utf-8"))["images"]:
                items.append({"src": f"production/{it['file']}", "url": f"/samples/production/{it['file']}",
                              "label": it["file"].rsplit(".", 1)[0], "group": "plate" if it["part"] == "MP-60" else "gear",
                              "truth": it["truth"], "defect": it["defect"].replace("_", " "),
                              "part": names.get(it["part"], it["part"]), "serial": it.get("serial", "")})
        pj = SAMPLES / "photos" / "photos.json"
        if pj.exists():
            for it in json.loads(pj.read_text(encoding="utf-8")):
                items.append({"src": f"photos/{it['file']}", "url": f"/samples/photos/{it['file']}", "label": it["label"],
                              "group": "photos", "truth": "", "defect": "", "part": it["label"], "serial": ""})
        for f in sorted(self.upload_dir.iterdir(), key=lambda p: p.stat().st_mtime):
            if f.suffix.lower() in IMG_EXT:
                items.append({"src": f"uploads/{f.name}", "url": f"/uploads/{f.name}", "label": f.stem.split("__", 1)[-1],
                              "group": "user", "truth": "", "defect": "", "part": f.stem.split("__", 1)[-1], "serial": ""})
        return items

    def resolve(self, src: str) -> Path:
        """Map an image id to a file, refusing anything outside the image folders."""
        if src.startswith("uploads/"):
            base, rel = self.upload_dir, src[len("uploads/"):]
        else:
            base, rel = SAMPLES, src
        p = (base / rel).resolve()
        if base.resolve() not in p.parents or p.suffix.lower() not in IMG_EXT or not p.is_file():
            raise FileNotFoundError(src)
        return p

    def save_upload(self, name: str, data: bytes, ext: str) -> str:
        stem = re.sub(r"[^A-Za-z0-9_\-]+", "_", Path(name).stem)[:40] or "image"
        fname = f"{uuid.uuid4().hex[:8]}__{stem}{ext}"
        (self.upload_dir / fname).write_bytes(data)
        return f"uploads/{fname}"
