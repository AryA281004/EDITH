"""Send back premature done claims contradicted by repeated appends or results-only summaries.

Derived from Freefall brain/done_recheck.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re
from typing import Any

SENT_BACK = 1
FEEDBACK = (
    "You wrote done, but {why}. The task asks for the thing itself: open the matching result "
    "(click it or press it), check it is the one asked for, then write done. If nothing matches, "
    "tell the user."
)

_RESULTS = re.compile(
    r"\b(?:search\s+)?results?\s+(?:are\s+|is\s+)?(?:now\s+)?(?:showing|shown|listed|displayed|visible|appear)"
    r"|\bshowing\s+(?:the\s+)?(?:search\s+)?results\b"
    r"|\b(?:list|page)\s+of\s+(?:search\s+)?results\b",
    re.IGNORECASE,
)
_ONE_THING = re.compile(
    r"^\s*(?:please\s+)?(?:find|show(?:\s+me)?|open|locate|look\s+up|go\s+to|pull\s+up)\b",
    re.IGNORECASE,
)
_SEARCH_TASK = re.compile(r"\b(?:search|searches|searching|results|list|all)\b", re.IGNORECASE)

SELECT_ALL = (
    frozenset({"cmd", "a"}),
    frozenset({"win", "a"}),
    frozenset({"control", "a"}),
    frozenset({"ctrl", "a"}),
)
TO_END = (
    frozenset({"cmd", "end"}),
    frozenset({"cmd", "down"}),
    frozenset({"control", "end"}),
    frozenset({"ctrl", "end"}),
    frozenset({"end"}),
)


def _keys(r: Any) -> frozenset[str]:
    return frozenset(str(k).casefold() for k in (getattr(r, "keys", ()) or ()))


def _appends(r: Any, turn_lines: list[Any]) -> bool:
    if getattr(r, "verb", "") != "type" or not str(getattr(r, "text", "") or "").strip():
        return False
    appending = False
    for b in turn_lines[: turn_lines.index(r)]:
        if b.verb == "press" and _keys(b) in TO_END:
            appending = True
        elif (b.verb == "press" and _keys(b) in SELECT_ALL) or b.verb in ("el_focus", "el_type"):
            appending = False
    return appending


def retyped(lines: list[Any]) -> str | None:
    ok = [r for r in lines if getattr(r, "ok", False)]
    if not ok:
        return None
    last = max(getattr(r, "turn", 0) for r in ok)
    by_turn: dict[int, list[Any]] = {}
    for r in ok:
        by_turn.setdefault(getattr(r, "turn", 0), []).append(r)
    appended: dict[str, set[int]] = {}
    for turn, turn_lines in by_turn.items():
        for r in turn_lines:
            if _appends(r, turn_lines):
                appended.setdefault(str(r.text).strip().casefold(), set()).add(turn)
    if any(last in seen and len(seen) >= 2 for seen in appended.values()):
        return "the last turn typed again what an earlier turn typed: the first try did not land"
    return None


def results_only(task: str, summary: str) -> str | None:
    if not isinstance(task, str) or not isinstance(summary, str):
        return None
    if not _ONE_THING.search(task) or _SEARCH_TASK.search(task):
        return None
    if not _RESULTS.search(summary):
        return None
    return "your summary says only the search results are showing"
