"""Factory inspection programs.

Tool areas (roi) are in pixels of each program's master image, where the part sits at
(320, 240) and the scale is 7.0 px/mm. At run time they follow the part through position
adjustment.
"""
import copy

PX, CX, CY = 7.0, 320, 240
FULL = {"x": 0, "y": 0, "w": 640, "h": 480}
DEFAULT_CAPTURE = {"exposure": 1.0, "gain": 1.0, "focus": 50, "contrast": 100}


def mm_roi(u, v, w, h):
    """ROI from part coordinates in mm (center u,v; size w,h)."""
    return {"x": round(CX + (u - w / 2) * PX), "y": round(CY + (v - h / 2) * PX), "w": round(w * PX), "h": round(h * PX)}


def tool(tid, type_, name, roi, p, follow=True):
    return {"id": tid, "type": type_, "name": name, "enabled": True, "follow": follow, "roi": roi, "p": p}


PRESETS = [
    {
        "id": "mp60", "name": "MP-60 Mounting plate", "line": "plate", "pxmm": PX,
        "master": "production/plate_01.png",
        "position": {"enabled": True, "useAngle": True},
        "outputs": {"OUT1": "overall-ok", "OUT2": "overall-ng", "OUT3": "tool:4", "OUT4": "tool:6"},
        "tools": [
            tool("mp-id", "partid", "Part ID", FULL, {"expected": "MP-60 Mounting plate", "threshold": 55}, follow=False),
            tool("mp-dim", "dims", "Outline L × W", mm_roi(0, 0, 72, 52), {"lenMin": 59.7, "lenMax": 60.3, "widMin": 39.7, "widMax": 40.3}),
            tool("mp-bore", "bore", "Center bore Ø14", mm_roi(-8, 0, 18, 18), {"dMin": 13.85, "dMax": 14.15, "roundMax": 0.3}),
            tool("mp-holes", "holes", "Mounting holes ×4", mm_roi(0, 0, 72, 52), {"min": 4, "max": 4, "aMin": 15, "aMax": 60}),
            tool("mp-qr", "code", "Serial QR", mm_roi(13, -2, 19, 19), {"pattern": r"^MP60-\d{6}-\d{4}$"}),
            tool("mp-surf", "defect", "Surface defects", mm_roi(-22.5, 0, 12, 16.5), {"sens": 28, "edge": 0.8, "minArea": 0.3, "maxArea": 0}),
        ],
    },
    {
        "id": "sg24", "name": "SG-24 Spur gear", "line": "gear", "pxmm": PX,
        "master": "production/gear_01.png",
        "position": {"enabled": True, "useAngle": False},
        "outputs": {"OUT1": "overall-ok", "OUT2": "overall-ng", "OUT3": "tool:2", "OUT4": "tool:5"},
        "tools": [
            tool("sg-id", "partid", "Part ID", FULL, {"expected": "SG-24 Spur gear", "threshold": 55}, follow=False),
            tool("sg-teeth", "gear", "Teeth / OD", mm_roi(0, 0, 56, 56), {"teeth": 24, "odMin": 47.6, "odMax": 48.4, "heightTol": 30}),
            tool("sg-bore", "bore", "Bore Ø12", mm_roi(0, 0, 16, 16), {"dMin": 11.85, "dMax": 12.15, "roundMax": 0.3}),
            tool("sg-holes", "holes", "Lightening holes ×6", mm_roi(0, 0, 56, 56), {"min": 6, "max": 6, "aMin": 12, "aMax": 40}),
            tool("sg-crack", "defect", "Cracks / defects", mm_roi(0, 0, 36, 36), {"sens": 28, "edge": 0.8, "minArea": 0.3, "maxArea": 0}),
        ],
    },
    {
        "id": "photos", "name": "Mixed hardware (photos)", "line": "photos", "pxmm": PX,
        "master": None,
        "position": {"enabled": False, "useAngle": False},
        "outputs": {"OUT1": "overall-ok", "OUT2": "overall-ng", "OUT3": "none", "OUT4": "none"},
        "tools": [
            tool("ph-id", "partid", "Part ID", FULL, {"expected": "", "threshold": 55}, follow=False),
            tool("ph-count", "count", "Object count", FULL, {"polarity": "dark", "auto": True, "level": 128, "skipEdge": True,
                                                             "aMin": 3, "aMax": 2000, "min": 1, "max": 99}, follow=False),
        ],
    },
]


def factory_programs():
    out = []
    for i, p in enumerate(copy.deepcopy(PRESETS)):
        p["order"] = i
        p["capture"] = dict(DEFAULT_CAPTURE)
        p["ref"] = None
        out.append(p)
    return out
