/* OptiSense Part Inspector: UI and program logic. Image analysis is in vision.js. */
(() => {
"use strict";
const V = window.Vision, W = 640, H = 480;
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const uid = () => Math.random().toString(36).slice(2, 9);
const clone = o => JSON.parse(JSON.stringify(o));
const fmt = (v, d = 2) => (v == null || isNaN(v) ? "—" : (+v).toFixed(d));

/* ---------------- tool types ---------------- */
const num = (k, label, unit = "", step = 0.01, min, max) => ({ k, label, unit, step, min, max, kind: "num" });
const TYPES = {
  partid: { label: "Part ID reader", icon: "ID", desc: "Reads which part is in front of the camera by comparing it with the part library. Set an expected part to reject wrong parts.",
    defaults: { expected: "", threshold: 55 }, fields: [{ k: "expected", label: "Expected part", kind: "libsel" }, { k: "threshold", label: "Min. match score", kind: "range", min: 0, max: 100, step: 1 }],
    limits: p => [p.threshold, null] },
  dims: { label: "Dimensions L × W", icon: "⬚", desc: "Fits the smallest rotated rectangle around the part and reports its length and width in mm.",
    defaults: { lenMin: 59.7, lenMax: 60.3, widMin: 39.7, widMax: 40.3 }, fields: [num("lenMin", "Length min", "mm"), num("lenMax", "Length max", "mm"), num("widMin", "Width min", "mm"), num("widMax", "Width max", "mm")],
    limits: p => [p.lenMin, p.lenMax] },
  bore: { label: "Bore / hole Ø", icon: "◯", desc: "Measures the largest enclosed hole in the area: equivalent diameter, fitted center and roundness.",
    defaults: { dMin: 9.8, dMax: 10.2, roundMax: 0.3 }, fields: [num("dMin", "Ø min", "mm"), num("dMax", "Ø max", "mm"), num("roundMax", "Roundness max", "mm")],
    limits: p => [p.dMin, p.dMax] },
  holes: { label: "Hole count", icon: "⁘", desc: "Counts round holes fully inside the area that fall within the area filter.",
    defaults: { min: 4, max: 4, aMin: 5, aMax: 200 }, fields: [num("min", "Count min", "", 1, 0), num("max", "Count max", "", 1, 0), num("aMin", "Hole area min", "mm²", 0.5), num("aMax", "Hole area max", "mm²", 0.5)],
    limits: p => [p.min, p.max] },
  gear: { label: "Gear teeth", icon: "✲", desc: "Unwraps the gear outline around its center, counts teeth, and flags missing or short teeth and outside-diameter errors.",
    defaults: { teeth: 24, odMin: 47.6, odMax: 48.4, heightTol: 30 }, fields: [num("teeth", "Expected teeth", "", 1, 3), num("odMin", "OD min", "mm"), num("odMax", "OD max", "mm"), { k: "heightTol", label: "Short-tooth tolerance", unit: "%", kind: "range", min: 5, max: 80, step: 1 }],
    limits: p => [p.teeth, p.teeth] },
  code: { label: "2D code reader", icon: "▦", desc: "Decodes a QR code in the area and checks the text against a format (regular expression).",
    defaults: { pattern: "" }, fields: [{ k: "pattern", label: "Format check (regex)", kind: "text" }], limits: () => [null, null] },
  defect: { label: "Surface defect", icon: "✕", desc: "Finds scratches, dents and cracks: pixels that differ from their local surface average, ignoring edges and holes.",
    defaults: { sens: 28, edge: 0.8, minArea: 0.3, maxArea: 0 }, fields: [{ k: "sens", label: "Sensitivity (contrast)", kind: "range", min: 8, max: 80, step: 1 }, num("edge", "Edge margin", "mm", 0.1, 0), num("minArea", "Min spot size", "mm²", 0.05, 0), num("maxArea", "Allowed defect area", "mm²", 0.1, 0)],
    limits: p => [null, p.maxArea] },
  count: { label: "Object count", icon: "#", desc: "Thresholds the area and counts separate objects within the size range.",
    defaults: { polarity: "dark", auto: true, level: 128, skipEdge: true, aMin: 1, aMax: 5000, min: 1, max: 99 },
    fields: [{ k: "polarity", label: "Objects are", kind: "select", options: [["dark", "Dark on light"], ["bright", "Bright on dark"]] }, { k: "auto", label: "Automatic threshold", kind: "check" }, { k: "level", label: "Threshold", kind: "range", min: 0, max: 255, step: 1, if: p => !p.auto }, { k: "skipEdge", label: "Ignore objects touching the edge", kind: "check" }, num("aMin", "Size min", "mm²", 0.5), num("aMax", "Size max", "mm²", 1), num("min", "Count min", "", 1, 0), num("max", "Count max", "", 1, 0)],
    limits: p => [p.min, p.max] },
  match: { label: "Identify (OK master)", icon: "≈", desc: "Register OK examples. The part is OK when it looks similar enough to one of them.",
    defaults: { threshold: 70 }, fields: [{ k: "threshold", label: "Threshold", kind: "range", min: 0, max: 100, step: 1 }], limits: p => [p.threshold, null] },
  diff: { label: "Differentiate OK / NG", icon: "⇄", desc: "Register OK and NG examples. The score is how much closer the part is to OK than to NG.",
    defaults: { threshold: 50 }, fields: [{ k: "threshold", label: "Threshold", kind: "range", min: 0, max: 100, step: 1 }], limits: p => [p.threshold, null] },
};

/* ---------------- state ---------------- */
const KEY = "optisense.v2";
function freshState() {
  return {
    progs: window.PRESETS.map(p => ({
      ...clone(p), capture: { exposure: 1, gain: 1, focus: 50, contrast: 100 }, ref: null,
      tools: p.tools.map(t => ({ id: uid(), enabled: true, follow: true, ...clone(t) })),
    })),
    cur: "mp60", lib: [], seeded: false,
  };
}
let S;
try { S = JSON.parse(localStorage.getItem(KEY)); } catch (e) { S = null; }
if (!S || !S.progs) S = freshState();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* storage unavailable */ } };
const P = () => S.progs.find(p => p.id === S.cur) || S.progs[0];
const GROUP = { mp60: "plate", sg24: "gear", photos: "photos" };

let images = [], cur = -1, group = GROUP[S.cur] || "all";
let sel = P().tools[1] ? "tool:" + P().tools[1].id : "capture";
let last = null, running = false, runTimer = 0, ovMode = "all", showBin = false, blocked = false;
let stats = freshStats();
function freshStats() { return { all: 0, ok: 0, ng: 0, agree: 0, truthN: 0, ngBy: {}, trend: {}, nghist: [] }; }

/* ---------------- images ---------------- */
const work = Object.assign(document.createElement("canvas"), { width: W, height: H });
const wctx = work.getContext("2d", { willReadFrequently: true });
function addImage(e) {
  const entry = { ...e, img: new Image(), ready: false, last: null };
  entry.loaded = new Promise(res => {
    entry.img.onload = () => { entry.ready = true; res(entry); };
    entry.img.onerror = () => { entry.failed = true; res(entry); };
  });
  entry.img.src = e.src;
  images.push(entry);
  return entry;
}
(window.SAMPLE_IMAGES || []).forEach(e => addImage({ ...e, src: "../sample-images/" + e.src }));

