/* Built-in inspection programs. ROIs are in pixels of each program's master image
   (part centered at 320,240, 7.0 px/mm). At run time they follow the part through
   position adjustment. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PRESETS = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const PX = 7.0, CX = 320, CY = 240;
  // ROI from part coordinates in mm (center u,v; size w,h)
  const mmRoi = (u, v, w, h) => ({ x: Math.round(CX + (u - w / 2) * PX), y: Math.round(CY + (v - h / 2) * PX), w: Math.round(w * PX), h: Math.round(h * PX) });
  const FULL = { x: 0, y: 0, w: 640, h: 480 };

  return [
    {
      id: "mp60", name: "MP-60 Mounting plate", pxmm: PX,
      master: "production/plate_01.png",
      position: { enabled: true, mode: "blob", useAngle: true },
      outputs: { OUT1: "overall-ok", OUT2: "overall-ng", OUT3: "tool:4", OUT4: "tool:6" },
      tools: [
        { type: "partid", name: "Part ID", roi: FULL, follow: false, p: { expected: "MP-60 Mounting plate", threshold: 55 } },
        { type: "dims", name: "Outline L × W", roi: mmRoi(0, 0, 72, 52), p: { lenMin: 59.7, lenMax: 60.3, widMin: 39.7, widMax: 40.3 } },
        { type: "bore", name: "Center bore Ø14", roi: mmRoi(-8, 0, 18, 18), p: { dMin: 13.85, dMax: 14.15, roundMax: 0.3 } },
        { type: "holes", name: "Mounting holes ×4", roi: mmRoi(0, 0, 72, 52), p: { min: 4, max: 4, aMin: 15, aMax: 60 } },
        { type: "code", name: "Serial QR", roi: mmRoi(13, -2, 19, 19), p: { pattern: "^MP60-\\d{6}-\\d{4}$" } },
        { type: "defect", name: "Surface defects", roi: mmRoi(-22.5, 0, 12, 16.5), p: { sens: 28, edge: 0.8, minArea: 0.3, maxArea: 0 } },
      ],
    },
    {
      id: "sg24", name: "SG-24 Spur gear", pxmm: PX,
      master: "production/gear_01.png",
      position: { enabled: true, mode: "blob", useAngle: false },
      outputs: { OUT1: "overall-ok", OUT2: "overall-ng", OUT3: "tool:1", OUT4: "tool:4" },
      tools: [
        { type: "partid", name: "Part ID", roi: FULL, follow: false, p: { expected: "SG-24 Spur gear", threshold: 55 } },
        { type: "gear", name: "Teeth / OD", roi: mmRoi(0, 0, 56, 56), p: { teeth: 24, odMin: 47.6, odMax: 48.4, heightTol: 30 } },
        { type: "bore", name: "Bore Ø12", roi: mmRoi(0, 0, 16, 16), p: { dMin: 11.85, dMax: 12.15, roundMax: 0.3 } },
        { type: "holes", name: "Lightening holes ×6", roi: mmRoi(0, 0, 56, 56), p: { min: 6, max: 6, aMin: 12, aMax: 40 } },
        { type: "defect", name: "Cracks / defects", roi: mmRoi(0, 0, 36, 36), p: { sens: 28, edge: 0.8, minArea: 0.3, maxArea: 0 } },
      ],
    },
    {
      id: "photos", name: "Mixed hardware (photos)", pxmm: 7.0,
      master: null,
      position: { enabled: false, mode: "blob", useAngle: false },
      outputs: { OUT1: "overall-ok", OUT2: "overall-ng", OUT3: "none", OUT4: "none" },
      tools: [
        { type: "partid", name: "Part ID", roi: FULL, follow: false, p: { expected: "", threshold: 55 } },
        { type: "count", name: "Object count", roi: FULL, follow: false, p: { polarity: "dark", auto: true, level: 128, skipEdge: true, aMin: 3, aMax: 2000, min: 1, max: 99 } },
      ],
    },
  ];
});
