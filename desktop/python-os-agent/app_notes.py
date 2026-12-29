"""Structured per-app Windows UI notes injected during planning and debugging.

Derived from Freefall app_notes.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from brain.win_compat import canonical_app

APP_NOTES: dict[str, str] = {
    "whatsapp": "Search box -> click exact single-contact DM row (not group) -> confirm chat header -> type -> Approval Bell before Send -> verify cleared compose box.",
    "chrome": "Use Ctrl+L for address bar; press Enter to submit; open a matching result instead of stopping on the results list.",
    "edge": "Use Ctrl+L for address bar; press Enter to submit; check download extensions before clicking.",
    "outlook": "Never type reply body text into a Subject field starting with Re:/Fwd:. Check other folders before reporting not found.",
    "explorer": "Prefer Ctrl+X then Ctrl+V to move files instead of Ctrl+C. Never touch System32 or drivers\\etc\\hosts.",
    "settings": "Read switch/toggle value explicitly (on/off) before clicking so already-enabled settings are not inverted.",
    "calculator": "Read Display value after pressing = to verify arithmetic matches the task.",
    "spotify": "Play/Pause is a single toggle; check playing state before pressing a second time.",
    "notepad": "Append at end carefully; avoid Ctrl+A + Backspace unless asked to replace content.",
    "vscode": "Use Ctrl+P to open files quickly and confirm active tab title changed.",
}


def note_for_app(app_name: str) -> str:
    return APP_NOTES.get(canonical_app(app_name), "")
