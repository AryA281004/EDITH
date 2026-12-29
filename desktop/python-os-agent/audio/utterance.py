"""Transcript cleaning and command-completion endpointing heuristics.

Derived from Freefall audio/utterance.py & audio/endpoint.py, MIT License.
"""

from __future__ import annotations

import re

_STOP_WORDS = frozenset({"uh", "um", "er", "ah", "like", "hmm", "erm"})
_FILLER_RE = re.compile(r"\b(?:uh+|um+|er+|erm|hmm+)\b", re.IGNORECASE)
_SPACE_RE = re.compile(r"\s+")
_TRAILING_INCOMPLETE = re.compile(
    r"\b(?:and|or|but|then|to|into|from|with|for|at|on|in|by|the|a|an|that|which|saying|called|named)\s*$",
    re.IGNORECASE,
)


def clean_transcript(text: str) -> str:
    cleaned = _FILLER_RE.sub("", text or "")
    cleaned = _SPACE_RE.sub(" ", cleaned).strip()
    return cleaned


def is_complete_command(text: str) -> bool:
    """True when a spoken utterance looks syntactically finished rather than mid-sentence."""
    cleaned = clean_transcript(text).rstrip(".,!?;:")
    if not cleaned:
        return False
    words = [w for w in cleaned.casefold().split() if w not in _STOP_WORDS]
    if not words:
        return False
    if _TRAILING_INCOMPLETE.search(cleaned):
        return False
    return True
