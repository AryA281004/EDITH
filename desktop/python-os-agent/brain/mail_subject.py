"""Guard against typing a reply/forward message into the kept Subject field.

Derived from Freefall brain/mail_subject.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re
from typing import Any

SUBJECT_TITLE = "Mail.subjectField"
_PREFIX = re.compile(r"^\s*(?:re|fwd?|aw|wg|tr|sv|vs|rv|antw)\s*:", re.IGNORECASE)
_TASK_SUBJECT = re.compile(r"\bsubject\b|\bbetreff\b|\bobjet\b|\basunto\b|\boggetto\b", re.IGNORECASE)
_TEXT_ROLES = frozenset({"AXTextField", "textfield", "AXTextArea", "textarea", "edit"})
_MOVERS = frozenset({"click", "double", "el_press", "el_focus", "press", "open", "drag"})
_KEEP_FOCUS = (frozenset({"cmd", "a"}), frozenset({"win", "a"}), frozenset({"ctrl", "a"}), frozenset({"control", "a"}))

REFUSED = (
    "{line} was not run: #{n} is the Subject field of this reply, which already holds its subject, "
    "and the task names no subject to change. Type the message into the message body instead."
)
DONE_REFUSED = (
    "You wrote done, but text typed in this task went into the Subject field of the reply (#{n}), "
    "which the task did not ask to change. Tell the user what happened instead of claiming done."
)


def is_subject(el: dict[str, Any] | None) -> bool:
    if not isinstance(el, dict):
        return False
    role = str(el.get("role") or el.get("controlType") or "")
    if role not in _TEXT_ROLES and role.casefold() not in _TEXT_ROLES:
        return False
    if SUBJECT_TITLE in (el.get("id"), el.get("title"), el.get("label")):
        return True
    name = " ".join(str(el.get("title") or el.get("label") or "").split())
    return name.casefold().rstrip(":") == "subject"


def kept_subject(el: dict[str, Any] | None, task: str) -> bool:
    if not is_subject(el) or _TASK_SUBJECT.search(task or ""):
        return False
    value = el.get("value") if isinstance(el, dict) else None
    return isinstance(value, str) and bool(_PREFIX.match(value))


def _focused_after(lines: list[Any]) -> dict[str, Any] | None:
    for r in reversed(lines):
        if not getattr(r, "ok", False):
            continue
        verb = getattr(r, "verb", "")
        if verb in ("el_focus", "el_press", "el_type"):
            return getattr(r, "element", None)
        if verb == "press" and frozenset(str(k).casefold() for k in (getattr(r, "keys", ()) or ())) in _KEEP_FOCUS:
            continue
        if verb in _MOVERS:
            return None
    return None


def typing_into(verb: str, element: dict[str, Any] | None, lines: list[Any]) -> dict[str, Any] | None:
    if verb == "el_type":
        return element
    if verb == "type":
        return _focused_after(lines)
    return None


def typed_into_subject(lines: list[Any], task: str) -> dict[str, Any] | None:
    for i, r in enumerate(lines):
        verb = getattr(r, "verb", "")
        if not getattr(r, "ok", False) or verb not in ("type", "el_type") or not str(getattr(r, "text", "") or "").strip():
            continue
        el = typing_into(verb, getattr(r, "element", None), lines[:i])
        if kept_subject(el, task):
            return el
    return None
