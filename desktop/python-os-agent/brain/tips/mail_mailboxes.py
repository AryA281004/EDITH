"""Mail empty-mailbox tip: check other folders/mailboxes before giving up.

Derived from Freefall brain/tips/mail_mailboxes.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re
from typing import Any

from . import app_is

_EMPTY = re.compile(r"^\s*(?:0|no)\s+messages?\s*$", re.IGNORECASE)
NOTE = (
    "Mail: the mailbox shown has no messages. Before telling the user a message is not there, "
    "open the other mailboxes/folders in the sidebar (check unread counts and each account's Inbox)."
)


def tip(task: str, table: Any, lines: list[Any]) -> str | None:
    if not app_is(table, "mail", "outlook", "thunderbird"):
        return None
    for el in getattr(table, "elements", {}).values():
        if not isinstance(el, dict):
            continue
        if any(
            isinstance(v := el.get(k), str) and _EMPTY.match(v)
            for k in ("value", "title", "label")
        ):
            return NOTE
    return None
