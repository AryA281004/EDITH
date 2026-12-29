"""Tracks the window a keyboard line was planned for across clicks and in-window keys.

Derived from Freefall brain/planned_window.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from dataclasses import dataclass

from ff_types import Command

Window = tuple[int, int]  # (hwnd, pid)

IN_WINDOW_KEYS = frozenset(
    {"delete", "forwarddelete", "backspace", "left", "right", "up", "down", "home", "end", "tab"}
)
IN_WINDOW_SHORTCUTS = frozenset({"a", "c", "x", "v", "z", "l"})


def keeps_window(cmd: Command, platform: str = "windows") -> bool:
    """True when `cmd` cannot bring another window forward."""
    v, a = cmd.verb, cmd.args
    if v == "type":
        text = str(a.get("text", ""))
        return "\n" not in text and "\r" not in text
    if v == "press":
        keys = {str(k).lower() for k in a.get("keys", ())}
        mod = "cmd" if platform == "macos" else "control"
        rest = keys - {"shift"}
        if rest and rest <= IN_WINDOW_KEYS:
            return True
        if mod in keys and len(keys) == 2 and (keys - {mod}) <= IN_WINDOW_SHORTCUTS:
            return True
        return False
    if v in ("move", "scroll"):
        return True
    return v in ("wait", "say", "note", "answer", "done", "inspect", "task", "point", "el_point")


@dataclass
class Binding:
    window: Window
    replaced: bool = False


class PlannedWindow:
    def __init__(self) -> None:
        self.window: Window | None = None
        self.seen = False

    def drop(self) -> None:
        self.window = None
        self.seen = False

    def clicked(self, window: Window | None) -> None:
        self.window = window
        self.seen = False

    def look(self, front: Window | None) -> None:
        if self.window is None:
            return
        if front is not None and front == self.window:
            self.seen = True
        else:
            self.drop()

    def ran(self, cmd: Command, platform: str = "windows") -> None:
        if self.window is not None and not keeps_window(cmd, platform):
            self.drop()

    def at_prompt(self, front: Window | None, kind: str | None = None) -> Binding | None:
        if self.window is None or not self.seen or front is None:
            return None
        win = self.window
        if front[1] == win[1]:
            if kind is not None:
                return None
            if front != win:
                return Binding(win, replaced=True)
        return Binding(win)
