"""Bounded task activity ring recording redacted actions and stage timings.

Derived from Freefall activity.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import threading
import time
from collections import deque
from dataclasses import dataclass

from safety.redact import redact


@dataclass(frozen=True)
class ActivityEntry:
    ts: float
    kind: str
    summary: str
    duration_ms: float = 0.0


class ActivityLog:
    def __init__(self, maxlen: int = 200):
        self._items: deque[ActivityEntry] = deque(maxlen=max(1, maxlen))
        self._lock = threading.Lock()

    def record(self, kind: str, summary: str, duration_ms: float = 0.0) -> ActivityEntry:
        entry = ActivityEntry(
            ts=time.time(),
            kind=(kind or "event")[:32],
            summary=redact(summary or "")[:200],
            duration_ms=max(0.0, float(duration_ms)),
        )
        with self._lock:
            self._items.append(entry)
        return entry

    def recent(self, n: int = 20) -> list[ActivityEntry]:
        with self._lock:
            return list(self._items)[-max(0, n) :]

    def clear(self) -> None:
        with self._lock:
            self._items.clear()
