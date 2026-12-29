# Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
# Copyright (c) Walid Boulanouar. Adapted for E.D.I.T.H. Windows OS Agent.
"""State-based completion guard rejecting premature `done` claims."""

from __future__ import annotations

import re
from typing import Any, Optional, Sequence


_TIMER_REQ_RE = re.compile(
    r"(?:\b(\d{1,3})\s*(min(?:ute)?s?|sec(?:ond)?s?|h(?:ou)?rs?)\b.*\btimer\b|\btimer\b.*?\b(\d{1,3})\s*(min(?:ute)?s?|sec(?:ond)?s?|h(?:ou)?rs?)\b)",
    re.I,
)
_MMSS_RE = re.compile(r"\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b")
_GLUED_DECIMAL_RE = re.compile(r"\b\d+\.\d+\.\d+\b")
_REPLY_SUBJECT_RE = re.compile(r"^\s*(re|fwd|fw)\s*:", re.I)


def _requested_timer_seconds(task: str) -> Optional[int]:
    m = _TIMER_REQ_RE.search(task or "")
    if not m:
        return None
    n = int(m.group(1) or m.group(3))
    unit = (m.group(2) or m.group(4)).lower()
    if unit.startswith("h"):
        return n * 3600
    if unit.startswith("m"):
        return n * 60
    return n


def _element_blob(el: dict[str, Any]) -> str:
    return " ".join(
        str(el.get(k) or "") for k in ("role", "name", "label", "value", "windowTitle", "appName")
    ).strip()


def check_done_against_state(
    task: str,
    *,
    active_app: str = "",
    window_title: str = "",
    visible_text: str = "",
    elements: Sequence[dict[str, Any]] = (),
    recent_actions: Sequence[dict[str, Any]] = (),
) -> dict[str, Any]:
    """
    Validate a proposed `done` claim against fresh UI state.
    Returns {"allowed": bool, "reason": str, "code": Optional[str]}.
    """
    t = (task or "").strip()
    t_low = t.lower()
    app_low = (active_app or "").lower()
    title_low = (window_title or "").lower()
    all_text = " ".join(
        [window_title or "", visible_text or ""] + [_element_blob(e) for e in elements]
    )
    all_low = all_text.lower()

    # 1. Timer duration mismatch (e.g., user asked for 5-min timer, UI shows 10:00 or 0:00).
    req_sec = _requested_timer_seconds(t)
    if req_sec is not None and any(k in app_low or k in title_low for k in ("clock", "timer", "alarm")):
        found_secs: list[int] = []
        for m in _MMSS_RE.finditer(all_text):
            if m.group(3) is not None:
                found_secs.append(int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3)))
            else:
                found_secs.append(int(m.group(1)) * 60 + int(m.group(2)))
        if found_secs:
            # Allow a running countdown that is <= requested duration and >= 0, reject larger or mismatched >15s.
            within_range = any(0 < s <= req_sec + 5 for s in found_secs)
            exact_or_started = any(abs(s - req_sec) <= 15 or (0 < s < req_sec) for s in found_secs)
            if not (within_range and exact_or_started):
                return {
                    "allowed": False,
                    "code": "timer_mismatch",
                    "reason": f"Timer display does not match the requested {req_sec}s timer yet.",
                }

    # 2. Settings left on search-results screen without opening the target pane.
    if ("setting" in t_low or "systemsettings" in app_low) and any(
        k in t_low for k in ("turn on", "turn off", "enable", "disable", "toggle", "set ", "change ")
    ):
        if "search results" in all_low and not any(
            str(e.get("role") or "").lower() in ("switch", "toggle", "checkbox", "radiobutton")
            for e in elements
        ):
            return {
                "allowed": False,
                "code": "settings_search_only",
                "reason": "Settings is still on search results rather than the target toggle pane.",
            }

    # 3. Reminders / To-Do requested scheduled item, count is still 0.
    if any(k in t_low for k in ("remind", "reminder")) and re.search(
        r"\b(scheduled|0 scheduled|no reminders)\b", all_low
    ):
        if "0 scheduled" in all_low or "no reminders" in all_low:
            return {
                "allowed": False,
                "code": "reminder_count_zero",
                "reason": "Reminders still shows 0 scheduled items.",
            }

    # 4. Calendar creation popover still open / unsaved.
    if any(k in t_low for k in ("calendar", "event", "meeting", "schedule")) and any(
        k in t_low for k in ("add", "create", "schedule", "book")
    ):
        has_popover_save = any(
            str(e.get("role") or "").lower() == "button"
            and re.search(r"\b(save event|create event|save)\b", str(e.get("label") or e.get("name") or ""), re.I)
            for e in elements
        )
        has_title_field = any(
            str(e.get("role") or "").lower() in ("edit", "textbox")
            and re.search(r"\b(event title|new event|add title)\b", str(e.get("label") or e.get("name") or ""), re.I)
            for e in elements
        )
        if has_popover_save and has_title_field:
            return {
                "allowed": False,
                "code": "calendar_popover_open",
                "reason": "Calendar event popover is still open — save/confirm the event before finishing.",
            }

    # 5. Glued typed text (e.g., "0.01.0" inside a numeric/calculator/input field).
    for act in recent_actions:
        typed = str(act.get("text") or "")
        if typed and "." in typed:
            for el in elements:
                val = str(el.get("value") or el.get("name") or "")
                if _GLUED_DECIMAL_RE.search(val) and not _GLUED_DECIMAL_RE.search(typed):
                    return {
                        "allowed": False,
                        "code": "glued_typed_text",
                        "reason": f"Field value '{val[:40]}' looks glued/concatenated instead of '{typed[:40]}'.",
                    }

    # 6. Email reply body accidentally typed into the `Re:` / `Fwd:` Subject line.
    if any(k in t_low for k in ("reply", "email", "mail", "respond")):
        for el in elements:
            label = str(el.get("label") or el.get("name") or "").lower()
            val = str(el.get("value") or "")
            if "subject" in label and _REPLY_SUBJECT_RE.match(val) and len(val) > 85:
                return {
                    "allowed": False,
                    "code": "reply_in_subject",
                    "reason": "Reply body appears to have been typed into the email Subject field.",
                }

    return {"allowed": True, "code": None, "reason": "State checks passed."}
