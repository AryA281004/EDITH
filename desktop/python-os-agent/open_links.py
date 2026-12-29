"""Safe link validation before launching URLs on Windows.

Derived from Freefall open_links.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from open_sites import resolve_site_url
from safety.url_safety import classify_url


def prepare_safe_url(raw: str) -> tuple[bool, str, str]:
    """Return (allowed, normalized_url_or_empty, reason_code)."""
    candidate = resolve_site_url(raw) or (raw or "").strip()
    if not candidate:
        return (False, "", "empty_url")
    hit = classify_url(candidate)
    if hit is not None:
        level, code = hit
        if level == "block":
            return (False, "", code)
        return (True, candidate, f"approve:{code}")
    return (True, candidate, "ok")
