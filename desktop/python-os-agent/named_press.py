"""Natural-language keyboard shortcut resolver (e.g. 'close tab' -> ('control', 'w')).

Derived from Freefall named_press.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from act.keys import normalize_chord

NAMED_SHORTCUTS: dict[str, tuple[str, ...]] = {
    "select all": ("control", "a"),
    "copy": ("control", "c"),
    "cut": ("control", "x"),
    "paste": ("control", "v"),
    "undo": ("control", "z"),
    "redo": ("control", "y"),
    "save": ("control", "s"),
    "find": ("control", "f"),
    "new tab": ("control", "t"),
    "close tab": ("control", "w"),
    "reopen tab": ("control", "shift", "t"),
    "next tab": ("control", "tab"),
    "previous tab": ("control", "shift", "tab"),
    "prev tab": ("control", "shift", "tab"),
    "refresh": ("control", "r"),
    "reload": ("control", "r"),
    "address bar": ("control", "l"),
    "focus address bar": ("control", "l"),
    "switch window": ("alt", "tab"),
    "task manager": ("control", "shift", "escape"),
    "screenshot": ("win", "shift", "s"),
    "minimize all": ("win", "d"),
    "show desktop": ("win", "d"),
    "run box": ("win", "r"),
    "enter": ("return",),
    "submit": ("return",),
    "escape": ("escape",),
    "back": ("alt", "left"),
    "forward": ("alt", "right"),
}


def resolve_named_press(phrase: str) -> tuple[str, ...] | None:
    low = (phrase or "").strip().casefold()
    for prefix in ("press ", "hit ", "tap "):
        if low.startswith(prefix):
            low = low[len(prefix) :].strip()
    if low in NAMED_SHORTCUTS:
        return NAMED_SHORTCUTS[low]
    if "+" in low or low in ("tab", "space", "home", "end", "pageup", "pagedown"):
        chord = normalize_chord(low)
        return chord or None
    return None
