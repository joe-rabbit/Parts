"""Run the inspector: python -m backend [--host 127.0.0.1] [--port 8080]"""
import argparse

import uvicorn


def main():
    ap = argparse.ArgumentParser(description="OptiSense Part Inspector server")
    ap.add_argument("--host", default="127.0.0.1", help="use 0.0.0.0 to allow other PCs on the network")
    ap.add_argument("--port", type=int, default=8080)
    a = ap.parse_args()
    shown = "localhost" if a.host in ("127.0.0.1", "0.0.0.0") else a.host
    print(f"OptiSense Part Inspector -> http://{shown}:{a.port}/")
    uvicorn.run("backend.server:app", host=a.host, port=a.port, log_level="info")


if __name__ == "__main__":
    main()
