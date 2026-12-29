# Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
# Copyright (c) Walid Boulanouar. Adapted for E.D.I.T.H. Windows OS Agent.
"""Rich completion-proof checks derived from Freefall brain/done_proof.py."""

from __future__ import annotations

import re
from typing import Any, Optional, Sequence

from done_state import check_done_against_state

_SEND_TASK = re.compile(
    r"\b(send|reply|respond|message|msg|text|dm|whatsapp|email|mail|post|tweet|comment|chat|search|find|look up)\b",
    re.I,
)
_DRAFT_ONLY = re.compile(r"\b(draft|compose|write a draft|prepare a message|don't send|do not send|without sending)\b", re.I)
_GOTO_TASK = re.compile(
    r"\b(?:go\s+to|visit|navigate\s+to|open)\b.*?(?:https?://|\b[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:/|\b))",
    re.I,
)
_TURN_ON = re.compile(r"\b(turn on|enable|switch on|activate|check|tick)\b", re.I)
_TURN_OFF = re.compile(r"\b(turn off|disable|switch off|deactivate|uncheck|untick)\b", re.I)
_PAUSE_TASK = re.compile(r"\b(pause|stop playing|mute)\b", re.I)
_PLAY_TASK = re.compile(r"\b(play|resume|unmute)\b", re.I)
_SEND_KEYS = frozenset({"enter", "return"})
_ADDRESS_HINTS = ("address", "url", "search or enter", "omnibox", "location")
_MATH_OP = re.compile(r"(-?\d+(?:\.\d+)?)\s*([+\-*/x×÷])\s*(-?\d+(?:\.\d+)?)")
_COPY_TASK = re.compile(r"\bcopy\b.*\bpaste\b", re.I)


def _el_name(el: dict[str, Any]) -> str:
    return str(el.get("label") or el.get("name") or "").strip()


def _el_val(el: dict[str, Any]) -> str:
    return str(el.get("value") or "").strip()


def _el_role(el: dict[str, Any]) -> str:
    return str(el.get("role") or "").strip().lower()


def _action_kind(act: dict[str, Any]) -> str:
    return str(act.get("action") or act.get("verb") or "").strip().lower()


def unsent_text_proof(
    task: str,
    recent_actions: Sequence[dict[str, Any]],
    rows_after: Sequence[dict[str, Any]],
) -> Optional[str]:
    """Catch send/message/search tasks where typed text is still sitting unsent in the compose box."""
    if not _SEND_TASK.search(task or "") or _DRAFT_ONLY.search(task or ""):
        return None
    typed_indices = [
        i
        for i, a in enumerate(recent_actions)
        if _action_kind(a) in ("type", "type_text", "type_element", "el_type") and str(a.get("text") or "").strip()
    ]
    if not typed_indices:
        return None
    idx = typed_indices[-1]
    last_type = recent_actions[idx]
    typed_text = str(last_type.get("text") or "").strip()
    if "\n" in typed_text or "\r" in typed_text:
        return None
    for later in recent_actions[idx + 1 :]:
        kind = _action_kind(later)
        key = str(later.get("key") or "").strip().lower()
        keys = [str(k).strip().lower() for k in (later.get("keys") or [])]
        if kind in ("click", "click_element", "double_click", "el_press"):
            return None
        if kind in ("press", "press_key") and key in _SEND_KEYS:
            return None
        if kind == "hotkey" and any(k in _SEND_KEYS for k in keys):
            return None
    needle = typed_text.casefold()
    for el in rows_after:
        if _el_role(el) in ("edit", "textbox", "searchbox", "combobox") and needle in _el_val(el).casefold():
            return f'The text typed into "{_el_name(el) or "message box"}" is still in the box: it was not sent yet.'
    return None


