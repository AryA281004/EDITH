"""Structured element-table proof helpers (risky tasks, search proof, URL extraction).

Derived from Freefall brain/table_proof.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import parse_qs, unquote_plus, urlsplit

_RISKY_TASK_RE = re.compile(
    r"\b(?:send|reply|forward|post|publish|tweet|submit|delete|remove|erase|trash|"
    r"buy|purchase|order|checkout|check\s+out|pay|payment|subscribe|transfer|sign\s+in|log\s+in|password)\b",
    re.IGNORECASE,
)
_SEARCH_TASK_RE = re.compile(
    r"\b(?:search|look\s+up|google|bing|query|find\s+results?\s+for)\b",
    re.IGNORECASE,
)
_URL_RE = re.compile(r"https?://[^\s<>\"']+|localhost:\d+/[^\s<>\"']*", re.IGNORECASE)
_QUERY_KEYS = ("q", "query", "search", "search_query", "s", "k", "keyword", "text", "p")


def risky_task(task: str) -> bool:
    return bool(_RISKY_TASK_RE.search(task or ""))


def extract_urls(rows: list[dict[str, Any]]) -> list[str]:
    urls: list[str] = []
    for el in rows or []:
        if not isinstance(el, dict):
            continue
        for key in ("value", "url", "title", "label"):
            val = el.get(key)
            if isinstance(val, str):
                for m in _URL_RE.findall(val):
                    if m not in urls:
                        urls.append(m)
    return urls


def query_matches_url(url: str, query: str) -> bool:
    if not url or not query:
        return False
    norm = url if "://" in url else f"https://{url}"
    try:
        parts = urlsplit(norm)
    except ValueError:
        return False
    qs = parse_qs(parts.query)
    haystack = " ".join(
        unquote_plus(v)
        for k, vals in qs.items()
        if k.casefold() in _QUERY_KEYS
        for v in vals
    ).casefold()
    if not haystack:
        haystack = unquote_plus(parts.path).casefold()
    words = [w for w in re.findall(r"[a-z0-9]+", query.casefold()) if len(w) >= 2]
    return bool(words) and all(w in haystack for w in words)


def search_proved(
    task: str,
    lines: list[Any],
    rows_after: list[dict[str, Any]],
    rows_before: list[dict[str, Any]],
) -> bool:
    """True when a search-only task typed terms, submitted, and landed on a new results URL."""
    if not _SEARCH_TASK_RE.search(task or ""):
        return False
    typed = [
        str(getattr(r, "text", "") or "").strip()
        for r in lines
        if getattr(r, "ok", False)
        and getattr(r, "verb", "") in ("type", "el_type")
        and str(getattr(r, "text", "") or "").strip()
    ]
    if not typed:
        return False
    last_query = typed[-1]
    urls_before = set(extract_urls(rows_before))
    urls_after = extract_urls(rows_after)
    return any(u not in urls_before and query_matches_url(u, last_query) for u in urls_after)
