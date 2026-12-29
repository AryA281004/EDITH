"""One-time contextual tips fired during live/planned runs when a specific app quirk occurs.

Derived from Freefall brain/tips/ (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from typing import Any


def app_is(table: Any, *names: str) -> bool:
    if table is None:
        return False
    app = str(getattr(table, "app", "") or "").casefold()
    title = str(getattr(table, "window_title", "") or "").casefold()
    return any(n.casefold() in app or n.casefold() in title for n in names if n)


def collect_tips(task: str, table: Any, lines: list[Any], seen: set[str] | None = None) -> list[str]:
    """Run all registered tip modules and return newly triggered notes (once each per task)."""
    from . import (
        explorer_move,
        mail_mailboxes,
        music_library,
        notes_title,
        play_pause,
        search_ran,
        whatsapp_msg,
    )

    modules = (
        ("whatsapp_msg", whatsapp_msg),
        ("explorer_move", explorer_move),
        ("mail_mailboxes", mail_mailboxes),
        ("music_library", music_library),
        ("notes_title", notes_title),
        ("play_pause", play_pause),
        ("search_ran", search_ran),
    )
    out: list[str] = []
    for key, mod in modules:
        if seen is not None and key in seen:
            continue
        note = mod.tip(task, table, lines)
        if note:
            out.append(note)
            if seen is not None:
                seen.add(key)
    return out
