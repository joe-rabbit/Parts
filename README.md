# OptiSense Part Inspector

Vision inspection station for machine parts. A Python backend does all the image analysis on the
CPU with OpenCV. The browser UI is used to set up programs, draw inspection areas and monitor the line.

```
 Browser UI (frontend/)                         Inspection server (backend/)
 ─────────────────────                         ─────────────────────────────
 program tree · tool settings     HTTP/JSON     server.py    FastAPI REST API, serves the UI
 image + overlays · ROI drawing  ───────────►   cpu_render.py  OpenCV engine: capture → pose →
 results table · stats · trend   ◄───────────                  tools → judgment → rendering
 run line · I/O lamps                           storage.py   programs (JSON), part library,
                                                             results (SQLite), NG image archive
                                                camera.py    USB / industrial camera via OpenCV
```

## Run
```
start.bat                      (installs requirements if needed, then opens http://localhost:8080)
python -m backend              (same server, manual)
python -m backend --host 0.0.0.0 --port 8080   (reachable from other PCs on the network)
```
Requirements: Python 3.10+, `pip install -r backend/requirements.txt`.

## Inspection engine (`backend/cpu_render.py`)
| Tool | Method | Output |
|---|---|---|
| Position adjustment | Otsu threshold → largest part → image moments | X, Y, θ. Every tool area follows the part |
| Dimensions | `cv2.minAreaRect` on the part contour | length × width (mm) |
| Bore Ø | enclosed dark blob → equivalent Ø + least-squares circle fit | Ø, center, roundness (mm) |
| Hole count | dark blobs inside the part, size and roundness filter | count + Ø of each hole |
| Gear teeth | polar unwrap of the outline around the centroid | tooth count, missing/short teeth, OD |
| Surface defect | local-mean deviation inside the eroded part mask | scratch / dent / crack area (mm²) |
| 2D code | OpenCV QR detector (+ Aruco, 2× retry) + regex format check | decoded serial |
| Object count | threshold + connected components | count |
| Part ID / Identify / Differentiate | 32×32 NCC fingerprint + color histogram vs. registered samples | part name / score |

Accuracy on the labelled sample line: **26/26 correct verdicts**, outline 60.00 × 40.00 mm and
bore Ø14.04 mm on a nominal 60 × 40 / Ø14 part, about 20–40 ms per part.

## API (selection)
| | |
|---|---|
| `POST /api/inspect` | `{program_id, src, record}` → verdict, per-tool values, marks, frame |
| `GET/PUT/POST/DELETE /api/programs…` | program CRUD, `/export`, `/import`, `/reference`, `/autotune`, tool samples |
| `GET/POST/DELETE /api/library` | part library for the Part ID reader |
| `GET /api/results`, `/api/results.csv`, `/api/stats`, `/api/trend` | production records |
| `POST /api/upload` | add images |
| `/api/camera`, `/probe`, `/open`, `/close`, `/stream.mjpg` | live camera |

Interactive docs: http://localhost:8080/docs

## Data
Stored under `backend/data/` (created on first start, not in git): `programs/*.json`,
`library.json`, `results.sqlite`, `ng/` (annotated NG images), `uploads/`.

## Tests
```
python -m pytest backend/tests -q
```
67 tests:
- engine accuracy on every labelled image, and wrong-part rejection
- the full API, including upload, library, programs, results and path-traversal protection
- a contract check that every call the UI makes exists on the server

## Sample images
- `sample-images/production/`: 26 synthetic line images (MP-60 plate, SG-24 gear) with ground
  truth in `manifest.json`. Regenerate with `python tools/generate_parts.py`.
- `sample-images/photos/`: 15 hardware photos from Wikimedia Commons (see `CREDITS.md`).
