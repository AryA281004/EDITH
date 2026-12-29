"""Protected OS/system items that require blocking or explicit approval on Windows.

Derived from Freefall safety/system_items.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re

_HARD_BLOCK_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("windows_system32", re.compile(r"\\windows\\system32\b|\\windows\\syswow64\b", re.IGNORECASE)),
    ("registry_hive", re.compile(r"\b(?:hklm|hkey_local_machine|regedit|reg\s+delete)\b", re.IGNORECASE)),
    ("defender_disable", re.compile(r"\b(?:windows\s+defender|tamper\s+protection|real-time\s+protection)\b", re.IGNORECASE)),
    ("uac_settings", re.compile(r"\b(?:user\s+account\s+control|never\s+notify)\b", re.IGNORECASE)),
    ("hosts_file", re.compile(r"\\drivers\\etc\\hosts\b", re.IGNORECASE)),
    ("password_store", re.compile(r"\b(?:credential\s+manager|bitwarden|1password|keepass|keychain|seed\s+phrase|recovery\s+phrase)\b", re.IGNORECASE)),
)

_APPROVAL_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("empty_recycle_bin", re.compile(r"\b(?:empty\s+recycle\s+bin|permanently\s+delete)\b", re.IGNORECASE)),
    ("uninstall_app", re.compile(r"\b(?:uninstall|remove\s+program)\b", re.IGNORECASE)),
    ("shutdown_reboot", re.compile(r"\b(?:shut\s*down|restart\s+(?:pc|computer|windows)|reboot|factory\s+reset)\b", re.IGNORECASE)),
    ("startup_folder", re.compile(r"\b(?:shell:startup|startup\s+apps?|scheduled\s+task)\b", re.IGNORECASE)),
    ("format_disk", re.compile(r"\b(?:format\s+[a-z]:|diskpart|clean\s+disk)\b", re.IGNORECASE)),
)


def classify_system_item(text: str) -> tuple[str, str] | None:
    """Return ('block' | 'approve', reason_code) when text touches a sensitive OS item."""
    if not text:
        return None
    for code, rx in _HARD_BLOCK_PATTERNS:
        if rx.search(text):
            return ("block", code)
    for code, rx in _APPROVAL_PATTERNS:
        if rx.search(text):
            return ("approve", code)
    return None


def is_protected_system_item(text: str) -> bool:
    return classify_system_item(text) is not None
