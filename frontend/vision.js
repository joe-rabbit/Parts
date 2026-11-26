/* Vision: pure image-analysis functions used by the inspection tools.
   Every function works on { gray: Float32Array, rgba: Uint8ClampedArray, W, H } and an
   axis-aligned ROI {x,y,w,h} in pixels. Tools return
   { ok, value, text, detail, marks[] }, and the UI draws the marks.
   Works in the browser (window.Vision) and in Node (require) for tests. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Vision = factory();
})(typeof self !== "undefined" ? self : this, function () {
"use strict";

const OKC = "#27c26c", NGC = "#ff4d4f", INFO = "#2fb8ff", WARN = "#f5a623";

function makeImage(rgba, W, H) {
  const n = W * H, gray = new Float32Array(n);
  for (let i = 0, j = 0; j < n; i += 4, j++) gray[j] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  return { rgba, gray, W, H };
}

function clampRoi(r, W, H) {
  const x = Math.max(0, Math.min(W - 4, Math.round(r.x)));
  const y = Math.max(0, Math.min(H - 4, Math.round(r.y)));
  return { x, y, w: Math.max(4, Math.min(W - x, Math.round(r.w))), h: Math.max(4, Math.min(H - y, Math.round(r.h))) };
}

function roiStats(img, r) {
  const { gray: g, W } = img;
  const hist = new Uint32Array(256);
  let sum = 0, n = 0, lap = 0, lap2 = 0, ln = 0;
  for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) {
    const v = g[y * W + x];
    sum += v; n++; hist[Math.min(255, v | 0)]++;
    if (x > r.x && y > r.y && x < r.x + r.w - 1 && y < r.y + r.h - 1) {
      const l = 4 * v - g[y * W + x - 1] - g[y * W + x + 1] - g[(y - 1) * W + x] - g[(y + 1) * W + x];
      lap += l; lap2 += l * l; ln++;
    }
  }
  const lm = ln ? lap / ln : 0;
  return { mean: sum / n, hist, n, sharp: ln ? lap2 / ln - lm * lm : 0 };
}

function otsu(hist, n) {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sb = 0, wb = 0, max = -1, th = 128;
  for (let t = 0; t < 256; t++) {
    wb += hist[t]; if (!wb) continue;
    const wf = n - wb; if (!wf) break;
    sb += t * hist[t];
    const mb = sb / wb, mf = (sum - sb) / wf, between = wb * wf * (mb - mf) * (mb - mf);
    if (between > max) { max = between; th = t + 0.5; }
  }
  return th;
}

/* Connected components (4-connected) of pixels inside r where pred(gray) is true. */
function label(img, r, pred) {
  const { gray: g, W } = img, rw = r.w, rh = r.h, N = rw * rh;
  const lab = new Int32Array(N), mask = new Uint8Array(N), stack = new Int32Array(N);
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) mask[y * rw + x] = pred(g[(r.y + y) * W + r.x + x]) ? 1 : 0;
  const blobs = [];
  let id = 0;
  for (let p = 0; p < N; p++) {
    if (!mask[p] || lab[p]) continue;
    id++;
    const b = { id, area: 0, x0: 1e9, y0: 1e9, x1: -1, y1: -1, sx: 0, sy: 0, sxx: 0, syy: 0, sxy: 0, touches: false };
    let sp = 0;
    stack[sp++] = p; lab[p] = id;
    while (sp) {
      const q = stack[--sp], qx = q % rw, qy = (q / rw) | 0;
      b.area++; b.sx += qx; b.sy += qy; b.sxx += qx * qx; b.syy += qy * qy; b.sxy += qx * qy;
      if (qx < b.x0) b.x0 = qx; if (qx > b.x1) b.x1 = qx;
      if (qy < b.y0) b.y0 = qy; if (qy > b.y1) b.y1 = qy;
      if (qx === 0 || qy === 0 || qx === rw - 1 || qy === rh - 1) b.touches = true;
      if (qx > 0 && mask[q - 1] && !lab[q - 1]) { lab[q - 1] = id; stack[sp++] = q - 1; }
      if (qx < rw - 1 && mask[q + 1] && !lab[q + 1]) { lab[q + 1] = id; stack[sp++] = q + 1; }
      if (qy > 0 && mask[q - rw] && !lab[q - rw]) { lab[q - rw] = id; stack[sp++] = q - rw; }
      if (qy < rh - 1 && mask[q + rw] && !lab[q + rw]) { lab[q + rw] = id; stack[sp++] = q + rw; }
    }
    b.cx = r.x + b.sx / b.area; b.cy = r.y + b.sy / b.area;
    b.bx = r.x + b.x0; b.by = r.y + b.y0; b.bw = b.x1 - b.x0 + 1; b.bh = b.y1 - b.y0 + 1;
    blobs.push(b);
  }
  return { lab, rw, rh, r, blobs, mask };
}
const largest = bl => bl.reduce((a, b) => (!a || b.area > a.area ? b : a), null);

