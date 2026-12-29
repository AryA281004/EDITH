"""Early-clause emitter letting the OS agent start step 1 before a long utterance ends.

Derived from Freefall audio/early.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from decide.split import split_compound_command
from .utterance import is_complete_command


class EarlyClauseEmitter:
    def __init__(self) -> None:
        self._emitted: set[str] = set()

    def reset(self) -> None:
        self._emitted.clear()

    def feed_partial(self, partial: str) -> str | None:
        clauses = split_compound_command(partial)
        if len(clauses) < 2:
            return None
        first = clauses[0]
        key = first.casefold()
        if key in self._emitted:
            return None
        if is_complete_command(first):
            self._emitted.add(key)
            return first
        return None
