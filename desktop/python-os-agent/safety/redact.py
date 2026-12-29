"""Comprehensive secret redaction for logs, errors, and transcripts.

Derived from Freefall redact.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re

_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bAIza[0-9A-Za-z_\-]{25,}\b"), "[REDACTED_GOOGLE_KEY]"),
    (re.compile(r"\bsk-(?:proj-|ant-)?[0-9A-Za-z_\-]{20,}\b"), "[REDACTED_API_KEY]"),
    (re.compile(r"\bgh[pousr]_[0-9A-Za-z]{20,}\b"), "[REDACTED_GITHUB_TOKEN]"),
    (re.compile(r"\bxox[baprs]-[0-9A-Za-z\-]{10,}\b"), "[REDACTED_SLACK_TOKEN]"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "[REDACTED_AWS_KEY]"),
    (re.compile(r"\beyJ[0-9A-Za-z_\-]+\.[0-9A-Za-z_\-]+\.[0-9A-Za-z_\-]+\b"), "[REDACTED_JWT]"),
    (
        re.compile(r"(?i)\b(authorization\s*[:=]\s*bearer\s+)[0-9A-Za-z._\-]{12,}"),
        r"\1[REDACTED_TOKEN]",
    ),
    (
        re.compile(r"(?i)\b((?:api[_-]?key|access[_-]?key|secret[_-]?key|key|password|passwd|secret|token|pin)\s*[:=]\s*[\"']?)([^\s\"',;]{1,})"),
        r"\1[REDACTED]",
    ),
    (re.compile(r"\b(?:\d{4}[\s\-]?){3}\d{4}\b"), "[REDACTED_CARD]"),
)


def redact(text: str) -> str:
    if not isinstance(text, str) or not text:
        return text
    out = text
    for pattern, repl in _PATTERNS:
        out = pattern.sub(repl, out)
    return out
