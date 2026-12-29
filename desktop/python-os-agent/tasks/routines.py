"""Validated replayable UI routines that reject secrets, truncated tables, and ambiguous targets.

Derived from Freefall tasks/routines.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from elements import ACTIONABLE_ROLES, ElementTable, element_name, element_role
from ff_types import Command
from safety.redact import redact

SENSITIVE_FIELD = re.compile(r"\b(?:password|passwd|secret|token|pin|otp|cvv|card)\b", re.IGNORECASE)


class RoutineError(ValueError):
    """Raised when a routine step cannot be safely loaded or replayed."""


def _public_line(value: Any, limit: int) -> bool:
    return (
        isinstance(value, str)
        and 0 < len(value) <= limit
        and bool(value.strip())
        and value.isprintable()
        and redact(value) == value
    )


def _is_search_field(role: str, label: str) -> bool:
    r = role.casefold()
    l = label.casefold()
    return ("search" in r or "search" in l) and not SENSITIVE_FIELD.search(l)


def _word(request: str, index: int | None) -> str:
    words = (request or "").split()
    if type(index) is not int or not 1 <= index <= len(words):
        raise ValueError("invalid routine word")
    word = words[index - 1]
    if len(word) > 40 or not word.isalpha():
        raise ValueError("not a plain search term")
    return word


@dataclass(frozen=True)
class Step:
    action: str  # "press" | "focus" | "type" | "plan"
    role: str = ""
    label: str = ""
    word: int | None = None

    def payload(self) -> dict[str, Any]:
        if self.action == "plan" and not self.role:
            return {"action": "plan"}
        out: dict[str, Any] = {"action": self.action, "role": self.role, "label": self.label}
        if self.word is not None:
            out["word"] = self.word
        return out

    @classmethod
    def read(cls, data: dict[str, Any], request: str, where: str = "routine step") -> "Step":
        if data == {"action": "plan"}:
            return cls("plan")
        if not isinstance(data, dict):
            raise RoutineError(f"{where}: expected an object")
        action = data.get("action")
        role = data.get("role")
        label = data.get("label")
        if action not in ("press", "focus", "type", "plan"):
            raise RoutineError(f"{where}: unknown action {action!r}")
        if not isinstance(role, str) or role not in ACTIONABLE_ROLES:
            raise RoutineError(f"{where}: role {role!r} is not replayable")
        if not _public_line(label, 200):
            raise RoutineError(f"{where}: invalid or secret-bearing label")
        step = cls(action, role, label, data.get("word"))
        if action == "type":
            if not _is_search_field(role, label):
                raise RoutineError(f"{where}: {label!r} is not a search field")
            try:
                _word(request, step.word)
            except ValueError as exc:
                raise RoutineError(f"{where}: {exc}") from None
        elif "word" in data:
            raise RoutineError(f"{where}: only a type step carries a word")
        return step

    def resolve(self, table: ElementTable, request: str) -> Command | None:
        if self.action == "plan" or table.truncated:
            return None
        matches = [
            (n, el)
            for n, el in table.elements.items()
            if element_role(el) == self.role and element_name(el) == self.label and el.get("enabled") is not False
        ]
        if len(matches) != 1:
            return None
        n, _ = matches[0]
        if self.action == "type":
            return Command("el_type", {"id": n, "text": _word(request, self.word)})
        return Command(f"el_{self.action}", {"id": n})


@dataclass
class Routine:
    name: str
    request: str
    steps: list[Step] = field(default_factory=list)

    def resolve_next(self, index: int, table: ElementTable) -> Command | None:
        if not 0 <= index < len(self.steps):
            return None
        return self.steps[index].resolve(table, self.request)