function capture(entry = images[cur], c = P().capture) {
  wctx.save();
  wctx.fillStyle = "#000"; wctx.fillRect(0, 0, W, H);
  if (entry && entry.ready) {
    const iw = entry.img.naturalWidth, ih = entry.img.naturalHeight, k = Math.min(W / iw, H / ih);
    const blur = Math.abs(c.focus - 50) / 9;
    wctx.filter = `brightness(${Math.round(100 * c.exposure * c.gain)}%) contrast(${c.contrast}%) blur(${blur.toFixed(2)}px)`;
    wctx.drawImage(entry.img, (W - iw * k) / 2, (H - ih * k) / 2, iw * k, ih * k);
  }
  wctx.restore();
  try { return wctx.getImageData(0, 0, W, H); }
  catch (err) { showBlocked(); throw err; }
}
function showBlocked() {
  if (blocked) return;
  blocked = true;
  const m = $("#stageMsg");
  m.hidden = false;
  m.innerHTML = "<b>The browser blocked pixel access</b> because this page was opened straight from disk.<br>" +
    "Run <code>start.bat</code> in the <code>keys</code> folder (or <code>python -m http.server 8080</code> there) and open " +
    "<code>http://localhost:8080/frontend/</code>. Images you add with “+ Add images” work either way.";
}

/* ---------------- inspection ---------------- */
function runTool(t, img, roi, prog, pose) {
  const p = t.p;
  if (t.type === "partid") {
    if (!S.lib.length) return { ok: false, value: null, text: "Library empty", detail: "Register parts in Part library" };
    const f = V.feature(img, roi);
    const scores = S.lib.map(l => V.similarity(f, l.f) * 100);
    let bi = 0; scores.forEach((s, i) => { if (s > scores[bi]) bi = i; });
    const best = S.lib[bi], sc = scores[bi];
    const okScore = sc >= p.threshold, okPart = !p.expected || best.name === p.expected;
    return { ok: okScore && okPart, value: sc, part: okScore ? best.name : "Unknown", hit: bi, scores,
      text: okScore ? best.name : "Unknown part", detail: `score ${sc.toFixed(1)}` + (p.expected ? ` · expected ${p.expected}${okPart ? "" : " ✗"}` : "") };
  }
  if (t.type === "match") {
    const m = t.masters || [];
    if (!m.length) return { ok: false, value: null, text: "No master", detail: "Register an OK master" };
    const f = V.feature(img, roi), sc = Math.max(...m.map(x => V.similarity(f, x.f))) * 100;
    return { ok: sc >= p.threshold, value: sc, text: `${sc.toFixed(1)} %`, detail: `threshold ${p.threshold}` };
  }
  if (t.type === "diff") {
    const ok = t.ok || [], ng = t.ng || [];
    if (!ok.length) return { ok: false, value: null, text: "No OK sample", detail: "Register OK and NG samples" };
    const f = V.feature(img, roi);
    const so = Math.max(...ok.map(x => V.similarity(f, x.f))), sn = ng.length ? Math.max(...ng.map(x => V.similarity(f, x.f))) : 0;
    const sc = ng.length ? so / (so + sn || 1) * 100 : so * 100;
    return { ok: sc >= p.threshold, value: sc, text: `${sc.toFixed(1)} %`, detail: `OK sim ${(so * 100).toFixed(0)} · NG sim ${ng.length ? (sn * 100).toFixed(0) : "n/a"}` };
  }
  return V.TOOLS[t.type](img, roi, p, { pxmm: prog.pxmm, level: pose ? pose.level : null }, { jsQR: window.jsQR });
}

function toolRoi(t, prog, pose) {
  let r = t.roi;
  if (prog.position.enabled && t.follow !== false && prog.ref && pose) r = V.transformRoi(r, prog.ref, pose, prog.position.useAngle);
  return V.clampRoi(r, W, H);
}

function inspect(record = false) {
  if (cur < 0 || !images[cur] || !images[cur].ready) return null;
  const t0 = performance.now();
  let id;
  try { id = capture(); } catch (e) { return null; }
  const img = V.makeImage(id.data, W, H), prog = P();
  const pose = V.pose(img);
  const res = prog.tools.map(t => {
    if (!t.enabled) return { skip: true, tool: t };
    const ts = performance.now(), roi = toolRoi(t, prog, pose);
    let r;
    try { r = runTool(t, img, roi, prog, pose); }
    catch (e) { console.error(e); r = { ok: false, value: null, text: "Error", detail: String(e.message || e) }; }
    return Object.assign(r, { roi, ms: performance.now() - ts, tool: t });
  });
  const act = res.filter(r => !r.skip);
  const posFail = prog.position.enabled && prog.ref && !pose;
  const ok = act.length > 0 && !posFail && act.every(r => r.ok);
  last = { id, img, pose, res, ok, ms: performance.now() - t0, idx: cur, posFail };
  draw();
  showAll();
  if (record) recordResult(last);
  return last;
}

/* ---------------- drawing ---------------- */
const view = $("#view"), vctx = view.getContext("2d");
function draw() {
  if (!last) return;
  vctx.putImageData(last.id, 0, 0);
  const selTool = selectedTool();
  if (showBin && selTool) {
    const r = last.res.find(x => x.tool === selTool);
    if (r && r.roi) {
      const { gray } = last.img, rr = r.roi;
      const lvl = selTool.type === "count" && r.level != null ? r.level : V.otsu(V.roiStats(last.img, rr).hist, rr.w * rr.h);
      const o = vctx.getImageData(rr.x, rr.y, rr.w, rr.h);
      for (let y = 0; y < rr.h; y++) for (let x = 0; x < rr.w; x++) {
        const v = gray[(rr.y + y) * W + rr.x + x] > lvl ? 255 : 0, k = (y * rr.w + x) * 4;
        o.data[k] = o.data[k + 1] = o.data[k + 2] = v;
      }
      vctx.putImageData(o, rr.x, rr.y);
    }
  }
  if (ovMode !== "none") {
    // position reference
    const prog = P();
    if (prog.position.enabled && last.pose && (ovMode === "all" || sel === "position")) {
      const p = last.pose, a = (prog.position.useAngle ? p.angle : 0) * Math.PI / 180;
      vctx.save(); vctx.translate(p.cx, p.cy); vctx.rotate(a);
      vctx.strokeStyle = "#ff2fd6"; vctx.lineWidth = 1.5;
      vctx.beginPath(); vctx.moveTo(-26, 0); vctx.lineTo(40, 0); vctx.moveTo(0, -26); vctx.lineTo(0, 26); vctx.stroke();
      vctx.beginPath(); vctx.moveTo(40, 0); vctx.lineTo(33, -4); vctx.lineTo(33, 4); vctx.closePath(); vctx.fillStyle = "#ff2fd6"; vctx.fill();
      vctx.restore();
    }
    last.res.forEach((r, i) => {
      if (r.skip) return;
      const isSel = r.tool === selTool;
      if (ovMode === "sel" && !isSel) return;
      const c = r.ok ? "#22c55e" : "#ff4757";
      if (r.roi && !(r.roi.w >= W && r.roi.h >= H)) {
        vctx.save();
        vctx.setLineDash(isSel ? [] : [5, 4]);
        vctx.lineWidth = isSel ? 2 : 1;
        vctx.strokeStyle = isSel ? "#2fb8ff" : c + "aa";
        vctx.strokeRect(r.roi.x + .5, r.roi.y + .5, r.roi.w - 1, r.roi.h - 1);
        vctx.restore();
        tag(`${i + 1} ${r.tool.name}`, r.roi.x, r.roi.y - 15, isSel ? "#2fb8ff" : c);
        if (isSel) { vctx.fillStyle = "#2fb8ff"; vctx.fillRect(r.roi.x + r.roi.w - 7, r.roi.y + r.roi.h - 7, 9, 9); }
      }
      (r.marks || []).forEach(drawMark);
    });
  }
  if (drag && drag.rect) {
    const d = drag.rect;
    vctx.save(); vctx.fillStyle = "#2fb8ff22"; vctx.strokeStyle = "#fff"; vctx.setLineDash([4, 3]);
    vctx.fillRect(d.x, d.y, d.w, d.h); vctx.strokeRect(d.x, d.y, d.w, d.h); vctx.restore();
  }
}
function tag(s, x, y, color) {
  vctx.font = "600 11px Segoe UI, sans-serif";
  const w = vctx.measureText(s).width + 8;
  x = Math.max(0, Math.min(W - w, x)); y = Math.max(0, Math.min(H - 15, y));
  vctx.fillStyle = color; vctx.fillRect(x, y, w, 15);
  vctx.fillStyle = "#000"; vctx.fillText(s, x + 4, y + 11);
}
function drawMark(m) {
  vctx.save();
  vctx.strokeStyle = vctx.fillStyle = m.color || "#2fb8ff";
  vctx.lineWidth = m.w || m.w2 || 1.5;
  if (m.dash) vctx.setLineDash([4, 4]);
  switch (m.t) {
    case "rect": vctx.strokeRect(m.x, m.y, m.w, m.h); break;
    case "poly": vctx.beginPath(); m.pts.forEach(([x, y], i) => i ? vctx.lineTo(x, y) : vctx.moveTo(x, y)); vctx.closePath(); vctx.stroke(); break;
    case "circle": vctx.beginPath(); vctx.arc(m.cx, m.cy, m.r, 0, Math.PI * 2); vctx.stroke(); break;
    case "cross": vctx.beginPath(); vctx.moveTo(m.x - m.s, m.y); vctx.lineTo(m.x + m.s, m.y); vctx.moveTo(m.x, m.y - m.s); vctx.lineTo(m.x, m.y + m.s); vctx.stroke(); break;
    case "pixels": for (let i = 0; i < m.pts.length; i += 2) vctx.fillRect(m.pts[i], m.pts[i + 1], 1, 1); break;
    case "label": {
      vctx.font = "600 11px Consolas, monospace";
      const w = vctx.measureText(m.s).width + 6;
      vctx.fillStyle = "#000c"; vctx.fillRect(m.x, m.y - 12, w, 15);
      vctx.fillStyle = m.color; vctx.fillText(m.s, m.x + 3, m.y);
      break;
    }
  }
  vctx.restore();
}

