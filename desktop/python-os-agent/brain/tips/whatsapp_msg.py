"""Pinpoint WhatsApp/messaging tips preventing wrong-recipient sends and unsent drafts.

Part of E.D.I.T.H.'s Freefall-parity brain/tips/ layer, MIT License.
"""

from __future__ import annotations

import re
from typing import Any

from elements import element_name, element_role
from . import app_is

_MSG_APPS = ("whatsapp", "telegram", "discord", "slack", "teams", "messages")
_MSG_VERB = re.compile(
    r"\b(?:message|msg|text|dm|whatsapp|chat\s+with|send\s+(?:a\s+)?(?:message|text|msg)\s+to)\s+(?:to\s+)?([A-Za-z][A-Za-z0-9'\-]{1,30})",
    re.IGNORECASE,
)
_STOP = frozenset(
    {"and", "on", "via", "from", "using", "the", "my", "please", "to", "a", "an", "whatsapp", "telegram", "slack", "discord", "teams", "saying", "that"}
)


def extract_recipient(task: str) -> str | None:
    if not task:
        return None
    for m in _MSG_VERB.finditer(task):
        candidate = m.group(1).strip()
        if candidate.casefold() not in _STOP:
            return candidate
    return None


def _compose_has_text(table: Any) -> bool:
    for el in getattr(table, "elements", {}).values():
        if not isinstance(el, dict):
            continue
        role = element_role(el).casefold()
        name = element_name(el).casefold()
        val = str(el.get("value") or "").strip()
        if val and role in ("edit", "axtextfield", "axtextarea", "textfield", "textarea"):
            if any(k in name for k in ("type a message", "message", "compose", "reply", "write")):
                return True
    return False


def tip(task: str, table: Any, lines: list[Any]) -> str | None:
    if not app_is(table, *_MSG_APPS):
        return None
    recipient = extract_recipient(task)
    if _compose_has_text(table):
        who = f' for "{recipient}"' if recipient else ""
        return (
            f"Messaging: the compose box still holds unsent text{who}. "
            "Verify the open chat header matches the requested recipient, "
            "then request approval before pressing Send/Enter."
        )
    if recipient:
        title = str(getattr(table, "window_title", "") or "").casefold()
        if recipient.casefold() not in title:
            return (
                f'Messaging: requested recipient "{recipient}" is not yet confirmed in the chat header. '
                f'Use the chat search box to find "{recipient}", click the matching contact row, '
                "and re-observe before typing the message."
            )
    return None