function boundary(L, b) {
  const { lab, rw, rh, r } = L, pts = [];
  for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) {
    const p = y * rw + x;
    if (lab[p] !== b.id) continue;
    if (x === 0 || y === 0 || x === rw - 1 || y === rh - 1 ||
        lab[p - 1] !== b.id || lab[p + 1] !== b.id || lab[p - rw] !== b.id || lab[p + rw] !== b.id)
      pts.push([r.x + x + 0.5, r.y + y + 0.5]);
  }
  return pts;
}

function minAreaRect(pts) {
  const ext = a => {
    const c = Math.cos(a), s = Math.sin(a);
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (const [x, y] of pts) {
      const u = x * c + y * s, v = -x * s + y * c;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    return { a, u0, u1, v0, v1, area: (u1 - u0) * (v1 - v0) };
  };
  let best = null;
  for (let d = 0; d < 90; d += 1) { const e = ext(d * Math.PI / 180); if (!best || e.area < best.area) best = e; }
  const a0 = best.a;
  for (let d = -1; d <= 1; d += 0.05) { const e = ext(a0 + d * Math.PI / 180); if (e.area < best.area) best = e; }
  const { a, u0, u1, v0, v1 } = best, c = Math.cos(a), s = Math.sin(a);
  const P = (u, v) => [u * c - v * s, u * s + v * c];
  const corners = [P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1)];
  let du = u1 - u0, dv = v1 - v0, ang = a * 180 / Math.PI;
  if (dv > du) { [du, dv] = [dv, du]; ang += 90; }
  if (ang > 90) ang -= 180;
  return { len: du, wid: dv, angle: ang, corners };
}

function fitCircle(pts) {
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0;
  const n = pts.length;
  for (const [x, y] of pts) {
    const z = x * x + y * y;
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z; sz += z;
  }
  // solve [sxx sxy sx; sxy syy sy; sx sy n] [D E F]' = -[sxz syz sz]'
  const A = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], B = [-sxz, -syz, -sz];
  const det = m => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d0 = det(A) || 1e-9;
  const col = (k) => A.map((row, i) => row.map((v, j) => (j === k ? B[i] : v)));
  const D = det(col(0)) / d0, E = det(col(1)) / d0, F = det(col(2)) / d0;
  const cx = -D / 2, cy = -E / 2, r = Math.sqrt(Math.max(0, cx * cx + cy * cy - F));
  let rmin = 1e9, rmax = 0;
  for (const [x, y] of pts) { const d = Math.hypot(x - cx, y - cy); if (d < rmin) rmin = d; if (d > rmax) rmax = d; }
  return { cx, cy, r, rmin, rmax };
}

const levelOf = (img, r, p) => (p.auto === false ? p.level : otsu(roiStats(img, r).hist, r.w * r.h));
const inRange = (v, lo, hi) => v >= lo && v <= hi;
const f2 = v => v.toFixed(2);
const fail = (text, marks = []) => ({ ok: false, value: null, text, detail: "", marks });

/* ---------- position: pose of the largest bright part in the whole frame ---------- */
function pose(img) {
  const r = { x: 0, y: 0, w: img.W, h: img.H };
  const lvl = otsu(roiStats(img, r).hist, r.w * r.h);
  const L = label(img, r, v => v > lvl);
  const b = largest(L.blobs);
  if (!b || b.area < 500) return null;
  const mx = b.sx / b.area, my = b.sy / b.area;
  const mu20 = b.sxx / b.area - mx * mx, mu02 = b.syy / b.area - my * my, mu11 = b.sxy / b.area - mx * my;
  const angle = 0.5 * Math.atan2(2 * mu11, mu20 - mu02) * 180 / Math.PI;
  const ecc = Math.sqrt((mu20 - mu02) ** 2 + 4 * mu11 * mu11) / (mu20 + mu02);
  return { cx: b.cx, cy: b.cy, angle, area: b.area, ecc, level: lvl };
}