/* ---------------- ROI editing on the image ---------------- */
let drag = null;
const toImg = ev => { const b = view.getBoundingClientRect(); return { x: (ev.clientX - b.left) / b.width * W, y: (ev.clientY - b.top) / b.height * H }; };
function selectedTool() { return sel.startsWith("tool:") ? P().tools.find(t => "tool:" + t.id === sel) : null; }
view.addEventListener("pointerdown", ev => {
  const t = selectedTool();
  if (!t || !last) return;
  const p = toImg(ev), r = (last.res.find(x => x.tool === t) || {}).roi || toolRoi(t, P(), last.pose);
  view.setPointerCapture(ev.pointerId);
  const inR = p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h;
  const corner = Math.abs(p.x - (r.x + r.w)) < 10 && Math.abs(p.y - (r.y + r.h)) < 10;
  const full = r.w >= W - 2 && r.h >= H - 2;
  drag = { t, start: p, r0: { ...r }, mode: corner ? "size" : inR && !full ? "move" : "new", rect: null };
});
view.addEventListener("pointermove", ev => {
  const p = toImg(ev);
  if (!drag) {
    const t = selectedTool(), r = t && last && (last.res.find(x => x.tool === t) || {}).roi;
    view.style.cursor = r && Math.abs(p.x - (r.x + r.w)) < 10 && Math.abs(p.y - (r.y + r.h)) < 10 ? "nwse-resize" : r && p.x > r.x && p.y > r.y && p.x < r.x + r.w && p.y < r.y + r.h && !(r.w >= W - 2) ? "move" : "crosshair";
    return;
  }
  const dx = p.x - drag.start.x, dy = p.y - drag.start.y, r0 = drag.r0;
  if (drag.mode === "move") drag.rect = { x: r0.x + dx, y: r0.y + dy, w: r0.w, h: r0.h };
  else if (drag.mode === "size") drag.rect = { x: r0.x, y: r0.y, w: Math.max(12, r0.w + dx), h: Math.max(12, r0.h + dy) };
  else drag.rect = { x: Math.min(p.x, drag.start.x), y: Math.min(p.y, drag.start.y), w: Math.abs(dx), h: Math.abs(dy) };
  draw();
});
view.addEventListener("pointerup", () => {
  if (!drag) return;
  const { t, rect } = drag;
  drag = null;
  if (rect && rect.w > 8 && rect.h > 8) {
    setToolRoi(t, V.clampRoi(rect, W, H));
    log(`Area of “${t.name}” set to ${Math.round(rect.w)}×${Math.round(rect.h)} px`);
  }
  inspect();
  renderSettings();
});
/* store ROIs in the reference frame, so they keep following the part */
function setToolRoi(t, dispRoi) {
  const prog = P();
  let r = dispRoi;
  if (prog.position.enabled && t.follow !== false && prog.ref && last && last.pose) r = V.transformRoi(dispRoi, last.pose, prog.ref, prog.position.useAngle);
  t.roi = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
  save();
}

/* ---------------- result display ---------------- */
function showAll() {
  if (!last) return;
  const prog = P(), L = last;
  const b = $("#bigJudge");
  b.textContent = L.ok ? "OK" : "NG"; b.className = "big " + (L.ok ? "ok" : "ng");
  const badge = $("#badge"); badge.hidden = false; badge.className = "badge " + (L.ok ? "ok" : "ng"); badge.textContent = L.ok ? "OK" : "NG";
  const pid = L.res.find(r => r.tool && r.tool.type === "partid" && !r.skip);
  const code = L.res.find(r => r.tool && r.tool.type === "code" && !r.skip);
  $("#jPart").textContent = pid ? (pid.part || "—") : "—";
  $("#jSerial").textContent = code ? (code.str || "no read") : "—";
  $("#jPose").textContent = L.pose ? `X${L.pose.cx.toFixed(1)} Y${L.pose.cy.toFixed(1)} θ${(prog.position.useAngle ? L.pose.angle : 0).toFixed(1)}°` : "no part";
  $("#jTime").textContent = L.ms.toFixed(1) + " ms";
  const e = images[L.idx];
  const tr = $("#truth");
  tr.hidden = !e.truth;
  if (e.truth) tr.innerHTML = `Ground truth: <b>${e.truth}</b>${e.defect ? " · " + esc(e.defect) : ""}`;
  $("#meta").textContent = `${esc(e.label)} · ${W}×${H} · ${prog.pxmm.toFixed(2)} px/mm`;

  // results table
  $("#resBody").innerHTML = L.res.map((r, i) => {
    const t = r.tool;
    if (r.skip) return `<tr data-t="${t.id}" class="${sel === "tool:" + t.id ? "sel" : ""}"><td>${i + 1}</td><td>${esc(t.name)}</td><td colspan="3" class="det">disabled</td><td><span class="chip">OFF</span></td></tr>`;
    return `<tr data-t="${t.id}" class="${sel === "tool:" + t.id ? "sel" : ""}"><td>${i + 1}</td><td>${TYPES[t.type].icon} ${esc(t.name)}</td><td class="mono">${esc(r.text)}</td><td class="det" title="${esc(r.detail)}">${esc(r.detail)}</td><td class="mono">${r.ms.toFixed(1)}</td><td><span class="chip ${r.ok ? "ok" : "ng"}">${r.ok ? "OK" : "NG"}</span></td></tr>`;
  }).join("");
  document.querySelectorAll("#resBody tr").forEach(tr => tr.onclick = () => select("tool:" + tr.dataset.t));

  // tool chips in the tree
  L.res.forEach(r => {
    const el = document.querySelector(`.tool[data-t="${r.tool.id}"] .chip`);
    if (el) { el.className = "chip " + (r.skip ? "" : r.ok ? "ok" : "ng"); el.textContent = r.skip ? "OFF" : r.ok ? "OK" : "NG"; }
    const sm = document.querySelector(`.tool[data-t="${r.tool.id}"] small`);
    if (sm && !r.skip) sm.textContent = r.text;
  });
  setOutputs();
  const live = $("#liveRes");
  const st = selectedTool();
  if (live && st) {
    const r = L.res.find(x => x.tool === st);
    live.innerHTML = r && !r.skip ? `<span class="chip ${r.ok ? "ok" : "ng"}">${r.ok ? "OK" : "NG"}</span> <b>${esc(r.text)}</b><br><span class="muted">${esc(r.detail)}</span>` : "disabled";
  }
  if (sel === "library" && pid && pid.scores) document.querySelectorAll(".lib-item[data-i]").forEach(el => el.classList.toggle("hit", +el.dataset.i === pid.hit));
  if (sel === "position") renderSettings();
  if (sel === "capture") { const s = V.roiStats(L.img, { x: 0, y: 0, w: W, h: H }); const el = $("#capStats"); if (el) el.textContent = `mean ${s.mean.toFixed(0)} · sharpness ${Math.sqrt(s.sharp).toFixed(1)}`; }
}

