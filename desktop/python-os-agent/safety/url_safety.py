"""URL, download-extension, phishing/punycode, and sensitive-domain safety checks.

Derived from Freefall open_links.py & safety/gate.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re
from urllib.parse import urlsplit

DANGEROUS_SCHEMES = frozenset({"javascript", "vbscript", "data", "blob", "ms-msdt", "search-ms"})
RISKY_EXTENSIONS = frozenset(
    {".exe", ".msi", ".bat", ".cmd", ".ps1", ".vbs", ".vbe", ".js", ".jse", ".hta", ".scr", ".reg", ".cpl", ".pif"}
)
SENSITIVE_DOMAINS = (
    "paypal.com",
    "stripe.com",
    "bank",
    "checkout",
    "billing",
    "console.aws.amazon.com",
    "console.cloud.google.com",
    "portal.azure.com",
    "accounts.google.com",
    "login.microsoftonline.com",
    "github.com/settings/tokens",
)
_URL_RE = re.compile(r"(?:https?|javascript|vbscript|data|file|ms-msdt|search-ms):[^\s<>\"']+", re.IGNORECASE)
_EXT_RE = re.compile(r"(\.[a-z0-9]{2,4})(?:\?.*|#.*|$)", re.IGNORECASE)


def extract_urls_from_text(text: str) -> list[str]:
    return _URL_RE.findall(text or "")


def has_punycode_host(host: str) -> bool:
    return any(label.startswith("xn--") for label in (host or "").casefold().split("."))


def classify_url(url: str) -> tuple[str, str] | None:
    """Return ('block' | 'approve', reason_code) for risky URLs/schemes/downloads."""
    raw = (url or "").strip()
    if not raw:
        return None
    try:
        parsed = urlsplit(raw)
    except ValueError:
        return ("block", "invalid_url")
    scheme = parsed.scheme.casefold()
    if scheme in DANGEROUS_SCHEMES:
        return ("block", f"dangerous_scheme:{scheme}")
    host = (parsed.hostname or "").casefold()
    if host and has_punycode_host(host):
        return ("approve", "punycode_homograph")
    path_lower = (parsed.path or "").casefold()
    m = _EXT_RE.search(path_lower)
    if m and m.group(1) in RISKY_EXTENSIONS:
        return ("approve", f"executable_download:{m.group(1)}")
    full = f"{host}{path_lower}"
    if any(token in full for token in SENSITIVE_DOMAINS):
        return ("approve", "sensitive_domain")
    return None


def classify_urls_in_text(text: str) -> tuple[str, str] | None:
    for url in extract_urls_from_text(text):
        hit = classify_url(url)
        if hit and hit[0] == "block":
            return hit
    for url in extract_urls_from_text(text):
        hit = classify_url(url)
        if hit:
            return hit
    return None