/* Move an ROI registered on the reference pose so it follows the current pose. */
function transformRoi(roi, ref, cur, useAngle) {
  let da = useAngle ? (cur.angle - ref.angle) : 0;
  if (da > 90) da -= 180; if (da < -90) da += 180;
  const a = da * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const x = roi.x + roi.w / 2 - ref.cx, y = roi.y + roi.h / 2 - ref.cy;
  const nx = cur.cx + x * c - y * s, ny = cur.cy + x * s + y * c;
  return { x: nx - roi.w / 2, y: ny - roi.h / 2, w: roi.w, h: roi.h, angle: da };
}

/* ---------- tools ---------- */
const TOOLS = {};

TOOLS.dims = (img, r, p, c) => {
  const lvl = levelOf(img, r, p);
  const L = label(img, r, v => v > lvl);
  const b = largest(L.blobs);
  if (!b || b.area < 200) return fail("No part in area");
  const m = minAreaRect(boundary(L, b));
  const len = m.len / c.pxmm, wid = m.wid / c.pxmm;
  const okL = inRange(len, p.lenMin, p.lenMax), okW = inRange(wid, p.widMin, p.widMax);
  const ok = okL && okW && !b.touches;
  return {
    ok, value: len, value2: wid,
    text: `${f2(len)} × ${f2(wid)} mm`,
    detail: b.touches ? "Part touches the area edge" : `L ${okL ? "OK" : "NG"} [${p.lenMin}–${p.lenMax}] · W ${okW ? "OK" : "NG"} [${p.widMin}–${p.widMax}] · θ ${m.angle.toFixed(1)}°`,
    marks: [{ t: "poly", pts: m.corners, color: ok ? OKC : NGC, w: 2 },
            { t: "label", x: m.corners[0][0], y: m.corners[0][1] - 4, s: `${f2(len)} × ${f2(wid)}`, color: ok ? OKC : NGC }],
  };
};

TOOLS.bore = (img, r, p, c) => {
  const lvl = levelOf(img, r, p);
  const L = label(img, r, v => v < lvl);
  const b = largest(L.blobs.filter(x => !x.touches));
  if (!b || b.area < 20) return fail("No bore found");
  const fit = fitCircle(boundary(L, b));
  const d = 2 * Math.sqrt(b.area / Math.PI) / c.pxmm;
  const round = (fit.rmax - fit.rmin) / c.pxmm;
  const okD = inRange(d, p.dMin, p.dMax), okR = round <= p.roundMax;
  const ok = okD && okR;
  return {
    ok, value: d, text: `Ø ${f2(d)} mm`,
    detail: `Ø ${okD ? "OK" : "NG"} [${p.dMin}–${p.dMax}] · roundness ${f2(round)} mm ${okR ? "" : "NG"} · center (${fit.cx.toFixed(1)}, ${fit.cy.toFixed(1)})`,
    marks: [{ t: "circle", cx: fit.cx, cy: fit.cy, r: Math.sqrt(b.area / Math.PI), color: ok ? OKC : NGC, w: 2 },
            { t: "cross", x: fit.cx, y: fit.cy, s: 8, color: ok ? OKC : NGC },
            { t: "label", x: fit.cx + 4, y: fit.cy - 6, s: `Ø${f2(d)}`, color: ok ? OKC : NGC }],
  };
};

TOOLS.holes = (img, r, p, c) => {
  const lvl = levelOf(img, r, p);
  const L = label(img, r, v => v < lvl);
  const a2 = c.pxmm * c.pxmm;
  const holes = [], marks = [];
  for (const b of L.blobs) {
    if (b.touches) continue;
    const A = b.area / a2;
    if (A < p.aMin || A > p.aMax) continue;
    const fill = b.area / (b.bw * b.bh), asp = b.bw / b.bh;
    if (fill < 0.6 || fill > 0.92 || asp < 0.75 || asp > 1.33) continue;
    holes.push({ cx: b.cx, cy: b.cy, d: 2 * Math.sqrt(A / Math.PI), rp: Math.sqrt(b.area / Math.PI) });
  }
  const ok = inRange(holes.length, p.min, p.max);
  holes.forEach((h, i) => {
    marks.push({ t: "circle", cx: h.cx, cy: h.cy, r: h.rp + 2, color: ok ? OKC : WARN, w: 2 });
    marks.push({ t: "label", x: h.cx + h.rp, y: h.cy - h.rp, s: `${i + 1}: Ø${h.d.toFixed(1)}`, color: ok ? OKC : WARN });
  });
  return { ok, value: holes.length, text: `${holes.length} holes`, detail: `OK range ${p.min}–${p.max} · area filter ${p.aMin}–${p.aMax} mm²`, marks };
};

