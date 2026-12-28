"""
Windows Desktop Screen Capture Module (Desktop Duplication via dxcam, mss fallback).
Supports:
- Multi-monitor enumeration
- Change-gated frame hashing (skips unchanged frames)
- Downscaling before base64 JPEG encoding
- Foreground window / process detection (Win32)
- Excluded-app privacy blocking & single-app cropping
"""

from __future__ import annotations

import base64
import ctypes
import hashlib
import io
import os
import sys
from typing import Any, Dict, List, Optional, Tuple

from PIL import Image

try:
    import mss  # type: ignore
except ImportError:
    mss = None

try:
    import dxcam  # type: ignore
except ImportError:
    dxcam = None


def get_active_window_info() -> Dict[str, Any]:
    """Returns active app name, window title, process ID, and bounding rect on Windows."""
    if sys.platform != "win32":
        return {"appName": "NonWindows", "windowTitle": "", "processId": 0, "rect": None}

    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32
    hwnd = user32.GetForegroundWindow()
    if not hwnd:
        return {"appName": "Desktop", "windowTitle": "Desktop", "processId": 0, "rect": None}

    length = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buf, length + 1)
    title = buf.value or ""

    pid = ctypes.c_ulong(0)
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    app_name = title

    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    hproc = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
    if hproc:
        try:
            exe_buf = ctypes.create_unicode_buffer(512)
            size = ctypes.c_ulong(512)
            if kernel32.QueryFullProcessImageNameW(hproc, 0, exe_buf, ctypes.byref(size)):
                app_name = os.path.basename(exe_buf.value).replace(".exe", "")
        finally:
            kernel32.CloseHandle(hproc)

    class RECT(ctypes.Structure):
        _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]

    rect = RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(rect))
    return {
        "appName": app_name,
        "windowTitle": title,
        "processId": int(pid.value),
        "rect": {
            "x": int(rect.left),
            "y": int(rect.top),
            "w": max(1, int(rect.right - rect.left)),
            "h": max(1, int(rect.bottom - rect.top)),
        },
    }


def is_app_excluded(app_name: str, window_title: str, excluded_apps: List[str]) -> bool:
    hay = f"{app_name} {window_title}".lower()
    return any(ex.strip().lower() in hay for ex in excluded_apps if ex.strip())


def list_monitors() -> List[Dict[str, Any]]:
    if mss is None:
        return [{"id": "monitor-1", "name": "Primary", "width": 1920, "height": 1080, "primary": True, "x": 0, "y": 0}]
    with mss.mss() as sct:
        out: List[Dict[str, Any]] = []
        for idx, mon in enumerate(sct.monitors[1:], start=1):
            out.append({
                "id": f"monitor-{idx}",
                "name": f"Display {idx}",
                "width": int(mon["width"]),
                "height": int(mon["height"]),
                "primary": idx == 1,
                "x": int(mon["left"]),
                "y": int(mon["top"]),
            })
        return out


class DesktopCapturer:
    def __init__(self, max_width: int = 1280, quality: int = 68) -> None:
        self.max_width = max_width
        self.quality = quality
        self.last_sig: Optional[str] = None
        self._dx = None
        if sys.platform == "win32" and dxcam is not None:
            try:
                self._dx = dxcam.create(output_color="RGB")
            except Exception:
                self._dx = None

    def capture(
        self,
        monitor_index: int = 1,
        capture_scope: str = "whole_screen",
        excluded_apps: Optional[List[str]] = None,
        change_threshold: float = 0.04,
    ) -> Tuple[Optional[Dict[str, Any]], bool]:
        """Captures desktop frame. Returns (observation_fragment, changed)."""
        excluded = excluded_apps or ["1password", "bitwarden", "keepass", "lastpass", "dashlane"]
        active = get_active_window_info()

        if is_app_excluded(active.get("appName", ""), active.get("windowTitle", ""), excluded):
            return {
                "blockedByPrivacy": True,
                "activeApp": {"appName": active["appName"], "windowTitle": "[Excluded Private App]"},
                "screenshotDataUrl": None,
                "frameHash": "privacy-blocked",
                "viewport": {"width": 1, "height": 1},
            }, True

        img: Optional[Image.Image] = None
        offset_x = 0
        offset_y = 0

        if capture_scope == "single_app" and active.get("rect") and mss is not None:
            r = active["rect"]
            with mss.mss() as sct:
                shot = sct.grab({"left": r["x"], "top": r["y"], "width": r["w"], "height": r["h"]})
                img = Image.frombytes("RGB", shot.size, shot.rgb)
                offset_x, offset_y = r["x"], r["y"]
        elif self._dx is not None:
            frame = self._dx.grab()
            if frame is not None:
                img = Image.fromarray(frame)

        if img is None and mss is not None:
            with mss.mss() as sct:
                idx = min(max(1, monitor_index), len(sct.monitors) - 1)
                mon = sct.monitors[idx]
                shot = sct.grab(mon)
                img = Image.frombytes("RGB", shot.size, shot.rgb)
                offset_x, offset_y = int(mon["left"]), int(mon["top"])

        if img is None:
            return None, False

        orig_w, orig_h = img.size
        thumb = img.resize((32, 18)).convert("L")
        sig = hashlib.sha256(thumb.tobytes()).hexdigest()
        changed = sig != self.last_sig
        self.last_sig = sig

        if not changed and change_threshold > 0:
            return None, False

        if orig_w > self.max_width:
            ratio = self.max_width / float(orig_w)
            img = img.resize((self.max_width, max(1, int(orig_h * ratio))), Image.LANCZOS)

        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=self.quality)
        data_url = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")

        return {
            "activeApp": {
                "appName": active["appName"],
                "windowTitle": active["windowTitle"],
                "processId": active["processId"],
            },
            "viewport": {
                "width": orig_w,
                "height": orig_h,
                "monitorId": f"monitor-{monitor_index}",
                "offsetX": offset_x,
                "offsetY": offset_y,
            },
            "screenshotDataUrl": data_url,
            "frameHash": sig[:32],
            "changedFromPrevious": changed,
        }, True
