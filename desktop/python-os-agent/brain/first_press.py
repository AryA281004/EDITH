"""Zero-model speculative guess of the first pressable element matching a task.

Derived from Freefall brain/first_press.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re

from elements import ElementTable, element_name, element_role

MAX_CANDIDATES = 24
PRESSABLE = frozenset(
    {
        "AXButton",
        "AXCheckBox",
        "AXRadioButton",
        "AXMenuItem",
        "AXMenuButton",
        "AXPopUpButton",
        "AXLink",
        "AXDisclosureTriangle",
        "AXTab",
        "AXCell",
        "AXRow",
        "button",
        "link",
        "tab",
        "menuitem",
        "cell",
        "row",
        "checkbox",
        "radio",
        "listitem",
    }
)

_WORD = re.compile(r"\w+")
_STOP = frozenset(
    {"a", "an", "the", "to", "of", "in", "on", "for", "and", "or", "my", "this", "that", "it", "is", "be"}
)


def candidates(table: ElementTable) -> list[tuple[int, dict]]:
    out: list[tuple[int, dict]] = []
    for n, el in table.elements.items():
        if (
            element_role(el).casefold() in {r.casefold() for r in PRESSABLE}
            and el.get("enabled") is not False
            and element_name(el)
        ):
            out.append((n, el))
            if len(out) >= MAX_CANDIDATES:
                break
    return out


def words(text: str) -> set[str]:
    return {w for w in _WORD.findall((text or "").lower()) if w not in _STOP}


def guess(task: str, cands: list[tuple[int, dict]]) -> int | None:
    """Return the single candidate sharing the most words with `task`, or None on tie/miss."""
    said = words(task)
    if not said:
        return None
    scored = sorted(
        ((len(said & words(element_name(el))), n) for n, el in cands),
        reverse=True,
    )
    if not scored or scored[0][0] == 0:
        return None
    if len(scored) > 1 and scored[1][0] == scored[0][0]:
        return None
    return scored[0][1]
