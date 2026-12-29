"""Refuse early done when the planner's own last words say a step is still pending.

Derived from Freefall brain/done_plan.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re

_SENTENCE = re.compile(r"[.!?\n]+")
_CHECK = re.compile(
    r"\b(?:i(?:'ll| will)\s+(?:check|verify|confirm|look|see|make sure)"
    r"|let me\s+(?:check|verify|confirm|look|see)"
    r"|checking\s+(?:the|if|whether|to see))\b",
    re.IGNORECASE,
)
_BY_ACTION = re.compile(
    r"\b(?:by\s+(?:clicking|pressing|typing|opening|scrolling)|now\s+clicking|clicking|pressing)\b",
    re.IGNORECASE,
)
_NOT_YET = re.compile(
    r"\b(?:not\s+(?:yet|done|finished|complete|sent|saved|opened)"
    r"|still\s+(?:need(?:s)?\s+to|loading|waiting|working|open(?:ing)?)"
    r"|next\s+i(?:'ll| will)\s+\w+"
    r"|haven't\s+(?:sent|saved|clicked|typed|opened|finished|completed))\b",
    re.IGNORECASE,
)


def latest_words(replies: list[list[str]]) -> list[str]:
    """Return the most recent non-empty prose block from planner replies."""
    for prose in reversed(replies or []):
        if any(isinstance(p, str) and p.strip() for p in prose):
            return [p for p in prose if isinstance(p, str) and p.strip()]
    return []


def _looks_again(sentence: str) -> bool:
    m = _CHECK.search(sentence)
    if not m:
        return False
    return not _BY_ACTION.search(sentence[m.start() :])


def pending_step(replies: list[list[str]]) -> str | None:
    """Return reason why early done must wait, or None when words show no pending step."""
    sentences = [
        s.strip()
        for t in latest_words(replies)
        for s in _SENTENCE.split(t)
        if s.strip()
    ]
    if any(_looks_again(s) for s in sentences):
        return "the planner's last words say it will check the result first"
    if any(_NOT_YET.search(s) for s in sentences):
        return "the planner's last words say a part is not done yet"
    return None
