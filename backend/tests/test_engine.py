"""Engine accuracy against the labelled production images (ground truth in manifest.json)."""
import json

import cv2
import pytest

from backend import cpu_render as E
from backend import presets
from backend.storage import SAMPLES

MAN = json.loads((SAMPLES / "production" / "manifest.json").read_text())["images"]
NAMES = {"MP-60": "MP-60 Mounting plate", "SG-24": "SG-24 Spur gear"}
# the tool that must fail for each defect
CULPRIT = {"missing_hole": "holes", "oversize_bore": "bore", "undersize_bore": "bore", "short": "dims",
           "scratch": "defect", "dent": "defect", "smeared_code": "code", "missing_tooth": "gear",
           "broken_tooth": "gear", "crack": "defect"}


def raw(f):
    return cv2.imread(str(SAMPLES / "production" / f))


@pytest.fixture(scope="module")
def setup():
    lib = []
    for f, n in [("plate_01.png", NAMES["MP-60"]), ("gear_01.png", NAMES["SG-24"])]:
        fr = E.make_frame(raw(f), None)
        lib.append({"name": n, "f": E.feature(fr, fr.full_roi())})
    progs = {}
    for p in presets.factory_programs()[:2]:
        fr = E.make_frame(raw(p["master"].split("/")[1]), p["capture"])
        ps = E.pose(fr.gray)
        p["ref"] = {k: ps[k] for k in ("cx", "cy", "angle")}
        progs[p["line"]] = p
    return progs, lib


@pytest.mark.parametrize("item", MAN, ids=[m["file"] for m in MAN])
def test_own_program_verdict(setup, item):
    progs, lib = setup
    line = "plate" if item["part"] == "MP-60" else "gear"
    res = E.run_program(E.make_frame(raw(item["file"]), None), progs[line], lib)
    assert res["ok"] == (item["truth"] == "OK"), [(t["name"], t["text"]) for t in res["tools"]]
    if item["defect"]:
        failing = {t["type"] for t in res["tools"] if not t["ok"]}
        assert CULPRIT[item["defect"]] in failing


@pytest.mark.parametrize("item", MAN, ids=[m["file"] for m in MAN])
def test_wrong_part_rejected(setup, item):
    progs, lib = setup
    other = "gear" if item["part"] == "MP-60" else "plate"
    res = E.run_program(E.make_frame(raw(item["file"]), None), progs[other], lib)
    assert not res["ok"]
    assert not next(t for t in res["tools"] if t["type"] == "partid")["ok"]


def test_measurements_accurate(setup):
    progs, lib = setup
    res = E.run_program(E.make_frame(raw("plate_01.png"), None), progs["plate"], lib)
    by = {t["type"]: t for t in res["tools"]}
    assert by["dims"]["value"] == pytest.approx(60.0, abs=0.2)
    assert by["dims"]["value2"] == pytest.approx(40.0, abs=0.2)
    assert by["bore"]["value"] == pytest.approx(14.0, abs=0.1)
    assert by["code"]["str"] == "MP60-261126-0001"


def test_render_produces_jpeg(setup):
    progs, lib = setup
    fr = E.make_frame(raw("plate_08_scratch.png"), None)
    res = E.run_program(fr, progs["plate"], lib)
    jpg = E.encode_jpeg(E.render(fr, res, "test"))
    assert jpg[:2] == b"\xff\xd8" and len(jpg) > 10_000


def test_transform_roi_roundtrip():
    ref, cur = {"cx": 300, "cy": 200, "angle": 0}, {"cx": 340, "cy": 230, "angle": 7}
    roi = {"x": 100, "y": 120, "w": 60, "h": 40}
    back = E.transform_roi(E.transform_roi(roi, ref, cur, True), cur, ref, True)
    assert back["x"] == pytest.approx(roi["x"], abs=1e-6) and back["y"] == pytest.approx(roi["y"], abs=1e-6)