TOOLS.gear = (img, r, p, c) => {
  const lvl = levelOf(img, r, p);
  const L = label(img, r, v => v > lvl);
  const b = largest(L.blobs);
  if (!b || b.area < 500) return fail("No gear in area");
  const pts = boundary(L, b);
  const NB = 360, rad = new Float32Array(NB);
  for (const [x, y] of pts) {
    const dx = x - b.cx, dy = y - b.cy, d = Math.hypot(dx, dy);
    const k = ((Math.round(Math.atan2(dy, dx) * 180 / Math.PI) % NB) + NB) % NB;
    if (d > rad[k]) rad[k] = d;
  }
  for (let k = 0; k < NB; k++) if (!rad[k]) rad[k] = Math.max(rad[(k + NB - 1) % NB], rad[(k + 1) % NB]);
  const sorted = Array.from(rad).sort((a, b) => a - b);
  const root = sorted[Math.floor(NB * 0.08)], tip = sorted[Math.floor(NB * 0.92)];
  const mid = (root + tip) / 2;
  // find a starting bin in a gap so runs don't wrap
  let s0 = 0;
  while (s0 < NB && rad[s0] > mid) s0++;
  const teeth = [];
  let cur = null;
  for (let i = 0; i <= NB; i++) {
    const k = (s0 + i) % NB, on = rad[k] > mid && i < NB;
    if (on && !cur) cur = { a0: k, max: 0, n: 0 };
    if (on) { cur.max = Math.max(cur.max, rad[k]); cur.n++; cur.a1 = k; }
    if (!on && cur) { teeth.push(cur); cur = null; }
  }
  // short teeth: tip below the expected tip by more than the tolerance
  const heights = teeth.map(t => t.max - root).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 1;
  const short = teeth.filter(t => (t.max - root) < medH * (1 - p.heightTol / 100));
  // also catch teeth broken below the mid line: gaps much wider than one pitch
  const centers = teeth.map(t => (t.a0 + (t.n - 1) / 2) % NB).sort((a, b) => a - b);
  const pitch = 360 / Math.max(1, teeth.length);
  const gaps = [];
  for (let i = 0; i < centers.length; i++) {
    const g = ((centers[(i + 1) % centers.length] - centers[i]) + 360) % 360 || 360;
    if (g > 1.5 * (360 / p.teeth)) gaps.push((centers[i] + g / 2) % 360);
  }
  const od = 2 * (root + medH) / c.pxmm;
  const okN = teeth.length === p.teeth, okOD = inRange(od, p.odMin, p.odMax);
  const ok = okN && okOD && !short.length && !gaps.length;
  const marks = [
    { t: "circle", cx: b.cx, cy: b.cy, r: root + medH, color: INFO, w: 1, dash: true },
    { t: "circle", cx: b.cx, cy: b.cy, r: root, color: INFO, w: 1, dash: true },
    { t: "cross", x: b.cx, y: b.cy, s: 10, color: INFO },
  ];
  const at = (deg, rr) => [b.cx + rr * Math.cos(deg * Math.PI / 180), b.cy + rr * Math.sin(deg * Math.PI / 180)];
  for (const t of short) { const [x, y] = at(t.a0 + t.n / 2, root + medH); marks.push({ t: "circle", cx: x, cy: y, r: 14, color: NGC, w: 3 }); }
  for (const g of gaps) { const [x, y] = at(g, root + medH * 0.6); marks.push({ t: "circle", cx: x, cy: y, r: 16, color: NGC, w: 3 }); }
  marks.push({ t: "label", x: b.cx + root * 0.3, y: b.cy - root * 0.3, s: `${teeth.length} teeth`, color: ok ? OKC : NGC });
  const issues = [];
  if (!okN) issues.push(`count ${teeth.length}≠${p.teeth}`);
  if (gaps.length) issues.push(`${gaps.length} missing`);
  if (short.length) issues.push(`${short.length} short`);
  if (!okOD) issues.push("OD out of tolerance");
  return { ok, value: teeth.length, text: `${teeth.length} teeth · OD ${f2(od)}`, detail: issues.length ? issues.join(" · ") : `Pitch ${pitch.toFixed(1)}° · tooth height ${(medH / c.pxmm).toFixed(2)} mm`, marks };
};

