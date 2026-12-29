"""Popular site alias resolver (e.g. 'youtube' -> 'https://www.youtube.com').

Derived from Freefall open_sites.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from tlds import looks_like_domain

SITE_ALIASES: dict[str, str] = {
    "youtube": "https://www.youtube.com",
    "google": "https://www.google.com",
    "gmail": "https://mail.google.com",
    "github": "https://github.com",
    "reddit": "https://www.reddit.com",
    "chatgpt": "https://chatgpt.com",
    "whatsapp web": "https://web.whatsapp.com",
    "spotify": "https://open.spotify.com",
    "linkedin": "https://www.linkedin.com",
    "twitter": "https://x.com",
    "x": "https://x.com",
    "netflix": "https://www.netflix.com",
    "amazon": "https://www.amazon.com",
    "wikipedia": "https://en.wikipedia.org",
    "docs": "https://docs.google.com",
    "drive": "https://drive.google.com",
    "calendar": "https://calendar.google.com",
}


def resolve_site_url(name: str) -> str | None:
    raw = (name or "").strip()
    if not raw:
        return None
    low = raw.casefold()
    if low in SITE_ALIASES:
        return SITE_ALIASES[low]
    if low.startswith(("http://", "https://")):
        return raw
    if looks_like_domain(raw):
        return f"https://{raw}"
    return None
