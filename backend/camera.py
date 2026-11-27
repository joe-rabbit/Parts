"""Camera input: a USB/industrial camera through OpenCV (DirectShow on Windows).

The sensor can also inspect stored images; this module only handles live devices.
"""
from __future__ import annotations

import sys
import threading
import time

import cv2
import numpy as np

_BACKEND = cv2.CAP_DSHOW if sys.platform == "win32" else cv2.CAP_ANY


class Camera:
    def __init__(self):
        self.cap: cv2.VideoCapture | None = None
        self.index: int | None = None
        self.lock = threading.Lock()
        self.last: np.ndarray | None = None
        self.last_ts = 0.0

    def open(self, index: int, width: int = 1280, height: int = 960) -> dict:
        with self.lock:
            self._close()
            cap = cv2.VideoCapture(index, _BACKEND)
            if not cap.isOpened():
                cap.release()
                raise RuntimeError(f"Camera {index} could not be opened")
            cap.set(cv2.CAP_PROP_FRAME_WIDTH, width)
            cap.set(cv2.CAP_PROP_FRAME_HEIGHT, height)
            ok, frame = cap.read()
            if not ok or frame is None:
                cap.release()
                raise RuntimeError(f"Camera {index} opened but returned no image")
            self.cap, self.index, self.last, self.last_ts = cap, index, frame, time.time()
        return self.status()

    def _close(self):
        if self.cap is not None:
            self.cap.release()
        self.cap, self.index = None, None

    def close(self) -> dict:
        with self.lock:
            self._close()
        return self.status()

    def read(self) -> np.ndarray:
        with self.lock:
            if self.cap is None:
                raise RuntimeError("No camera connected")
            ok, frame = self.cap.read()
            if not ok or frame is None:
                raise RuntimeError("Camera read failed")
            self.last, self.last_ts = frame, time.time()
            return frame

    def status(self) -> dict:
        if self.cap is None:
            return {"connected": False, "index": None}
        return {"connected": True, "index": self.index,
                "width": int(self.cap.get(cv2.CAP_PROP_FRAME_WIDTH)), "height": int(self.cap.get(cv2.CAP_PROP_FRAME_HEIGHT))}


def probe(max_index: int = 4) -> list[int]:
    """Indices of cameras that open and deliver a frame."""
    found = []
    for i in range(max_index):
        cap = cv2.VideoCapture(i, _BACKEND)
        try:
            if cap.isOpened() and cap.read()[0]:
                found.append(i)
        finally:
            cap.release()
    return found
