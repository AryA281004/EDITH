"""Named-target element resolver with stemming, role boost/penalty, ordinals, and strict floor.

Derived from Freefall live/resolve.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re
from typing import Any

from elements import ElementTable, element_name, element_rect, element_role

ROLE_WORDS: dict[str, frozenset[str]] = {
    "button": frozenset({"button", "btn", "axbutton"}),
    "link": frozenset({"link", "axlink", "hyperlink"}),
    "tab": frozenset({"tab", "axtab", "tabitem"}),
    "field": frozenset({"field", "box", "input", "textbox", "edit", "axtextfield", "axtextarea", "axsearchfield"}),
    "menu": frozenset({"menu", "menuitem", "option", "axmenuitem", "axpopupbutton"}),
    "checkbox": frozenset({"checkbox", "check", "toggle", "switch", "axcheckbox", "axswitch"}),
    "row": frozenset({"row", "item", "contact", "chat", "result", "axrow", "axcell", "listitem"}),
}

ORDINALS: dict[str, int] = {
    "first": 0,
    "1st": 0,
    "second": 1,
    "2nd": 1,
    "third": 2,
    "3rd": 2,
    "fourth": 3,
    "4th": 3,
    "fifth": 4,
    "5th": 4,
    "last": -1,
}

STOP_WORDS = frozenset({"the", "a", "an", "on", "in", "at", "to", "for", "of", "my", "please", "click", "press"})
_WORD_RE = re.compile(r"[a-z0-9]+")


def stem(word: str) -> str:
    w = word.casefold()
    if len(w) > 4 and w.endswith("ing"):
        return w[:-3]
    if len(w) > 3 and w.endswith("ed"):
        return w[:-2]
    if len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
        return w[:-1]
    return w


def _reading_order(el: dict[str, Any]) -> tuple[int, int]:
    rect = element_rect(el)
    return (rect[1], rect[0]) if rect else (999999, 999999)


def resolve_element(query: str, table: ElementTable) -> tuple[int, dict[str, Any]] | None:
    raw_words = [w for w in _WORD_RE.findall((query or "").casefold()) if w not in STOP_WORDS]
    if not raw_words or not table.elements:
        return None

    ordinal: int | None = None
    role_hint: str | None = None
    q_words: list[str] = []
    for w in raw_words:
        if ordinal is None and w in ORDINALS:
            ordinal = ORDINALS[w]
            continue
        matched_role = next((rk for rk, aliases in ROLE_WORDS.items() if w in aliases), None)
        if matched_role and role_hint is None:
            role_hint = matched_role
            continue
        q_words.append(stem(w))

    min_score = 0.65 if (ordinal is None and len(q_words) >= 2) else 0.45

    scored: list[tuple[float, tuple[int, int], int, dict[str, Any]]] = []
    for n, el in table.elements.items():
        if el.get("enabled") is False:
            continue
        name = element_name(el)
        role = element_role(el).casefold()
        n_words = [stem(w) for w in _WORD_RE.findall(name.casefold())]
        if not q_words:
            # Pure ordinal/role query (e.g. "first button", "last tab")
            if role_hint and not any(a in role for a in ROLE_WORDS[role_hint]):
                continue
            scored.append((1.0, _reading_order(el), n, el))
            continue
        if not n_words:
            continue
        q_set, n_set = set(q_words), set(n_words)
        overlap = len(q_set & n_set)
        if overlap == 0:
            continue
        score = overlap / len(q_set)
        if q_set == n_set:
            score += 0.35
        if role_hint:
            if any(a in role for a in ROLE_WORDS[role_hint]):
                score += 0.25
            else:
                score -= 0.20
        if score >= min_score:
            scored.append((score, _reading_order(el), n, el))

    if not scored:
        return None

    if ordinal is not None:
        ordered = sorted(scored, key=lambda x: x[1])
        idx = ordinal if ordinal >= 0 else len(ordered) + ordinal
        if 0 <= idx < len(ordered):
            _, _, n, el = ordered[idx]
            return (n, el)
        return None

    scored.sort(key=lambda x: (-x[0], x[1], x[2]))
    _, _, n, el = scored[0]
    return (n, el)
