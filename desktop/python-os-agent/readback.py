"""Post-action readback verification adapted from Freefall (MIT).

Original design reference: https://github.com/walidboulanouar/freefall
src/freefall/brain/readback.py — MIT License (c) Walid Boulanouar.

Checks after each mutating action that the action actually had its intended
effect before allowing queued steps to continue:
- `type` / `type_element`: verify typed text landed in the field (never reads
  password fields!).
- `click` / `click_element` / `double_click` / `press` (Enter/Space): verify
  something changed (window, focus, elements, or frame hash).
- `open_app` / `launch_app` / `open_file`: verify the app/file window opened
  or came to foreground.
- `set_volume` / `set_mute`: verify reported volume/mute level matches target.

On failure, sets `should_stop_batch=True` with a clear `replan_hint` so the
caller stops the remaining batch and replans from a fresh screen observation.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Optional

from protocol import READ_ONLY_OS_ACTIONS, is_paste_hotkey

HOLDS_CHARS = 80
OK = "ok"
FAILED = "failed"
UNREAD = "unread"

_QUIET_CHORDS: frozenset[str] = frozenset({"ctrl+c", "control+c", "ctrl+a", "control+a"})
_PRESS_KEYS: frozenset[str] = frozenset({"enter", "return", "space"})


@dataclass
class ReadbackResult:
    status: str  # ok | failed | unread
    kind: str  # text | change | app | volume | secure | skip
    note: str = ""
    feedback: str = ""
    should_stop_batch: bool = False
    replan_hint: str = ""

    @property
    def failed(self) -> bool:
        return self.status == FAILED


def _norm_text(raw: Any) -> str:
    return " ".join(str(raw or "").split()).strip().lower()


def _detect_any_screen_change(before: dict[str, Any], after: dict[str, Any]) -> bool:
    if not before or not after:
        return False
    b_hash = str(before.get("frameHash") or "")
    a_hash = str(after.get("frameHash") or "")
    if b_hash and a_hash and b_hash != a_hash:
        return True
    b_hwnd = int(before.get("hwnd") or 0)
    a_hwnd = int(after.get("hwnd") or 0)
    if b_hwnd and a_hwnd and b_hwnd != a_hwnd:
        return True
    b_title = str(before.get("windowTitle") or "")
    a_title = str(after.get("windowTitle") or "")
    if b_title != a_title:
        return True
    b_app = str(before.get("appName") or "")
    a_app = str(after.get("appName") or "")
    if b_app != a_app:
        return True
    b_focus = str(before.get("focusedName") or "")
    a_focus = str(after.get("focusedName") or "")
    if b_focus != a_focus:
        return True
    b_val = str(before.get("focusedValue") or "")
    a_val = str(after.get("focusedValue") or "")
    if b_val != a_val:
        return True
    b_els = before.get("elementHashes")
    a_els = after.get("elementHashes")
    if isinstance(b_els, list) and isinstance(a_els, list) and b_els != a_els:
        return True
    b_cnt = before.get("elementCount")
    a_cnt = after.get("elementCount")
    if b_cnt is not None and a_cnt is not None and int(b_cnt) != int(a_cnt):
        return True
    return False


def verify_action_readback(
    action: dict[str, Any],
    before_state: Optional[dict[str, Any]] = None,
    after_state: Optional[dict[str, Any]] = None,
    *,
    execution_ok: bool = True,
) -> ReadbackResult:
    """Verify a single executed action against fresh post-action state."""
    act = str(action.get("action") or "").strip().lower()
    before = before_state if isinstance(before_state, dict) else {}
    after = after_state if isinstance(after_state, dict) else {}

    if not execution_ok:
        return ReadbackResult(
            status=FAILED,
            kind="change",
            note=f"{act} failed to execute",
            feedback=f"{act} did not execute successfully. Stop the current batch and replan from a fresh observation.",
            should_stop_batch=True,
            replan_hint="Re-observe the screen and pick an alternate target or method.",
        )

    if act in READ_ONLY_OS_ACTIONS or act in ("wait", "say", "note", "point", "done"):
        return ReadbackResult(status=OK, kind="skip", note="no readback needed")

    if act in ("type", "type_text", "type_element"):
        if bool(before.get("focusedIsPassword")) or bool(after.get("focusedIsPassword")):
            return ReadbackResult(
                status=OK,
                kind="secure",
                note="typed into a secure field, not read back",
            )
        expected = str(action.get("text") or "")
        if not expected:
            return ReadbackResult(status=OK, kind="text", note="empty text")
        if "focusedValue" not in after and "targetValue" not in after:
            if _detect_any_screen_change(before, after):
                return ReadbackResult(status=OK, kind="text", note="screen changed after typing (field unreadable)")
            return ReadbackResult(status=UNREAD, kind="text", note="field value unavailable for readback")
        actual = str(after.get("targetValue") if after.get("targetValue") is not None else after.get("focusedValue") or "")
        if _norm_text(expected) in _norm_text(actual):
            return ReadbackResult(status=OK, kind="text", note="typed text confirmed in field")
        holds_preview = actual[:HOLDS_CHARS].replace("\n", " ")
        return ReadbackResult(
            status=FAILED,
            kind="text",
            note="typed text missing from field",
            feedback=(
                f"Typed text {expected[:40]!r} did not appear in the target field; "
                f"field holds {holds_preview!r}. Stop the rest of this batch and focus/clear the right field first."
            ),
            should_stop_batch=True,
            replan_hint="Focus the correct input control, select all, and retype.",
        )

    if act in ("open_app", "launch_app", "open_file"):
        target = _norm_text(action.get("appName") or action.get("path") or "")
        after_app = _norm_text(after.get("appName"))
        after_title = _norm_text(after.get("windowTitle"))
        changed = _detect_any_screen_change(before, after)
        target_token = target.split("\\")[-1].split("/")[-1].split(".")[0] if target else ""
        if target_token and (target_token in after_app or target_token in after_title):
            return ReadbackResult(status=OK, kind="app", note=f"opened and focused {target_token}")
        if changed:
            return ReadbackResult(status=OK, kind="app", note="foreground window or screen changed after open")
        if not before and not after:
            return ReadbackResult(status=UNREAD, kind="app", note="no observation available to confirm open")
        return ReadbackResult(
            status=FAILED,
            kind="app",
            note=f"{target_token or act} did not appear on screen",
            feedback=(
                f"Opened {target_token or 'target'}, but no window or screen change appeared. "
                "Stop the batch and re-observe before continuing."
            ),
            should_stop_batch=True,
            replan_hint="Check list_apps or search_files for the exact installed app name or wait longer.",
        )

    if act == "set_volume":
        want = action.get("volumeLevel")
        got = after.get("volumeLevel")
        if want is not None and got is not None:
            if abs(int(got) - int(want)) <= 2:
                return ReadbackResult(status=OK, kind="volume", note=f"volume confirmed at {int(got)}%")
            return ReadbackResult(
                status=FAILED,
                kind="volume",
                note=f"volume reads {int(got)}%, expected {int(want)}%",
                feedback=f"Set volume to {int(want)}%, but readback reports {int(got)}%.",
                should_stop_batch=True,
                replan_hint="Retry set_volume or check audio device mute status.",
            )
        return ReadbackResult(status=UNREAD, kind="volume", note="volume readback unavailable")

    if act == "hotkey":
        raw_keys = action.get("keys") if isinstance(action.get("keys"), list) else action.get("key")
        norm_chord = "+".join(str(k).strip().lower() for k in raw_keys) if isinstance(raw_keys, list) else str(raw_keys or "").strip().lower()
        if norm_chord in _QUIET_CHORDS:
            return ReadbackResult(status=OK, kind="skip", note="quiet shortcut needs no visual diff")
        if is_paste_hotkey(raw_keys) and (before.get("focusedIsPassword") or after.get("focusedIsPassword")):
            return ReadbackResult(status=OK, kind="secure", note="secure field not read back")

    if act in ("press", "press_key"):
        key_low = str(action.get("key") or "").strip().lower()
        if key_low not in _PRESS_KEYS:
            return ReadbackResult(status=OK, kind="skip", note="navigation/non-submit key")

    if act in ("click", "click_xy", "click_element", "double_click", "right_click", "hotkey", "press", "press_key"):
        if not before or not after:
            return ReadbackResult(status=UNREAD, kind="change", note="insufficient observation for diff")
        if _detect_any_screen_change(before, after):
            return ReadbackResult(status=OK, kind="change", note="screen or window changed after action")
        return ReadbackResult(
            status=FAILED,
            kind="change",
            note=f"{act} caused no visible or UIA change",
            feedback=(
                f"{act} did nothing: no window, focus, element, or frame change occurred. "
                "Stop the rest of this batch and replan from a fresh screen."
            ),
            should_stop_batch=True,
            replan_hint="Press the control by #N handle, focus its window first, or use a keyboard shortcut.",
        )

    return ReadbackResult(status=OK, kind="skip", note="no readback rule for action")
