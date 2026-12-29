"""Multilingual (English, Hindi, Hinglish) stop/confirm/wake keyword helpers.

Derived from Freefall audio/languages.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

STOP_WORDS_BY_LANG: dict[str, frozenset[str]] = {
    "en": frozenset({"stop", "cancel", "halt", "abort", "pause", "wait", "freeze"}),
    "hi": frozenset({"रुको", "रुक", "बंद", "रोको", "ruko", "band", "roko", "bas"}),
}

CONFIRM_WORDS_BY_LANG: dict[str, frozenset[str]] = {
    "en": frozenset({"yes", "yeah", "yep", "confirm", "approved", "go ahead", "send it", "do it"}),
    "hi": frozenset({"हाँ", "हां", "ठीक", "haan", "ha", "theek", "karo", "bhej do"}),
}

DENY_WORDS_BY_LANG: dict[str, frozenset[str]] = {
    "en": frozenset({"no", "nope", "cancel", "deny", "don't", "stop", "skip"}),
    "hi": frozenset({"नहीं", "मत", "nahi", "nahin", "mat"}),
}


def is_stop_phrase(text: str) -> bool:
    tl = (text or "").strip().casefold()
    if not tl:
        return False
    tokens = set(tl.split())
    return any(tokens & words or tl in words for words in STOP_WORDS_BY_LANG.values())


def is_confirm_phrase(text: str) -> bool:
    tl = (text or "").strip().casefold().rstrip(".!")
    return any(tl in words for words in CONFIRM_WORDS_BY_LANG.values())


def is_deny_phrase(text: str) -> bool:
    tl = (text or "").strip().casefold().rstrip(".!")
    return any(tl in words for words in DENY_WORDS_BY_LANG.values())
