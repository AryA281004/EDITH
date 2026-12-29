# Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
# Copyright (c) Walid Boulanouar. Adapted for E.D.I.T.H. Windows OS Agent.
"""Detects OS security, UAC, firewall, and app-permission prompts so the agent stops and asks."""

from __future__ import annotations

import re
from typing import Optional

SYSTEM_PROMPT_PROCESSES: frozenset[str] = frozenset(
    {
        "consent.exe",
        "consent",
        "credentialuibroker.exe",
        "credentialuibroker",
        "smartscreen.exe",
        "smartscreen",
        "windowssecurity.exe",
        "sechealthui.exe",
        "useraccountcontrolsettings.exe",
    }
)

_PROMPT_TEXT = re.compile(
    r"\b("
    r"do you want to allow this app to make changes|"
    r"user account control|"
    r"windows protected your pc|"
    r"windows defender firewall has blocked|"
    r"windows security|"
    r"wants? to access your|"
    r"would like to access your|"
    r"would like permission to|"
    r"allow .+ to access|"
    r"permission requested|"
    r"allow this site to|"
    r"wants? to use your (?:camera|microphone|location)|"
    r"enter your (?:windows )?(?:password|pin|passkey)|"
    r"sign in with your passkey|"
    r"security alert"
    r")\b",
    re.I,
)

_PRIVACY_PANE = re.compile(
    r"\b(privacy\s*&\s*security|app permissions|let apps access|camera permissions|microphone permissions|location permissions)\b",
    re.I,
)

_KINDS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("uac", re.compile(r"\b(make changes to your device|user account control|administrator)\b", re.I)),
    ("firewall", re.compile(r"\b(firewall|private networks|public networks|inbound connection)\b", re.I)),
    ("camera", re.compile(r"\b(camera|webcam)\b", re.I)),
    ("microphone", re.compile(r"\b(microphone|mic)\b", re.I)),
    ("location", re.compile(r"\b(location|gps)\b", re.I)),
    ("notifications", re.compile(r"\b(notification|notifications)\b", re.I)),
    ("contacts", re.compile(r"\b(contacts|address book)\b", re.I)),
    ("bluetooth", re.compile(r"\b(bluetooth)\b", re.I)),
    ("local_network", re.compile(r"\b(local network|nearby devices)\b", re.I)),
    ("clipboard", re.compile(r"\b(clipboard)\b", re.I)),
    ("credentials", re.compile(r"\b(password|pin|passkey|credential|sign in)\b", re.I)),
)

_PERMISSION_WORDS = re.compile(r"\b(allow|grant|permit|permission|access|approve|authorize)\b", re.I)

_GRANT_ROLES: frozenset[str] = frozenset({"checkbox", "switch", "toggle", "togglebutton", "radiobutton"})

_GRANT_BUTTONS = re.compile(
    r"^(allow|allow once|allow while using|always allow|yes|yes, allow|ok|grant|permit|trust|run anyway|more info|continue|deny|don't allow|block|no|cancel)$",
    re.I,
)


def is_system_prompt_window(app_name: str, window_title: str = "") -> bool:
    """Return True if the foreground window is a Windows UAC / SmartScreen / Security prompt."""
    app_low = (app_name or "").strip().lower()
    if app_low in SYSTEM_PROMPT_PROCESSES or f"{app_low}.exe" in SYSTEM_PROMPT_PROCESSES:
        return True
    return prompt_text(window_title)


def prompt_text(text: str) -> bool:
    """Return True if `text` reads like an OS or browser permission/security prompt."""
    if not isinstance(text, str) or not text.strip():
        return False
    return bool(_PROMPT_TEXT.search(text.replace("\u2019", "'")[:600]))


def privacy_pane(text: str) -> bool:
    if not isinstance(text, str) or not text.strip():
        return False
    return bool(_PRIVACY_PANE.search(text[:600]))


def kind_of(text: str) -> str:
    """Classify the permission kind (uac, firewall, camera, microphone, ...), or ''."""
    if not isinstance(text, str) or not text.strip():
        return ""
    sample = text.replace("\u2019", "'")[:600]
    for kind, pattern in _KINDS:
        if pattern.search(sample):
            return kind
    return ""


def grant_control(role: str, name: str) -> bool:
    """Return True if a control can grant/deny a permission prompt."""
    if (role or "").strip().lower() in _GRANT_ROLES:
        return True
    clean = (name or "").replace("\u2019", "'").strip(" .\u2026")
    return bool(_GRANT_BUTTONS.fullmatch(clean))


def request_names(request: str, kind: str) -> bool:
    """Return True only when the user's own request explicitly mentioned this permission."""
    if not isinstance(request, str) or not request.strip():
        return False
    sample = request.replace("\u2019", "'")[:600]
    if kind:
        for k, pat in _KINDS:
            if k == kind:
                return bool(pat.search(sample))
    return bool(_PERMISSION_WORDS.search(sample))


def detect_prompt_guard(
    app_name: str,
    window_title: str,
    visible_text: str = "",
    *,
    control_role: str = "",
    control_name: str = "",
    user_task: str = "",
) -> Optional[dict[str, str]]:
    """
    Fail-closed guard: returns {errorCode, reason, kind} when acting would click
    through an OS/browser permission or UAC dialog that the user did not authorize.
    """
    blob = f"{window_title} {visible_text}".strip()
    is_sys = is_system_prompt_window(app_name, window_title) or prompt_text(blob)
    if not is_sys:
        return None
    kind = kind_of(blob) or "system"
    if grant_control(control_role, control_name) and not request_names(user_task, kind if kind != "system" else ""):
        return {
            "errorCode": "system_prompt_in_front",
            "kind": kind,
            "reason": f"A {kind.replace('_', ' ')} permission/security prompt is in front. Stop and ask the operator to handle it.",
        }
    return {
        "errorCode": "system_prompt_in_front",
        "kind": kind,
        "reason": f"A system {kind.replace('_', ' ')} prompt is in front. Wait for the operator before continuing.",
    }
