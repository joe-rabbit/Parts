"""Generate synthetic production-line images of machine parts with known OK/NG defects.

Parts are rendered in part space at 14 px/mm, warped into a 2x scene, then downsampled to
640x480 at 7.0 px/mm, which is the UI's calibration. Writes sample-images/production/*.png
plus manifest.json (ground truth).

    python tools/generate_parts.py
"""
import json
import os
import cv2
import numpy as np

OUT = os.path.join(os.path.dirname(__file__), "..", "sample-images", "production")
PX = 7.0          # output px/mm
SS = 2            # supersample factor
S = PX * SS       # render px/mm
W, H = 640, 480


def mm(v):
    return int(round(v * S))


def metal(mask, rng, kind):
    """Shaded machined-steel tone for a part mask (uint8 0..255)."""
    h, w = mask.shape
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    if kind == "brushed":
        n = rng.normal(0, 1, (h, w)).astype(np.float32)
        tex = cv2.GaussianBlur(n, (0, 0), sigmaX=18, sigmaY=0.8) * 22
    else:  # turned: concentric tool marks
        r = np.hypot(xx - w / 2, yy - h / 2) / S
        tex = 4.0 * np.sin(r * 2 * np.pi / 0.35) + cv2.GaussianBlur(rng.normal(0, 1, (h, w)).astype(np.float32), (0, 0), 2) * 6
    light = 0.92 + 0.14 * ((xx / w) * 0.6 + (1 - yy / h) * 0.4)
    tone = (168 + tex) * light
    inside = (mask > 127).astype(np.uint8)
    d = cv2.distanceTransform(inside, cv2.DIST_L2, 5) / S          # mm from any edge
    tone = np.where(d < 0.45, 228 + (0.45 - d) * 40, tone)          # bright chamfer
    tone = np.where((d >= 0.45) & (d < 0.75), tone * 0.86, tone)     # chamfer shadow line
    return np.clip(tone, 0, 255).astype(np.float32)


def plate(rng, serial, defect=None):
    L, Wd, R = 60.0, 40.0, 4.0
    if defect == "short":
        L = 58.6
    m = 6
    cw, ch = mm(L + 2 * m), mm(Wd + 2 * m)
    c = np.array([cw / 2, ch / 2])
    P = lambda u, v: (int(round(c[0] + u * S)), int(round(c[1] + v * S)))
    mask = np.zeros((ch, cw), np.uint8)
    x0, y0, x1, y1 = P(-L / 2, -Wd / 2) + P(L / 2, Wd / 2)
    r = mm(R)
    cv2.rectangle(mask, (x0 + r, y0), (x1 - r, y1), 255, -1)
    cv2.rectangle(mask, (x0, y0 + r), (x1, y1 - r), 255, -1)
    for cx_, cy_ in [(x0 + r, y0 + r), (x1 - r, y0 + r), (x0 + r, y1 - r), (x1 - r, y1 - r)]:
        cv2.circle(mask, (cx_, cy_), r, 255, -1, cv2.LINE_AA)
    # holes: 4x M6 clearance (dia 6.0) and the center bore (dia 14.0)
    hx = L / 2 - 6
    holes = [(-hx, -14), (hx, -14), (-hx, 14), (hx, 14)]
    if defect == "missing_hole":
        holes = holes[:3]
    for u, v in holes:
        cv2.circle(mask, P(u, v), mm(3.0), 0, -1, cv2.LINE_AA)
    bore = 15.2 if defect == "oversize_bore" else (13.6 if defect == "undersize_bore" else 14.0)
    cv2.circle(mask, P(-8, 0), mm(bore / 2), 0, -1, cv2.LINE_AA)

    tone = metal(mask, rng, "brushed")
    # laser-marked QR (module 0.571 mm) + text
    q = cv2.QRCodeEncoder.create().encode(serial)
    mod = 8  # render px per module
    qr = cv2.resize(q, (q.shape[1] * mod, q.shape[0] * mod), interpolation=cv2.INTER_NEAREST)
    qx, qy = P(13 - qr.shape[1] / 2 / S, -2 - qr.shape[0] / 2 / S)
    sub = tone[qy:qy + qr.shape[0], qx:qx + qr.shape[1]]
    sub[:] = np.where(qr == 0, 48, np.clip(sub * 1.05 + 10, 0, 255))
    if defect == "smeared_code":
        smear = np.zeros_like(tone)
        cv2.ellipse(smear, P(14, -3), (mm(4.2), mm(2.6)), 25, 0, 360, 1, -1, cv2.LINE_AA)
        smear = cv2.GaussianBlur(smear, (0, 0), 6)
        tone = tone * (1 - smear) + 120 * smear
    cv2.putText(tone, serial, P(5.2, 9.4), cv2.FONT_HERSHEY_SIMPLEX, 0.62, 60, 2, cv2.LINE_AA)
    cv2.putText(tone, "MP-60  AL6061", P(5.2, 12.2), cv2.FONT_HERSHEY_SIMPLEX, 0.62, 60, 2, cv2.LINE_AA)

    if defect == "scratch":
        pts = np.array([P(-26, -5), P(-23.5, -1.5), P(-21, 2.5), P(-19, 6)], np.int32)
        cv2.polylines(tone, [pts], False, 70, mm(0.28), cv2.LINE_AA)
        cv2.polylines(tone, [pts + np.array([2, -2])], False, 215, 2, cv2.LINE_AA)
    if defect == "dent":
        cv2.circle(tone, P(-22, -3), mm(1.1), 85, -1, cv2.LINE_AA)
        cv2.circle(tone, P(-22.3, -3.3), mm(0.7), 60, -1, cv2.LINE_AA)
    return mask, tone


