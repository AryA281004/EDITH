"""Music library-first tip when playing audio.

Derived from Freefall brain/tips/music_library.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re
from typing import Any

from . import app_is

_PLAY = re.compile(r"\b(?:play|put\s+on|listen\s+to)\b", re.IGNORECASE)
NOTE = (
    'Music: to play something, check the Library first: press "Songs" (#{n}) in the sidebar '
    "before searching the store, then start a song directly."
)


def _shown(el: dict[str, Any]) -> str:
    return " ".join(
        str(el.get("value") or el.get("title") or el.get("label") or "").split()
    )


def tip(task: str, table: Any, lines: list[Any]) -> str | None:
    if not app_is(table, "music", "spotify", "media player") or not _PLAY.search(task or ""):
        return None
    n = next(
        (
            k
            for k, el in getattr(table, "elements", {}).items()
            if isinstance(el, dict) and _shown(el).casefold() == "songs"
        ),
        None,
    )
    return None if n is None else NOTE.format(n=n)
