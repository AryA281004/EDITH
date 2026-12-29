"""Log-safe summary of typed text so logs never leak sensitive user input.

Derived from Freefall typed_text.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations


def describe_typed_text(text: str) -> str:
    raw = text or ""
    n = len(raw)
    if n == 0:
        return "<empty>"
    if raw.isdigit():
        return f"<{n} digits>"
    if "\n" in raw or "\r" in raw:
        lines = len(raw.splitlines())
        return f"<{n} chars, {lines} lines>"
    return f"<{n} chars>"
