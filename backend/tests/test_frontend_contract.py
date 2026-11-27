"""Every API call the web client makes must exist on the server with that HTTP method."""
import re
from pathlib import Path

from starlette.routing import Route

from backend.server import app

APP_JS = (Path(__file__).resolve().parents[2] / "frontend" / "app.js").read_text(encoding="utf-8")


def server_routes():
    out = []
    for r in app.routes:
        if isinstance(r, Route) and r.path.startswith("/api"):
            pat = "^" + re.sub(r"\{[^}]+\}", "[^/]+", r.path) + "$"
            out.append((re.compile(pat), r.methods))
    return out


def client_calls():
    calls = []
    # api(`/programs/${prog.id}`, { method: "PUT", ... })  or  api("/health")
    for m in re.finditer(r'api\(\s*([`"])(/[^`"]*)\1\s*(?:,\s*\{([^}]*))?', APP_JS):
        path = re.sub(r"\$\{[^}]+\}", "X", m.group(2)).split("?")[0]
        meth = re.search(r'method:\s*"(\w+)"', m.group(3) or "")
        calls.append(("/api" + path, meth.group(1) if meth else "GET"))
    # plain links like href="/api/results.csv?..." or `/api/programs/${...}/export`
    for m in re.finditer(r'["`](/api/[^"`?]+)', APP_JS):
        calls.append((re.sub(r"\$\{[^}]+\}", "X", m.group(1)), "GET"))
    return calls


def test_client_calls_exist():
    routes = server_routes()
    calls = client_calls()
    assert len(calls) > 15
    missing = [(p, m) for p, m in calls if not any(rx.match(p) and m in methods for rx, methods in routes)]
    assert not missing, missing


def test_index_loads_only_app_js():
    html = (Path(__file__).resolve().parents[2] / "frontend" / "index.html").read_text(encoding="utf-8")
    assert re.findall(r'<script src="([^"]+)"', html) == ["app.js"]
