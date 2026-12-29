"""Typed screen capture errors.

Derived from Freefall capture/errors.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations


class CaptureError(RuntimeError):
    code: str = "capture_error"


class ConsentRequiredError(CaptureError):
    code = "consent_required"


class VaultRedactedError(CaptureError):
    code = "vault_redacted"


class MonitorLostError(CaptureError):
    code = "monitor_lost"


class CaptureTimeoutError(CaptureError):
    code = "capture_timeout"
