"""Windows File Explorer move tip (Cut Ctrl+X + Paste Ctrl+V vs Copy Ctrl+C).

Derived from Freefall brain/tips/finder_move.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re
from typing import Any

from . import app_is

_MOVE_RE = re.compile(r"\bmove\b", re.IGNORECASE)
_COPY_KEYS = frozenset({"control", "c"})
_CTRL_COPY = frozenset({"ctrl", "c"})
_CUT_KEYS = frozenset({"control", "x"})
_CTRL_CUT = frozenset({"ctrl", "x"})

NOTE = (
    "File Explorer: to move a file on Windows, use Cut (Ctrl+X) and Paste (Ctrl+V) in the destination folder, "
    "or verify and delete the source copy after Copy (Ctrl+C) + Paste (Ctrl+V)."
)


def tip(task: str, table: Any, lines: list[Any]) -> str | None:
    if not _MOVE_RE.search(task or ""):
        return None
    copied = False
    for r in lines or []:
        if not getattr(r, "ok", False) or getattr(r, "verb", "") != "press":
            continue
        ks = frozenset(str(k).casefold() for k in (getattr(r, "keys", ()) or ()))
        if ks in (_COPY_KEYS, _CTRL_COPY) and app_is(getattr(r, "table", table), "explorer", "file explorer"):
            copied = True
        elif ks in (_CUT_KEYS, _CTRL_CUT):
            copied = False
    return NOTE if copied else None
