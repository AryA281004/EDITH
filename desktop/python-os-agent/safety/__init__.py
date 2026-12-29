"""Hardened safety subsystem ported from Freefall safety/.

Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
"""

from .egress import is_loopback_host, is_ollama_cloud, validate_endpoint_locality
from .gate import GateDecision, SafetyGate
from .prompt_firewall import fence_untrusted_screen_text, scan_screen_injection, strip_invisible_controls
from .redact import redact
from .shell_safety import classify_shell_command, normalize_command_variants
from .system_items import classify_system_item, is_protected_system_item
from .terminal import ask_line, discard_typeahead
from .url_safety import classify_url, classify_urls_in_text, has_punycode_host

__all__ = [
    "is_loopback_host",
    "is_ollama_cloud",
    "validate_endpoint_locality",
    "GateDecision",
    "SafetyGate",
    "fence_untrusted_screen_text",
    "scan_screen_injection",
    "strip_invisible_controls",
    "redact",
    "classify_shell_command",
    "normalize_command_variants",
    "classify_system_item",
    "is_protected_system_item",
    "ask_line",
    "discard_typeahead",
    "classify_url",
    "classify_urls_in_text",
    "has_punycode_host",
]
