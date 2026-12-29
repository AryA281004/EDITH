"""Split compound natural-language desktop commands into ordered single-step clauses.

Preserves quoted text and 'saying ...' message payloads intact.
Derived from Freefall decide/split.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re

_SPLIT_RE = re.compile(
    r"(?:,\s*(?:and\s+then|then|and)?\s*|\s+\band\s+then\b\s+|\s+\bthen\b\s+|\s+\band\b\s+(?=(?:open|close|type|click|press|scroll|search|find|send|message|msg|text|dm|go|turn|set|play|pause|copy|paste|wait|mute|maximize|minimize|snap)\b))",
    re.IGNORECASE,
)


def split_compound_command(text: str) -> list[str]:
    """Split a command like 'open Notepad and type hello' -> ['open Notepad', 'type hello']."""
    raw = (text or "").strip()
    if not raw:
        return []
    # Do not split inside quoted strings: temporarily mask quotes
    placeholders: list[str] = []

    def _mask(m: re.Match[str]) -> str:
        placeholders.append(m.group(0))
        return f"__Q{len(placeholders) - 1}__"

    masked = re.sub(r'"[^"]*"|\'[^\']*\'', _mask, raw)
    # Also avoid splitting after "saying ..."
    saying_match = re.search(r"\b(?:saying|writing|with\s+the\s+message)\b.*$", masked, re.IGNORECASE)
    tail = ""
    head = masked
    if saying_match:
        head = masked[: saying_match.start()].rstrip()
        tail = masked[saying_match.start() :]
        if head:
            parts = [p.strip() for p in _SPLIT_RE.split(head) if p.strip()]
            parts[-1] = f"{parts[-1]} {tail}".strip()
        else:
            parts = [tail]
    else:
        parts = [p.strip() for p in _SPLIT_RE.split(masked) if p.strip()]

    out: list[str] = []
    for p in parts:
        restored = p
        for idx, original in enumerate(placeholders):
            restored = restored.replace(f"__Q{idx}__", original)
        cleaned = restored.strip(" ,.")
        if cleaned:
            out.append(cleaned)
    return out
