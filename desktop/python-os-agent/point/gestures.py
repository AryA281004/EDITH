"""Overlay cursor gesture builders (spotlight, ripple, highlight_box, drag_arrow).

Derived from Freefall point/gestures.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations


def _clamp_norm(val: float) -> float:
    return round(min(1000.0, max(0.0, float(val))), 1)


def spotlight(x: float, y: float, label: str = "") -> dict:
    return {"kind": "spotlight", "x": _clamp_norm(x), "y": _clamp_norm(y), "label": (label or "")[:64]}


def ripple(x: float, y: float) -> dict:
    return {"kind": "ripple", "x": _clamp_norm(x), "y": _clamp_norm(y)}


def highlight_box(x: float, y: float, w: float, h: float, label: str = "") -> dict:
    return {
        "kind": "box",
        "x": _clamp_norm(x),
        "y": _clamp_norm(y),
        "w": _clamp_norm(w),
        "h": _clamp_norm(h),
        "label": (label or "")[:64],
    }


def drag_arrow(x1: float, y1: float, x2: float, y2: float) -> dict:
    return {
        "kind": "drag",
        "x1": _clamp_norm(x1),
        "y1": _clamp_norm(y1),
        "x2": _clamp_norm(x2),
        "y2": _clamp_norm(y2),
    }
