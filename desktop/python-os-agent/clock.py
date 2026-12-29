"""Injectable clock abstraction for deterministic testing of settle/killswitch/timeouts.

Derived from Freefall clock.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import time
from typing import Protocol


class Clock(Protocol):
    def monotonic(self) -> float: ...
    def now(self) -> float: ...


class SystemClock:
    def monotonic(self) -> float:
        return time.monotonic()

    def now(self) -> float:
        return time.time()


class FakeClock:
    def __init__(self, start: float = 0.0):
        self._t = float(start)

    def monotonic(self) -> float:
        return self._t

    def now(self) -> float:
        return self._t

    def advance(self, seconds: float) -> float:
        self._t += max(0.0, float(seconds))
        return self._t
