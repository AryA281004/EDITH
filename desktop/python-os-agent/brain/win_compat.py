"""Windows app-alias, field-role, URL, and dangerous-shortcut helpers.

Derived from Freefall brain/loop.py & open_sites.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re

from elements import element_name, element_role

APP_ALIASES: dict[str, frozenset[str]] = {
    "chrome": frozenset({"chrome", "google chrome", "chrome.exe"}),
    "edge": frozenset({"edge", "microsoft edge", "msedge", "msedge.exe"}),
    "firefox": frozenset({"firefox", "mozilla firefox", "firefox.exe"}),
    "explorer": frozenset({"explorer", "file explorer", "windows explorer", "explorer.exe"}),
    "notepad": frozenset({"notepad", "notepad.exe"}),
    "calculator": frozenset({"calculator", "calc", "calc.exe", "windows calculator"}),
    "settings": frozenset({"settings", "system settings", "ms-settings", "systemsettings.exe"}),
    "whatsapp": frozenset({"whatsapp", "whatsapp desktop", "whatsapp.root.exe", "whatsapp.exe"}),
    "vscode": frozenset({"vscode", "vs code", "visual studio code", "code", "code.exe"}),
    "spotify": frozenset({"spotify", "spotify.exe"}),
    "outlook": frozenset({"outlook", "microsoft outlook", "olk.exe", "outlook.exe"}),
    "terminal": frozenset({"terminal", "windows terminal", "wt.exe", "powershell", "pwsh", "cmd"}),
}

DANGEROUS_GLOBAL_CHORDS: frozenset[frozenset[str]] = frozenset(
    {
        frozenset({"control", "alt", "delete"}),
        frozenset({"control", "alt", "forwarddelete"}),
        frozenset({"win", "l"}),
        frozenset({"win", "x"}),
        frozenset({"alt", "f4"}),
    }
)

_SCHEME_RE = re.compile(r"^[a-z][a-z0-9+.\-]*://", re.IGNORECASE)
_DOMAIN_RE = re.compile(r"^[a-z0-9\-]+(?:\.[a-z0-9\-]+)+(?:/.*)?$", re.IGNORECASE)
_SEARCH_RE = re.compile(r"\b(?:search|find|filter|lookup|look up)\b", re.IGNORECASE)
_MSG_RE = re.compile(r"\b(?:type a message|write a message|compose|send a message|reply|chat message)\b", re.IGNORECASE)


def canonical_app(name: str) -> str:
    low = (name or "").strip().casefold()
    for canon, aliases in APP_ALIASES.items():
        if low in aliases or any(a in low for a in aliases):
            return canon
    return low.removesuffix(".exe")


def same_app(a: str, b: str) -> bool:
    if not a or not b:
        return False
    return canonical_app(a) == canonical_app(b)


def names_app(task: str, app: str) -> bool:
    if not task or not app:
        return False
    canon = canonical_app(app)
    aliases = APP_ALIASES.get(canon, frozenset({canon}))
    tl = task.casefold()
    return any(re.search(rf"\b{re.escape(a)}\b", tl) for a in aliases if a)


def is_dangerous_global_shortcut(keys: list[str] | tuple[str, ...]) -> bool:
    ks = frozenset(str(k).casefold().replace("ctrl", "control").replace("cmd", "win").replace("del", "forwarddelete") for k in keys)
    return ks in DANGEROUS_GLOBAL_CHORDS


def open_address(text: str) -> str:
    raw = (text or "").strip()
    if not raw:
        return ""
    if _SCHEME_RE.match(raw):
        return raw
    if _DOMAIN_RE.match(raw) and " " not in raw:
        return f"https://{raw}"
    return raw


def is_search_field(el: dict) -> bool:
    role = element_role(el).casefold()
    if "search" in role:
        return True
    if any(r in role for r in ("field", "edit", "text", "box")):
        return bool(_SEARCH_RE.search(element_name(el)))
    return False


def is_message_field(el: dict) -> bool:
    role = element_role(el).casefold()
    if any(r in role for r in ("field", "edit", "text", "area", "box")):
        return bool(_MSG_RE.search(element_name(el)))
    return False