function setOutputs() {
  const prog = P(), L = last;
  for (const k of ["OUT1", "OUT2", "OUT3", "OUT4"]) {
    const a = (prog.outputs || {})[k] || "none";
    let on = false, ng = false;
    if (L) {
      if (a === "overall-ok") on = L.ok;
      else if (a === "overall-ng") { on = !L.ok; ng = true; }
      else if (a.startsWith("tool:")) { const r = L.res[+a.slice(5) - 1]; on = !!(r && !r.skip && !r.ok); ng = true; }
    }
    const el = document.querySelector(`.lamp[data-out="${k}"]`);
    el.className = "lamp" + (on ? " on" + (ng ? " ng" : "") : "");
    el.title = k + ": " + outLabel(a);
  }
}
function outLabel(a) {
  if (a === "overall-ok") return "Overall OK";
  if (a === "overall-ng") return "Overall NG";
  if (a.startsWith("tool:")) { const t = P().tools[+a.slice(5) - 1]; return `Tool ${a.slice(5)} NG` + (t ? ` (${t.name})` : ""); }
  return "Not used";
}

function recordResult(L) {
  const e = images[L.idx], prog = P();
  stats.all++; L.ok ? stats.ok++ : stats.ng++;
  e.last = L.ok ? "ok" : "ng";
  L.res.forEach(r => {
    if (r.skip) return;
    if (!r.ok) stats.ngBy[r.tool.id] = (stats.ngBy[r.tool.id] || 0) + 1;
    const tr = stats.trend[r.tool.id] || (stats.trend[r.tool.id] = []);
    tr.push({ v: r.value, ok: r.ok }); if (tr.length > 60) tr.shift();
  });
  if (e.truth && (GROUP[prog.id] === "plate" || GROUP[prog.id] === "gear") && (e.group === "plate" || e.group === "gear")) {
    const expect = e.group === GROUP[prog.id] && e.truth === "OK";
    stats.truthN++; if (expect === L.ok) stats.agree++;
  }
  if (!L.ok) {
    const c = document.createElement("canvas"); c.width = 160; c.height = 120;
    c.getContext("2d").drawImage(view, 0, 0, 160, 120);
    stats.nghist.unshift({ idx: L.idx, thumb: c.toDataURL("image/jpeg", 0.7), why: L.res.filter(r => !r.skip && !r.ok).map(r => r.tool.name).join(", ") || "no part" });
    stats.nghist = stats.nghist.slice(0, 12);
  }
  const fails = L.res.filter(r => !r.skip && !r.ok).map(r => r.tool.name);
  log(`${e.label}: ${L.ok ? "OK" : "NG"}${fails.length ? " · " + fails.join(", ") : ""}`, L.ok ? "ok" : "ng");
  renderStrip(); renderStats();
}

function renderStats() {
  $("#sAll").textContent = stats.all; $("#sOk").textContent = stats.ok; $("#sNg").textContent = stats.ng;
  $("#sYield").textContent = stats.all ? (100 * stats.ok / stats.all).toFixed(1) + "%" : "—";
  $("#sTruth").textContent = stats.truthN ? `${stats.agree}/${stats.truthN} (${(100 * stats.agree / stats.truthN).toFixed(0)}%)` : "—";
  const tools = P().tools, max = Math.max(1, ...tools.map(t => stats.ngBy[t.id] || 0));
  $("#ngBars").innerHTML = tools.map(t => `<div class="ngbar"><span title="${esc(t.name)}">${esc(t.name)}</span><div><i style="width:${100 * (stats.ngBy[t.id] || 0) / max}%"></i></div><b>${stats.ngBy[t.id] || 0}</b></div>`).join("");
  const nh = $("#ngHist");
  nh.innerHTML = stats.nghist.length ? stats.nghist.map((n, i) => `<button data-i="${i}" title="${esc(images[n.idx].label)}: ${esc(n.why)}"><img src="${n.thumb}" alt=""><small>${esc(n.why)}</small></button>`).join("") : '<div class="empty">No NG parts yet</div>';
  nh.querySelectorAll("button").forEach(b => b.onclick = () => { stopRun(); showImage(stats.nghist[+b.dataset.i].idx); });
  drawTrend();
}

function drawTrend() {
  const c = $("#trend"), x = c.getContext("2d"), t = selectedTool();
  const dpr = window.devicePixelRatio || 1, cw = c.clientWidth || 320, ch = 110;
  if (c.width !== cw * dpr) { c.width = cw * dpr; c.height = ch * dpr; }
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.clearRect(0, 0, cw, ch);
  x.font = "11px Segoe UI, sans-serif"; x.fillStyle = "#8593a3";
  if (!t) { $("#trendName").textContent = ""; x.fillText("Select a tool to see its trend", 10, 56); return; }
  $("#trendName").textContent = t.name;
  const d = (stats.trend[t.id] || []).filter(p => p.v != null);
  const [lo, hi] = TYPES[t.type].limits(t.p);
  if (!d.length) { x.fillText("Run the line to collect values", 10, 56); return; }
  let mn = Math.min(...d.map(p => p.v)), mx = Math.max(...d.map(p => p.v));
  if (lo != null) mn = Math.min(mn, lo); if (hi != null) mx = Math.max(mx, hi);
  const pad = (mx - mn) * 0.15 || 1; mn -= pad; mx += pad;
  const L = 40, R = cw - 8, T = 8, B = ch - 16;
  const Y = v => B - (v - mn) / (mx - mn) * (B - T), X = i => L + (d.length < 2 ? (R - L) / 2 : i * (R - L) / (d.length - 1));
  x.strokeStyle = "#2a3541"; x.lineWidth = 1;
  x.beginPath(); x.moveTo(L, T); x.lineTo(L, B); x.lineTo(R, B); x.stroke();
  x.fillStyle = "#8593a3"; x.textAlign = "right";
  x.fillText(fmt(mx, 2), L - 4, T + 8); x.fillText(fmt(mn, 2), L - 4, B);
  x.setLineDash([4, 3]); x.strokeStyle = "#f5a623";
  for (const v of [lo, hi]) if (v != null) { x.beginPath(); x.moveTo(L, Y(v)); x.lineTo(R, Y(v)); x.stroke(); x.fillStyle = "#f5a623"; x.fillText(fmt(v, 2), L - 4, Y(v) + 4); }
  x.setLineDash([]); x.strokeStyle = "#2fb8ff"; x.lineWidth = 1.5;
  x.beginPath(); d.forEach((p, i) => i ? x.lineTo(X(i), Y(p.v)) : x.moveTo(X(i), Y(p.v))); x.stroke();
  d.forEach((p, i) => { x.fillStyle = p.ok ? "#22c55e" : "#ff4757"; x.beginPath(); x.arc(X(i), Y(p.v), 2.6, 0, 7); x.fill(); });
  x.textAlign = "left"; x.fillStyle = "#8593a3"; x.fillText(`last ${fmt(d[d.length - 1].v, 2)} · n=${d.length}`, L + 4, ch - 3);
}

