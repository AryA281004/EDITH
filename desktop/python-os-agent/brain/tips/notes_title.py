"""Notes first-line title tip so title and body live in one note.

Derived from Freefall brain/tips/notes_title.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re
from typing import Any

from . import app_is

_CALLED = re.compile(
    r"\bnote\s+(?:called|named|titled|with\s+the\s+title)\s+"
    r"(?:[\"“'‘](?P<quoted>[^\"”'’\n]{1,80})[\"”'’]|(?P<bare>[^\s,.;:!?\"“”'‘’]+(?:\s+[^\s,.;:!?\"“”'‘’]+){0,3}))",
    re.IGNORECASE,
)
_STOP = re.compile(
    r"\s+(?:and|with|that|saying|containing|listing|holding|in|on|for|to|then|from|about)\b.*$",
    re.IGNORECASE,
)
NOTE = (
    'Notes: a note\'s first line is its title. For the note called "{name}", '
    'type "{name}\\n" first, then type or paste the body on the next line in the same note.'
)


def asked_name(task: str) -> str | None:
    m = _CALLED.search(task or "")
    if m is None:
        return None
    raw = m.group("quoted") if m.group("quoted") else _STOP.sub("", m.group("bare"))
    name = " ".join(raw.split())
    return name or None


def tip(task: str, table: Any, lines: list[Any]) -> str | None:
    if not app_is(table, "notes", "notepad", "onenote", "sticky notes"):
        return None
    name = asked_name(task)
    return NOTE.format(name=name) if name else None