def sent_evidence(
    recent_actions: Sequence[dict[str, Any]],
    rows_after: Sequence[dict[str, Any]],
) -> Optional[str]:
    """Return a concise positive proof message when clicking Send dismissed the Send button / showed Undo Send."""
    for a in reversed(recent_actions):
        label = str(a.get("targetLabel") or a.get("label") or a.get("rawCommand") or "").lower()
        if _action_kind(a) in ("click", "click_element") and "send" in label:
            has_undo = any("undo send" in _el_name(r).lower() for r in rows_after)
            has_send_btn = any(_el_role(r) == "button" and _el_name(r).lower() == "send" for r in rows_after)
            if has_undo:
                return "Send was clicked and 'Undo Send' is visible."
            if not has_send_btn:
                return "Send was clicked and the Send button/compose bar cleared."
    return None


def address_not_submitted_proof(
    task: str,
    recent_actions: Sequence[dict[str, Any]],
) -> Optional[str]:
    """Catch go-to/URL tasks where the URL was typed after Ctrl+L/Alt+D/F6 or into an address bar without Enter."""
    if not _GOTO_TASK.search(task or ""):
        return None
    typed_indices = [
        i
        for i, a in enumerate(recent_actions)
        if _action_kind(a) in ("type", "type_text", "type_element") and str(a.get("text") or "").strip()
    ]
    if not typed_indices:
        return None
    i = typed_indices[-1]
    txt = str(recent_actions[i].get("text") or "")
    if "\n" in txt or "\r" in txt:
        return None
    is_addr = any(h in str(recent_actions[i].get("targetLabel") or "").lower() for h in _ADDRESS_HINTS)
    if not is_addr and i > 0:
        prev = recent_actions[i - 1]
        prev_keys = {str(k).strip().lower() for k in (prev.get("keys") or [])}
        prev_key = str(prev.get("key") or "").strip().lower()
        if prev_keys in ({"control", "l"}, {"ctrl", "l"}, {"alt", "d"}) or prev_key == "f6":
            is_addr = True
    if not is_addr:
        return None
    for later in recent_actions[i + 1 :]:
        kind = _action_kind(later)
        key = str(later.get("key") or "").strip().lower()
        if kind in ("open_url", "click", "click_element") or (kind in ("press", "press_key") and key in _SEND_KEYS):
            return None
    return "The address was typed but Enter was never pressed — the page has not been loaded."


def toggle_against_goal_proof(
    task: str,
    rows_after: Sequence[dict[str, Any]],
) -> Optional[str]:
    """Reject done if a named toggle/switch/checkbox is still in the opposite state requested."""
    want_on = bool(_TURN_ON.search(task or "")) and not bool(_TURN_OFF.search(task or ""))
    want_off = bool(_TURN_OFF.search(task or "")) and not bool(_TURN_ON.search(task or ""))
    if not (want_on or want_off):
        return None
    task_low = (task or "").lower()
    task_words = {w for w in re.findall(r"[a-z0-9]{3,}", task_low)} - {
        "turn", "switch", "enable", "disable", "open", "settings", "setting", "please", "the", "and",
    }
    if not task_words:
        return None
    for el in rows_after:
        if _el_role(el) not in ("switch", "toggle", "togglebutton", "checkbox"):
            continue
        name = _el_name(el).lower()
        if not any(w in name for w in task_words):
            continue
        val = _el_val(el).lower()
        checked = el.get("checked")
        is_on = checked is True or val in ("on", "true", "1", "checked", "enabled")
        is_off = checked is False or val in ("off", "false", "0", "unchecked", "disabled")
        if want_on and is_off:
            return f'"{_el_name(el)}" is still OFF even though you asked to turn it ON.'
        if want_off and is_on:
            return f'"{_el_name(el)}" is still ON even though you asked to turn it OFF.'
    return None


