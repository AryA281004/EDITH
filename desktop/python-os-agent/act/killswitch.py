"""Kill switch: Esc twice within window_s or significant user mouse movement stops everything.

Derived from Freefall safety/killswitch.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import math
import threading


class KillSwitch:
    def __init__(self, window_s: float = 1.0, mouse_move_px: float = 32.0):
        self.window_s = window_s
        self.mouse_move_px = mouse_move_px
        self._last_esc: float | None = None
        self._last_agent_pos: tuple[float, float] | None = None
        self._stopped = threading.Event()
        self.reason: str | None = None

    def on_escape(self, t: float) -> bool:
        """Feed an Esc key-down timestamp (seconds). True if this triggers the stop."""
        if self._last_esc is not None and 0.0 <= t - self._last_esc <= self.window_s:
            self.trigger("Esc pressed twice")
            self._last_esc = None
            return True
        self._last_esc = t
        return False

    def record_agent_cursor(self, x: float, y: float) -> None:
        self._last_agent_pos = (float(x), float(y))

    def on_user_mouse_move(self, x: float, y: float) -> bool:
        """Stop when the pointer moves significantly away from where the agent placed it."""
        if self._last_agent_pos is None:
            return False
        dx = float(x) - self._last_agent_pos[0]
        dy = float(y) - self._last_agent_pos[1]
        if math.hypot(dx, dy) >= self.mouse_move_px:
            self.trigger("User moved the mouse")
            return True
        return False

    def trigger(self, reason: str) -> None:
        if not self._stopped.is_set():
            self.reason = reason
            self._stopped.set()

    def reset_for_new_command(self) -> None:
        """Only call when the user explicitly issues a brand-new command."""
        self._last_esc = None
        self._last_agent_pos = None
        self.reason = None
        self._stopped.clear()

    @property
    def stopped(self) -> bool:
        return self._stopped.is_set()
