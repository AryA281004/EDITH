"""Privacy & consent gate deciding whether a screen frame may leave this PC.

Derived from Freefall capture/gate.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from privacy import is_password_manager_window


def allow_frame_egress(
    *,
    consent_granted: bool,
    active_app: str = "",
    window_title: str = "",
    local_only: bool = False,
) -> tuple[bool, str]:
    if local_only:
        return (True, "local_only")
    if not consent_granted:
        return (False, "consent_required")
    if is_password_manager_window(active_app, window_title):
        return (False, "vault_window_active")
    return (True, "ok")
