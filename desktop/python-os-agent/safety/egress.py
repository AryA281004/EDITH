"""Egress locality checks so remote/cloud endpoints never silently pass as local.

Derived from Freefall safety/egress.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import ipaddress
from urllib.parse import urlsplit


def is_ollama_cloud(spec: str) -> bool:
    return (spec or "").strip().lower().endswith((":cloud", "-cloud"))


def is_loopback_host(host: str | None) -> bool:
    if not host:
        return False
    h = host.strip().lower().strip("[]")
    if h == "localhost":
        return True
    try:
        return ipaddress.ip_address(h).is_loopback
    except ValueError:
        return False


def validate_endpoint_locality(url: str, *, allow_remote: bool = False) -> tuple[bool, str]:
    """Return (allowed, reason) for a configured model/agent endpoint URL."""
    if not isinstance(url, str) or not url.strip():
        return (False, "Endpoint URL is empty.")
    try:
        parsed = urlsplit(url.strip())
    except ValueError:
        return (False, "Endpoint URL is invalid.")
    if parsed.scheme not in ("http", "https", "ws", "wss"):
        return (False, f"Unsupported scheme: {parsed.scheme!r}.")
    if is_loopback_host(parsed.hostname):
        return (True, "loopback")
    if allow_remote:
        if parsed.scheme in ("https", "wss"):
            return (True, "remote-tls")
        return (False, "Remote endpoints must use HTTPS/WSS.")
    return (False, f"Endpoint host {parsed.hostname!r} is not loopback.")
