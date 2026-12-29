"""Verify Settings toggle/dropdown values against requested goals with row hints.

Derived from Freefall brain/setting_value.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re
from typing import Any

from elements import element_name, element_role

NOT_STATE = " is not the state the task asked for"
ROW_HINT = " It is listed: press #{n} {row}, then check it reads as the task asks."

_ON_REQ = re.compile(r"\b(?:turn\s+on|enable|activate|switch\s+on|check|tick)\s+([a-z0-9 \-]{2,40})", re.I)
_OFF_REQ = re.compile(r"\b(?:turn\s+off|disable|deactivate|switch\s+off|uncheck|untick)\s+([a-z0-9 \-]{2,40})", re.I)
_ON_VALS = frozenset({"on", "true", "1", "enabled", "checked", "active", "yes"})
_OFF_VALS = frozenset({"off", "false", "0", "disabled", "unchecked", "inactive", "no"})
_TOGGLE_ROLES = frozenset({"axcheckbox", "axswitch", "axradiobutton", "checkbox", "switch", "toggle", "radio"})


def _row_text(el: dict[str, Any]) -> str:
    return element_name(el)


def rows(elements: list[dict[str, Any]]) -> list[str]:
    return [r for el in elements if (r := _row_text(el))]


def row_hint(why: str, table: dict[int, dict[str, Any]] | None) -> str:
    if not why.endswith(NOT_STATE) or not table:
        return ""
    row = why[: -len(NOT_STATE)].strip()
    hits = [n for n, el in table.items() if isinstance(el, dict) and rows([el]) == [row]]
    return ROW_HINT.format(n=hits[0], row=row) if len(hits) == 1 else ""


def toggle_mismatch(task: str, table: dict[int, dict[str, Any]] | None) -> str | None:
    """Return a refusal message when a clearly matched toggle disagrees with the task."""
    if not task or not table:
        return None
    want_on: bool | None = None
    target = ""
    if m := _ON_REQ.search(task):
        want_on = True
        target = m.group(1).strip().casefold()
    elif m := _OFF_REQ.search(task):
        want_on = False
        target = m.group(1).strip().casefold()
    if want_on is None or not target:
        return None

    t_words = {w for w in re.findall(r"[a-z0-9]+", target) if len(w) >= 2}
    if not t_words:
        return None

    for n, el in table.items():
        if not isinstance(el, dict):
            continue
        if element_role(el).casefold() not in _TOGGLE_ROLES:
            continue
        label = _row_text(el)
        l_words = {w for w in re.findall(r"[a-z0-9]+", label.casefold()) if len(w) >= 2}
        if not (t_words <= l_words or (len(t_words) >= 2 and len(t_words & l_words) >= len(t_words) - 1)):
            continue
        raw_val = str(el.get("value") if el.get("value") is not None else el.get("checked", "")).strip().casefold()
        if want_on and raw_val in _OFF_VALS:
            why = f"{label}{NOT_STATE}"
            return why + row_hint(why, table)
        if not want_on and raw_val in _ON_VALS:
            why = f"{label}{NOT_STATE}"
            return why + row_hint(why, table)
    return None