TOOLS.defect = (img, r, p, c) => {
  const { gray: g, W } = img;
  // part/background split comes from the full frame (c.level) since the area itself may be all metal
  const lvl = c.level != null ? c.level : levelOf(img, r, { auto: true });
  const rw = r.w, rh = r.h, N = rw * rh;
  const m = new Uint8Array(N);
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) m[y * rw + x] = g[(r.y + y) * W + r.x + x] > lvl ? 1 : 0;
  // small enclosed dark spots (scratches, dents) belong to the part, not the background
  const a2f = c.pxmm * c.pxmm;
  const D = label({ gray: Float32Array.from(m), W: rw }, { x: 0, y: 0, w: rw, h: rh }, v => v < 0.5);
  for (const bb of D.blobs) {
    if (bb.touches || bb.area / a2f > (p.fill != null ? p.fill : 6)) continue;
    for (let y = bb.y0; y <= bb.y1; y++) for (let x = bb.x0; x <= bb.x1; x++) if (D.lab[y * rw + x] === bb.id) m[y * rw + x] = 1;
  }
  // integral images of mask, gray*mask
  const IW = rw + 1, Im = new Float64Array(IW * (rh + 1)), Ig = new Float64Array(IW * (rh + 1));
  for (let y = 0; y < rh; y++) {
    let a = 0, s = 0;
    for (let x = 0; x < rw; x++) {
      const mm = m[y * rw + x];
      a += mm; s += mm * g[(r.y + y) * W + r.x + x];
      Im[(y + 1) * IW + x + 1] = Im[y * IW + x + 1] + a;
      Ig[(y + 1) * IW + x + 1] = Ig[y * IW + x + 1] + s;
    }
  }
  const box = (A, x0, y0, x1, y1) => A[y1 * IW + x1] - A[y0 * IW + x1] - A[y1 * IW + x0] + A[y0 * IW + x0];
  const e = Math.max(1, Math.round(p.edge * c.pxmm)), k = 8;
  const def = new Uint8Array(N);
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    const x0 = Math.max(0, x - e), x1 = Math.min(rw, x + e + 1), y0 = Math.max(0, y - e), y1 = Math.min(rh, y + e + 1);
    if (box(Im, x0, y0, x1, y1) < (x1 - x0) * (y1 - y0)) continue;     // eroded part mask
    const X0 = Math.max(0, x - k), X1 = Math.min(rw, x + k + 1), Y0 = Math.max(0, y - k), Y1 = Math.min(rh, y + k + 1);
    const cnt = box(Im, X0, Y0, X1, Y1);
    const mean = box(Ig, X0, Y0, X1, Y1) / cnt;
    if (Math.abs(g[(r.y + y) * W + r.x + x] - mean) > p.sens) def[y * rw + x] = 1;
  }
  // cluster defect pixels
  const L = label({ gray: Float32Array.from(def), W: rw }, { x: 0, y: 0, w: rw, h: rh }, v => v > 0);
  const a2 = c.pxmm * c.pxmm, marks = [];
  let total = 0, worst = 0;
  const pix = [];
  for (const b of L.blobs) {
    const A = b.area / a2;
    if (A < p.minArea) continue;
    total += A; worst = Math.max(worst, A);
    marks.push({ t: "rect", x: r.x + b.x0 - 3, y: r.y + b.y0 - 3, w: b.bw + 6, h: b.bh + 6, color: NGC, w2: 2 });
    for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) if (L.lab[y * rw + x] === b.id) pix.push(r.x + x, r.y + y);
  }
  if (pix.length) marks.unshift({ t: "pixels", pts: pix, color: "rgba(255,40,60,0.85)" });
  const ok = total <= p.maxArea;
  return { ok, value: total, text: total ? `${f2(total)} mm² defect` : "No defects", detail: `Sensitivity ${p.sens} · min spot ${p.minArea} mm² · allowed ${p.maxArea} mm²`, marks };
};

