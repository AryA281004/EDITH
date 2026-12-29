"""Windows multi-monitor geometry helpers with pure bounds calculation.

Derived from Freefall capture/displays_win.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import sys

from ff_types import DisplayGeometry


def virtual_bounds(displays: list[DisplayGeometry]) -> tuple[float, float, float, float]:
    """Compute (min_x, min_y, width, height) covering all displays."""
    if not displays:
        return (0.0, 0.0, 1920.0, 1080.0)
    min_x = min(d.x for d in displays)
    min_y = min(d.y for d in displays)
    max_x = max(d.x + d.width_pt for d in displays)
    max_y = max(d.y + d.height_pt for d in displays)
    return (min_x, min_y, max_x - min_x, max_y - min_y)


def display_for_point(
    displays: list[DisplayGeometry], x: float, y: float
) -> DisplayGeometry | None:
    for d in displays:
        if d.x <= x < d.x + d.width_pt and d.y <= y < d.y + d.height_pt:
            return d
    return None


def enumerate_displays() -> list[DisplayGeometry]:
    """Return active monitors on Windows; empty list on non-Windows platforms."""
    if sys.platform != "win32":
        return []
    try:
        import ctypes
        from ctypes import wintypes

        class MONITORINFO(ctypes.Structure):
            _fields_ = [
                ("cbSize", wintypes.DWORD),
                ("rcMonitor", wintypes.RECT),
                ("rcWork", wintypes.RECT),
                ("dwFlags", wintypes.DWORD),
            ]

        user32 = ctypes.windll.user32
        found: list[DisplayGeometry] = []
        MONITOR_ENUM_PROC = ctypes.WINFUNCTYPE(
            ctypes.c_int,
            wintypes.HMONITOR,
            wintypes.HDC,
            ctypes.POINTER(wintypes.RECT),
            wintypes.LPARAM,
        )

        def _cb(hmon, _hdc, _lprc, _data):
            info = MONITORINFO()
            info.cbSize = ctypes.sizeof(MONITORINFO)
            if user32.GetMonitorInfoW(hmon, ctypes.byref(info)):
                r = info.rcMonitor
                found.append(
                    DisplayGeometry(
                        display_id=len(found),
                        x=float(r.left),
                        y=float(r.top),
                        width_pt=float(r.right - r.left),
                        height_pt=float(r.bottom - r.top),
                        scale=1.0,
                        is_primary=bool(info.dwFlags & 1),
                    )
                )
            return 1

        user32.EnumDisplayMonitors(None, None, MONITOR_ENUM_PROC(_cb), 0)
        return found
    except Exception:
        return []
