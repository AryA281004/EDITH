"""Priority task queue with preemption/redirect, pause/resume, and bounded history.

Derived from Freefall tasks/queue.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass, field


@dataclass
class QueuedTask:
    prompt: str
    task_id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    priority: int = 0
    created_at: float = field(default_factory=time.time)
    status: str = "queued"  # queued | active | done | cancelled


class TaskQueue:
    def __init__(self, max_history: int = 50):
        self._lock = threading.Lock()
        self._items: list[QueuedTask] = []
        self._active: QueuedTask | None = None
        self._history: deque[QueuedTask] = deque(maxlen=max_history)
        self.paused = False

    def enqueue(self, prompt: str, priority: int = 0) -> QueuedTask:
        task = QueuedTask(prompt=prompt.strip(), priority=priority)
        with self._lock:
            self._items.append(task)
            self._items.sort(key=lambda t: (-t.priority, t.created_at))
        return task

    def redirect(self, prompt: str) -> QueuedTask:
        """Cancel active + queued tasks and enqueue the new spoken command at top priority."""
        new_task = QueuedTask(prompt=prompt.strip(), priority=100)
        with self._lock:
            if self._active is not None:
                self._active.status = "cancelled"
                self._history.append(self._active)
                self._active = None
            for t in self._items:
                t.status = "cancelled"
                self._history.append(t)
            self._items.clear()
            self._items.append(new_task)
        return new_task

    def next_task(self) -> QueuedTask | None:
        with self._lock:
            if self.paused or self._active is not None or not self._items:
                return None
            task = self._items.pop(0)
            task.status = "active"
            self._active = task
            return task

    def finish_active(self, status: str = "done") -> QueuedTask | None:
        with self._lock:
            if self._active is None:
                return None
            done = self._active
            done.status = status
            self._history.append(done)
            self._active = None
            return done

    def cancel_all(self) -> int:
        with self._lock:
            count = 0
            if self._active is not None:
                self._active.status = "cancelled"
                self._history.append(self._active)
                self._active = None
                count += 1
            for t in self._items:
                t.status = "cancelled"
                self._history.append(t)
                count += 1
            self._items.clear()
            return count

    @property
    def active(self) -> QueuedTask | None:
        with self._lock:
            return self._active

    def pending_count(self) -> int:
        with self._lock:
            return len(self._items)