def media_against_goal_proof(
    task: str,
    rows_after: Sequence[dict[str, Any]],
) -> Optional[str]:
    """Catch pause/play tasks where the player's own button still shows the opposite state."""
    want_pause = bool(_PAUSE_TASK.search(task or ""))
    want_play = bool(_PLAY_TASK.search(task or ""))
    if want_pause == want_play:
        return None
    names = [_el_name(r).lower() for r in rows_after if _el_role(r) in ("button", "togglebutton")]
    if want_pause and any(n in ("pause", "pause playback") for n in names):
        return "Media still shows a 'Pause' button, meaning playback is still running."
    if want_play and any(n in ("play", "play playback") for n in names) and not any("pause" in n for n in names):
        return "Media still shows a 'Play' button, meaning playback has not started."
    return None


def copy_not_pasted_proof(
    task: str,
    recent_actions: Sequence[dict[str, Any]],
) -> Optional[str]:
    if not _COPY_TASK.search(task or ""):
        return None
    saw_copy = False
    saw_paste = False
    for a in recent_actions:
        keys = {str(k).strip().lower() for k in (a.get("keys") or [])}
        kind = _action_kind(a)
        if kind == "hotkey" and (keys == {"ctrl", "c"} or keys == {"control", "c"}):
            saw_copy = True
        elif kind == "hotkey" and (keys == {"ctrl", "v"} or keys == {"control", "v"}):
            if saw_copy:
                saw_paste = True
    if saw_copy and not saw_paste:
        return "Text was copied but never pasted."
    return None


def arithmetic_mismatch_proof(
    task: str,
    active_app: str,
    rows_after: Sequence[dict[str, Any]],
) -> Optional[str]:
    if "calc" not in (active_app or "").lower():
        return None
    m = _MATH_OP.search((task or "").replace(",", ""))
    if not m:
        return None
    a, op, b = float(m.group(1)), m.group(2), float(m.group(3))
    if op == "+":
        expected = a + b
    elif op == "-":
        expected = a - b
    elif op in ("*", "x", "×"):
        expected = a * b
    elif op in ("/", "÷"):
        if b == 0:
            return None
        expected = a / b
    else:
        return None
    for el in rows_after:
        raw = _el_val(el) or _el_name(el)
        if not raw:
            continue
        cleaned = re.sub(r"[^0-9.\-]", "", raw)
        if not cleaned or cleaned in ("-", "."):
            continue
        try:
            shown = float(cleaned)
        except ValueError:
            continue
        if abs(shown - expected) <= 1e-4:
            return None
    exp_str = str(int(expected)) if expected.is_integer() else f"{expected:.4g}"
    return f"Calculator display does not show the expected result ({exp_str}) yet."


def run_done_proofs(
    task: str,
    *,
    active_app: str = "",
    window_title: str = "",
    visible_text: str = "",
    elements: Sequence[dict[str, Any]] = (),
    recent_actions: Sequence[dict[str, Any]] = (),
) -> dict[str, Any]:
    """Run all state + action-sequence completion proofs before accepting `done`."""
    base = check_done_against_state(
        task,
        active_app=active_app,
        window_title=window_title,
        visible_text=visible_text,
        elements=elements,
        recent_actions=recent_actions,
    )
    if not base.get("allowed", True):
        return base

    checks: list[tuple[str, Optional[str]]] = [
        ("unsent_text", unsent_text_proof(task, recent_actions, elements)),
        ("address_not_submitted", address_not_submitted_proof(task, recent_actions)),
        ("toggle_against_goal", toggle_against_goal_proof(task, elements)),
        ("media_against_goal", media_against_goal_proof(task, elements)),
        ("copy_not_pasted", copy_not_pasted_proof(task, recent_actions)),
        ("arithmetic_mismatch", arithmetic_mismatch_proof(task, active_app, elements)),
    ]
    for code, reason in checks:
        if reason:
            return {"allowed": False, "code": code, "reason": reason}

    proof = sent_evidence(recent_actions, elements)
    return {
        "allowed": True,
        "code": None,
        "reason": proof or "All completion proofs passed.",
    }
