"""Play/Pause toggle tip preventing accidental double-toggle pauses.

Derived from Freefall brain/tips/play_pause.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re
from typing import Any

_TOGGLE = re.compile(r"^\s*(?:play|pause|play\s*/\s*pause|play\s+pause)\s*$", re.IGNORECASE)
_BUTTONS = frozenset({"axbutton", "button"})
NOTE = (
    'Play and Pause are one toggle: a second press undoes the first. You pressed "{name}": '
    "check whether media is already playing (button label or track timer) before pressing again."
)


def _name(el: dict[str, Any]) -> str:
    return " ".join(str(el.get("title") or el.get("label") or "").split())


def tip(task: str, table: Any, lines: list[Any]) -> str | None:
    for r in lines or []:
        el = getattr(r, "element", None)
        if (
            getattr(r, "ok", False)
            and getattr(r, "verb", "") == "el_press"
            and isinstance(el, dict)
            and str(el.get("role") or "").casefold() in _BUTTONS
        ):
            name = _name(el)
            if _TOGGLE.match(name):
                return NOTE.format(name=name)
    return None
