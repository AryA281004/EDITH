"""Strict JSON wire serializer for overlay pointer annotations.

Derived from Freefall point/wire.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import json
import time

from safety.redact import redact


def encode_overlay_event(gesture: dict, status: str = "", *, mode: str = "dry_run") -> str:
    safe_status = redact((status or "").strip())[:72]
    safe_gesture = dict(gesture or {})
    if "label" in safe_gesture and isinstance(safe_gesture["label"], str):
        safe_gesture["label"] = redact(safe_gesture["label"])[:64]
    payload = {
        "type": "overlay_point",
        "ts": int(time.time() * 1000),
        "mode": mode,
        "status": safe_status,
        "gesture": safe_gesture,
    }
    return json.dumps(payload, separators=(",", ":"))
