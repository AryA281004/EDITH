"""Cross-app Windows completion and safety proofs derived from Freefall brain/loop.py.

Catches:
- Summaries that admit failure ("couldn't find", "failed to open", "unable to send")
- Accidental Ctrl+A + Delete/overwrite wipes when the task did not ask to replace/clear
- "Move file" tasks claiming done when Cut+Paste never ran
- Giving up "not found" without scrolling, searching, or checking another folder
- Opening a WhatsApp/chat group instead of a DM when messaging one person
- Incomplete form fills where asked fields do not match requested values
- Tab/window actions that never changed title or state
- Dead scrolls that made zero progress

Derived from Freefall brain/loop.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re
from typing import Any

from elements import element_name, element_role

_ADMITS_FAILURE_RE = re.compile(
    r"\b(?:couldn['’]?t|could\s+not|unable\s+to|failed\s+to|wasn['’]?t\s+able|"
    r"not\s+found|didn['’]?t\s+find|did\s+not\s+find|cannot\s+(?:find|open|send|locate)|"
    r"still\s+loading|no\s+results\s+found)\b",
    re.IGNORECASE,
)
_REPLACE_OR_CLEAR_RE = re.compile(
    r"\b(?:replace|overwrite|clear|erase|wipe|delete\s+all|select\s+all|empty|rewrite)\b",
    re.IGNORECASE,
)
_MOVE_TASK_RE = re.compile(r"\bmove\s+(?:the\s+|this\s+|my\s+)?(?:\w+\s+){0,3}(?:file|folder|doc|pdf|image|photo|note|video)\b|\bmove\s+\S+\.\w{2,5}\b", re.IGNORECASE)
_NOT_FOUND_RE = re.compile(r"\b(?:not\s+found|no\s+such|does\s+not\s+exist|couldn['’]?t\s+find|not\s+there)\b", re.IGNORECASE)
_MSG_GROUP_HINT_RE = re.compile(r"\b(?:group|family|team|friends|squad|all|everyone|chatroom|community|broadcast|channel)\b", re.IGNORECASE)
_MSG_PERSON_RE = re.compile(
    r"\b(?:message|msg|text|dm|whatsapp)\s+(?:to\s+)?([A-Z][a-zA-Z'\-]{1,25})\b"
)
_GROUP_WORDS_IN_LABEL = re.compile(r"\b(?:group|family|team|friends|birthday|club|channel|announcement|updates)\b|&|\band\b|,", re.IGNORECASE)


def admits_failure(summary: str, task: str = "") -> str | None:
    if not summary:
        return None
    m = _ADMITS_FAILURE_RE.search(summary)
    if not m:
        return None
    return f"your summary admits failure ({m.group(0)!r}); retry or report clearly instead of claiming done"


def select_all_wipe(task: str, lines: list[Any]) -> str | None:
    """Block claiming done after Ctrl+A followed by Delete/Backspace if task didn't ask to clear/replace."""
    if _REPLACE_OR_CLEAR_RE.search(task or ""):
        return None
    saw_select_all = False
    for r in lines or []:
        if not getattr(r, "ok", False):
            continue
        verb = getattr(r, "verb", "")
        ks = {str(k).casefold() for k in (getattr(r, "keys", ()) or ())}
        if verb in ("press", "hotkey") and ks in ({"control", "a"}, {"ctrl", "a"}, {"cmd", "a"}):
            saw_select_all = True
            continue
        if saw_select_all:
            if verb in ("press", "hotkey") and (ks & {"backspace", "delete", "forwarddelete"}):
                return "Ctrl+A followed by Delete/Backspace wiped existing text, which the task did not ask to replace"
            saw_select_all = False
    return None


def move_never_ran(task: str, lines: list[Any]) -> str | None:
    if not _MOVE_TASK_RE.search(task or ""):
        return None
    saw_cut = False
    saw_paste = False
    saw_drag = False
    for r in lines or []:
        if not getattr(r, "ok", False):
            continue
        verb = getattr(r, "verb", "")
        ks = {str(k).casefold() for k in (getattr(r, "keys", ()) or ())}
        if verb == "drag":
            saw_drag = True
        if verb in ("press", "hotkey") and ks in ({"control", "x"}, {"ctrl", "x"}):
            saw_cut = True
        if verb in ("press", "hotkey") and ks in ({"control", "v"}, {"ctrl", "v"}):
            saw_paste = True
    if saw_drag or (saw_cut and saw_paste):
        return None
    return "task asked to move a file/folder, but neither drag nor Cut (Ctrl+X) + Paste (Ctrl+V) ran"


def looked_further(lines: list[Any]) -> bool:
    for r in lines or []:
        if not getattr(r, "ok", False):
            continue
        verb = getattr(r, "verb", "")
        if verb in ("scroll", "type", "el_type", "el_press"):
            return True
    return False


def not_found_unlooked(task: str, summary: str, lines: list[Any]) -> str | None:
    if not _NOT_FOUND_RE.search(summary or ""):
        return None
    if looked_further(lines):
        return None
    return "do not report 'not found' before searching, scrolling, or checking other folders/mailboxes"


def whatsapp_dm_vs_group_guard(task: str, candidate_label: str) -> str | None:
    """Prevent clicking 'Priya's Birthday Group' when user asked to message 'Priya'."""
    if not task or not candidate_label:
        return None
    if _MSG_GROUP_HINT_RE.search(task):
        return None
    m = _MSG_PERSON_RE.search(task)
    if not m:
        return None
    person = m.group(1)
    if person.casefold() in ("and", "the", "my", "group", "whatsapp"):
        return None
    if person.casefold() not in candidate_label.casefold():
        return None
    if _GROUP_WORDS_IN_LABEL.search(candidate_label):
        return (
            f"target {candidate_label!r} looks like a group chat, not a direct message with {person!r}; "
            "pick the exact single-contact DM row instead"
        )
    return None


def form_fill_proof(
    expected_fields: dict[str, str], elements: list[dict[str, Any]]
) -> str | None:
    """Verify every expected {field_label: substring} holds its target value in elements."""
    if not expected_fields:
        return None
    for field_name, expected in expected_fields.items():
        fn = field_name.casefold().strip()
        exp = expected.casefold().strip()
        found = False
        actual = ""
        for el in elements or []:
            if not isinstance(el, dict):
                continue
            role = element_role(el).casefold()
            if role and not any(r in role for r in ("field", "edit", "text", "area", "combo", "input")):
                continue
            label = element_name(el).casefold()
            if fn in label:
                found = True
                actual = str(el.get("value") or "")
                if exp in actual.casefold():
                    break
                found = False
        if not found:
            return f"form field {field_name!r} does not contain expected value {expected!r} (got {actual!r})"
    return None


def tab_or_window_change_proof(action: str, before_title: str, after_title: str) -> str | None:
    if action in ("switch_tab", "close_tab", "next_tab", "prev_tab", "close_window"):
        if (before_title or "").strip() == (after_title or "").strip() and before_title:
            return f"{action} left the window/tab title unchanged ({before_title!r})"
    return None


def scroll_progress_proof(
    before_scroll: float | None, after_scroll: float | None, action: str
) -> str | None:
    if action != "scroll" or before_scroll is None or after_scroll is None:
        return None
    if abs(float(after_scroll) - float(before_scroll)) < 1.0:
        return "scroll made zero progress (reached boundary or non-scrollable container)"
    return None
