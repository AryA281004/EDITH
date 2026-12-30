"""Classify execution failures into typed categories with retryability advice.

Derived from Freefall decide/failure.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum


class FailureKind(str, Enum):
    STALE_TARGET = "stale_target"
    FOCUS_LOST = "focus_lost"
    COVERED = "covered"
    PERMISSION_PROMPT = "permission_prompt"
    SECURITY_BLOCK = "security_block"
    READ_ONLY = "read_only"
    DISABLED = "disabled"
    NO_EFFECT = "no_effect"
    TIMEOUT = "timeout"
    LOCK_BUSY = "lock_busy"
    UNKNOWN = "unknown"


@dataclass(frozen=True)
class FailureDiagnosis:
    kind: FailureKind
    retryable: bool
    reobserve_first: bool
    stop_batch: bool
    advice: str


def classify_failure(error_code: str, message: str = "") -> FailureDiagnosis:
    code = (error_code or "").strip().lower()
    msg = (message or "").strip().lower()
    if code == "stale_target" or "stale" in msg:
        return FailureDiagnosis(
            FailureKind.STALE_TARGET, True, True, True, "Re-observe to refresh #N handles."
        )
    if code in ("off_target_window", "background_focus") or "not in front" in msg:
        return FailureDiagnosis(
            FailureKind.FOCUS_LOST, True, True, True, "Focus the target window before retrying."
        )
    if code == "covered_by_window" or "covered" in msg:
        return FailureDiagnosis(
            FailureKind.COVERED, True, True, True, "Bring target window to front or minimize overlay."
        )
    if code == "system_prompt_in_front":
        return FailureDiagnosis(
            FailureKind.PERMISSION_PROMPT, False, False, True, "Stop and let the operator handle the OS prompt."
        )
    if code in (
        "secure_field",
        "password_field",
        "password_target",
        "excluded_app",
        "secret_exfiltration",
        "mail_subject_overwrite",
        "ps_encoded_command",
        "ps_download_exec",
        "defender_tamper",
    ):
        return FailureDiagnosis(
            FailureKind.SECURITY_BLOCK, False, False, True, "Action is hard-blocked by safety policy."
        )
    if code == "read_only_field":
        return FailureDiagnosis(
            FailureKind.READ_ONLY, False, True, True, "Select an editable field instead."
        )
    if code == "element_disabled":
        return FailureDiagnosis(
            FailureKind.DISABLED, False, True, True, "Control is disabled; complete prerequisites first."
        )
    if code == "no_effect":
        return FailureDiagnosis(
            FailureKind.NO_EFFECT, True, True, True, "Try a different control or scroll strategy."
        )
    if code == "acting_lock_busy" or "acting lock" in msg or "os input lock" in msg:
        return FailureDiagnosis(
            FailureKind.LOCK_BUSY, True, False, True, "Wait briefly for the in-flight action or close any duplicate EDITH worker."
        )
    if "timeout" in code or "timed out" in msg:
        return FailureDiagnosis(
            FailureKind.TIMEOUT, True, True, True, "Wait for settle and re-observe."
        )
    return FailureDiagnosis(
        FailureKind.UNKNOWN, True, True, True, "Re-observe fresh screen state before replanning."
    )
