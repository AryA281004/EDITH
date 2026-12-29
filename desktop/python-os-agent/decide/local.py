"""Zero-latency offline heuristic decider for risk and completion checks.

Derived from Freefall decide/local.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re

from .base import Decision

_RISKY_RE = re.compile(
    r"\b(?:send|reply|forward|post|publish|delete|remove|trash|erase|buy|purchase|checkout|pay|payment|transfer|uninstall|shutdown|restart)\b",
    re.IGNORECASE,
)
_COMPLETE_RE = re.compile(r"\b(?:verified|confirmed|completed|opened|sent|saved|cleared|toggled)\b", re.IGNORECASE)
_INCOMPLETE_RE = re.compile(r"\b(?:failed|error|unable|still\s+loading|not\s+found|pending|blocked|timeout)\b", re.IGNORECASE)


class LocalDecider:
    def is_risky(self, text: str) -> Decision:
        hit = _RISKY_RE.search(text or "")
        if hit:
            return Decision(True, 0.9, f"Matched risky keyword {hit.group(0)!r}.")
        return Decision(False, 0.75, "No risky keywords matched.")

    def looks_complete(self, summary: str) -> Decision:
        if _INCOMPLETE_RE.search(summary or ""):
            return Decision(False, 0.9, "Summary indicates incomplete or failed state.")
        if _COMPLETE_RE.search(summary or ""):
            return Decision(True, 0.65, "Summary mentions a completed state; verify against fresh observation.")
        return Decision(False, 0.5, "Insufficient completion evidence.")
