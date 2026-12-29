"""Single-ask approval binding for Windows Start-menu launches (Win -> type -> Enter).

Rejects hidden/bidi/control Unicode characters so the displayed app name always
matches what is typed.
Derived from Freefall brain/start_launch.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass
from typing import Iterable

from ff_types import Command

HIDDEN_CATEGORIES = frozenset({"Cc", "Cf", "Zl", "Zp", "Cs", "Co", "Cn"})
MAX_TEXT = 60
MAX_WAIT_MS = 3000
MORE = "more"


def _keys(cmd: Command) -> set[str] | None:
    if cmd.verb != "press":
        return None
    return {str(k).lower() for k in cmd.args.get("keys", ())}


def is_start_key(cmd: Command) -> bool:
    ks = _keys(cmd)
    return ks in ({"cmd"}, {"win"})


def is_return(cmd: Command) -> bool:
    ks = _keys(cmd)
    return ks in ({"return"}, {"enter"})


def typed_name(cmd: Command) -> str | None:
    if cmd.verb != "type" or set(cmd.args) != {"text"}:
        return None
    text = cmd.args.get("text")
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT:
        return None
    if any(unicodedata.category(ch) in HIDDEN_CATEGORIES for ch in text):
        return None
    return text


def is_short_wait(cmd: Command) -> bool:
    ms = cmd.args.get("ms") if cmd.verb == "wait" else None
    return (
        set(cmd.args) == {"ms"}
        and isinstance(ms, (int, float))
        and 0 <= ms <= MAX_WAIT_MS
    )


def _rest(lines: list[Command], typed: bool) -> str | None:
    i, n, text = 0, len(lines), ""
    for step in ("type", "return") if typed else ("return",):
        while i < n and is_short_wait(lines[i]):
            i += 1
        if i >= n:
            return MORE
        if step == "type":
            name = typed_name(lines[i])
            if name is None:
                return None
            text = name
        elif not is_return(lines[i]):
            return None
        i += 1
    return text


def planned(start: Command, after: Iterable[Command]) -> str | None:
    if not is_start_key(start):
        return None
    return _rest(list(after), typed=True)


def planned_in_open_search(typed: Command, after: Iterable[Command]) -> str | None:
    text = typed_name(typed)
    if text is None:
        return None
    rest = _rest(list(after), typed=False)
    return text if rest == "" else rest


@dataclass
class StartLaunch:
    text: str
    turn: int
    stage: str = "type"
    typed_ok: bool = False
    typed_at: float = 0.0

    def waits(self, cmd: Command) -> bool:
        return self.stage in ("type", "return") and is_short_wait(cmd)

    def expects(self, cmd: Command) -> bool:
        if self.stage == "win":
            return is_start_key(cmd)
        if self.stage == "type":
            return typed_name(cmd) == self.text
        if self.stage == "return":
            return is_return(cmd)
        return False
