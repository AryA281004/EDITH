"""
Windows UI Automation (COM) Accessibility Tree Inspector.
Exposes interactive desktop controls using stable Freefall handles (#1, #2, #3...)
with bounding rectangles, identity hashes, available patterns, and password isolation.
"""

from __future__ import annotations

import hashlib
import sys
from typing import Any, Dict, List

try:
    import uiautomation as auto  # type: ignore
except ImportError:
    auto = None


INTERACTIVE_TYPES = {
    "ButtonControl",
    "HyperlinkControl",
    "EditControl",
    "ComboBoxControl",
    "CheckBoxControl",
    "RadioButtonControl",
    "TabItemControl",
    "MenuItemControl",
    "ListItemControl",
    "TreeItemControl",
}


def _identity_hash(app_name: str, role: str, name: str, x: int, y: int) -> str:
    raw = f"{app_name}|{role}|{name[:80]}|{x // 10},{y // 10}"
    return hashlib.blake2b(raw.encode("utf-8"), digest_size=4).hexdigest()


def inspect_foreground_elements(
    viewport_width: int,
    viewport_height: int,
    app_name: str = "Windows",
    window_title: str = "",
    max_elements: int = 80,
) -> List[Dict[str, Any]]:
    if sys.platform != "win32" or auto is None:
        return []

    elements: List[Dict[str, Any]] = []
    root = auto.GetForegroundControl()
    if not root:
        return elements

    vw = max(1, viewport_width)
    vh = max(1, viewport_height)
    idx = 0

    def walk(ctrl: Any, depth: int = 0) -> None:
        nonlocal idx
        if depth > 7 or idx >= max_elements:
            return
        try:
            ctype = ctrl.ControlTypeName or ""
            if ctype in INTERACTIVE_TYPES:
                rect = ctrl.BoundingRectangle
                w = int(rect.right - rect.left)
                h = int(rect.bottom - rect.top)
                if w >= 6 and h >= 6 and rect.left >= -20 and rect.top >= -20:
                    is_password = False
                    try:
                        is_password = bool(ctrl.IsPassword)
                    except Exception:
                        pass
                    name = "[Password Field]" if is_password else (ctrl.Name or ctype.replace("Control", "")).strip()[:90]
                    role = ctype.replace("Control", "").lower()
                    x, y = max(0, int(rect.left)), max(0, int(rect.top))
                    idx += 1
                    actions = ["click", "focus"]
                    if ctype == "EditControl" and not is_password:
                        actions.append("type")
                    elements.append({
                        "index": idx,
                        "handle": f"#{idx}",
                        "id": f"uia-{idx}",
                        "role": role,
                        "name": name,
                        "label": name,
                        "box": {"x": x, "y": y, "w": w, "h": h},
                        "normalizedBox": {
                            "x": round(min(1000, max(0, (x / vw) * 1000))),
                            "y": round(min(1000, max(0, (y / vh) * 1000))),
                            "w": round(min(1000, max(0, (w / vw) * 1000))),
                            "h": round(min(1000, max(0, (h / vh) * 1000))),
                        },
                        "enabled": bool(getattr(ctrl, "IsEnabled", True)),
                        "focused": bool(getattr(ctrl, "HasKeyboardFocus", False)),
                        "interactive": True,
                        "isPassword": is_password,
                        "availableActions": actions,
                        "appName": app_name,
                        "windowTitle": window_title,
                        "identityHash": _identity_hash(app_name, role, name, x, y),
                    })
            for child in ctrl.GetChildren():
                walk(child, depth + 1)
                if idx >= max_elements:
                    break
        except Exception:
            return

    walk(root, 0)
    return elements


def invoke_element_by_index(element_index: int, text: str | None = None, action: str = "click") -> tuple[bool, str]:
    """Background UI Automation invoke/value set without moving the user's physical mouse."""
    if sys.platform != "win32" or auto is None:
        return False, "UI Automation unavailable on non-Windows host"

    root = auto.GetForegroundControl()
    if not root:
        return False, "No active window"

    idx = 0
    target = None

    def find(ctrl: Any, depth: int = 0) -> None:
        nonlocal idx, target
        if target is not None or depth > 7:
            return
        try:
            ctype = ctrl.ControlTypeName or ""
            if ctype in INTERACTIVE_TYPES:
                rect = ctrl.BoundingRectangle
                if (rect.right - rect.left) >= 6 and (rect.bottom - rect.top) >= 6:
                    idx += 1
                    if idx == element_index:
                        target = ctrl
                        return
            for child in ctrl.GetChildren():
                find(child, depth + 1)
                if target is not None:
                    return
        except Exception:
            return

    find(root, 0)
    if target is None:
        return False, f"Element #{element_index} no longer present"

    try:
        if getattr(target, "IsPassword", False):
            return False, f"Refusing interaction with password field #{element_index}"
        if action == "type" and text is not None:
            vp = target.GetValuePattern()
            vp.SetValue(text)
            return True, f"Set value on #{element_index} via UIA ValuePattern"
        if action == "focus":
            target.SetFocus()
            return True, f"Focused #{element_index} via UIA"
        inv = target.GetInvokePattern()
        inv.Invoke()
        return True, f"Invoked #{element_index} in background via UIA"
    except Exception as exc:
        return False, f"UIA background action failed: {exc}"