def gear(rng, defect=None):
    N, rt, rr = 24, 24.0, 20.6
    m = 4
    size = mm(2 * rt + 2 * m)
    c = size / 2
    th = np.linspace(0, 2 * np.pi, 24 * 120, endpoint=False)
    f = (th * N / (2 * np.pi)) % 1.0
    k = (th * N / (2 * np.pi)).astype(int)
    prof = np.clip(np.minimum((f - 0.08) / 0.17, (0.92 - f) / 0.17), 0, 1)
    prof = np.where((f > 0.25) & (f < 0.75), 1.0, prof)
    prof = np.where(f > 0.92, 0, np.where(f < 0.08, 0, prof))
    if defect == "missing_tooth":
        prof[k == 7] = 0
    if defect == "broken_tooth":
        prof[k == 17] = np.minimum(prof[k == 17], 0.35)
    r = rr + (rt - rr) * prof
    pts = np.stack([c + r * S * np.cos(th), c + r * S * np.sin(th)], 1).astype(np.int32)
    mask = np.zeros((size, size), np.uint8)
    cv2.fillPoly(mask, [pts], 255, cv2.LINE_AA)
    bore = 12.0
    cv2.circle(mask, (int(c), int(c)), mm(bore / 2), 0, -1, cv2.LINE_AA)
    nh = 5 if defect == "missing_hole" else 6
    for i in range(nh):
        a = i * np.pi / 3
        cv2.circle(mask, (int(c + 13.5 * S * np.cos(a)), int(c + 13.5 * S * np.sin(a))), mm(2.5), 0, -1, cv2.LINE_AA)
    tone = metal(mask, rng, "turned")
    if defect == "crack":
        pts = np.array([[c + 9.5 * S, c - 2 * S], [c + 11.5 * S, c - 1.0 * S], [c + 14 * S, c + 0.6 * S], [c + 16.5 * S, c + 1.0 * S]], np.int32)
        cv2.polylines(tone, [pts], False, 55, mm(0.25), cv2.LINE_AA)
    return mask, tone


def scene(mask, tone, rng, center, angle):
    """Composite a part (mask, tone) onto a dark conveyor at center (output px), angle (deg CCW)."""
    SW, SH = W * SS, H * SS
    yy, xx = np.mgrid[0:SH, 0:SW].astype(np.float32)
    belt = 34 + cv2.GaussianBlur(rng.normal(0, 1, (SH, SW)).astype(np.float32), (0, 0), 3) * 5
    belt += 3 * np.sin(yy / 9.0)
    vign = 1.0 - 0.25 * (((xx - SW / 2) / SW) ** 2 + ((yy - SH / 2) / SH) ** 2) * 2
    bg = belt * vign
    h, w = mask.shape
    M = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
    M[0, 2] += center[0] * SS - w / 2
    M[1, 2] += center[1] * SS - h / 2
    a = cv2.warpAffine(mask, M, (SW, SH), flags=cv2.INTER_LINEAR).astype(np.float32) / 255
    t = cv2.warpAffine(tone, M, (SW, SH), flags=cv2.INTER_LINEAR)
    sh = cv2.GaussianBlur(np.roll(np.roll(a, 10, 0), 7, 1), (0, 0), 9)
    bg = bg * (1 - 0.55 * sh)
    img = bg * (1 - a) + t * a
    img = cv2.resize(img, (W, H), interpolation=cv2.INTER_AREA)
    img = img + rng.normal(0, 2.2, img.shape)
    g = np.clip(img, 0, 255).astype(np.uint8)
    # slight cool tint like a white LED ring light
    return cv2.merge([np.clip(g * 1.03, 0, 255).astype(np.uint8), g, np.clip(g * 0.97, 0, 255).astype(np.uint8)])


def main():
    os.makedirs(OUT, exist_ok=True)
    rng = np.random.default_rng(42)
    items = []

    def add(name, part, label, defect, mask, tone, center, angle, serial=None, master=False):
        img = scene(mask, tone, rng, center, angle)
        cv2.imwrite(os.path.join(OUT, name), img)
        items.append(dict(file=name, part=part, truth=label, defect=defect or "", serial=serial or "",
                          center=[round(center[0], 1), round(center[1], 1)], angle_ccw=round(angle, 2), master=master))

    plate_jobs = [None, None, None, "missing_hole", None, "oversize_bore", None, "scratch",
                  None, "smeared_code", None, "short", None, "dent", None, "undersize_bore", None]
    for i, d in enumerate(plate_jobs):
        serial = f"MP60-261126-{i + 1:04d}"
        mask, tone = plate(rng, serial, d)
        master = i == 0
        center = (320.0, 240.0) if master else (320 + rng.uniform(-28, 28), 240 + rng.uniform(-22, 22))
        angle = 0.0 if master else rng.uniform(-8, 8)
        add(f"plate_{i + 1:02d}{'_' + d if d else ''}.png", "MP-60", "NG" if d else "OK", d, mask, tone, center, angle, serial, master)

    gear_jobs = [None, None, "missing_tooth", None, "broken_tooth", None, "crack", None, "missing_hole"]
    for i, d in enumerate(gear_jobs):
        mask, tone = gear(rng, d)
        master = i == 0
        center = (320.0, 240.0) if master else (320 + rng.uniform(-40, 40), 240 + rng.uniform(-25, 25))
        angle = 0.0 if master else rng.uniform(0, 360)
        add(f"gear_{i + 1:02d}{'_' + d if d else ''}.png", "SG-24", "NG" if d else "OK", d, mask, tone, center, angle, master=master)

    with open(os.path.join(OUT, "manifest.json"), "w") as f:
        json.dump(dict(px_per_mm=PX, images=items), f, indent=1)
    print(f"wrote {len(items)} images to {os.path.abspath(OUT)}")


if __name__ == "__main__":
    main()
