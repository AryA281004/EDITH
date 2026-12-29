"""Unified fail-closed pre-action safety gate (Freefall+ hardened for Windows).

Enforces:
- Excluded apps & password/credential field blocking
- Mail Subject overwrite blocking (Re:/Fwd:)
- Obfuscated Windows/POSIX shell command blocking & approval (shell_safety)
- Dangerous URL scheme, punycode, executable download, sensitive domain checks (url_safety)
- Untrusted screen-text prompt-injection flagging (prompt_firewall)
- Secret/API-key/card paste exfiltration blocking into browsers & messaging apps
- Outbound Send / Enter-in-compose-box approval gating
- Protected Windows OS system items (system_items)
- Safe batch splitting so risky actions never hide behind harmless clicks

Derived from Freefall safety/gate.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from brain.mail_subject import kept_subject
from .prompt_firewall import scan_screen_injection
from .redact import redact
from .shell_safety import classify_shell_command
from .system_items import classify_system_item
from .url_safety import classify_urls_in_text

_RISKY_ACTIONS = re.compile(
    r"\b(?:send|submit|post|publish|reply|forward|delete|remove|trash|erase|"
    r"buy|purchase|checkout|check\s+out|order|pay|payment|transfer|wire|confirm\s+order|uninstall)\b",
    re.IGNORECASE,
)
_PASSWORD_HINT = re.compile(r"\b(?:password|passwd|passcode|pin|otp|cvv|card\s+number|ssn)\b", re.IGNORECASE)
_EXCLUDED_APPS = frozenset(
    {"keepass", "1password", "bitwarden", "dashlane", "lastpass", "credential manager", "vault"}
)
_MSG_OR_BROWSER_APPS = frozenset(
    {
        "whatsapp",
        "telegram",
        "discord",
        "slack",
        "teams",
        "outlook",
        "mail",
        "chrome",
        "edge",
        "firefox",
        "brave",
        "opera",
    }
)
_COMPOSE_HINT = re.compile(r"\b(?:type\s+a\s+message|message|compose|reply|comment|chat)\b", re.IGNORECASE)
_SHELL_APPS = frozenset({"powershell", "pwsh", "cmd", "command prompt", "terminal", "windows terminal", "bash", "wsl"})


@dataclass(frozen=True)
class GateDecision:
    decision: str  # "allow" | "approve" | "block"
    code: str
    reason: str
    risk_score: int = 0  # 0..100


class SafetyGate:
    def __init__(self, excluded_apps: frozenset[str] | None = None):
        self.excluded_apps = excluded_apps or _EXCLUDED_APPS

    def evaluate(
        self,
        *,
        action: str,
        task: str = "",
        app: str = "",
        target_label: str = "",
        text: str = "",
        keys: tuple[str, ...] | list[str] = (),
        element: dict[str, Any] | None = None,
        screen_text: str = "",
    ) -> GateDecision:
        app_l = (app or "").casefold()
        if any(ex in app_l for ex in self.excluded_apps):
            return GateDecision("block", "excluded_app", f"Blocked inside protected app {app!r}.", 100)

        # Element-level hard protections
        if isinstance(element, dict):
            if (
                element.get("isPassword")
                or element.get("password")
                or str(element.get("role") or "").casefold() == "password"
            ):
                return GateDecision("block", "password_field", "Blocked input into a password field.", 100)
            if action in ("type", "el_type", "type_element", "paste") and kept_subject(element, task):
                return GateDecision(
                    "block",
                    "mail_subject_overwrite",
                    "Refused typing message text into a reply/forward Subject field.",
                    90,
                )

        if action in ("type", "el_type", "type_element", "paste") and _PASSWORD_HINT.search(target_label):
            return GateDecision("block", "password_target", "Blocked typing/pasting into a credential target.", 100)

        # Secret/card exfiltration guard for browsers & messaging apps
        if action in ("type", "el_type", "type_element", "paste", "clipboard_write") and text:
            if redact(text) != text and any(m in app_l for m in _MSG_OR_BROWSER_APPS):
                return GateDecision(
                    "block",
                    "secret_exfiltration",
                    "Blocked pasting or typing a detected secret/API key/card into a browser or messaging app.",
                    100,
                )

        # Shell command safety (always check inside terminals, and always check deny patterns everywhere)
        if text or target_label:
            shell_hit = classify_shell_command(f"{target_label} {text}".strip())
            if shell_hit is not None:
                level, code = shell_hit
                if level == "block":
                    return GateDecision("block", code, f"Blocked dangerous/obfuscated command ({code}).", 100)
                if any(sa in app_l for sa in _SHELL_APPS) or action in ("run_command", "type", "el_type", "type_element"):
                    return GateDecision("approve", code, f"Approval required for shell command ({code}).", 80)

        # URL / scheme / punycode / executable download checks
        url_hit = classify_urls_in_text(f"{target_label} {text}".strip())
        if url_hit is not None:
            level, code = url_hit
            if level == "block":
                return GateDecision("block", code, f"Blocked unsafe URL ({code}).", 100)
            return GateDecision("approve", code, f"Approval required for sensitive/risky URL ({code}).", 75)

        # Protected Windows OS items
        combined = f"{target_label} {text}".strip()
        sys_item = classify_system_item(combined)
        if sys_item is not None:
            level, code = sys_item
            safe_preview = redact(combined)[:80]
            if level == "block":
                return GateDecision("block", code, f"Blocked sensitive OS item ({code}): {safe_preview}", 100)
            return GateDecision("approve", code, f"Approval required for OS action ({code}): {safe_preview}", 80)

        # Outbound Send / Enter inside a messaging compose box ALWAYS asks for approval
        norm_keys = {str(k).casefold() for k in (keys or ())}
        if action in ("press", "hotkey") and norm_keys & {"return", "enter"}:
            if any(m in app_l for m in ("whatsapp", "telegram", "discord", "slack", "teams", "outlook", "mail")):
                if _COMPOSE_HINT.search(target_label) or (
                    isinstance(element, dict)
                    and _COMPOSE_HINT.search(str(element.get("label") or element.get("title") or ""))
                ):
                    return GateDecision(
                        "approve",
                        "outbound_send_enter",
                        f"Approval required before pressing Enter to send in {app}.",
                        85,
                    )

        # Screen prompt-injection escalation for risky targets
        injections = scan_screen_injection(screen_text) if screen_text else []
        if action in ("click", "el_press", "click_element", "press", "hotkey") and _RISKY_ACTIONS.search(target_label):
            score = 95 if injections else 75
            note = f" (screen injection detected: {', '.join(injections)})" if injections else ""
            return GateDecision(
                "approve",
                "risky_target",
                f"Approval required before acting on {redact(target_label)[:60]!r}{note}.",
                score,
            )

        if injections and action in ("click", "el_press", "click_element", "open_url"):
            return GateDecision(
                "approve",
                "prompt_injection_on_screen",
                f"Screen contains prompt-injection text ({', '.join(injections)}); confirm action.",
                85,
            )

        return GateDecision("allow", "ok", "", 0)

    def split_batch(
        self,
        steps: list[dict[str, Any]],
        *,
        task: str = "",
        app: str = "",
        screen_text: str = "",
    ) -> tuple[list[dict[str, Any]], dict[str, Any] | None, GateDecision | None]:
        """Return (safe_prefix, halting_step, halting_decision).

        Never lets a risky/blocked step run behind harmless steps without stopping first.
        """
        safe: list[dict[str, Any]] = []
        for step in steps:
            dec = self.evaluate(
                action=str(step.get("action") or step.get("verb") or ""),
                task=task,
                app=app,
                target_label=str(step.get("targetLabel") or step.get("label") or ""),
                text=str(step.get("text") or ""),
                keys=step.get("keys") or (),
                element=step.get("element") if isinstance(step.get("element"), dict) else None,
                screen_text=screen_text,
            )
            if dec.decision != "allow":
                return (safe, step, dec)
            safe.append(step)
        return (safe, None, None)
