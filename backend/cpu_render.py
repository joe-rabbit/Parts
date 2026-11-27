"""cpu_render: CPU inspection and rendering engine for machine parts.

Plain OpenCV + NumPy on the CPU (no GPU needed). The pipeline:

    acquire image -> letterbox to the sensor frame -> capture settings (exposure/gain/focus)
    -> position adjustment (find part X/Y/θ) -> move tool areas with the part
    -> run each tool -> overall judgment -> render an annotated image

Every tool returns the same schema:

    {"ok": bool, "value": float|None, "text": str, "detail": str, "marks": [...]}

`marks` are drawing primitives in frame pixels (rect, poly, circle, cross, label, pixels).
The web UI draws them over the live image; render() burns them into a JPEG for the NG archive.
"""
from __future__ import annotations

import math
import re
import time

import cv2
import numpy as np

FRAME_W, FRAME_H = 640, 480
OK_C, NG_C, INFO_C, WARN_C, POSE_C = "#22c55e", "#ff4757", "#2fb8ff", "#f5a623", "#ff2fd6"


# ----------------------------------------------------------------------------- frames
class Frame:
    """One captured sensor image (BGR + grayscale)."""

    def __init__(self, bgr: np.ndarray):
        self.bgr = bgr
        self.gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        self.H, self.W = self.gray.shape

    def full_roi(self):
        return {"x": 0, "y": 0, "w": self.W, "h": self.H}


def letterbox(img: np.ndarray, w: int = FRAME_W, h: int = FRAME_H) -> np.ndarray:
    """Fit any image into the sensor frame (keep aspect, black bars)."""
    if img.ndim == 2:
        img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    elif img.shape[2] == 4:
        img = cv2.cvtColor(img, cv2.COLOR_BGRA2BGR)
    ih, iw = img.shape[:2]
    if (iw, ih) == (w, h):
        return img.copy()
    k = min(w / iw, h / ih)
    nw, nh = max(1, round(iw * k)), max(1, round(ih * k))
    r = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_AREA if k < 1 else cv2.INTER_LINEAR)
    out = np.zeros((h, w, 3), np.uint8)
    x0, y0 = (w - nw) // 2, (h - nh) // 2
    out[y0:y0 + nh, x0:x0 + nw] = r
    return out


def apply_capture(img: np.ndarray, cap: dict) -> np.ndarray:
    """Exposure/gain (brightness), contrast and focus (defocus blur away from 50)."""
    gain = float(cap.get("exposure", 1.0)) * float(cap.get("gain", 1.0))
    con = float(cap.get("contrast", 100)) / 100.0
    if abs(gain - 1) > 1e-3 or abs(con - 1) > 1e-3:
        f = img.astype(np.float32) * gain
        f = (f - 128.0) * con + 128.0
        img = np.clip(f, 0, 255).astype(np.uint8)
    sigma = abs(float(cap.get("focus", 50)) - 50) / 9.0
    if sigma > 0.05:
        img = cv2.GaussianBlur(img, (0, 0), sigma)
    return img


def make_frame(raw_bgr: np.ndarray, capture: dict | None) -> Frame:
    return Frame(apply_capture(letterbox(raw_bgr), capture or {}))


# ----------------------------------------------------------------------------- helpers
def clamp_roi(r: dict, W: int = FRAME_W, H: int = FRAME_H) -> dict:
    x = max(0, min(W - 4, round(r["x"])))
    y = max(0, min(H - 4, round(r["y"])))
    return {"x": x, "y": y, "w": max(4, min(W - x, round(r["w"]))), "h": max(4, min(H - y, round(r["h"])))}


def crop(a: np.ndarray, r: dict) -> np.ndarray:
    return a[r["y"]:r["y"] + r["h"], r["x"]:r["x"] + r["w"]]