/* ---------------- program tree ---------------- */
function renderTree() {
  const prog = P();
  $("#progSel").innerHTML = S.progs.map(p => `<option value="${p.id}" ${p.id === prog.id ? "selected" : ""}>${esc(p.name)}</option>`).join("");
  $("#toolCount").textContent = prog.tools.length;
  $("#toolList").innerHTML = prog.tools.map((t, i) =>
    `<button class="tool ${sel === "tool:" + t.id ? "sel" : ""} ${t.enabled ? "" : "off"}" data-t="${t.id}"><span class="no">${i + 1}</span><i>${TYPES[t.type].icon}</i><span class="nm">${esc(t.name)}<small>${esc(TYPES[t.type].label)}</small></span><span class="chip">—</span></button>`).join("");
  document.querySelectorAll(".tool").forEach(b => b.onclick = () => select("tool:" + b.dataset.t));
  document.querySelectorAll(".item").forEach(b => b.classList.toggle("sel", b.dataset.sel === sel));
  const c = prog.capture;
  $("#sumCapture").textContent = `exp ${c.exposure.toFixed(2)} ms · gain ${c.gain.toFixed(1)}× · focus ${c.focus}`;
  $("#sumCalib").textContent = `${prog.pxmm.toFixed(3)} px/mm`;
  $("#sumPos").textContent = !prog.position.enabled ? "Off" : prog.ref ? `On · ${prog.position.useAngle ? "XYθ" : "XY"}` : "On · no reference";
  $("#sumLib").textContent = `${S.lib.length} parts`;
}
document.querySelectorAll(".item").forEach(b => b.onclick = () => select(b.dataset.sel));
function select(s) {
  sel = s;
  renderTree(); renderSettings(); draw(); showAll(); drawTrend();
}

/* ---------------- settings panel ---------------- */
function field(f, p) {
  if (f.if && !f.if(p)) return "";
  const v = p[f.k], id = "f_" + f.k;
  if (f.kind === "range") return `<div class="field"><label for="${id}">${f.label}<b id="${id}_v">${v}${f.unit || ""}</b></label><input type="range" id="${id}" data-k="${f.k}" data-kind="range" min="${f.min}" max="${f.max}" step="${f.step}" value="${v}"></div>`;
  if (f.kind === "num") return `<div class="field"><label for="${id}">${f.label}${f.unit ? ` <span class="muted">${f.unit}</span>` : ""}</label><input type="number" id="${id}" data-k="${f.k}" data-kind="num" step="${f.step}" ${f.min != null ? `min="${f.min}"` : ""} value="${v}"></div>`;
  if (f.kind === "text") return `<div class="field"><label for="${id}">${f.label}</label><input type="text" id="${id}" data-k="${f.k}" data-kind="text" value="${esc(v)}" spellcheck="false"></div>`;
  if (f.kind === "check") return `<div class="field"><label class="chk"><input type="checkbox" id="${id}" data-k="${f.k}" data-kind="check" ${v ? "checked" : ""}> ${f.label}</label></div>`;
  if (f.kind === "select") return `<div class="field"><label for="${id}">${f.label}</label><select id="${id}" data-k="${f.k}" data-kind="text">${f.options.map(([a, b]) => `<option value="${a}" ${a === v ? "selected" : ""}>${b}</option>`).join("")}</select></div>`;
  if (f.kind === "libsel") return `<div class="field"><label for="${id}">${f.label}</label><select id="${id}" data-k="${f.k}" data-kind="text"><option value="">Any registered part</option>${S.lib.map(l => `<option ${l.name === v ? "selected" : ""}>${esc(l.name)}</option>`).join("")}</select></div>`;
  return "";
}
function bindFields(root, obj, after) {
  root.querySelectorAll("[data-k]").forEach(el => {
    const k = el.dataset.k, kind = el.dataset.kind;
    const apply = () => {
      obj[k] = kind === "check" ? el.checked : kind === "text" ? el.value : +el.value;
      const lab = document.getElementById(el.id + "_v");
      if (lab) lab.textContent = el.value + (lab.textContent.replace(/^[\d.\-]+/, "") || "");
      save(); if (after) after(k); if (!running) inspect();
    };
    el.addEventListener(kind === "range" ? "input" : "change", apply);
  });
}
const thumbOf = r => { const c = document.createElement("canvas"); c.width = 80; c.height = 60; c.getContext("2d").drawImage(work, r.x, r.y, r.w, r.h, 0, 0, 80, 60); return c.toDataURL("image/jpeg", 0.75); };