TOOLS.count = (img, r, p, c) => {
  const lvl = levelOf(img, r, p);
  const L = label(img, r, p.polarity === "dark" ? v => v < lvl : v => v > lvl);
  const a2 = c.pxmm * c.pxmm;
  const items = L.blobs.filter(b => !(p.skipEdge && b.touches) && inRange(b.area / a2, p.aMin, p.aMax));
  const ok = inRange(items.length, p.min, p.max);
  const marks = [];
  items.forEach((b, i) => {
    marks.push({ t: "rect", x: b.bx, y: b.by, w: b.bw, h: b.bh, color: WARN, w2: 1.5 });
    marks.push({ t: "label", x: b.bx, y: b.by - 2, s: String(i + 1), color: WARN });
  });
  return { ok, value: items.length, text: `${items.length} pcs`, detail: `OK range ${p.min}–${p.max} · level ${lvl.toFixed(0)}`, marks, level: lvl };
};

TOOLS.code = (img, r, p, c, ext) => {
  if (!ext || !ext.jsQR) return fail("Code reader library not loaded");
  const { rgba, W } = img;
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) out.set(rgba.subarray(((r.y + y) * W + r.x) * 4, ((r.y + y) * W + r.x + r.w) * 4), y * r.w * 4);
  const q = ext.jsQR(out, r.w, r.h, { inversionAttempts: "attemptBoth" });
  if (!q || !q.data) return { ok: false, value: null, text: "No read", detail: "Code not readable", marks: [] };
  let re = null;
  try { re = p.pattern ? new RegExp(p.pattern) : null; } catch (e) { re = null; }
  const okFmt = !re || re.test(q.data);
  const L = q.location, P = k => [r.x + L[k].x, r.y + L[k].y];
  const pts = [P("topLeftCorner"), P("topRightCorner"), P("bottomRightCorner"), P("bottomLeftCorner")];
  return {
    ok: okFmt, value: null, str: q.data, text: q.data,
    detail: okFmt ? "Format OK" : `Does not match ${p.pattern}`,
    marks: [{ t: "poly", pts, color: okFmt ? OKC : NGC, w: 2 }, { t: "label", x: pts[3][0], y: pts[3][1] + 14, s: q.data, color: okFmt ? OKC : NGC }],
  };
};

/* ---------- appearance features (Part ID, Identify, Differentiate) ---------- */
function feature(img, r) {
  const { rgba, gray, W } = img, G = 32;
  const sum = new Float64Array(G * G), cnt = new Float64Array(G * G), h = new Array(64).fill(0);
  let hn = 0;
  for (let y = r.y; y < r.y + r.h; y++) {
    const cy = Math.min(G - 1, Math.floor((y - r.y) * G / r.h));
    for (let x = r.x; x < r.x + r.w; x++) {
      const cx = Math.min(G - 1, Math.floor((x - r.x) * G / r.w));
      const p = y * W + x;
      sum[cy * G + cx] += gray[p]; cnt[cy * G + cx]++;
      if (((x + y) & 1) === 0) { const i = p * 4; h[(rgba[i] >> 6) * 16 + (rgba[i + 1] >> 6) * 4 + (rgba[i + 2] >> 6)]++; hn++; }
    }
  }
  const g = new Array(G * G);
  let m = 0;
  for (let j = 0; j < G * G; j++) { g[j] = sum[j] / (cnt[j] || 1); m += g[j]; }
  m /= G * G;
  let v = 0;
  for (let j = 0; j < G * G; j++) { g[j] -= m; v += g[j] * g[j]; }
  const sd = Math.sqrt(v) || 1;
  for (let j = 0; j < G * G; j++) g[j] = +(g[j] / sd).toFixed(4);
  for (let j = 0; j < 64; j++) h[j] = +(h[j] / (hn || 1)).toFixed(4);
  return { g, h };
}
function similarity(a, b) {
  let ncc = 0, hi = 0;
  for (let j = 0; j < a.g.length; j++) ncc += a.g[j] * b.g[j];
  for (let j = 0; j < 64; j++) hi += Math.min(a.h[j], b.h[j]);
  return 0.65 * Math.max(0, ncc) + 0.35 * hi;
}
return { makeImage, clampRoi, roiStats, otsu, label, boundary, minAreaRect, fitCircle, pose, transformRoi, TOOLS, feature, similarity };
});
