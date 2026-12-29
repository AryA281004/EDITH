"""Key names -> Windows virtual-key codes (VK_*) and chord normalization.

Pure data and logic, no Win32 import, so parser and unit tests run anywhere.
Derived from Freefall act/keys.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re

# Windows Virtual-Key Codes (WinUser.h)
WIN_VK_CODES: dict[str, int] = {
    # letters A-Z (ASCII uppercase == VK code on Windows)
    **{chr(c): c - 32 for c in range(ord("a"), ord("z") + 1)},
    # digits 0-9 (ASCII == VK code on Windows)
    **{str(d): ord(str(d)) for d in range(10)},
    # named control / navigation keys
    "backspace": 0x08,
    "delete": 0x08,
    "tab": 0x09,
    "clear": 0x0C,
    "return": 0x0D,
    "shift": 0x10,
    "control": 0x11,
    "alt": 0x12,
    "pause": 0x13,
    "capslock": 0x14,
    "escape": 0x1B,
    "space": 0x20,
    "pageup": 0x21,
    "pagedown": 0x22,
    "end": 0x23,
    "home": 0x24,
    "left": 0x25,
    "up": 0x26,
    "right": 0x27,
    "down": 0x28,
    "printscreen": 0x2C,
    "insert": 0x2D,
    "forwarddelete": 0x2E,
    "win": 0x5B,
    "rightwin": 0x5C,
    "apps": 0x5D,
    "numlock": 0x90,
    "scrolllock": 0x91,
    "leftshift": 0xA0,
    "rightshift": 0xA1,
    "leftcontrol": 0xA2,
    "rightcontrol": 0xA3,
    "leftalt": 0xA4,
    "rightalt": 0xA5,
    # function keys F1-F24
    **{f"f{i}": 0x6F + i for i in range(1, 25)},
    # media keys
    "mute": 0xAD,
    "volumedown": 0xAE,
    "volumeup": 0xAF,
    "nexttrack": 0xB0,
    "prevtrack": 0xB1,
    "mediastop": 0xB2,
    "playpause": 0xB3,
    # punctuation (US ANSI layout)
    ";": 0xBA,
    "=": 0xBB,
    "+": 0xBB,
    ",": 0xBC,
    "-": 0xBD,
    ".": 0xBE,
    "/": 0xBF,
    "`": 0xC0,
    "[": 0xDB,
    "\\": 0xDC,
    "]": 0xDD,
    "'": 0xDE,
}

ALIASES: dict[str, str] = {
    "cmd": "win",
    "command": "win",
    "meta": "win",
    "super": "win",
    "windows": "win",
    "lwin": "win",
    "rwin": "rightwin",
    "⌘": "win",
    "ctrl": "control",
    "ctl": "control",
    "lctrl": "leftcontrol",
    "rctrl": "rightcontrol",
    "⌃": "control",
    "opt": "alt",
    "option": "alt",
    "lalt": "leftalt",
    "ralt": "rightalt",
    "altgr": "rightalt",
    "⌥": "alt",
    "enter": "return",
    "ret": "return",
    "esc": "escape",
    "bksp": "backspace",
    "bs": "backspace",
    "del": "forwarddelete",
    "pgup": "pageup",
    "pgdn": "pagedown",
    "pgdown": "pagedown",
    "arrowleft": "left",
    "arrowright": "right",
    "arrowup": "up",
    "arrowdown": "down",
    "spacebar": "space",
    "prtsc": "printscreen",
    "menu": "apps",
    "volup": "volumeup",
    "voldown": "volumedown",
    "volmute": "mute",
}

MODIFIERS = frozenset(
    {
        "win",
        "rightwin",
        "control",
        "leftcontrol",
        "rightcontrol",
        "alt",
        "leftalt",
        "rightalt",
        "shift",
        "leftshift",
        "rightshift",
    }
)

_SPLIT_RE = re.compile(r"[\s+\-]+")


def normalize_key(name: str) -> str:
    raw = (name or "").strip().lower()
    if not raw:
        return ""
    if raw in ("+", "-", "=", ",", ".", "/", ";", "'", "[", "]", "\\", "`"):
        return raw
    compact = raw.replace("_", "")
    return ALIASES.get(compact, compact)


def normalize_chord(chord: str | list[str] | tuple[str, ...]) -> tuple[str, ...]:
    if isinstance(chord, str):
        # Preserve trailing '+' or '-' key literals like "ctrl++"
        if chord.strip().lower() in ("+", "-"):
            parts = [chord.strip()]
        else:
            parts = [p for p in _SPLIT_RE.split(chord.strip()) if p]
    else:
        parts = [str(p) for p in chord if str(p).strip()]
    out: list[str] = []
    seen: set[str] = set()
    for p in parts:
        k = normalize_key(p)
        if k and k not in seen:
            seen.add(k)
            out.append(k)
    return tuple(out)


def vk_for_key(name: str) -> int | None:
    return WIN_VK_CODES.get(normalize_key(name))


def is_modifier(name: str) -> bool:
    return normalize_key(name) in MODIFIERS
