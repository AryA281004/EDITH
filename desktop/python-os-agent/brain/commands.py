"""Strict Freefall-style single-line command parser for Python planners.

Derived from Freefall commands.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import json
import re

from act.keys import normalize_chord
from ff_types import Command

_ELEMENT_RE = re.compile(r"^(click|double|right|focus|press)\s+#(\d+)$", re.IGNORECASE)
_TYPE_EL_RE = re.compile(r'^type\s+#(\d+)\s+("(?:\\.|[^"\\])*")$', re.IGNORECASE)
_TYPE_RE = re.compile(r'^type\s+("(?:\\.|[^"\\])*")$', re.IGNORECASE)
_XY_RE = re.compile(r"^(click|double|right|move)\s+(\d+)\s+(\d+)$", re.IGNORECASE)
_DRAG_RE = re.compile(r"^drag\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)$", re.IGNORECASE)
_SCROLL_RE = re.compile(r"^scroll\s+(up|down|left|right)(?:\s+(\d+))?$", re.IGNORECASE)
_PRESS_KEY_RE = re.compile(r"^press\s+([A-Za-z0-9+\-_]+)$", re.IGNORECASE)
_OPEN_RE = re.compile(r'^open\s+("(?:\\.|[^"\\])*"|\S.*)$', re.IGNORECASE)
_WAIT_RE = re.compile(r"^wait\s+(\d+)$", re.IGNORECASE)
_SAY_DONE_RE = re.compile(r'^(say|done|note)\s+("(?:\\.|[^"\\])*"|\S.*)$', re.IGNORECASE)


def _unquote(raw: str) -> str:
    s = raw.strip()
    if len(s) >= 2 and s[0] == '"' and s[-1] == '"':
        try:
            return str(json.loads(s))
        except Exception:
            return s[1:-1]
    return s


def parse_command_line(line: str) -> Command | None:
    raw = (line or "").strip()
    if not raw:
        return None
    if m := _ELEMENT_RE.match(raw):
        verb = m.group(1).lower()
        mapped = "el_press" if verb in ("click", "press") else f"el_{verb}"
        return Command(mapped, {"id": int(m.group(2))}, raw=raw)
    if m := _TYPE_EL_RE.match(raw):
        return Command("el_type", {"id": int(m.group(1)), "text": _unquote(m.group(2))}, raw=raw)
    if m := _TYPE_RE.match(raw):
        return Command("type", {"text": _unquote(m.group(1))}, raw=raw)
    if m := _XY_RE.match(raw):
        return Command(m.group(1).lower(), {"x": int(m.group(2)), "y": int(m.group(3))}, raw=raw)
    if m := _DRAG_RE.match(raw):
        return Command(
            "drag",
            {"x1": int(m.group(1)), "y1": int(m.group(2)), "x2": int(m.group(3)), "y2": int(m.group(4))},
            raw=raw,
        )
    if m := _SCROLL_RE.match(raw):
        return Command("scroll", {"direction": m.group(1).lower(), "amount": int(m.group(2) or 320)}, raw=raw)
    if m := _PRESS_KEY_RE.match(raw):
        return Command("press", {"keys": list(normalize_chord(m.group(1)))}, raw=raw)
    if m := _OPEN_RE.match(raw):
        return Command("open", {"app": _unquote(m.group(1))}, raw=raw)
    if m := _WAIT_RE.match(raw):
        return Command("wait", {"ms": min(5000, int(m.group(1)))}, raw=raw)
    if m := _SAY_DONE_RE.match(raw):
        return Command(m.group(1).lower(), {"text": _unquote(m.group(2))}, raw=raw)
    return None


def parse_command_block(text: str) -> list[Command]:
    out: list[Command] = []
    for line in (text or "").splitlines():
        cmd = parse_command_line(line)
        if cmd is not None:
            out.append(cmd)
    return out
