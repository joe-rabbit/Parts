# OptiSense Part Inspector

A browser-based vision-sensor station for machine parts: inspection programs, multiple
measurement tools per part, position tracking, OK/NG judgment, I/O outputs, statistics and trends.

```
keys/
├── frontend/              the UI (open via a local server, see below)
│   ├── index.html, style.css, app.js
│   ├── vision.js          image-analysis engine (pure JS, also runs in Node)
│   ├── presets.js         built-in inspection programs
│   ├── images.js          camera-feed image list
│   └── vendor/jsQR.js     QR decoder
├── sample-images/
│   ├── production/        26 synthetic line images (plate + gear) with known OK/NG + manifest.json
│   └── photos/            15 real hardware photos from Wikimedia Commons (+ CREDITS.md)
├── tools/generate_parts.py  regenerates production/ (python + opencv)
└── start.bat              starts the local server and opens the UI
```

## Run
Double-click `start.bat`, or run `python -m http.server 8080` in this folder and open
http://localhost:8080/frontend/. The page needs a server because browsers block pixel access to
images opened from disk.

## Built-in programs
| Program | Tools |
|---|---|
| **MP-60 Mounting plate** (60×40 mm) | Part ID · outline L×W · center bore Ø14 · 4 mounting holes · serial QR + format check · surface scratches/dents |
| **SG-24 Spur gear** (24 teeth, OD 48) | Part ID · tooth count, missing/short teeth, OD · bore Ø12 · 6 holes · cracks |
| **Mixed hardware (photos)** | Part ID across the photo library · object count |

The production images include these defects: missing hole, oversize/undersize bore, short plate,
scratch, dent, smeared QR, missing tooth, broken tooth, crack. *Agreement with ground truth* in
the statistics panel shows how many of the inspector's verdicts match the known answer (26/26 with
the built-in programs).

## Tool types
Part ID reader, Dimensions L×W (rotated rectangle), Bore Ø + roundness, Hole count, Gear teeth,
2D code reader, Surface defect, Object count, Identify (OK master), Differentiate (OK/NG).

## Using it
- **Run line** (R) cycles the camera feed; **Trigger** (T) inspects one part; ← / → step through images.
- Select a tool on the left to edit its tolerances. Drag on the image to redraw its area, drag
  inside the area to move it, or drag its corner to resize.
- **Position adjustment** finds each part's X/Y/θ. Tool areas follow the part, so parts can sit
  anywhere on the belt at any angle.
- **Calibration** sets px/mm (7.0 for the sample images) or calibrates from a part of known size.
- **I/O assignment** maps OUT1–OUT4 to overall OK/NG or to individual tool failures.
- Programs and the part library are saved in the browser; export/import them under *Program file*.
