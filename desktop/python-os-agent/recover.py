# Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
# Copyright (c) Walid Boulanouar. Adapted for E.D.I.T.H. Windows OS Agent.
"""No-progress recovery tracker producing actionable hints instead of blind retries."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional


def _normalize_sig(action: str, target: str = "", text: str = "") -> str:
    return "|".join(
        [
            (action or "").strip().lower(),
            (target or "").strip().lower(),
            (text or "").strip().lower()[:64],
        ]
    )


def format_recovery_hint(
    action: str,
    *,
    error_code: Optional[str] = None,
    repeats: int = 1,
    reason: str = "",
) -> str:
    """Return a concise, reason-giving recovery instruction for the planner."""
    code = (error_code or "").strip().lower()
    if code == "stale_target":
        return (
            "Target element went stale before execution. Call observe to refresh #N handles "
            "and pick the updated control."
        )
    if code == "off_target_window":
        return (
            "Target window is not in the foreground. Focus the intended window first before acting."
        )
    if code == "covered_by_window":
        return (
            "Another window is covering the target control. Minimize/move the covering window "
            "or focus the target app first."
        )
    if code == "system_prompt_in_front":
        return (
            "A system security or UAC prompt is in front. Stop and ask the operator to handle it."
        )
    if code == "read_only_field":
        return "That field is read-only. Pick an editable input instead of retrying."
    if code == "element_disabled":
        return "That control is disabled. Check prerequisites (form fields/selection) first."
    if code == "background_focus":
        return "Background focus failed. Try Drive mode or focus the target window directly."
    if code == "acting_lock_busy":
        return (
            "The OS input lock was briefly busy (another action or lingering EDITH worker). "
            "Wait a moment and retry, or close any extra EDITH/Python agent process."
        )
    if code == "secure_field":
        return "Password/credential fields are strictly blocked. Ask the operator to enter it."
    if code == "type_too_long":
        return "Text exceeded the 1,000-character single-type cap. Split it into smaller chunks."
    if code == "type_not_delivered":
        return (
            "Typed text did not appear in the target field. Confirm focus inside an editable "
            "input before typing again."
        )
    detail = f" ({reason})" if reason else ""
    if repeats >= 2:
        return (
            f"Action '{action}' failed {repeats} times without screen progress{detail}. "
            "Do not repeat it identically — choose a different control, scroll, or focus strategy."
        )
    return f"Action '{action}' did not produce a verified change{detail}. Replan from the fresh screen."


def should_skip_failed_line(error_code: Optional[str]) -> bool:
    """Return True when the remaining lines of a streamed batch must be dropped."""
    code = (error_code or "").strip().lower()
    if not code:
        return True
    # All typed client failures abort the remaining batch so the agent replans cleanly.
    return True


@dataclass
class RecoveryTracker:
    """Tracks repeated action failures and emits escalating recovery hints."""

    max_same_attempts: int = 2
    _counts: dict[str, int] = field(default_factory=dict)
    _last_sig: Optional[str] = None
    _consecutive_no_progress: int = 0

    def reset(self) -> None:
        self._counts.clear()
        self._last_sig = None
        self._consecutive_no_progress = 0

    def record_success(self) -> None:
        self._counts.clear()
        self._last_sig = None
        self._consecutive_no_progress = 0

    def record_failure(
        self,
        action: str,
        *,
        target: str = "",
        text: str = "",
        error_code: Optional[str] = None,
        reason: str = "",
    ) -> dict[str, object]:
        sig = _normalize_sig(action, target, text)
        count = self._counts.get(sig, 0) + 1
        self._counts[sig] = count
        if self._last_sig == sig:
            self._consecutive_no_progress += 1
        else:
            self._last_sig = sig
            self._consecutive_no_progress = 1

        stuck = count >= max(2, int(self.max_same_attempts))
        hint = format_recovery_hint(
            action,
            error_code=error_code,
            repeats=count,
            reason=reason,
        )
        return {
            "signature": sig,
            "attempts": count,
            "consecutiveNoProgress": self._consecutive_no_progress,
            "stuck": stuck,
            "skipRemainingBatch": should_skip_failed_line(error_code),
            "hint": hint,
        }
