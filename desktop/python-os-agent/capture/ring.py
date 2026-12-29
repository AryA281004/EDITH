"""Thread-safe ring buffer of recent frames with change tracking and asyncio waiters.

Derived from Freefall capture/ring.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import asyncio
import threading
from collections import deque
from typing import Callable

from ff_types import Frame

META_GRACE_S = 0.05


class FrameRing:
    def __init__(self, size: int = 8):
        self._frames: deque[Frame] = deque(maxlen=max(1, size))
        self._lock = threading.Lock()
        self._waiters: set[tuple[asyncio.AbstractEventLoop, asyncio.Event]] = set()
        self._seq = 0
        self.last_changed_t: float | None = None
        self.changes = 0
        self._saw_meta = False

    def push(self, frame: Frame, *, seq: int | None = None) -> Frame:
        with self._lock:
            self._seq = self._seq + 1 if seq is None else seq
            frame.seq = self._seq
            self._frames.append(frame)
            if frame.meta.get("meta_received"):
                self._saw_meta = True
            if frame.changed:
                self.last_changed_t = frame.t
                self.changes += 1
            waiters = self._take_waiters()
        self._wake(waiters)
        return frame

    def notify(self) -> None:
        with self._lock:
            if not self._saw_meta and any(f.meta.get("meta_received") for f in self._frames):
                self._saw_meta = True
            waiters = self._take_waiters()
        self._wake(waiters)

    def _take_waiters(self) -> set[tuple[asyncio.AbstractEventLoop, asyncio.Event]]:
        waiters, self._waiters = self._waiters, set()
        return waiters

    @staticmethod
    def _wake(waiters: set[tuple[asyncio.AbstractEventLoop, asyncio.Event]]) -> None:
        for loop, ready in waiters:
            try:
                loop.call_soon_threadsafe(ready.set)
            except RuntimeError:
                if not loop.is_closed():
                    raise

    def latest(self, n: int = 1) -> list[Frame]:
        with self._lock:
            return list(self._frames)[-n:] if n > 0 else []

    def newest(self) -> Frame | None:
        with self._lock:
            return self._frames[-1] if self._frames else None

    @property
    def seq(self) -> int:
        return self._seq

    def changed_after(self, t: float) -> Frame | None:
        with self._lock:
            for f in self._frames:
                if f.changed and f.t > t:
                    return f
        return None

    async def wait_for(
        self, predicate: Callable[[Frame], bool], timeout: float, poll: float | None = None
    ) -> Frame | None:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        while True:
            with self._lock:
                for f in self._frames:
                    if predicate(f):
                        return f
                remaining = deadline - loop.time()
                if remaining <= 0:
                    return None
                if poll is None:
                    ready = asyncio.Event()
                    self._waiters.add((loop, ready))
            if poll is not None:
                await asyncio.sleep(min(poll, remaining))
                continue
            try:
                await asyncio.wait_for(ready.wait(), timeout=remaining)
            except asyncio.TimeoutError:
                continue
            finally:
                with self._lock:
                    self._waiters.discard((loop, ready))
