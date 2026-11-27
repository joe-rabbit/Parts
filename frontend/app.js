/* OptiSense Part Inspector: web client.
   All image analysis runs on the backend (backend/cpu_render.py) through the /api endpoints.
   This file only handles the UI: program editing, ROI drawing, result display and the line loop. */
(() => {
"use strict";
const W = 640, H = 480;
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const uid = () => "t" + Math.random().toString(36).slice(2, 9);
const clone = o => JSON.parse(JSON.stringify(o));
const fmt = (v, d = 2) => (v == null || isNaN(v) ? "—" : (+v).toFixed(d));

/* ---------------- API ---------------- */
async function api(path, opts = {}) {
  const init = { method: opts.method || "GET", headers: {} };
  if (opts.body instanceof FormData) init.body = opts.body;
  else if (opts.body !== undefined) { init.body = JSON.stringify(opts.body); init.headers["Content-Type"] = "application/json"; }
  let r;
  try { r = await fetch("/api" + path, init); }
  catch (e) { setServer(false); throw new Error("Server not reachable"); }
  setServer(true);
  if (!r.ok) {
    let msg = r.statusText;
    try { const j = await r.json(); msg = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail); } catch (e) { /* not JSON */ }
    throw new Error(msg);
  }
  return (r.headers.get("content-type") || "").includes("json") ? r.json() : r;
}
let serverUp = null;
function setServer(up) {
  if (up === serverUp) return;
  serverUp = up;
  $("#lServer").className = "lamp" + (up ? " on ready" : " on ng");
  const m = $("#stageMsg");
  if (!up) {
    m.hidden = false;
    m.innerHTML = "<b>Inspection server offline.</b> Start it with <code>start.bat</code> (or <code>python -m backend</code> in the <code>keys</code> folder), then reload this page.";
  } else if (m.dataset.kind !== "keep") m.hidden = true;
}

/* ---------------- tool types (UI definitions; the backend does the work) ---------------- */
const num = (k, label, unit = "", step = 0.01, min) => ({ k, label, unit, step, min, kind: "num" });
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
let progs = [], prog = null, images = [], lib = [], cur = null;
let sel = "capture", last = null, frameImg = null, running = false, runTimer = 0, ovMode = "all", showBin = false;
let stats = null, trendData = [], ngList = [], camStatus = { connected: false };
const lastJudge = {};                            // src -> "ok" | "ng"
const LINE_GROUP = { plate: "plate", gear: "gear", photos: "photos" };
let group = "plate";
const pref = (k, v) => { try { if (v === undefined) return localStorage.getItem("optisense." + k); localStorage.setItem("optisense." + k, v); } catch (e) { return null; } };

/* ---------------- program saving (debounced) ---------------- */
let saveTimer = 0, savePromise = null;
function saveProg(now = false) {
  clearTimeout(saveTimer);
  const doSave = () => {
    const snapshot = clone(prog);
    savePromise = api(`/programs/${prog.id}`, { method: "PUT", body: snapshot })
      .then(p => { const i = progs.findIndex(x => x.id === p.id); if (i >= 0) progs[i] = p; })
      .catch(e => log("Save failed: " + e.message, "ng"));
    return savePromise;
  };
  if (now) return doSave();
  saveTimer = setTimeout(doSave, 400);
}
const flushSave = () => (saveTimer ? (clearTimeout(saveTimer), saveTimer = 0, saveProg(true)) : savePromise || Promise.resolve());
function replaceProg(p) {
  prog = p;
  const i = progs.findIndex(x => x.id === p.id);
  if (i >= 0) progs[i] = p; else progs.push(p);
}

/* ---------------- inspection ---------------- */
let inflight = null, pending = null;
async function inspect(record = false) {
  if (!cur || !prog) return null;
  if (inflight) { pending = { record: (pending && pending.record) || record }; return inflight; }
  const t0 = performance.now();
  inflight = (async () => {
    const st = selectedTool();
    const body = { program_id: prog.id, program: prog, src: cur, record, view: showBin && st ? "binary:" + st.id : null };
    try {
      const res = await api("/inspect", { method: "POST", body });
      res.rtt = performance.now() - t0;
      frameImg = await loadImage(res.frame);
      last = res;
      draw(); showAll();
      if (record) await afterRecord(res);
      return res;
    } catch (e) {
      log(`Inspection failed: ${e.message}`, "ng");
      if (/camera/i.test(e.message)) stopRun();
      return null;
    }
  })();
  const out = await inflight;
  inflight = null;
  if (pending) { const p = pending; pending = null; return inspect(p.record); }
  return out;
}
const loadImage = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
const toolRes = t => last && t && last.tools.find(r => r.id === t.id);

/* ---------------- drawing ---------------- */
const view = $("#view"), vctx = view.getContext("2d");
function draw() {
  vctx.fillStyle = "#000"; vctx.fillRect(0, 0, W, H);
  if (frameImg) vctx.drawImage(frameImg, 0, 0, W, H);
  if (!last) return;
  const selT = selectedTool();
  if (ovMode !== "none") {
    if (prog.position.enabled && last.pose && (ovMode === "all" || sel === "position")) {
      const p = last.pose, a = (prog.position.useAngle ? p.angle : 0) * Math.PI / 180;
      vctx.save(); vctx.translate(p.cx + .5, p.cy + .5); vctx.rotate(a);
      vctx.strokeStyle = "#ff2fd6"; vctx.fillStyle = "#ff2fd6"; vctx.lineWidth = 1.5;
      vctx.beginPath(); vctx.moveTo(-26, 0); vctx.lineTo(40, 0); vctx.moveTo(0, -26); vctx.lineTo(0, 26); vctx.stroke();
      vctx.beginPath(); vctx.moveTo(40, 0); vctx.lineTo(33, -4); vctx.lineTo(33, 4); vctx.closePath(); vctx.fill();
      vctx.restore();
    }
    last.tools.forEach(r => {
      if (r.skip) return;
      const t = prog.tools.find(x => x.id === r.id);
      const isSel = t && t === selT;
      if (ovMode === "sel" && !isSel) return;
      const c = r.ok ? "#22c55e" : "#ff4757";
      if (r.roi && !(r.roi.w >= W && r.roi.h >= H)) {
        vctx.save();
        vctx.setLineDash(isSel ? [] : [5, 4]);
        vctx.lineWidth = isSel ? 2 : 1;
        vctx.strokeStyle = isSel ? "#2fb8ff" : c + "aa";
        vctx.strokeRect(r.roi.x + .5, r.roi.y + .5, r.roi.w - 1, r.roi.h - 1);
        vctx.restore();
        tag(`${r.index} ${r.name}`, r.roi.x, r.roi.y - 15, isSel ? "#2fb8ff" : c);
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
    case "poly": vctx.beginPath(); m.pts.forEach(([x, y], i) => (i ? vctx.lineTo(x, y) : vctx.moveTo(x, y))); vctx.closePath(); vctx.stroke(); break;
    case "circle": vctx.beginPath(); vctx.arc(m.cx, m.cy, Math.max(0, m.r), 0, Math.PI * 2); vctx.stroke(); break;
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
function selectedTool() { return prog && sel.startsWith("tool:") ? prog.tools.find(t => "tool:" + t.id === sel) : null; }
const dispRoi = t => (toolRes(t) || {}).roi || t.roi;
const nearCorner = (p, r) => Math.abs(p.x - (r.x + r.w)) < 10 && Math.abs(p.y - (r.y + r.h)) < 10;
const inside = (p, r) => p.x > r.x && p.y > r.y && p.x < r.x + r.w && p.y < r.y + r.h;
view.addEventListener("pointerdown", ev => {
  const t = selectedTool();
  if (!t || !last) return;
  const p = toImg(ev), r = dispRoi(t), full = r.w >= W - 2 && r.h >= H - 2;
  view.setPointerCapture(ev.pointerId);
  drag = { t, start: p, r0: { ...r }, mode: nearCorner(p, r) ? "size" : inside(p, r) && !full ? "move" : "new", rect: null };
});
view.addEventListener("pointermove", ev => {
  const p = toImg(ev);
  if (!drag) {
    const t = selectedTool(), r = t && last && dispRoi(t);
    view.style.cursor = !r ? "default" : nearCorner(p, r) ? "nwse-resize" : inside(p, r) && r.w < W - 2 ? "move" : "crosshair";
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
    setToolRoi(t, clampRoi(rect));
    log(`Area of “${t.name}” set to ${Math.round(rect.w)}×${Math.round(rect.h)} px`);
    saveProg(); renderSettings();
  }
  inspect();
});
function clampRoi(r) {
  const x = Math.max(0, Math.min(W - 4, Math.round(r.x))), y = Math.max(0, Math.min(H - 4, Math.round(r.y)));
  return { x, y, w: Math.max(4, Math.min(W - x, Math.round(r.w))), h: Math.max(4, Math.min(H - y, Math.round(r.h))) };
}
function transformRoi(roi, ref, curP, useAngle) {
  let da = useAngle ? curP.angle - ref.angle : 0;
  if (da > 90) da -= 180; if (da < -90) da += 180;
  const a = da * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const x = roi.x + roi.w / 2 - ref.cx, y = roi.y + roi.h / 2 - ref.cy;
  return { x: curP.cx + x * c - y * s - roi.w / 2, y: curP.cy + x * s + y * c - roi.h / 2, w: roi.w, h: roi.h };
}
/* Tool areas are stored in the reference frame, so they keep following the part. */
function setToolRoi(t, disp) {
  let r = disp;
  if (prog.position.enabled && t.follow !== false && prog.ref && last && last.pose) r = transformRoi(disp, last.pose, prog.ref, prog.position.useAngle);
  t.roi = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
}

/* ---------------- result display ---------------- */
function showAll() {
  if (!last || !prog) return;
  const L = last;
  const b = $("#bigJudge");
  b.textContent = L.ok ? "OK" : "NG"; b.className = "big " + (L.ok ? "ok" : "ng");
  const badge = $("#badge"); badge.hidden = false; badge.className = "badge " + (L.ok ? "ok" : "ng"); badge.textContent = L.ok ? "OK" : "NG";
  const has = type => L.tools.some(r => r.type === type && !r.skip);
  $("#jPart").textContent = has("partid") ? L.part || "—" : "—";
  $("#jSerial").textContent = has("code") ? L.serial || "no read" : "—";
  $("#jPose").textContent = L.pose ? `X${L.pose.cx.toFixed(1)} Y${L.pose.cy.toFixed(1)} θ${(prog.position.useAngle ? L.pose.angle : 0).toFixed(1)}°` : "no part";
  $("#jTime").textContent = `${L.ms.toFixed(1)} ms (+${Math.max(0, L.rtt - L.ms).toFixed(0)} net)`;
  const e = images.find(x => x.src === L.src);
  const tr = $("#truth");
  tr.hidden = !(e && e.truth);
  if (e && e.truth) tr.innerHTML = `Ground truth: <b>${e.truth}</b>${e.defect ? " · " + esc(e.defect) : ""}`;
  $("#meta").textContent = `${L.src === "camera" ? "Live camera" : e ? e.label : L.src} · ${W}×${H} · ${prog.pxmm.toFixed(2)} px/mm`;

  $("#resBody").innerHTML = L.tools.map(r => {
    const t = prog.tools.find(x => x.id === r.id), icon = TYPES[r.type] ? TYPES[r.type].icon : "?";
    const cls = sel === "tool:" + r.id ? "sel" : "";
    if (r.skip) return `<tr data-t="${r.id}" class="${cls}"><td>${r.index}</td><td>${esc(r.name)}</td><td colspan="3" class="det">disabled</td><td><span class="chip">OFF</span></td></tr>`;
    return `<tr data-t="${r.id}" class="${cls}"><td>${r.index}</td><td>${icon} ${esc(t ? t.name : r.name)}</td><td class="mono">${esc(r.text)}</td><td class="det" title="${esc(r.detail)}">${esc(r.detail)}</td><td class="mono">${fmt(r.ms, 1)}</td><td><span class="chip ${r.ok ? "ok" : "ng"}">${r.ok ? "OK" : "NG"}</span></td></tr>`;
  }).join("");
  document.querySelectorAll("#resBody tr").forEach(row => (row.onclick = () => select("tool:" + row.dataset.t)));

  L.tools.forEach(r => {
    const el = document.querySelector(`.tool[data-t="${r.id}"] .chip`);
    if (el) { el.className = "chip " + (r.skip ? "" : r.ok ? "ok" : "ng"); el.textContent = r.skip ? "OFF" : r.ok ? "OK" : "NG"; }
    const sm = document.querySelector(`.tool[data-t="${r.id}"] small`);
    if (sm && !r.skip) sm.textContent = r.text;
  });
  setOutputs();
  const st = selectedTool(), live = $("#liveRes");
  if (live && st) {
    const r = toolRes(st);
    live.innerHTML = r && !r.skip ? `<span class="chip ${r.ok ? "ok" : "ng"}">${r.ok ? "OK" : "NG"}</span> <b>${esc(r.text)}</b><br><span class="muted">${esc(r.detail)}</span>` : "disabled";
  }
  if (sel === "library") {
    const pid = L.tools.find(r => r.type === "partid" && !r.skip);
    document.querySelectorAll(".lib-item[data-i]").forEach(el => {
      const i = +el.dataset.i;
      el.classList.toggle("hit", !!pid && pid.hit === i);
      const s = el.querySelector(".score"); if (s) s.textContent = pid && pid.scores ? pid.scores[i].toFixed(0) : "";
    });
  }
  if (sel === "position") renderPositionInfo();
}

function setOutputs() {
  for (const k of ["OUT1", "OUT2", "OUT3", "OUT4"]) {
    const a = (prog.outputs || {})[k] || "none";
    let on = false, ng = false;
    if (last) {
      if (a === "overall-ok") on = last.ok;
      else if (a === "overall-ng") { on = !last.ok; ng = true; }
      else if (a.startsWith("tool:")) { const r = last.tools[+a.slice(5) - 1]; on = !!(r && !r.skip && !r.ok); ng = true; }
    }
    const el = document.querySelector(`.lamp[data-out="${k}"]`);
    el.className = "lamp" + (on ? " on" + (ng ? " ng" : "") : "");
    el.title = `${k}: ${outLabel(a)}`;
  }
}
function outLabel(a) {
  if (a === "overall-ok") return "Overall OK";
  if (a === "overall-ng") return "Overall NG";
  if (a.startsWith("tool:")) { const t = prog.tools[+a.slice(5) - 1]; return `Tool ${a.slice(5)} NG` + (t ? ` (${t.name})` : ""); }
  return "Not used";
}

async function afterRecord(res) {
  lastJudge[res.src] = res.ok ? "ok" : "ng";
  const e = images.find(x => x.src === res.src);
  const fails = res.tools.filter(r => !r.skip && !r.ok).map(r => r.name);
  log(`#${res.result_id} ${e ? e.label : res.src}: ${res.ok ? "OK" : "NG"}${fails.length ? " · " + fails.join(", ") : ""}`, res.ok ? "ok" : "ng");
  renderStrip();
  await refreshStats();
}
async function refreshStats() {
  if (!prog) return;
  const st = selectedTool();
  try {
    [stats, ngList, trendData] = await Promise.all([
      api(`/stats?program=${encodeURIComponent(prog.id)}`),
      api(`/results?program=${encodeURIComponent(prog.id)}&ok=false&limit=12`),
      st ? api(`/trend?program=${encodeURIComponent(prog.id)}&tool=${encodeURIComponent(st.id)}&limit=60`) : Promise.resolve([]),
    ]);
  } catch (e) { return; }
  renderStats();
}
function renderStats() {
  const s = stats || { total: 0, ok: 0, ng: 0, yield: null, ng_by_tool: {}, truth_n: 0, agree: 0, avg_ms: null };
  $("#sAll").textContent = s.total; $("#sOk").textContent = s.ok; $("#sNg").textContent = s.ng;
  $("#sYield").textContent = s.yield == null ? "—" : s.yield.toFixed(1) + "%";
  $("#sTruth").textContent = s.truth_n ? `${s.agree}/${s.truth_n} (${(100 * s.agree / s.truth_n).toFixed(0)}%)` : "—";
  $("#sCycle").textContent = s.avg_ms == null ? "—" : s.avg_ms.toFixed(1) + " ms";
  if (!prog) return;
  $("#csvBtn").href = `/api/results.csv?program=${encodeURIComponent(prog.id)}`;
  const max = Math.max(1, ...prog.tools.map(t => s.ng_by_tool[t.id] || 0));
  $("#ngBars").innerHTML = prog.tools.map(t => `<div class="ngbar"><span title="${esc(t.name)}">${esc(t.name)}</span><div><i style="width:${100 * (s.ng_by_tool[t.id] || 0) / max}%"></i></div><b>${s.ng_by_tool[t.id] || 0}</b></div>`).join("");
  const nh = $("#ngHist");
  nh.innerHTML = ngList.length ? ngList.map((n, i) => {
    const why = n.tools.filter(t => !t.skip && !t.ok).map(t => t.name).join(", ") || "no part";
    return `<button data-i="${i}" title="#${n.id} ${esc(n.src)}: ${esc(why)}">${n.image_url ? `<img src="${n.image_url}" alt="" loading="lazy">` : ""}<small>${esc(why)}</small></button>`;
  }).join("") : '<div class="empty">No NG parts yet</div>';
  nh.querySelectorAll("button").forEach(b => (b.onclick = () => {
    const n = ngList[+b.dataset.i];
    stopRun();
    if (n.src && n.src !== "camera" && images.some(x => x.src === n.src)) showImage(n.src);
    else if (n.image_url) window.open(n.image_url, "_blank");
  }));
  drawTrend();
}
function drawTrend() {
  const c = $("#trend"), x = c.getContext("2d"), t = selectedTool();
  const dpr = window.devicePixelRatio || 1, cw = c.clientWidth || 320, ch = 110;
  if (c.width !== Math.round(cw * dpr)) { c.width = Math.round(cw * dpr); c.height = ch * dpr; }
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.clearRect(0, 0, cw, ch);
  x.font = "11px Segoe UI, sans-serif"; x.fillStyle = "#8593a3"; x.textAlign = "left";
  if (!t) { $("#trendName").textContent = ""; x.fillText("Select a tool to see its trend", 10, 56); return; }
  $("#trendName").textContent = t.name;
  const d = trendData.filter(p => p.value != null);
  const [lo, hi] = TYPES[t.type].limits(t.p);
  if (!d.length) { x.fillText("Run the line to collect values", 10, 56); return; }
  let mn = Math.min(...d.map(p => p.value)), mx = Math.max(...d.map(p => p.value));
  if (lo != null) mn = Math.min(mn, lo);
  if (hi != null) mx = Math.max(mx, hi);
  const pad = (mx - mn) * 0.15 || 1; mn -= pad; mx += pad;
  const L = 44, R = cw - 8, T = 8, B = ch - 16;
  const Y = v => B - (v - mn) / (mx - mn) * (B - T), X = i => L + (d.length < 2 ? (R - L) / 2 : i * (R - L) / (d.length - 1));
  x.strokeStyle = "#2a3541"; x.lineWidth = 1;
  x.beginPath(); x.moveTo(L, T); x.lineTo(L, B); x.lineTo(R, B); x.stroke();
  x.fillStyle = "#8593a3"; x.textAlign = "right";
  x.fillText(fmt(mx), L - 4, T + 8); x.fillText(fmt(mn), L - 4, B);
  x.setLineDash([4, 3]); x.strokeStyle = "#f5a623";
  for (const v of [lo, hi]) if (v != null) { x.beginPath(); x.moveTo(L, Y(v)); x.lineTo(R, Y(v)); x.stroke(); x.fillStyle = "#f5a623"; x.fillText(fmt(v), L - 4, Y(v) + 4); }
  x.setLineDash([]); x.strokeStyle = "#2fb8ff"; x.lineWidth = 1.5;
  x.beginPath(); d.forEach((p, i) => (i ? x.lineTo(X(i), Y(p.value)) : x.moveTo(X(i), Y(p.value)))); x.stroke();
  d.forEach((p, i) => { x.fillStyle = p.ok ? "#22c55e" : "#ff4757"; x.beginPath(); x.arc(X(i), Y(p.value), 2.6, 0, 7); x.fill(); });
  x.textAlign = "left"; x.fillStyle = "#8593a3"; x.fillText(`last ${fmt(d[d.length - 1].value)} · n=${d.length}`, L + 4, ch - 3);
}

/* ---------------- program tree ---------------- */
function renderTree() {
  if (!prog) return;
  $("#progSel").innerHTML = progs.map(p => `<option value="${esc(p.id)}" ${p.id === prog.id ? "selected" : ""}>${esc(p.name)}</option>`).join("");
  $("#toolCount").textContent = prog.tools.length;
  $("#toolList").innerHTML = prog.tools.map((t, i) =>
    `<button class="tool ${sel === "tool:" + t.id ? "sel" : ""} ${t.enabled ? "" : "off"}" data-t="${esc(t.id)}"><span class="no">${i + 1}</span><i>${TYPES[t.type].icon}</i><span class="nm">${esc(t.name)}<small>${esc(TYPES[t.type].label)}</small></span><span class="chip">—</span></button>`).join("");
  document.querySelectorAll(".tool").forEach(b => (b.onclick = () => select("tool:" + b.dataset.t)));
  document.querySelectorAll(".item").forEach(b => b.classList.toggle("sel", b.dataset.sel === sel));
  const c = prog.capture;
  $("#sumCapture").textContent = `exp ${(+c.exposure).toFixed(2)} ms · gain ${(+c.gain).toFixed(1)}× · focus ${c.focus}${camStatus.connected ? " · cam " + camStatus.index : ""}`;
  $("#sumCalib").textContent = `${(+prog.pxmm).toFixed(3)} px/mm`;
  $("#sumPos").textContent = !prog.position.enabled ? "Off" : prog.ref ? `On · ${prog.position.useAngle ? "XYθ" : "XY"}` : "On · no reference";
  $("#sumLib").textContent = `${lib.length} parts`;
  if (last) showAll();
}
document.querySelectorAll(".item").forEach(b => (b.onclick = () => select(b.dataset.sel)));
function select(s) {
  sel = s;
  renderTree(); renderSettings(); draw(); showAll();
  if (showBin) inspect();
  refreshStats();
}

/* ---------------- settings panel ---------------- */
function field(f, p) {
  if (f.if && !f.if(p)) return "";
  const v = p[f.k], id = "f_" + f.k;
  if (f.kind === "range") return `<div class="field"><label for="${id}">${f.label}<b id="${id}_v">${v}${f.unit || ""}</b></label><input type="range" id="${id}" data-k="${f.k}" data-kind="range" data-unit="${f.unit || ""}" min="${f.min}" max="${f.max}" step="${f.step}" value="${v}"></div>`;
  if (f.kind === "num") return `<div class="field"><label for="${id}">${f.label}${f.unit ? ` <span class="muted">${f.unit}</span>` : ""}</label><input type="number" id="${id}" data-k="${f.k}" data-kind="num" step="${f.step}" ${f.min != null ? `min="${f.min}"` : ""} value="${v}"></div>`;
  if (f.kind === "text") return `<div class="field"><label for="${id}">${f.label}</label><input type="text" id="${id}" data-k="${f.k}" data-kind="text" value="${esc(v)}" spellcheck="false"></div>`;
  if (f.kind === "check") return `<div class="field"><label class="chk"><input type="checkbox" id="${id}" data-k="${f.k}" data-kind="check" ${v ? "checked" : ""}> ${f.label}</label></div>`;
  if (f.kind === "select") return `<div class="field"><label for="${id}">${f.label}</label><select id="${id}" data-k="${f.k}" data-kind="text">${f.options.map(([a, b]) => `<option value="${a}" ${a === v ? "selected" : ""}>${b}</option>`).join("")}</select></div>`;
  if (f.kind === "libsel") {
    const names = [...new Set(lib.map(l => l.name))];
    return `<div class="field"><label for="${id}">${f.label}</label><select id="${id}" data-k="${f.k}" data-kind="text"><option value="">Any registered part</option>${names.map(n => `<option ${n === v ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></div>`;
  }
  return "";
}
function bindFields(root, obj, after) {
  root.querySelectorAll("[data-k]").forEach(el => {
    const k = el.dataset.k, kind = el.dataset.kind;
    const apply = () => {
      if (kind === "num" && el.value === "") return;
      obj[k] = kind === "check" ? el.checked : kind === "text" ? el.value : +el.value;
      const lab = document.getElementById(el.id + "_v");
      if (lab) lab.textContent = el.value + (el.dataset.unit || "");
      saveProg();
      if (after) after(k);
      if (!running) inspect();
    };
    el.addEventListener(kind === "range" ? "input" : "change", apply);
  });
}

function renderSettings() {
  const el = $("#settings");
  if (!prog) { el.innerHTML = '<div class="empty">Connecting to the inspection server…</div>'; return; }
  const t = selectedTool();
  if (t) return renderToolSettings(el, t);
  switch (sel) {
    case "capture": return renderCapture(el);
    case "calib": return renderCalib(el);
    case "position": return renderPosition(el);
    case "library": return renderLibrary(el);
    case "outputs": return renderOutputs(el);
    case "program": return renderProgramFile(el);
  }
}

function renderToolSettings(el, t) {
  const T = TYPES[t.type], r = t.roi;
  el.innerHTML = `<h3><i>${T.icon}</i> ${esc(T.label)}</h3><p class="desc">${T.desc}</p>
    <div class="field"><label for="tName">Tool name</label><input type="text" id="tName" value="${esc(t.name)}"></div>
    <div class="row" style="margin-bottom:10px"><label class="chk"><input type="checkbox" id="tEn" ${t.enabled ? "checked" : ""}> Enabled</label>
    <label class="chk"><input type="checkbox" id="tFol" ${t.follow !== false ? "checked" : ""}> Follow position</label></div>
    <div class="card-h" style="margin:4px 0 8px">Judgment</div>
    <div class="grid2">${T.fields.map(f => field(f, t.p)).join("")}</div>
    ${t.type === "match" ? sampleBlock(t, "masters", "ok", "Register current part as OK") : ""}
    ${t.type === "diff" ? sampleBlock(t, "ok", "ok", "Register as OK") + sampleBlock(t, "ng", "ng", "Register as NG") : ""}
    ${t.type === "partid" ? `<p class="desc" style="margin-top:4px">Manage the parts it can read under <a href="#" id="toLib">Part library</a>.</p>` : ""}
    <hr class="sep"><div class="kv"><span>Area (reference)</span><b>${r.x}, ${r.y}  ${r.w}×${r.h}</b></div>
    <div class="kv"><span>Size</span><b>${(r.w / prog.pxmm).toFixed(1)} × ${(r.h / prog.pxmm).toFixed(1)} mm</b></div>
    <div class="row" style="margin-top:8px"><button class="btn small" id="tFull">Full frame</button><button class="btn small" id="tUp" title="Move up">▲</button><button class="btn small" id="tDown" title="Move down">▼</button><button class="btn small danger" id="tDel">Delete</button></div>
    <hr class="sep"><div id="liveRes" class="muted"></div>`;
  bindFields(el.querySelector(".grid2"), t.p, k => { if (k === "auto") renderSettings(); });
  $("#tName").onchange = e => { t.name = e.target.value || T.label; saveProg(); renderTree(); inspect(); };
  $("#tEn").onchange = e => { t.enabled = e.target.checked; saveProg(); renderTree(); inspect(); };
  $("#tFol").onchange = e => {
    const disp = toolRes(t) && toolRes(t).roi;     // keep the area where it is on screen
    t.follow = e.target.checked;
    if (disp) setToolRoi(t, disp);
    saveProg(); inspect(); renderSettings();
  };
  $("#tFull").onclick = () => { t.roi = { x: 0, y: 0, w: W, h: H }; t.follow = false; saveProg(); inspect(); renderSettings(); };
  $("#tDel").onclick = () => {
    const b = $("#tDel");
    if (!b.dataset.armed) { b.dataset.armed = 1; b.textContent = "Confirm delete"; return; }
    const i = prog.tools.indexOf(t);
    prog.tools.splice(i, 1);
    const nt = prog.tools[Math.max(0, i - 1)];
    sel = nt ? "tool:" + nt.id : "capture";
    saveProg(); renderTree(); renderSettings(); inspect(); log(`Deleted tool “${t.name}”`);
  };
  const mv = d => { const i = prog.tools.indexOf(t), j = i + d; if (j < 0 || j >= prog.tools.length) return; [prog.tools[i], prog.tools[j]] = [prog.tools[j], prog.tools[i]]; saveProg(); renderTree(); inspect(); };
  $("#tUp").onclick = () => mv(-1); $("#tDown").onclick = () => mv(1);
  const tl = $("#toLib"); if (tl) tl.onclick = e => { e.preventDefault(); select("library"); };
  el.querySelectorAll("[data-reg]").forEach(b => (b.onclick = async () => {
    if (!cur) return;
    const kind = b.dataset.reg;
    b.disabled = true;
    try {
      await flushSave();
      const p = await api(`/programs/${prog.id}/tools/${t.id}/samples`, { method: "POST", body: { src: cur, kind, program: prog } });
      replaceProg(p);
      log(`Registered ${kind === "ng" ? "NG" : "OK"} sample for “${t.name}”`, kind === "ng" ? "ng" : "ok");
    } catch (e) { log("Register failed: " + e.message, "ng"); }
    renderSettings(); inspect();
  }));
  el.querySelectorAll("[data-delm]").forEach(b => (b.onclick = async () => {
    const [kind, i] = b.dataset.delm.split(":");
    await flushSave();
    try { replaceProg(await api(`/programs/${prog.id}/tools/${t.id}/samples/${kind}/${i}`, { method: "DELETE" })); } catch (e) { log(e.message, "ng"); }
    renderSettings(); inspect();
  }));
  showAll();
}
function sampleBlock(t, key, cls, label) {
  const list = t[key] || [];
  return `<div class="card-h" style="margin:10px 0 6px">${cls === "ng" ? "NG" : "OK"} samples (${list.length})</div>
    <button class="btn small ${cls}" data-reg="${key}">+ ${label}</button>
    <div class="lib" style="margin-top:6px">${list.map((m, i) => `<div class="lib-item ${cls}"><img src="${m.thumb}" alt=""><span class="nm">${esc(m.name)}</span><button class="btn tiny ghost" data-delm="${key}:${i}" title="Remove">✕</button></div>`).join("")}</div>`;
}

function renderCapture(el) {
  const c = prog.capture;
  el.innerHTML = `<h3><i>◐</i> Image capture</h3><p class="desc">Exposure, gain and focus of the sensor image. <b>Auto</b> sweeps focus for maximum sharpness on the server and sets exposure for a mid-gray image.</p>
    <div class="row"><button class="btn primary" id="autoBtn">✦ Auto optimize</button></div><hr class="sep">
    ${field({ k: "exposure", label: "Exposure time", unit: " ms", kind: "range", min: 0.2, max: 4, step: 0.01 }, c)}
    ${field({ k: "gain", label: "Gain", unit: "×", kind: "range", min: 1, max: 4, step: 0.05 }, c)}
    ${field({ k: "focus", label: "Focus", kind: "range", min: 0, max: 100, step: 1 }, c)}
    ${field({ k: "contrast", label: "Contrast", unit: "%", kind: "range", min: 50, max: 200, step: 1 }, c)}
    <hr class="sep"><div class="card-h" style="margin-bottom:8px">Camera</div>
    <div class="cam-box"><select id="camIdx"><option value="0">Camera 0</option><option value="1">Camera 1</option><option value="2">Camera 2</option><option value="3">Camera 3</option></select>
      <button class="btn small" id="camProbe">Detect</button>
      ${camStatus.connected ? '<button class="btn small danger" id="camClose">Disconnect</button>' : '<button class="btn small ok" id="camOpen">Connect</button>'}</div>
    <div class="kv" style="margin-top:6px"><span>Status</span><b>${camStatus.connected ? `Camera ${camStatus.index} · ${camStatus.width}×${camStatus.height}` : "Not connected"}</b></div>
    <p class="desc" style="margin-top:6px">With a camera connected, a <b>Live camera</b> tile appears in the camera feed. Select it and press Run line to inspect live.</p>`;
  bindFields(el, c, () => renderTree());
  $("#autoBtn").onclick = async () => {
    if (!cur) return;
    try { await flushSave(); replaceProg(await api(`/programs/${prog.id}/autotune`, { method: "POST", body: { src: cur, program: prog } })); log(`Auto optimize: exposure ${prog.capture.exposure} ms, focus ${prog.capture.focus}`, "ok"); }
    catch (e) { log("Auto optimize failed: " + e.message, "ng"); }
    renderTree(); renderSettings(); inspect();
  };
  if (camStatus.connected) $("#camIdx").value = camStatus.index;
  $("#camProbe").onclick = async () => {
    log("Looking for cameras…");
    try { const r = await api("/camera/probe"); log(r.available.length ? `Cameras found: ${r.available.join(", ")}` : "No cameras found", r.available.length ? "ok" : "ng"); }
    catch (e) { log(e.message, "ng"); }
  };
  const open = $("#camOpen");
  if (open) open.onclick = async () => {
    try { camStatus = await api("/camera/open", { method: "POST", body: { index: +$("#camIdx").value } }); log(`Camera ${camStatus.index} connected`, "ok"); showImage("camera"); }
    catch (e) { log("Camera: " + e.message, "ng"); }
    renderStrip(); renderTree(); renderSettings();
  };
  const close = $("#camClose");
  if (close) close.onclick = async () => {
    stopRun();
    camStatus = await api("/camera/close", { method: "POST" });
    if (cur === "camera") { const L = feedList(); cur = L.length ? L[0] : null; inspect(); }
    renderStrip(); renderTree(); renderSettings();
  };
}

function renderCalib(el) {
  const dimT = prog.tools.filter(t => t.type === "dims" || t.type === "bore");
  el.innerHTML = `<h3><i>↔</i> Calibration</h3><p class="desc">Converts pixels to millimetres. Enter the scale, or measure a reference part with a known size.</p>
    <div class="field"><label for="pxmm">Scale <span class="muted">px/mm</span></label><input type="number" id="pxmm" step="0.001" value="${prog.pxmm}"></div>
    <div class="kv"><span>Resolution</span><b>${(1000 / prog.pxmm).toFixed(1)} µm/px</b></div>
    <div class="kv"><span>Field of view</span><b>${(W / prog.pxmm).toFixed(1)} × ${(H / prog.pxmm).toFixed(1)} mm</b></div>
    <hr class="sep"><div class="card-h" style="margin-bottom:8px">Calibrate from a reference part</div>
    ${dimT.length ? `<div class="field"><label for="calT">Measured by tool</label><select id="calT">${dimT.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")}</select></div>
    <div class="field"><label for="calN">True size of the reference <span class="muted">mm</span></label><input type="number" id="calN" step="0.001" value="${dimT[0].type === "dims" ? 60 : 14}"></div>
    <button class="btn" id="calGo">Calibrate with the current image</button>` : '<div class="empty">Add a Dimensions or Bore tool first</div>'}`;
  $("#pxmm").onchange = e => { const v = +e.target.value; if (v > 0) { prog.pxmm = v; saveProg(); renderTree(); renderSettings(); inspect(); } };
  const go = $("#calGo");
  if (go) go.onclick = () => {
    const t = prog.tools.find(x => x.id === $("#calT").value), r = toolRes(t), nominal = +$("#calN").value;
    if (!r || r.value == null || !nominal) return log("Calibration failed: no measurement", "ng");
    prog.pxmm = +(prog.pxmm * r.value / nominal).toFixed(4);
    saveProg(); renderTree(); renderSettings(); inspect();
    log(`Calibrated: ${prog.pxmm} px/mm from “${t.name}”`, "ok");
  };
}

function renderPosition(el) {
  const pos = prog.position;
  el.innerHTML = `<h3><i>✛</i> Position adjustment</h3><p class="desc">Finds the part (largest bright object), measures its center and angle, and moves every tool area with it. Parts can sit anywhere on the belt.</p>
    <label class="chk"><input type="checkbox" id="pEn" ${pos.enabled ? "checked" : ""}> Enabled</label>
    <label class="chk" style="margin-left:12px"><input type="checkbox" id="pAng" ${pos.useAngle ? "checked" : ""}> Correct rotation (θ)</label>
    <hr class="sep"><div id="posInfo"></div>
    <div class="row" style="margin-top:10px"><button class="btn" id="pReg">Set current image as reference</button></div>
    <p class="desc" style="margin-top:10px">Tip: set the reference with a good part, then draw the tool areas on that same image.</p>`;
  renderPositionInfo();
  $("#pEn").onchange = e => { pos.enabled = e.target.checked; saveProg(); renderTree(); inspect(); };
  $("#pAng").onchange = e => { pos.useAngle = e.target.checked; saveProg(); renderTree(); inspect(); };
  $("#pReg").onclick = async () => {
    if (!cur) return;
    try { await flushSave(); replaceProg(await api(`/programs/${prog.id}/reference`, { method: "POST", body: { src: cur, program: prog } })); log("Position reference set", "ok"); }
    catch (e) { log("Reference: " + e.message, "ng"); }
    renderTree(); renderSettings(); inspect();
  };
}
function renderPositionInfo() {
  const box = $("#posInfo"); if (!box) return;
  const ref = prog.ref, p = last && last.pose, useA = prog.position.useAngle;
  box.innerHTML = `<div class="kv"><span>Reference</span><b>${ref ? `X${ref.cx.toFixed(1)} Y${ref.cy.toFixed(1)} θ${ref.angle.toFixed(2)}°` : "not set"}</b></div>
    <div class="kv"><span>Current part</span><b>${p ? `X${p.cx.toFixed(1)} Y${p.cy.toFixed(1)} θ${p.angle.toFixed(2)}°` : "—"}</b></div>
    <div class="kv"><span>Offset</span><b>${p && ref ? `ΔX ${(p.cx - ref.cx).toFixed(1)} ΔY ${(p.cy - ref.cy).toFixed(1)} Δθ ${(useA ? p.angle - ref.angle : 0).toFixed(2)}°` : "—"}</b></div>
    <div class="kv"><span>Part area</span><b>${p ? (p.area / prog.pxmm ** 2).toFixed(0) + " mm²" : "—"}</b></div>`;
}

function renderLibrary(el) {
  const e = images.find(x => x.src === cur);
  el.innerHTML = `<h3><i>▤</i> Part library</h3><p class="desc">Parts the <b>Part ID reader</b> can recognize, stored on the server. Register a part from the current image (whole frame).</p>
    <div class="field"><label for="libName">Part name</label><input type="text" id="libName" value="${esc(e ? e.part : "")}"></div>
    <button class="btn ok" id="libAdd">+ Register current image</button><hr class="sep">
    <div class="lib">${lib.length ? lib.map((l, i) => `<div class="lib-item" data-i="${i}"><img src="${l.thumb || ""}" alt=""><span class="nm" title="${esc(l.name)}">${esc(l.name)}</span><span class="muted score"></span><button class="btn tiny ghost" data-del="${i}" title="Remove">✕</button></div>`).join("") : '<div class="empty">Library is empty</div>'}</div>`;
  $("#libAdd").onclick = async () => {
    const name = $("#libName").value.trim();
    if (!cur || !name) return log("Enter a part name", "ng");
    try { lib = await api("/library", { method: "POST", body: { src: cur, name } }); log(`Library: registered “${name}”`, "ok"); }
    catch (err) { log("Library: " + err.message, "ng"); }
    renderTree(); renderSettings(); inspect();
  };
  el.querySelectorAll("[data-del]").forEach(b => (b.onclick = async () => {
    try { lib = await api(`/library/${b.dataset.del}`, { method: "DELETE" }); } catch (err) { log(err.message, "ng"); }
    renderTree(); renderSettings(); inspect();
  }));
  showAll();
}

function renderOutputs(el) {
  const opts = [["none", "Not used"], ["overall-ok", "Overall OK"], ["overall-ng", "Overall NG"], ...prog.tools.map((t, i) => [`tool:${i + 1}`, `Tool ${i + 1} NG: ${t.name}`])];
  el.innerHTML = `<h3><i>⇥</i> I/O assignment</h3><p class="desc">What drives each output line, for example a reject gate. The lamps in the top bar show the live state.</p>
    ${["OUT1", "OUT2", "OUT3", "OUT4"].map(k => `<div class="io-row"><b>${k}</b><select data-out="${k}">${opts.map(([v, l]) => `<option value="${v}" ${(prog.outputs || {})[k] === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></div>`).join("")}`;
  el.querySelectorAll("select[data-out]").forEach(s => (s.onchange = () => { (prog.outputs = prog.outputs || {})[s.dataset.out] = s.value; saveProg(); setOutputs(); }));
}

function renderProgramFile(el) {
  el.innerHTML = `<h3><i>⚙</i> Program file</h3><p class="desc">Programs are stored on the inspection server (<code>backend/data/programs</code>). Export one to back it up or move it to another station.</p>
    <div class="field"><label for="pgName">Program name</label><input type="text" id="pgName" value="${esc(prog.name)}"></div>
    <div class="row"><button class="btn" id="pgNew">New</button><button class="btn" id="pgDup">Duplicate</button><a class="btn" id="pgExp" href="/api/programs/${encodeURIComponent(prog.id)}/export" download>Export</a><label class="btn file">Import<input type="file" id="pgImp" accept="application/json" hidden></label></div>
    <hr class="sep"><div class="row"><button class="btn danger" id="pgDel">Delete program</button><button class="btn danger" id="pgReset">Restore factory programs</button></div>`;
  $("#pgName").onchange = e => { prog.name = e.target.value || prog.name; saveProg(); renderTree(); };
  const create = async body => {
    try { await flushSave(); const p = await api("/programs", { method: "POST", body }); progs.push(p); await loadProgram(p.id); log(`Program “${p.name}” created`, "ok"); }
    catch (err) { log(err.message, "ng"); }
  };
  $("#pgNew").onclick = () => create({ name: "New program" });
  $("#pgDup").onclick = () => create({ copy_from: prog.id });
  $("#pgImp").onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { const p = await api("/programs/import", { method: "POST", body: JSON.parse(await f.text()) }); progs.push(p); lib = await api("/library"); await loadProgram(p.id); log(`Imported “${p.name}”`, "ok"); }
    catch (err) { log("Import failed: " + err.message, "ng"); }
  };
  const confirmBtn = (id, label, fn) => { const b = $(id); b.onclick = () => { if (!b.dataset.armed) { b.dataset.armed = 1; b.textContent = label; return; } fn(); }; };
  confirmBtn("#pgDel", "Click again to delete", async () => {
    try { await api(`/programs/${prog.id}`, { method: "DELETE" }); progs = progs.filter(p => p.id !== prog.id); await loadProgram(progs[0].id); log("Program deleted"); }
    catch (err) { log(err.message, "ng"); renderSettings(); }
  });
  confirmBtn("#pgReset", "Click again: your changes are lost", async () => {
    try { progs = await api("/programs/reset", { method: "POST" }); lib = await api("/library"); await loadProgram(progs[0].id); log("Factory programs restored", "ok"); }
    catch (err) { log(err.message, "ng"); }
  });
}

/* ---------------- camera feed ---------------- */
function feedList() {
  return images.filter(e => group === "all" || e.group === group).map(e => e.src);
}
function renderStrip() {
  document.querySelectorAll("#feedSeg button").forEach(b => b.classList.toggle("on", b.dataset.g === group));
  const cam = camStatus.connected ? `<button class="th cam ${cur === "camera" ? "cur" : ""}" data-src="camera" title="Live camera ${camStatus.index}"><div style="height:64px;display:grid;place-items:center;color:#ff2fd6;font:700 12px monospace">● LIVE</div><span>● Live camera ${camStatus.index}</span></button>` : "";
  $("#strip").innerHTML = cam + images.filter(e => group === "all" || e.group === group).map(e => {
    const j = lastJudge[e.src];
    return `<button class="th ${e.src === cur ? "cur" : ""}" data-src="${esc(e.src)}" title="${esc(e.label)}${e.truth ? " · truth " + e.truth + (e.defect ? " (" + esc(e.defect) + ")" : "") : ""}"><img src="${esc(e.url)}" alt="" loading="lazy">${e.truth ? `<u>${e.truth}</u>` : ""}${j ? `<em class="${j}">${j.toUpperCase()}</em>` : ""}<span>${esc(e.label)}</span></button>`;
  }).join("");
  document.querySelectorAll("#strip .th").forEach(b => (b.onclick = () => { stopRun(); showImage(b.dataset.src, true); }));
  const c = document.querySelector("#strip .th.cur"); if (c) c.scrollIntoView({ block: "nearest", inline: "nearest" });
}
function showImage(src, record = false) {
  cur = src;
  renderStrip();
  return inspect(record);
}
document.querySelectorAll("#feedSeg button").forEach(b => (b.onclick = () => { group = b.dataset.g; renderStrip(); }));

/* ---------------- run line ---------------- */
async function startRun() {
  if (!prog || running) return;
  running = true;
  $("#runBtn").textContent = "■ Stop line"; $("#runBtn").classList.add("stop");
  $("#lBusy").className = "lamp on busy";
  while (running) {
    const t0 = performance.now();
    if (cur === "camera") await inspect(true);
    else {
      const L = feedList();
      if (!L.length) break;
      await showImage(L[(L.indexOf(cur) + 1) % L.length], true);
    }
    const wait = Math.max(0, 600 - (performance.now() - t0));
    await new Promise(r => (runTimer = setTimeout(r, wait)));
  }
  stopRun();
}
function stopRun() {
  running = false; clearTimeout(runTimer);
  $("#runBtn").textContent = "▶ Run line"; $("#runBtn").classList.remove("stop");
  $("#lBusy").className = "lamp";
}
$("#runBtn").onclick = () => (running ? stopRun() : startRun());
$("#trigBtn").onclick = () => { stopRun(); inspect(true); };

/* ---------------- program switching ---------------- */
async function loadProgram(id) {
  stopRun();
  await flushSave();
  prog = progs.find(p => p.id === id) || progs[0];
  pref("program", prog.id);
  group = LINE_GROUP[prog.line] || "all";
  const t = prog.tools.find(x => x.type !== "partid") || prog.tools[0];
  sel = t ? "tool:" + t.id : "capture";
  last = null;
  Object.keys(lastJudge).forEach(k => delete lastJudge[k]);
  renderTree(); renderSettings(); renderStrip();
  const L = feedList();
  if (cur !== "camera" && !L.includes(cur)) cur = L[0] || null;
  await showImage(cur);
  refreshStats();
}
$("#progSel").onchange = e => loadProgram(e.target.value).then(() => log(`Program loaded: ${prog.name}`));

/* ---------------- misc wiring ---------------- */
$("#addType").innerHTML = Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join("");
$("#addBtn").onclick = () => {
  if (!prog) return;
  const type = $("#addType").value, T = TYPES[type];
  const t = { id: uid(), type, name: T.label, enabled: true, follow: true, roi: { x: 200, y: 150, w: 240, h: 180 }, p: clone(T.defaults) };
  if (type === "partid") { t.roi = { x: 0, y: 0, w: W, h: H }; t.follow = false; }
  prog.tools.push(t);
  saveProg();
  select("tool:" + t.id); inspect();
  log(`Added tool “${t.name}”. Drag on the image to place its area.`);
};
document.querySelectorAll("#ovSeg button").forEach(b => (b.onclick = () => { ovMode = b.dataset.ov; document.querySelectorAll("#ovSeg button").forEach(x => x.classList.toggle("on", x === b)); draw(); }));
$("#binChk").onchange = e => { showBin = e.target.checked; inspect(); };
$("#statReset").onclick = async () => {
  const b = $("#statReset");
  if (!b.dataset.armed) { b.dataset.armed = 1; b.textContent = "Confirm"; setTimeout(() => { delete b.dataset.armed; b.textContent = "Reset"; }, 3000); return; }
  delete b.dataset.armed; b.textContent = "Reset";
  try { const r = await api(`/results?program=${encodeURIComponent(prog.id)}`, { method: "DELETE" }); log(`Deleted ${r.deleted} results`); } catch (e) { log(e.message, "ng"); }
  Object.keys(lastJudge).forEach(k => delete lastJudge[k]);
  renderStrip(); refreshStats();
};
async function addFiles(files) {
  const fd = new FormData();
  let n = 0;
  [...files].forEach(f => { if (f.type.startsWith("image/")) { fd.append("files", f); n++; } });
  if (!n) return;
  try {
    const added = await api("/upload", { method: "POST", body: fd });
    images.push(...added);
    group = "user";
    log(`Uploaded ${added.length} image(s)`, "ok");
    showImage(added[0].src);
  } catch (e) { log("Upload failed: " + e.message, "ng"); }
}
$("#fileIn").onchange = e => { addFiles(e.target.files); e.target.value = ""; };
const stage = $("#stage");
stage.addEventListener("dragover", e => { e.preventDefault(); stage.classList.add("drop"); });
stage.addEventListener("dragleave", () => stage.classList.remove("drop"));
stage.addEventListener("drop", e => { e.preventDefault(); stage.classList.remove("drop"); addFiles(e.dataTransfer.files); });
document.addEventListener("keydown", e => {
  if (e.target.matches("input, select, textarea")) return;
  const L = feedList(), k = L.indexOf(cur);
  if (e.key === "t" || e.key === "T") $("#trigBtn").click();
  else if (e.key === "r" || e.key === "R") $("#runBtn").click();
  else if (e.key === "ArrowRight" && L.length) { stopRun(); showImage(L[(k + 1) % L.length], true); }
  else if (e.key === "ArrowLeft" && L.length) { stopRun(); showImage(L[(k - 1 + L.length) % L.length], true); }
});
window.addEventListener("resize", drawTrend);
window.addEventListener("beforeunload", () => {
  // flush a pending edit so nothing is lost on reload
  if (saveTimer && prog) { clearTimeout(saveTimer); fetch(`/api/programs/${prog.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(prog), keepalive: true }); }
});

function log(msg, cls = "") {
  const li = document.createElement("li");
  li.innerHTML = `<span class="t">${new Date().toLocaleTimeString([], { hour12: false })}</span><span class="${cls}">${esc(msg)}</span>`;
  const l = $("#log"); l.prepend(li);
  while (l.children.length > 150) l.lastChild.remove();
}

/* ---------------- startup ---------------- */
async function boot() {
  renderSettings(); renderStats();
  log("Connecting to the inspection server…");
  try {
    const [h, p, im, lb, cam] = await Promise.all([api("/health"), api("/programs"), api("/images"), api("/library"), api("/camera")]);
    progs = p; images = im; lib = lb; camStatus = cam;
    log(`Server ${h.version} · OpenCV ${h.opencv} · ${progs.length} programs · ${lib.length} library parts`, "ok");
  } catch (e) {
    log("Server not reachable: " + e.message, "ng");
    setTimeout(boot, 3000);
    return;
  }
  $("#lReady").className = "lamp on ready";
  const want = pref("program");
  await loadProgram(progs.some(x => x.id === want) ? want : progs[0].id);
  log("Ready: press Run line, or pick a part in the camera feed");
}
boot();
})();
