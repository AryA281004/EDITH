"""Zero-LLM instant command parser adapted from Freefall (MIT).

Original design reference: https://github.com/walidboulanouar/freefall
src/freefall/instant.py — MIT License (c) Walid Boulanouar.

Matches simple, unambiguous single desktop commands before any model call so
they dispatch in <1-5ms:
- open <app or folder>
- scroll up|down [N|a bit|a lot|half a page|N pages]
- page up|down
- next tab | previous tab | new tab | close tab
- reload | refresh | go back | go forward | find | undo | zoom in | zoom out
- volume <0..100> | set volume <0..100> | mute | unmute | volume up | volume down
- play | pause | next track | previous track
- press <key or chord>
- type <text>
- click [#N] | double click [#N] | right click [#N]

Compound/ambiguous phrases (e.g. "open notepad and type hello") return None so
the planner handles them step by step with verification.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Optional

from protocol import clamp_volume_percent, is_safe_app_name_for_open, parse_hotkey_vks

NOTCH_PX = 120
DEFAULT_NOTCHES = 3
MAX_NOTCHES = 30
MAX_TYPE_CHARS = 500
PAGE_FRACTION = 0.85

_POLITE_PREFIX = re.compile(
    r"^(?:please\s+|hey\s+edith[,\s]+|edith[,\s]+|can\s+you\s+|could\s+you\s+)+",
    re.I,
)
_PLEASE_SUFFIX = re.compile(r"\s+please[.!]*$", re.I)
_TASKY = re.compile(
    r"\b(?:and|then|into|onto|with|for|from|about|after|before|until|because|which|if)\b|[;!?]",
    re.I,
)
_SCROLL = re.compile(
    r"^scroll\s+(up|down)(?:\s+(?:by\s+)?(\d{1,3})(?:\s+(?:times|notches|steps|lines))?|\s+(a\s+(?:little\s+)?bit|a\s+little|a\s+lot|more))?$",
    re.I,
)
_PAGE_SCROLL = re.compile(
    r"^(?:scroll|go|move)\s+(up|down)\s+(?:by\s+)?(?:(half)\s+(?:a\s+|of\s+a\s+)?|(a|one|two|three|four|five|\d{1,2})\s+(?:full\s+|whole\s+|entire\s+)?)(?:page|screen)s?$",
    re.I,
)
_PAGE_KEY = re.compile(r"^page\s+(up|down)$", re.I)
_TAB = re.compile(r"^(?:(?:go|switch)\s+to\s+)?(?:the\s+)?(next|previous|prev|new|close)\s+tab$", re.I)
_ZOOM = re.compile(r"^zoom\s+(in|out)$", re.I)
_VOL_SET = re.compile(r"^(?:set\s+)?(?:the\s+)?volume(?:\s+to)?\s+(\d{1,3})\s*%?$", re.I)
_VOL_STEP = re.compile(r"^(?:turn\s+)?volume\s+(up|down)$|^(louder|quieter)$", re.I)
_CLICK_HANDLE = re.compile(r"^(?:(double|right)[\s-]+)?click(?:\s+(?:on\s+)?#(\d+))?$", re.I)
_PRESS = re.compile(r"^press\s+([A-Za-z0-9_+ -]+)$", re.I)
_TYPE = re.compile(r"^type\s+[\"']?(.+?)[\"']?$", re.I)
_OPEN = re.compile(r"^(?:open|launch|start)\s+(?:the\s+|my\s+)?(.+)$", re.I)
_WORD_NUM = {"a": 1, "one": 1, "1": 1, "two": 2, "three": 3, "four": 4, "five": 5}

_SHORTCUT_MAP: dict[str, tuple[list[str], bool]] = {
    "reload": (["ctrl", "r"], True),
    "refresh": (["ctrl", "r"], True),
    "go back": (["alt", "left"], True),
    "back": (["alt", "left"], True),
    "go forward": (["alt", "right"], True),
    "find": (["ctrl", "f"], True),
    "undo": (["ctrl", "z"], False),
    "redo": (["ctrl", "y"], False),
    "new tab": (["ctrl", "t"], True),
    "close tab": (["ctrl", "w"], True),
}

_BROWSER_NAMES: frozenset[str] = frozenset(
    {"chrome", "msedge", "edge", "firefox", "brave", "opera", "vivaldi", "arc"}
)

_MEDIA_PHRASES: dict[str, str] = {
    "play": "play_pause",
    "pause": "play_pause",
    "play pause": "play_pause",
    "resume": "play_pause",
    "next track": "next",
    "next song": "next",
    "skip song": "next",
    "previous track": "prev",
    "previous song": "prev",
}


@dataclass
class InstantAction:
    action: str
    params: dict[str, Any] = field(default_factory=dict)
    raw_command: str = ""
    from_instant: bool = True

    def to_payload(self) -> dict[str, Any]:
        return {
            "action": self.action,
            **self.params,
            "rawCommand": self.raw_command,
            "fromInstantCommand": True,
        }


def is_browser_app(app_name: Optional[str]) -> bool:
    clean = (app_name or "").strip().lower()
    if clean.endswith(".exe"):
        clean = clean[:-4]
    return clean in _BROWSER_NAMES


def _clean_utterance(text: str) -> str:
    s = " ".join((text or "").strip().split())
    s = _POLITE_PREFIX.sub("", s).strip()
    s = _PLEASE_SUFFIX.sub("", s).strip()
    if s.endswith(".") and not s.endswith(".."):
        s = s[:-1].strip()
    return s


def parse_instant_command(
    text: str,
    *,
    active_app: Optional[str] = None,
    viewport_height: int = 1080,
) -> Optional[InstantAction]:
    """Return a zero-LLM InstantAction when `text` is a single safe instant command."""
    raw = _clean_utterance(text)
    if not raw or len(raw) > 220:
        return None
    low = raw.lower()

    # Volume commands (keep 0 intact!)
    if low in ("mute", "mute audio", "mute volume", "silence"):
        return InstantAction("set_mute", {"muted": True}, raw)
    if low in ("unmute", "unmute audio", "unmute volume"):
        return InstantAction("set_mute", {"muted": False}, raw)
    m_vs = _VOL_SET.match(low)
    if m_vs:
        lvl = clamp_volume_percent(int(m_vs.group(1)))
        return InstantAction("set_volume", {"volumeLevel": lvl}, raw)
    m_vd = _VOL_STEP.match(low)
    if m_vd:
        up = (m_vd.group(1) or "").lower() == "up" or (m_vd.group(2) or "").lower() == "louder"
        return InstantAction("media_key", {"mediaAction": "volume_up" if up else "volume_down"}, raw)

    # Media playback
    if low in _MEDIA_PHRASES:
        return InstantAction("media_key", {"mediaAction": _MEDIA_PHRASES[low]}, raw)

    # Tabs & browser/global shortcuts
    m_tab = _TAB.match(low)
    if m_tab:
        which = m_tab.group(1).lower()
        if which == "next":
            return InstantAction("hotkey", {"keys": ["ctrl", "tab"]}, raw)
        if which in ("previous", "prev"):
            return InstantAction("hotkey", {"keys": ["ctrl", "shift", "tab"]}, raw)
        if which == "new" and (active_app is None or is_browser_app(active_app)):
            return InstantAction("hotkey", {"keys": ["ctrl", "t"]}, raw)
        if which == "close" and (active_app is None or is_browser_app(active_app)):
            return InstantAction("hotkey", {"keys": ["ctrl", "w"]}, raw)
        return None

    m_zoom = _ZOOM.match(low)
    if m_zoom:
        key = "=" if m_zoom.group(1).lower() == "in" else "-"
        return InstantAction("hotkey", {"keys": ["ctrl", key]}, raw)

    if low in _SHORTCUT_MAP:
        keys, browser_only = _SHORTCUT_MAP[low]
        if browser_only and active_app is not None and not is_browser_app(active_app):
            return None
        return InstantAction("hotkey", {"keys": keys}, raw)

    # Scroll & page keys
    m_pk = _PAGE_KEY.match(low)
    if m_pk:
        k = "pageup" if m_pk.group(1).lower() == "up" else "pagedown"
        return InstantAction("press", {"key": k}, raw)

    m_ps = _PAGE_SCROLL.match(low)
    if m_ps:
        direction = 1 if m_ps.group(1).lower() == "down" else -1
        if m_ps.group(2):
            pages = 0.5
        else:
            tok = m_ps.group(3).lower()
            pages = float(_WORD_NUM.get(tok, int(tok) if tok.isdigit() else 1))
        pages = max(0.5, min(10.0, pages))
        dy = int(round(max(240, viewport_height * PAGE_FRACTION) * pages)) * direction
        return InstantAction("scroll", {"dx": 0, "dy": dy}, raw)

    m_sc = _SCROLL.match(low)
    if m_sc:
        direction = 1 if m_sc.group(1).lower() == "down" else -1
        num_tok = m_sc.group(2)
        amt_tok = (m_sc.group(3) or "").lower()
        if num_tok:
            notches = max(1, min(MAX_NOTCHES, int(num_tok)))
        elif "lot" in amt_tok:
            notches = 8
        elif "little" in amt_tok or "bit" in amt_tok:
            notches = 1
        elif "more" in amt_tok:
            notches = DEFAULT_NOTCHES
        else:
            notches = DEFAULT_NOTCHES
        return InstantAction("scroll", {"dx": 0, "dy": notches * NOTCH_PX * direction}, raw)

    # Click / double-click / right-click
    m_cl = _CLICK_HANDLE.match(low)
    if m_cl:
        mod = (m_cl.group(1) or "").lower()
        idx_tok = m_cl.group(2)
        if idx_tok:
            idx = int(idx_tok)
            if mod == "double":
                return InstantAction("double_click", {"elementIndex": idx, "targetHandle": f"#{idx}"}, raw)
            if mod == "right":
                return InstantAction("right_click", {"elementIndex": idx, "targetHandle": f"#{idx}"}, raw)
            return InstantAction("click_element", {"elementIndex": idx, "targetHandle": f"#{idx}"}, raw)
        act = "double_click" if mod == "double" else "right_click" if mod == "right" else "click"
        return InstantAction(act, {}, raw)

    # Press key or chord
    m_pr = _PRESS.match(raw)
    if m_pr and not _TASKY.search(low):
        chord = m_pr.group(1).strip()
        vks = parse_hotkey_vks(chord)
        if vks:
            if "+" in chord or " " in chord:
                parts = [p.strip().lower() for p in re.split(r"[+\s]+", chord) if p.strip()]
                return InstantAction("hotkey", {"keys": parts}, raw)
            return InstantAction("press", {"key": chord.lower()}, raw)

    # Type plain text (do not match tasky phrases like "type a reply to Anna")
    m_ty = _TYPE.match(raw)
    if m_ty:
        txt = m_ty.group(1).strip()
        if txt and len(txt) <= MAX_TYPE_CHARS and not re.match(r"^(?:a|an|the|my)\s+(?:reply|message|email|note)\b", txt.lower()):
            return InstantAction("type", {"text": txt}, raw)

    # Open single app/folder (reject compound commands like "open Notepad and type hello")
    m_op = _OPEN.match(raw)
    if m_op and not _TASKY.search(low):
        target = m_op.group(1).strip().rstrip(".")
        if target and is_safe_app_name_for_open(target)[0]:
            return InstantAction("open_app", {"appName": target}, raw)

    return None


def split_first_complete_command(text: str) -> tuple[str, str]:
    """Split a compound spoken phrase (e.g. 'open Notepad and type hello') into (first, rest)."""
    clean = " ".join((text or "").strip().split())
    if not clean:
        return ("", "")
    parts = re.split(r"\s+(?:and\s+then|and|then)\s+|,\s*|\s*;\s*", clean, maxsplit=1, flags=re.I)
    if len(parts) == 2 and parts[0].strip() and parts[1].strip():
        return (parts[0].strip(), parts[1].strip())
    return (clean, "")
