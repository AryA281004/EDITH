"""Common TLDs used for safe bare-domain detection.

Derived from Freefall tlds.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

COMMON_TLDS = frozenset(
    {
        "com", "org", "net", "edu", "gov", "io", "dev", "app", "ai", "co",
        "in", "uk", "de", "fr", "jp", "ca", "au", "me", "tv", "cc", "xyz",
        "info", "biz", "cloud", "tech", "online", "site", "store", "wiki",
    }
)


def looks_like_domain(text: str) -> bool:
    raw = (text or "").strip().lower().rstrip("/")
    if not raw or " " in raw or "." not in raw or "://" in raw:
        return False
    host = raw.split("/", 1)[0]
    labels = host.split(".")
    if len(labels) < 2 or any(not l for l in labels):
        return False
    return labels[-1] in COMMON_TLDS
