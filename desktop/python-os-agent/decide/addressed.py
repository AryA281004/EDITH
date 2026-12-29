"""Determine whether a spoken utterance is addressed to E.D.I.T.H. vs ambient chatter.

Derived from Freefall decide/addressed.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re

_WAKE_RE = re.compile(r"\b(?:e\.?d\.?i\.?t\.?h|edith|hey\s+edith|ok\s+edith)\b", re.IGNORECASE)
_STOP_RE = re.compile(r"^\s*(?:stop|cancel|abort|halt|pause|wait|freeze|quit|never\s*mind)\b", re.IGNORECASE)
_COMMAND_START_RE = re.compile(
    r"^\s*(?:please\s+)?(?:open|close|click|press|type|scroll|search|find|send|message|msg|text|dm|"
    r"turn\s+(?:on|off)|enable|disable|set|play|pause|mute|unmute|volume|focus|minimize|maximize|"
    r"snap|switch|go\s+to|launch|run|calculate|copy|paste|cut|undo|redo|move|delete|reply|forward)\b",
    re.IGNORECASE,
)
_AMBIENT_RE = re.compile(
    r"^\s*(?:yeah|yep|nope|uh\s+huh|haha|lol|okay\s+bye|love\s+you|dinner|breakfast|lunch)\s*[.!]*\s*$",
    re.IGNORECASE,
)


def is_addressed(text: str, *, active_session: bool = False, wake_required: bool = False) -> bool:
    """Return True if `text` should be treated as a command for E.D.I.T.H."""
    raw = (text or "").strip()
    if not raw:
        return False
    if _STOP_RE.match(raw):
        return True
    if _WAKE_RE.search(raw):
        return True
    if wake_required and not active_session:
        return False
    if _AMBIENT_RE.match(raw):
        return False
    if active_session:
        return len(raw.split()) >= 1
    return bool(_COMMAND_START_RE.match(raw))
