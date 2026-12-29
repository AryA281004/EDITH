from __future__ import annotations

import platform
import time
from typing import Any


class StubOsEngine:
    """Non-Windows fallback engine so protocol and stdio round-trips can be verified on Linux/macOS."""

    ENGINE_NAME = "python_stub_non_windows"

    def observe(self, payload: dict[str, Any]) -> dict[str, Any]:
        t0 = time.perf_counter_ns()
        return {
            "ok": True,
            "engine": self.ENGINE_NAME,
            "activeApp": {
                "hwnd": 0,
                "appName": platform.system() or "Desktop",
                "windowTitle": "Desktop (Non-Windows Host)",
                "pid": 0,
            },
            "excluded": False,
            "viewport": {"width": 1280, "height": 720},
            "monitors": [
                {
                    "id": "mon-1",
                    "name": "Primary Display",
                    "x": 0,
                    "y": 0,
                    "width": 1280,
                    "height": 720,
                    "primary": True,
                    "workArea": {"x": 0, "y": 0, "width": 1280, "height": 680},
                }
            ],
            "windows": [],
            "elements": [],
            "frameChanged": False,
            "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
        }

    def release_all(self) -> dict[str, Any]:
        return {
            "ok": True,
            "engine": self.ENGINE_NAME,
            "message": "Stub release_all completed (non-Windows host).",
            "durationUs": 10,
        }

    def sync_mode(self, payload: dict[str, Any]) -> dict[str, Any]:
        drive = payload.get("mode") == "drive" or bool(payload.get("driveActive"))
        return {
            "ok": True,
            "engine": self.ENGINE_NAME,
            "message": f"Stub sync_mode (drive={str(drive).lower()}).",
            "durationUs": 10,
        }

    def cancel_pending(self) -> dict[str, Any]:
        return {
            "ok": True,
            "engine": self.ENGINE_NAME,
            "message": "Stub cancel_pending completed.",
            "durationUs": 10,
        }

    def execute_action(self, payload: dict[str, Any]) -> dict[str, Any]:
        act = str(payload.get("action") or "")
        return {
            "ok": False,
            "engine": self.ENGINE_NAME,
            "message": f"Native OS action '{act}' requires Windows (current host: {platform.system()}).",
            "durationUs": 10,
        }