def otsu(g: np.ndarray) -> float:
    t, _ = cv2.threshold(g, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    return float(t)


def level_for(sub: np.ndarray, p: dict) -> float:
    return float(p["level"]) if p.get("auto") is False and "level" in p else otsu(sub)


def components(mask: np.ndarray, conn: int = 4):
    """Connected components -> (label image, list of blob dicts in ROI coordinates)."""
    n, lab, st, cen = cv2.connectedComponentsWithStats(mask.astype(np.uint8), connectivity=conn)
    h, w = mask.shape
    blobs = []
    for i in range(1, n):
        x, y, bw, bh, a = (int(v) for v in st[i])
        blobs.append({"id": i, "area": a, "x": x, "y": y, "w": bw, "h": bh,
                      "cx": float(cen[i][0]), "cy": float(cen[i][1]),
                      "touches": x == 0 or y == 0 or x + bw == w or y + bh == h})
    return lab, blobs


def largest(blobs):
    return max(blobs, key=lambda b: b["area"]) if blobs else None


def outline(lab: np.ndarray, b: dict, ox: int, oy: int) -> np.ndarray:
    """External contour points of blob b, in frame coordinates (float32 Nx2)."""
    m = (lab[b["y"]:b["y"] + b["h"], b["x"]:b["x"] + b["w"]] == b["id"]).astype(np.uint8)
    cnts, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    pts = np.vstack([c.reshape(-1, 2) for c in cnts]).astype(np.float32)
    pts[:, 0] += b["x"] + ox
    pts[:, 1] += b["y"] + oy
    return pts


def fit_circle(pts: np.ndarray):
    x, y = pts[:, 0].astype(np.float64), pts[:, 1].astype(np.float64)
    A = np.c_[x, y, np.ones_like(x)]
    D, E, F = np.linalg.lstsq(A, -(x * x + y * y), rcond=None)[0]
    cx, cy = -D / 2, -E / 2
    r = math.sqrt(max(0.0, cx * cx + cy * cy - F))
    d = np.hypot(x - cx, y - cy)
    return cx, cy, r, float(d.min()), float(d.max())


def in_range(v, lo, hi) -> bool:
    return lo <= v <= hi


def fail(text: str, detail: str = "") -> dict:
    return {"ok": False, "value": None, "text": text, "detail": detail, "marks": []}


def f2(v: float) -> str:
    return f"{v:.2f}"


# ----------------------------------------------------------------------------- position
def pose(gray: np.ndarray) -> dict | None:
    """Position adjustment: center and principal-axis angle of the largest bright object."""
    lvl = otsu(gray)
    lab, blobs = components(gray > lvl)
    b = largest(blobs)
    if not b or b["area"] < 500:
        return None
    m = cv2.moments((lab == b["id"]).astype(np.uint8), binaryImage=True)
    cx, cy = m["m10"] / m["m00"], m["m01"] / m["m00"]
    mu20, mu02, mu11 = m["mu20"] / m["m00"], m["mu02"] / m["m00"], m["mu11"] / m["m00"]
    angle = 0.5 * math.degrees(math.atan2(2 * mu11, mu20 - mu02))
    return {"cx": cx, "cy": cy, "angle": angle, "area": b["area"], "level": lvl}


def transform_roi(roi: dict, ref: dict, cur: dict, use_angle: bool) -> dict:
    """Move an ROI defined on the reference pose so it follows the current pose."""
    da = (cur["angle"] - ref["angle"]) if use_angle else 0.0
    if da > 90:
        da -= 180
    if da < -90:
        da += 180
    a = math.radians(da)
    c, s = math.cos(a), math.sin(a)
    x = roi["x"] + roi["w"] / 2 - ref["cx"]
    y = roi["y"] + roi["h"] / 2 - ref["cy"]
    nx, ny = cur["cx"] + x * c - y * s, cur["cy"] + x * s + y * c
    return {"x": nx - roi["w"] / 2, "y": ny - roi["h"] / 2, "w": roi["w"], "h": roi["h"]}


def tool_roi(t: dict, program: dict, cur_pose: dict | None, W=FRAME_W, H=FRAME_H) -> dict:
    r = t["roi"]
    pos, ref = program.get("position", {}), program.get("ref")
    if pos.get("enabled") and t.get("follow", True) and ref and cur_pose:
        r = transform_roi(r, ref, cur_pose, pos.get("useAngle", False))
    return clamp_roi(r, W, H)


# ----------------------------------------------------------------------------- appearance features
def feature(frame: Frame, roi: dict) -> dict:
    """32×32 normalized grayscale thumbnail (for NCC) + 64-bin color histogram."""
    g = cv2.resize(crop(frame.gray, roi), (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32).ravel()
    g -= g.mean()
    g /= (np.linalg.norm(g) or 1.0)
    sub = crop(frame.bgr, roi)[::2, ::2].astype(np.int32)
    idx = (sub[..., 2] >> 6) * 16 + (sub[..., 1] >> 6) * 4 + (sub[..., 0] >> 6)
    h = np.bincount(idx.ravel(), minlength=64).astype(np.float64)
    h /= max(1, idx.size)
    return {"g": np.round(g, 4).tolist(), "h": np.round(h, 4).tolist()}


def similarity(a: dict, b: dict) -> float:
    ga, gb = np.asarray(a["g"], np.float32), np.asarray(b["g"], np.float32)
    ha, hb = np.asarray(a["h"], np.float32), np.asarray(b["h"], np.float32)
    return 0.65 * max(0.0, float(ga @ gb)) + 0.35 * float(np.minimum(ha, hb).sum())


# ----------------------------------------------------------------------------- tools
def t_dims(fr: Frame, r: dict, p: dict, c: dict) -> dict:
    sub = crop(fr.gray, r)
    lab, blobs = components(sub > level_for(sub, p))
    b = largest(blobs)
    if not b or b["area"] < 200:
        return fail("No part in area")
    (_, _), (w, h), _ = rect = cv2.minAreaRect(outline(lab, b, r["x"], r["y"]))
    L, Wd = max(w, h) / c["pxmm"], min(w, h) / c["pxmm"]
    okL, okW = in_range(L, p["lenMin"], p["lenMax"]), in_range(Wd, p["widMin"], p["widMax"])
    ok = okL and okW and not b["touches"]
    box = (cv2.boxPoints(rect) + 0.5).tolist()
    ang = rect[2] if w >= h else rect[2] - 90
    col = OK_C if ok else NG_C
    return {
        "ok": ok, "value": L, "value2": Wd, "text": f"{f2(L)} × {f2(Wd)} mm",
        "detail": "Part touches the area edge" if b["touches"] else
        f"L {'OK' if okL else 'NG'} [{p['lenMin']}–{p['lenMax']}] · W {'OK' if okW else 'NG'} [{p['widMin']}–{p['widMax']}] · θ {ang:.1f}°",
        "marks": [{"t": "poly", "pts": box, "color": col, "w": 2},
                  {"t": "label", "x": min(q[0] for q in box), "y": min(q[1] for q in box) - 4, "s": f"{f2(L)} × {f2(Wd)}", "color": col}],
    }


def t_bore(fr: Frame, r: dict, p: dict, c: dict) -> dict:
    sub = crop(fr.gray, r)
    lab, blobs = components(sub <= level_for(sub, p))
    b = largest([x for x in blobs if not x["touches"]])
    if not b or b["area"] < 20:
        return fail("No bore found")
    cx, cy, _, rmin, rmax = fit_circle(outline(lab, b, r["x"], r["y"]))
    d = 2 * math.sqrt(b["area"] / math.pi) / c["pxmm"]
    rnd = (rmax - rmin) / c["pxmm"]
    okD, okR = in_range(d, p["dMin"], p["dMax"]), rnd <= p["roundMax"]
    ok = okD and okR
    col = OK_C if ok else NG_C
    rp = math.sqrt(b["area"] / math.pi)
    return {
        "ok": ok, "value": d, "text": f"Ø {f2(d)} mm",
        "detail": f"Ø {'OK' if okD else 'NG'} [{p['dMin']}–{p['dMax']}] · roundness {f2(rnd)} mm{'' if okR else ' NG'} · center ({cx:.1f}, {cy:.1f})",
        "marks": [{"t": "circle", "cx": cx + .5, "cy": cy + .5, "r": rp, "color": col, "w": 2},
                  {"t": "cross", "x": cx + .5, "y": cy + .5, "s": 8, "color": col},
                  {"t": "label", "x": cx + 6, "y": cy - 6, "s": f"Ø{f2(d)}", "color": col}],
    }


def t_holes(fr: Frame, r: dict, p: dict, c: dict) -> dict:
    sub = crop(fr.gray, r)
    _, blobs = components(sub <= level_for(sub, p))
    a2 = c["pxmm"] ** 2
    holes = []
    for b in blobs:
        A = b["area"] / a2
        if b["touches"] or not in_range(A, p["aMin"], p["aMax"]):
            continue
        fill, asp = b["area"] / (b["w"] * b["h"]), b["w"] / b["h"]
        if not (0.6 <= fill <= 0.92 and 0.75 <= asp <= 1.33):
            continue
        holes.append({"cx": b["cx"] + r["x"] + .5, "cy": b["cy"] + r["y"] + .5, "d": 2 * math.sqrt(A / math.pi), "rp": math.sqrt(b["area"] / math.pi)})
    ok = in_range(len(holes), p["min"], p["max"])
    col = OK_C if ok else WARN_C
    marks = []
    for i, h in enumerate(holes):
        marks.append({"t": "circle", "cx": h["cx"], "cy": h["cy"], "r": h["rp"] + 2, "color": col, "w": 2})
        marks.append({"t": "label", "x": h["cx"] + h["rp"], "y": h["cy"] - h["rp"], "s": f"{i + 1}: Ø{h['d']:.1f}", "color": col})
    return {"ok": ok, "value": len(holes), "text": f"{len(holes)} holes",
            "detail": f"OK range {p['min']}–{p['max']} · area filter {p['aMin']}–{p['aMax']} mm²", "marks": marks,
            "holes": [{"x": h["cx"], "y": h["cy"], "d": round(h["d"], 3)} for h in holes]}


def t_gear(fr: Frame, r: dict, p: dict, c: dict) -> dict:
    sub = crop(fr.gray, r)
    lab, blobs = components(sub > level_for(sub, p))
    b = largest(blobs)
    if not b or b["area"] < 500:
        return fail("No gear in area")
    cx, cy = b["cx"] + r["x"], b["cy"] + r["y"]
    pts = outline(lab, b, r["x"], r["y"])
    dx, dy = pts[:, 0] - cx, pts[:, 1] - cy
    d = np.hypot(dx, dy)
    k = np.round(np.degrees(np.arctan2(dy, dx))).astype(int) % 360
    rad = np.zeros(360)
    np.maximum.at(rad, k, d)
    for i in np.where(rad == 0)[0]:
        rad[i] = max(rad[(i - 1) % 360], rad[(i + 1) % 360])
    srt = np.sort(rad)
    root, tip = srt[int(360 * 0.08)], srt[int(360 * 0.92)]
    mid = (root + tip) / 2
    s0 = int(np.argmax(rad <= mid))          # start in a gap so runs don't wrap
    teeth, cur = [], None
    for i in range(361):
        kk = (s0 + i) % 360
        on = i < 360 and rad[kk] > mid
        if on and cur is None:
            cur = {"a0": kk, "max": 0.0, "n": 0}
        if on:
            cur["max"] = max(cur["max"], rad[kk])
            cur["n"] += 1
        if not on and cur is not None:
            teeth.append(cur)
            cur = None
    heights = sorted(t["max"] - root for t in teeth) or [1.0]
    medH = heights[len(heights) // 2]
    short = [t for t in teeth if t["max"] - root < medH * (1 - p["heightTol"] / 100)]
    centers = sorted((t["a0"] + (t["n"] - 1) / 2) % 360 for t in teeth)
    gaps = []
    for i, a in enumerate(centers):
        g = ((centers[(i + 1) % len(centers)] - a) + 360) % 360 or 360
        if g > 1.5 * (360 / p["teeth"]):
            gaps.append((a + g / 2) % 360)
    od = 2 * (root + medH) / c["pxmm"]
    okN, okOD = len(teeth) == p["teeth"], in_range(od, p["odMin"], p["odMax"])
    ok = okN and okOD and not short and not gaps
    at = lambda deg, rr: (cx + .5 + rr * math.cos(math.radians(deg)), cy + .5 + rr * math.sin(math.radians(deg)))
    marks = [{"t": "circle", "cx": cx + .5, "cy": cy + .5, "r": root + medH, "color": INFO_C, "w": 1, "dash": True},
             {"t": "circle", "cx": cx + .5, "cy": cy + .5, "r": root, "color": INFO_C, "w": 1, "dash": True},
             {"t": "cross", "x": cx + .5, "y": cy + .5, "s": 10, "color": INFO_C}]
    for t in short:
        x, y = at(t["a0"] + t["n"] / 2, root + medH)
        marks.append({"t": "circle", "cx": x, "cy": y, "r": 14, "color": NG_C, "w": 3})
    for g in gaps:
        x, y = at(g, root + medH * 0.6)
        marks.append({"t": "circle", "cx": x, "cy": y, "r": 16, "color": NG_C, "w": 3})
    marks.append({"t": "label", "x": cx + root * 0.3, "y": cy - root * 0.3, "s": f"{len(teeth)} teeth", "color": OK_C if ok else NG_C})
    issues = []
    if not okN:
        issues.append(f"count {len(teeth)}≠{p['teeth']}")
    if gaps:
        issues.append(f"{len(gaps)} missing")
    if short:
        issues.append(f"{len(short)} short")
    if not okOD:
        issues.append("OD out of tolerance")
    return {"ok": ok, "value": len(teeth), "text": f"{len(teeth)} teeth · OD {f2(od)}",
            "detail": " · ".join(issues) if issues else f"Pitch {360 / max(1, len(teeth)):.1f}° · tooth height {medH / c['pxmm']:.2f} mm",
            "marks": marks, "od": od}


def t_defect(fr: Frame, r: dict, p: dict, c: dict) -> dict:
    g = crop(fr.gray, r).astype(np.float32)
    # part/background split from the full frame: the area itself may be all metal
    lvl = c["level"] if c.get("level") is not None else otsu(crop(fr.gray, r))
    m = (g > lvl).astype(np.uint8)
    a2 = c["pxmm"] ** 2
    # small enclosed dark spots (scratches, dents) belong to the part, not the background
    lab, blobs = components(1 - m)
    fill = np.zeros(len(blobs) + 1, np.uint8)
    for b in blobs:
        if not b["touches"] and b["area"] / a2 <= p.get("fill", 6):
            fill[b["id"]] = 1
    m = np.maximum(m, fill[lab])
    e = max(1, round(p["edge"] * c["pxmm"]))
    inner = cv2.erode(m, np.ones((2 * e + 1, 2 * e + 1), np.uint8))   # away from edges and holes
    k = 17
    num = cv2.boxFilter(g * m, -1, (k, k), normalize=False, borderType=cv2.BORDER_CONSTANT)
    den = cv2.boxFilter(m.astype(np.float32), -1, (k, k), normalize=False, borderType=cv2.BORDER_CONSTANT)
    mean = num / np.maximum(den, 1)
    dmask = ((inner > 0) & (np.abs(g - mean) > p["sens"])).astype(np.uint8)
    lab2, spots = components(dmask)
    total, marks, pix = 0.0, [], []
    for s in spots:
        A = s["area"] / a2
        if A < p["minArea"]:
            continue
        total += A
        marks.append({"t": "rect", "x": r["x"] + s["x"] - 3, "y": r["y"] + s["y"] - 3, "w": s["w"] + 6, "h": s["h"] + 6, "color": NG_C, "w2": 2})
        ys, xs = np.nonzero(lab2 == s["id"])
        pix.extend(np.c_[xs + r["x"], ys + r["y"]].ravel().tolist())
    if pix:
        marks.insert(0, {"t": "pixels", "pts": pix[:40000], "color": "rgba(255,40,60,0.85)"})
    ok = total <= p["maxArea"]
    return {"ok": ok, "value": total, "text": f"{f2(total)} mm² defect" if total else "No defects",
            "detail": f"Sensitivity {p['sens']} · min spot {p['minArea']} mm² · allowed {p['maxArea']} mm²", "marks": marks}


def t_count(fr: Frame, r: dict, p: dict, c: dict) -> dict:
    sub = crop(fr.gray, r)
    lvl = level_for(sub, p)
    _, blobs = components(sub <= lvl if p.get("polarity") == "dark" else sub > lvl)
    a2 = c["pxmm"] ** 2
    items = [b for b in blobs if not (p.get("skipEdge") and b["touches"]) and in_range(b["area"] / a2, p["aMin"], p["aMax"])]
    ok = in_range(len(items), p["min"], p["max"])
    marks = []
    for i, b in enumerate(items[:300]):
        marks.append({"t": "rect", "x": b["x"] + r["x"], "y": b["y"] + r["y"], "w": b["w"], "h": b["h"], "color": WARN_C, "w2": 1.5})
        marks.append({"t": "label", "x": b["x"] + r["x"], "y": b["y"] + r["y"] - 2, "s": str(i + 1), "color": WARN_C})
    return {"ok": ok, "value": len(items), "text": f"{len(items)} pcs", "detail": f"OK range {p['min']}–{p['max']} · level {lvl:.0f}",
            "marks": marks, "level": lvl}


_qr = cv2.QRCodeDetector()
_qr_aruco = cv2.QRCodeDetectorAruco() if hasattr(cv2, "QRCodeDetectorAruco") else None


def read_qr(bgr: np.ndarray):
    """Decode a QR code; tries plain, Aruco-based and 2× upscaled detection."""
    tries = [(bgr, 1.0), (cv2.resize(bgr, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC), 2.0)]
    for img, k in tries:
        for det in (d for d in (_qr, _qr_aruco) if d is not None):
            try:
                data, pts, _ = det.detectAndDecode(img)
            except cv2.error:
                continue
            if data:
                return data, (pts.reshape(-1, 2) / k if pts is not None else None)
    return None, None


def t_code(fr: Frame, r: dict, p: dict, c: dict) -> dict:
    data, pts = read_qr(crop(fr.bgr, r))
    if not data:
        return {"ok": False, "value": None, "text": "No read", "detail": "Code not readable", "marks": []}
    pat = p.get("pattern") or ""
    try:
        ok = bool(re.search(pat, data)) if pat else True
    except re.error:
        ok = True
    col = OK_C if ok else NG_C
    marks = []
    if pts is not None:
        poly = [[float(x) + r["x"], float(y) + r["y"]] for x, y in pts]
        marks = [{"t": "poly", "pts": poly, "color": col, "w": 2},
                 {"t": "label", "x": min(q[0] for q in poly), "y": max(q[1] for q in poly) + 14, "s": data, "color": col}]
    return {"ok": ok, "value": None, "str": data, "text": data, "detail": "Format OK" if ok else f"Does not match {pat}", "marks": marks}


def t_partid(fr: Frame, r: dict, p: dict, c: dict) -> dict:
    lib = c.get("library") or []
    if not lib:
        return fail("Library empty", "Register parts in Part library")
    f = feature(fr, r)
    scores = [similarity(f, l["f"]) * 100 for l in lib]
    bi = int(np.argmax(scores))
    sc, name = scores[bi], lib[bi]["name"]
    ok_s = sc >= p["threshold"]
    exp = p.get("expected") or ""
    ok_p = not exp or name == exp
    return {"ok": ok_s and ok_p, "value": sc, "part": name if ok_s else "Unknown", "hit": bi, "scores": [round(s, 1) for s in scores],
            "text": name if ok_s else "Unknown part", "detail": f"score {sc:.1f}" + (f" · expected {exp}{'' if ok_p else ' ✗'}" if exp else ""), "marks": []}


def t_match(fr: Frame, r: dict, p: dict, c: dict, t: dict) -> dict:
    ms = t.get("masters") or []
    if not ms:
        return fail("No master", "Register an OK master")
    f = feature(fr, r)
    sc = max(similarity(f, m["f"]) for m in ms) * 100
    return {"ok": sc >= p["threshold"], "value": sc, "text": f"{sc:.1f} %", "detail": f"threshold {p['threshold']}", "marks": []}


def t_diff(fr: Frame, r: dict, p: dict, c: dict, t: dict) -> dict:
    oks, ngs = t.get("ok") or [], t.get("ng") or []
    if not oks:
        return fail("No OK sample", "Register OK and NG samples")
    f = feature(fr, r)
    so = max(similarity(f, m["f"]) for m in oks)
    sn = max(similarity(f, m["f"]) for m in ngs) if ngs else 0.0
    sc = so / ((so + sn) or 1) * 100 if ngs else so * 100
    return {"ok": sc >= p["threshold"], "value": sc, "text": f"{sc:.1f} %",
            "detail": f"OK sim {so * 100:.0f} · NG sim {sn * 100:.0f}" if ngs else f"OK sim {so * 100:.0f} · NG sim n/a", "marks": []}


TOOLS = {"dims": t_dims, "bore": t_bore, "holes": t_holes, "gear": t_gear, "defect": t_defect,
         "count": t_count, "code": t_code, "partid": t_partid}
SAMPLE_TOOLS = {"match": t_match, "diff": t_diff}
TOOL_TYPES = sorted(list(TOOLS) + list(SAMPLE_TOOLS))


# ----------------------------------------------------------------------------- program
def run_program(frame: Frame, program: dict, library: list | None = None) -> dict:
    """Inspect one frame with every enabled tool of the program."""
    t0 = time.perf_counter()
    cur_pose = pose(frame.gray)
    ctx = {"pxmm": float(program.get("pxmm", 7.0)), "level": cur_pose["level"] if cur_pose else None, "library": library or []}
    results = []
    for i, t in enumerate(program.get("tools", [])):
        base = {"id": t["id"], "name": t["name"], "type": t["type"], "index": i + 1}
        if not t.get("enabled", True):
            results.append({**base, "skip": True, "ok": True})
            continue
        ts = time.perf_counter()
        roi = tool_roi(t, program, cur_pose, frame.W, frame.H)
        try:
            if t["type"] in SAMPLE_TOOLS:
                r = SAMPLE_TOOLS[t["type"]](frame, roi, t["p"], ctx, t)
            elif t["type"] in TOOLS:
                r = TOOLS[t["type"]](frame, roi, t["p"], ctx)
            else:
                r = fail(f"Unknown tool type {t['type']}")
        except Exception as e:  # a broken tool must not stop the line
            r = fail("Error", f"{type(e).__name__}: {e}")
        r.update(base, roi=roi, ms=round((time.perf_counter() - ts) * 1000, 2))
        if r.get("value") is not None:
            r["value"] = round(float(r["value"]), 4)
        results.append(r)
    active = [r for r in results if not r.get("skip")]
    pos_fail = bool(program.get("position", {}).get("enabled") and program.get("ref") and not cur_pose)
    ok = bool(active) and not pos_fail and all(r["ok"] for r in active)
    return {
        "ok": ok, "pose": cur_pose, "pos_fail": pos_fail, "tools": results,
        "part": next((r.get("part") for r in active if r["type"] == "partid"), None),
        "serial": next((r.get("str") for r in active if r["type"] == "code"), None),
        "ms": round((time.perf_counter() - t0) * 1000, 2),
    }


def auto_tune(raw_bgr: np.ndarray, capture: dict) -> dict:
    """Sweep focus for maximum sharpness, then set exposure for a mid-gray mean."""
    cap = dict(capture)
    base = letterbox(raw_bgr)

    def sharp(cc):
        g = cv2.cvtColor(apply_capture(base, cc), cv2.COLOR_BGR2GRAY)
        return cv2.Laplacian(g, cv2.CV_64F).var()

    best = max(range(0, 101, 10), key=lambda f: sharp({**cap, "focus": f}))
    best = max(range(max(0, best - 8), min(100, best + 8) + 1, 2), key=lambda f: sharp({**cap, "focus": f}))
    cap["focus"] = best
    for _ in range(4):
        m = cv2.cvtColor(apply_capture(base, cap), cv2.COLOR_BGR2GRAY).mean() or 1
        cap["exposure"] = float(np.clip(cap["exposure"] * 105 / m, 0.2, 4.0))
    cap["exposure"] = round(cap["exposure"], 2)
    return cap


# ----------------------------------------------------------------------------- views / rendering
def binary_view(frame: Frame, roi: dict, level: float | None = None) -> np.ndarray:
    out = frame.bgr.copy()
    sub = crop(frame.gray, roi)
    lvl = otsu(sub) if level is None else level
    b = np.where(sub > lvl, 255, 0).astype(np.uint8)
    out[roi["y"]:roi["y"] + roi["h"], roi["x"]:roi["x"] + roi["w"]] = cv2.cvtColor(b, cv2.COLOR_GRAY2BGR)
    return out


def _bgr(col: str):
    if col.startswith("rgba"):
        r, g, b = (int(float(v)) for v in col[col.index("(") + 1:col.index(")")].split(",")[:3])
        return (b, g, r)
    col = col.lstrip("#")
    return (int(col[4:6], 16), int(col[2:4], 16), int(col[0:2], 16))


def _label(img, x, y, s, col, scale=0.42):
    (tw, th), _ = cv2.getTextSize(s, cv2.FONT_HERSHEY_SIMPLEX, scale, 1)
    x, y = int(max(0, min(img.shape[1] - tw - 6, x))), int(max(th + 4, min(img.shape[0] - 2, y)))
    cv2.rectangle(img, (x, y - th - 4), (x + tw + 6, y + 3), (0, 0, 0), -1)
    cv2.putText(img, s, (x + 3, y), cv2.FONT_HERSHEY_SIMPLEX, scale, col, 1, cv2.LINE_AA)


def render(frame: Frame, result: dict, title: str = "") -> np.ndarray:
    """Burn the inspection result into an image (ROIs, marks, verdict) on the CPU."""
    img = frame.bgr.copy()
    p = result.get("pose")
    if p:
        c = (int(p["cx"]), int(p["cy"]))
        cv2.drawMarker(img, c, _bgr(POSE_C), cv2.MARKER_CROSS, 30, 1, cv2.LINE_AA)
    for r in result["tools"]:
        if r.get("skip"):
            continue
        col = _bgr(OK_C if r["ok"] else NG_C)
        roi = r["roi"]
        if roi["w"] < frame.W or roi["h"] < frame.H:
            cv2.rectangle(img, (roi["x"], roi["y"]), (roi["x"] + roi["w"] - 1, roi["y"] + roi["h"] - 1), col, 1)
            _label(img, roi["x"], roi["y"] - 2, f"{r['index']} {r['name']}", col, 0.38)
        for m in r.get("marks", []):
            mc = _bgr(m.get("color", INFO_C))
            t = m["t"]
            if t == "rect":
                cv2.rectangle(img, (int(m["x"]), int(m["y"])), (int(m["x"] + m["w"]), int(m["y"] + m["h"])), mc, int(m.get("w2", 1)))
            elif t == "poly":
                cv2.polylines(img, [np.array(m["pts"], np.int32)], True, mc, int(m.get("w", 1)), cv2.LINE_AA)
            elif t == "circle":
                cv2.circle(img, (int(m["cx"]), int(m["cy"])), int(m["r"]), mc, int(m.get("w", 1)), cv2.LINE_AA)
            elif t == "cross":
                cv2.drawMarker(img, (int(m["x"]), int(m["y"])), mc, cv2.MARKER_CROSS, int(2 * m["s"]), 1)
            elif t == "pixels":
                pts = np.array(m["pts"], np.int32).reshape(-1, 2)
                img[pts[:, 1], pts[:, 0]] = mc
            elif t == "label":
                _label(img, m["x"], m["y"], m["s"], mc)
    ok = result["ok"]
    badge = "OK" if ok else "NG"
    cv2.rectangle(img, (frame.W - 74, 8), (frame.W - 8, 46), _bgr(OK_C if ok else NG_C), -1)
    cv2.putText(img, badge, (frame.W - 66, 38), cv2.FONT_HERSHEY_DUPLEX, 0.95, (255, 255, 255) if not ok else (10, 18, 4), 2, cv2.LINE_AA)
    info = " | ".join(s for s in [title, result.get("part") or "", result.get("serial") or "", f"{result['ms']:.0f} ms"] if s)
    _label(img, 8, frame.H - 8, info, (230, 230, 230), 0.42)
    return img


def encode_jpeg(img: np.ndarray, quality: int = 88) -> bytes:
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise RuntimeError("JPEG encode failed")
    return buf.tobytes()


def thumbnail(frame: Frame, roi: dict, w: int = 96, h: int = 72) -> bytes:
    return encode_jpeg(cv2.resize(crop(frame.bgr, roi), (w, h), interpolation=cv2.INTER_AREA), 80)