function renderSettings() {
  const el = $("#settings"), prog = P();
  const t = selectedTool();
  let h = "";
  if (t) {
    const T = TYPES[t.type], r = t.roi;
    h = `<h3><i>${T.icon}</i> ${esc(T.label)}</h3><p class="desc">${T.desc}</p>
      <div class="field"><label for="tName">Tool name</label><input type="text" id="tName" value="${esc(t.name)}"></div>
      <div class="row" style="margin-bottom:10px"><label class="chk"><input type="checkbox" id="tEn" ${t.enabled ? "checked" : ""}> Enabled</label>
      <label class="chk"><input type="checkbox" id="tFol" ${t.follow !== false ? "checked" : ""}> Follow position</label></div>
      <div class="card-h" style="margin:4px 0 8px">Judgment</div>
      <div class="grid2">${T.fields.map(f => field(f, t.p)).join("")}</div>`;
    if (t.type === "match") h += masterBlock(t.masters || [], "masters", "ok", "Register current part as OK");
    if (t.type === "diff") h += masterBlock(t.ok || [], "ok", "ok", "Register as OK") + masterBlock(t.ng || [], "ng", "ng", "Register as NG");
    if (t.type === "partid") h += `<p class="desc" style="margin-top:4px">Manage the parts it can read under <a href="#" id="toLib">Part library</a>.</p>`;
    h += `<hr class="sep"><div class="kv"><span>Area (reference)</span><b>${r.x}, ${r.y}  ${r.w}×${r.h}</b></div>
      <div class="kv"><span>Size</span><b>${(r.w / prog.pxmm).toFixed(1)} × ${(r.h / prog.pxmm).toFixed(1)} mm</b></div>
      <div class="row" style="margin-top:8px"><button class="btn small" id="tFull">Full frame</button><button class="btn small" id="tUp">▲</button><button class="btn small" id="tDown">▼</button><button class="btn small danger" id="tDel">Delete</button></div>
      <hr class="sep"><div id="liveRes" class="muted"></div>`;
    el.innerHTML = h;
    bindFields(el.querySelector(".grid2"), t.p, k => { if (k === "auto") renderSettings(); });
    $("#tName").onchange = e => { t.name = e.target.value || T.label; save(); renderTree(); inspect(); };
    $("#tEn").onchange = e => { t.enabled = e.target.checked; save(); renderTree(); inspect(); };
    $("#tFol").onchange = e => {
      // keep the area where it is on screen when switching
      const disp = last && (last.res.find(x => x.tool === t) || {}).roi;
      t.follow = e.target.checked;
      if (disp) setToolRoi(t, disp);
      save(); inspect(); renderSettings();
    };
    $("#tFull").onclick = () => { t.roi = { x: 0, y: 0, w: W, h: H }; t.follow = false; save(); inspect(); renderSettings(); };
    $("#tDel").onclick = () => { const i = prog.tools.indexOf(t); prog.tools.splice(i, 1); sel = prog.tools[Math.max(0, i - 1)] ? "tool:" + prog.tools[Math.max(0, i - 1)].id : "capture"; save(); renderTree(); renderSettings(); inspect(); log(`Deleted tool “${t.name}”`); };
    const mv = d => { const i = prog.tools.indexOf(t), j = i + d; if (j < 0 || j >= prog.tools.length) return; [prog.tools[i], prog.tools[j]] = [prog.tools[j], prog.tools[i]]; save(); renderTree(); inspect(); };
    $("#tUp").onclick = () => mv(-1); $("#tDown").onclick = () => mv(1);
    const tl = $("#toLib"); if (tl) tl.onclick = e => { e.preventDefault(); select("library"); };
    el.querySelectorAll("[data-reg]").forEach(b => b.onclick = () => {
      if (!last) return;
      const roi = (last.res.find(x => x.tool === t) || {}).roi || { x: 0, y: 0, w: W, h: H };
      const k = b.dataset.reg;
      (t[k] = t[k] || []).push({ name: images[cur].label, f: V.feature(last.img, roi), thumb: thumbOf(roi) });
      save(); renderSettings(); inspect(); log(`Registered ${k === "ng" ? "NG" : "OK"} sample for “${t.name}”`, k === "ng" ? "ng" : "ok");
    });
    el.querySelectorAll("[data-delm]").forEach(b => b.onclick = () => { const [k, i] = b.dataset.delm.split(":"); t[k].splice(+i, 1); save(); renderSettings(); inspect(); });
    showAll();
    return;
  }

  switch (sel) {
    case "capture": {
      const c = prog.capture;
      h = `<h3><i>◐</i> Image capture</h3><p class="desc">Exposure, gain and focus of the sensor. <b>Auto</b> sweeps focus for maximum sharpness and sets exposure for a mid-gray image.</p>
        <div class="row"><button class="btn primary" id="autoBtn">✦ Auto optimize</button></div><hr class="sep">
        ${field({ k: "exposure", label: "Exposure time", unit: " ms", kind: "range", min: 0.2, max: 4, step: 0.01 }, c)}
        ${field({ k: "gain", label: "Gain", unit: "×", kind: "range", min: 1, max: 4, step: 0.05 }, c)}
        ${field({ k: "focus", label: "Focus", kind: "range", min: 0, max: 100, step: 1 }, c)}
        ${field({ k: "contrast", label: "Contrast", unit: "%", kind: "range", min: 50, max: 200, step: 1 }, c)}
        <div class="kv"><span>Image</span><b id="capStats">—</b></div>`;
      el.innerHTML = h;
      bindFields(el, c, () => renderTree());
      $("#autoBtn").onclick = autoOptimize;
      break;
    }
    case "calib": {
      const dimT = prog.tools.filter(t => t.type === "dims" || t.type === "bore");
      h = `<h3><i>↔</i> Calibration</h3><p class="desc">Converts pixels to millimetres. Enter the scale, or measure a reference part with a known size.</p>
        <div class="field"><label for="pxmm">Scale <span class="muted">px/mm</span></label><input type="number" id="pxmm" step="0.001" value="${prog.pxmm}"></div>
        <div class="kv"><span>Resolution</span><b>${(1000 / prog.pxmm).toFixed(1)} µm/px</b></div>
        <div class="kv"><span>Field of view</span><b>${(W / prog.pxmm).toFixed(1)} × ${(H / prog.pxmm).toFixed(1)} mm</b></div>
        <hr class="sep"><div class="card-h" style="margin-bottom:8px">Calibrate from a reference part</div>
        ${dimT.length ? `<div class="field"><label for="calT">Measured by tool</label><select id="calT">${dimT.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select></div>
        <div class="field"><label for="calN">True size of the reference <span class="muted">mm</span></label><input type="number" id="calN" step="0.001" value="${dimT[0].type === "dims" ? 60 : 14}"></div>
        <button class="btn" id="calGo">Calibrate with the current image</button>` : '<div class="empty">Add a Dimensions or Bore tool first</div>'}`;
      el.innerHTML = h;
      $("#pxmm").onchange = e => { prog.pxmm = Math.max(0.1, +e.target.value); save(); renderTree(); renderSettings(); inspect(); };
      const go = $("#calGo");
      if (go) go.onclick = () => {
        const t = prog.tools.find(x => x.id === $("#calT").value), r = last && last.res.find(x => x.tool === t);
        const nominal = +$("#calN").value;
        if (!r || r.value == null || !nominal) return log("Calibration failed: no measurement", "ng");
        prog.pxmm = +(prog.pxmm * r.value / nominal).toFixed(4);
        save(); renderTree(); renderSettings(); inspect();
        log(`Calibrated: ${prog.pxmm} px/mm from “${t.name}”`, "ok");
      };
      break;
    }
    case "position": {
      const pos = prog.position, ref = prog.ref, p = last && last.pose;
      h = `<h3><i>✛</i> Position adjustment</h3><p class="desc">Finds the part (largest bright object) and measures its center and angle. Tool areas follow the part from the reference pose, so parts can sit anywhere on the belt.</p>
        <label class="chk"><input type="checkbox" id="pEn" ${pos.enabled ? "checked" : ""}> Enabled</label>
        <label class="chk" style="margin-left:12px"><input type="checkbox" id="pAng" ${pos.useAngle ? "checked" : ""}> Correct rotation (θ)</label>
        <hr class="sep">
        <div class="kv"><span>Reference</span><b>${ref ? `X${ref.cx.toFixed(1)} Y${ref.cy.toFixed(1)} θ${ref.angle.toFixed(2)}°` : "not set"}</b></div>
        <div class="kv"><span>Current part</span><b>${p ? `X${p.cx.toFixed(1)} Y${p.cy.toFixed(1)} θ${p.angle.toFixed(2)}°` : "—"}</b></div>
        <div class="kv"><span>Offset</span><b>${p && ref ? `ΔX ${(p.cx - ref.cx).toFixed(1)} ΔY ${(p.cy - ref.cy).toFixed(1)} Δθ ${(pos.useAngle ? p.angle - ref.angle : 0).toFixed(2)}°` : "—"}</b></div>
        <div class="kv"><span>Part area</span><b>${p ? (p.area / prog.pxmm ** 2).toFixed(0) + " mm²" : "—"}</b></div>
        <div class="row" style="margin-top:10px"><button class="btn" id="pReg">Set current image as reference</button></div>
        <p class="desc" style="margin-top:10px">Tip: set the reference with a good part, then draw the tool areas on that same image.</p>`;
      el.innerHTML = h;
      $("#pEn").onchange = e => { pos.enabled = e.target.checked; save(); renderTree(); inspect(); };
      $("#pAng").onchange = e => { pos.useAngle = e.target.checked; save(); renderTree(); inspect(); };
      $("#pReg").onclick = () => {
        if (!last || !last.pose) return log("No part found for the reference", "ng");
        // keep each tool where it is on screen right now
        const disp = prog.tools.map(t => (last.res.find(x => x.tool === t) || {}).roi);
        prog.ref = { cx: last.pose.cx, cy: last.pose.cy, angle: last.pose.angle };
        prog.tools.forEach((t, i) => { if (disp[i] && t.follow !== false) t.roi = { ...disp[i] }; });
        save(); renderTree(); inspect(); renderSettings();
        log(`Position reference set from ${images[cur].label}`, "ok");
      };
      break;
    }
    case "library": {
      const pid = last && last.res.find(r => r.tool.type === "partid" && !r.skip);
      h = `<h3><i>▤</i> Part library</h3><p class="desc">Parts the <b>Part ID reader</b> can recognize. Register a part from the current image (whole frame).</p>
        <div class="field"><label for="libName">Part name</label><input type="text" id="libName" value="${esc(images[cur] ? images[cur].part || images[cur].label : "")}"></div>
        <button class="btn ok" id="libAdd">+ Register current image</button><hr class="sep">
        <div class="lib">${S.lib.length ? S.lib.map((l, i) => `<div class="lib-item ${pid && pid.hit === i ? "hit" : ""}" data-i="${i}"><img src="${l.thumb}" alt=""><span class="nm" title="${esc(l.name)}">${esc(l.name)}</span><span class="muted">${pid && pid.scores ? pid.scores[i].toFixed(0) : ""}</span><button class="btn tiny ghost" data-del="${i}">✕</button></div>`).join("") : '<div class="empty">Library is empty</div>'}</div>`;
      el.innerHTML = h;
      $("#libAdd").onclick = () => {
        if (!last) return;
        const name = $("#libName").value.trim() || images[cur].label;
        S.lib.push({ name, f: V.feature(last.img, { x: 0, y: 0, w: W, h: H }), thumb: thumbOf({ x: 0, y: 0, w: W, h: H }) });
        save(); renderTree(); renderSettings(); inspect(); log(`Library: registered “${name}”`, "ok");
      };
      el.querySelectorAll("[data-del]").forEach(b => b.onclick = () => { S.lib.splice(+b.dataset.del, 1); save(); renderTree(); renderSettings(); inspect(); });
      break;
    }
    case "outputs": {
      const opts = [["none", "Not used"], ["overall-ok", "Overall OK"], ["overall-ng", "Overall NG"], ...prog.tools.map((t, i) => [`tool:${i + 1}`, `Tool ${i + 1} NG: ${t.name}`])];
      h = `<h3><i>⇥</i> I/O assignment</h3><p class="desc">What drives each output line. The lamps in the top bar show the live state, for example to fire a reject gate.</p>
        ${["OUT1", "OUT2", "OUT3", "OUT4"].map(k => `<div class="io-row"><b>${k}</b><select data-out="${k}">${opts.map(([v, l]) => `<option value="${v}" ${(prog.outputs || {})[k] === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></div>`).join("")}`;
      el.innerHTML = h;
      el.querySelectorAll("select[data-out]").forEach(s => s.onchange = () => { (prog.outputs = prog.outputs || {})[s.dataset.out] = s.value; save(); setOutputs(); });
      break;
    }
    case "program": {
      h = `<h3><i>⚙</i> Program file</h3><p class="desc">Programs are saved in this browser automatically. Export one to back it up or move it to another PC.</p>
        <div class="field"><label for="pgName">Program name</label><input type="text" id="pgName" value="${esc(prog.name)}"></div>
        <div class="row"><button class="btn" id="pgDup">Duplicate</button><button class="btn" id="pgExp">Export</button><label class="btn file">Import<input type="file" id="pgImp" accept="application/json" hidden></label></div>
        <hr class="sep"><div class="row"><button class="btn danger" id="pgReset">Restore factory programs</button></div>`;
      el.innerHTML = h;
      $("#pgName").onchange = e => { prog.name = e.target.value || prog.name; save(); renderTree(); };
      $("#pgDup").onclick = () => { const c = clone(prog); c.id = "p" + uid(); c.name = prog.name + " (copy)"; c.tools.forEach(t => t.id = uid()); S.progs.push(c); S.cur = c.id; save(); renderTree(); renderSettings(); };
      $("#pgExp").onclick = () => {
        const blob = new Blob([JSON.stringify({ program: prog, library: S.lib }, null, 1)], { type: "application/json" });
        const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: prog.name.replace(/\W+/g, "_") + ".json" });
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      };
      $("#pgImp").onchange = e => {
        const f = e.target.files[0]; if (!f) return;
        f.text().then(txt => {
          const d = JSON.parse(txt), p = d.program || d;
          p.id = "p" + uid(); S.progs.push(p); S.cur = p.id;
          if (d.library) d.library.forEach(l => { if (!S.lib.some(x => x.name === l.name)) S.lib.push(l); });
          save(); renderTree(); renderSettings(); inspect(); log(`Imported program “${p.name}”`, "ok");
        }).catch(() => log("Import failed: not a program file", "ng"));
      };
      $("#pgReset").onclick = () => {
        const b = $("#pgReset");
        if (b.dataset.armed) { S = freshState(); save(); location.reload(); return; }
        b.dataset.armed = 1; b.textContent = "Click again to restore (your changes are lost)";
      };
      break;
    }
  }
}
function masterBlock(list, key, cls, label) {
  return `<div class="card-h" style="margin:10px 0 6px">${cls === "ng" ? "NG" : "OK"} samples (${list.length})</div>
    <button class="btn small ${cls}" data-reg="${key}">+ ${label}</button>
    <div class="lib" style="margin-top:6px">${list.map((m, i) => `<div class="lib-item ${cls}"><img src="${m.thumb}" alt=""><span class="nm">${esc(m.name)}</span><button class="btn tiny ghost" data-delm="${key}:${i}">✕</button></div>`).join("")}</div>`;
}

function autoOptimize() {
  const prog = P(), c = { ...prog.capture }, full = { x: 0, y: 0, w: W, h: H };
  const measure = cc => V.roiStats(V.makeImage(capture(images[cur], cc).data, W, H), full);
  let best = { f: c.focus, s: -1 };
  for (let f = 0; f <= 100; f += 10) { const s = measure({ ...c, focus: f }).sharp; if (s > best.s) best = { f, s }; }
  for (let f = Math.max(0, best.f - 8); f <= Math.min(100, best.f + 8); f += 2) { const s = measure({ ...c, focus: f }).sharp; if (s > best.s) best = { f, s }; }
  c.focus = best.f;
  for (let i = 0; i < 4; i++) { const m = measure(c).mean || 1; c.exposure = Math.max(0.2, Math.min(4, c.exposure * 105 / m)); }
  c.exposure = +c.exposure.toFixed(2);
  prog.capture = c; save(); renderTree(); renderSettings(); inspect();
  log(`Auto optimize: exposure ${c.exposure} ms, focus ${c.focus}`);
}

/* ---------------- camera feed ---------------- */
function feedList() { return images.map((e, i) => i).filter(i => !images[i].failed && (group === "all" || images[i].group === group || images[i].group === "user")); }
function renderStrip() {
  document.querySelectorAll("#feedSeg button").forEach(b => b.classList.toggle("on", b.dataset.g === group));
  $("#strip").innerHTML = feedList().map(i => {
    const e = images[i];
    return `<button class="th ${i === cur ? "cur" : ""}" data-i="${i}" title="${esc(e.label)}${e.truth ? " · truth " + e.truth + (e.defect ? " (" + esc(e.defect) + ")" : "") : ""}"><img src="${esc(e.src)}" alt="" loading="lazy">${e.truth ? `<u>${e.truth}</u>` : ""}${e.last ? `<em class="${e.last}">${e.last.toUpperCase()}</em>` : ""}<span>${esc(e.label)}</span></button>`;
  }).join("");
  document.querySelectorAll("#strip .th").forEach(b => b.onclick = () => { stopRun(); showImage(+b.dataset.i, true); });
  const c = document.querySelector("#strip .th.cur"); if (c) c.scrollIntoView({ block: "nearest", inline: "nearest" });
}
function showImage(i, record = false) {
  if (!images[i] || !images[i].ready) return;
  cur = i;
  inspect(record);
  renderStrip();
}
document.querySelectorAll("#feedSeg button").forEach(b => b.onclick = () => { group = b.dataset.g; renderStrip(); });

/* ---------------- run line ---------------- */
function startRun() {
  if (blocked) return;
  running = true;
  $("#runBtn").textContent = "■ Stop line"; $("#runBtn").classList.add("stop");
  $("#lBusy").className = "lamp on busy";
  const step = () => {
    if (!running) return;
    const L = feedList().filter(i => images[i].ready);
    if (!L.length) return stopRun();
    const k = L.indexOf(cur);
    showImage(L[(k + 1) % L.length], true);
    runTimer = setTimeout(step, 650);
  };
  step();
}
function stopRun() {
  running = false; clearTimeout(runTimer);
  $("#runBtn").textContent = "▶ Run line"; $("#runBtn").classList.remove("stop");
  $("#lBusy").className = "lamp";
}
$("#runBtn").onclick = () => (running ? stopRun() : startRun());
$("#trigBtn").onclick = () => { stopRun(); inspect(true); };

/* ---------------- misc wiring ---------------- */
$("#progSel").onchange = e => {
  stopRun();
  S.cur = e.target.value; save();
  group = GROUP[S.cur] || "all";
  const prog = P();
  sel = prog.tools[1] ? "tool:" + prog.tools[1].id : prog.tools[0] ? "tool:" + prog.tools[0].id : "capture";
  stats = freshStats();
  images.forEach(im => im.last = null);
  renderTree(); renderStats();
  const L = feedList().filter(i => images[i].ready);
  if (L.length) showImage(L[0]); else { renderStrip(); inspect(); }
  renderSettings();
  log(`Program loaded: ${prog.name}`);
};
$("#addType").innerHTML = Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join("");
$("#addBtn").onclick = () => {
  const type = $("#addType").value, T = TYPES[type], prog = P();
  const t = { id: uid(), type, name: T.label, enabled: true, follow: true, roi: { x: 200, y: 150, w: 240, h: 180 }, p: clone(T.defaults) };
  if (type === "partid") { t.roi = { x: 0, y: 0, w: W, h: H }; t.follow = false; }
  prog.tools.push(t); save();
  select("tool:" + t.id); inspect();
  log(`Added tool “${t.name}”. Drag on the image to place its area.`);
};
document.querySelectorAll("#ovSeg button").forEach(b => b.onclick = () => { ovMode = b.dataset.ov; document.querySelectorAll("#ovSeg button").forEach(x => x.classList.toggle("on", x === b)); draw(); });
$("#binChk").onchange = e => { showBin = e.target.checked; draw(); };
$("#statReset").onclick = () => { stats = freshStats(); images.forEach(e => e.last = null); renderStats(); renderStrip(); };
function addFiles(files) {
  [...files].filter(f => f.type.startsWith("image/")).forEach(f => {
    const rd = new FileReader();
    rd.onload = () => {
      const e = addImage({ src: rd.result, label: f.name.replace(/\.[^.]+$/, ""), group: "user", truth: "", defect: "", part: f.name.replace(/\.[^.]+$/, "") });
      e.loaded.then(() => { showImage(images.indexOf(e)); });
    };
    rd.readAsDataURL(f);
  });
}
$("#fileIn").onchange = e => addFiles(e.target.files);
const stage = $("#stage");
stage.addEventListener("dragover", e => { e.preventDefault(); stage.classList.add("drop"); });
stage.addEventListener("dragleave", () => stage.classList.remove("drop"));
stage.addEventListener("drop", e => { e.preventDefault(); stage.classList.remove("drop"); addFiles(e.dataTransfer.files); });
document.addEventListener("keydown", e => {
  if (e.target.matches("input, select, textarea")) return;
  const L = feedList().filter(i => images[i].ready), k = L.indexOf(cur);
  if (e.key === "t" || e.key === "T") $("#trigBtn").click();
  else if (e.key === "r" || e.key === "R") $("#runBtn").click();
  else if (e.key === "ArrowRight" && L.length) { stopRun(); showImage(L[(k + 1) % L.length], true); }
  else if (e.key === "ArrowLeft" && L.length) { stopRun(); showImage(L[(k - 1 + L.length) % L.length], true); }
});
window.addEventListener("resize", drawTrend);

function log(msg, cls = "") {
  const li = document.createElement("li");
  li.innerHTML = `<span class="t">${new Date().toLocaleTimeString([], { hour12: false })}</span><span class="${cls}">${esc(msg)}</span>`;
  const l = $("#log"); l.prepend(li);
  while (l.children.length > 100) l.lastChild.remove();
}

/* ---------------- startup ---------------- */
async function boot() {
  renderTree(); renderStrip(); renderSettings(); renderStats();
  log("Starting: loading images…");
  await Promise.all(images.map(e => e.loaded));
  // First run: teach the library and the position references from the master images.
  try {
    if (!S.seeded) {
      for (const e of images) {
        if (e.group === "photos" || /plate_01|gear_01/.test(e.src)) {
          const img = V.makeImage(capture(e, { exposure: 1, gain: 1, focus: 50, contrast: 100 }).data, W, H);
          if (!S.lib.some(l => l.name === e.part)) S.lib.push({ name: e.part, f: V.feature(img, { x: 0, y: 0, w: W, h: H }), thumb: thumbOf({ x: 0, y: 0, w: W, h: H }) });
        }
      }
      S.seeded = true;
      log(`Part library: ${S.lib.length} parts registered from the master images`, "ok");
    }
    for (const prog of S.progs) {
      if (prog.ref || !prog.master) continue;
      const e = images.find(x => x.src.endsWith(prog.master));
      if (!e) continue;
      const pose = V.pose(V.makeImage(capture(e, prog.capture).data, W, H));
      if (pose) prog.ref = { cx: pose.cx, cy: pose.cy, angle: pose.angle };
    }
    save();
  } catch (err) { /* blocked pixel access: message already shown */ }
  $("#lReady").className = "lamp on ready";
  renderTree();
  const L = feedList().filter(i => images[i].ready);
  if (L.length) showImage(L[0]);
  renderSettings();
  log("Ready: press Run line, or pick a part in the camera feed");
}
boot();
})();
