"""Element table helpers shared across brain, safety, live, and routines.

Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


ACTIONABLE_ROLES = frozenset(
    {
        "AXButton",
        "AXCheckBox",
        "AXRadioButton",
        "AXMenuItem",
        "AXMenuButton",
        "AXPopUpButton",
        "AXLink",
        "AXTab",
        "AXCell",
        "AXRow",
        "AXTextField",
        "AXTextArea",
        "AXSearchField",
        "AXComboBox",
        "AXListItem",
        "button",
        "checkbox",
        "radio",
        "menuitem",
        "link",
        "tab",
        "cell",
        "row",
        "textfield",
        "textarea",
        "searchfield",
        "combobox",
        "listitem",
        "edit",
        "document",
    }
)


def element_name(el: dict[str, Any] | None) -> str:
    if not isinstance(el, dict):
        return ""
    for key in ("label", "title", "name", "value", "placeholder", "id"):
        val = el.get(key)
        if isinstance(val, str) and val.strip():
            return " ".join(val.split())
    return ""


def element_role(el: dict[str, Any] | None) -> str:
    if not isinstance(el, dict):
        return ""
    return str(el.get("role") or el.get("controlType") or "").strip()


def element_value(el: dict[str, Any] | None) -> str:
    if not isinstance(el, dict):
        return ""
    val = el.get("value")
    return val if isinstance(val, str) else ""


def element_rect(el: dict[str, Any] | None) -> tuple[int, int, int, int] | None:
    if not isinstance(el, dict):
        return None
    rect = el.get("rect")
    if isinstance(rect, (list, tuple)) and len(rect) == 4:
        try:
            x, y, w, h = (int(rect[0]), int(rect[1]), int(rect[2]), int(rect[3]))
            if w > 0 and h > 0:
                return (x, y, w, h)
        except (TypeError, ValueError):
            return None
    if isinstance(rect, dict):
        try:
            x = int(rect.get("x", 0))
            y = int(rect.get("y", 0))
            w = int(rect.get("w", rect.get("width", 0)))
            h = int(rect.get("h", rect.get("height", 0)))
            if w > 0 and h > 0:
                return (x, y, w, h)
        except (TypeError, ValueError):
            return None
    return None


@dataclass
class ElementTable:
    app: str = ""
    window_title: str = ""
    url: str = ""
    elements: dict[int, dict[str, Any]] = field(default_factory=dict)
    truncated: bool = False
    hwnd: int = 0
    pid: int = 0

    @classmethod
    def from_observation(cls, obs: dict[str, Any] | None) -> "ElementTable":
        if not isinstance(obs, dict):
            return cls()
        raw_els = obs.get("elements") or []
        els: dict[int, dict[str, Any]] = {}
        if isinstance(raw_els, dict):
            for k, v in raw_els.items():
                try:
                    if isinstance(v, dict):
                        els[int(k)] = v
                except (TypeError, ValueError):
                    continue
        elif isinstance(raw_els, list):
            for i, v in enumerate(raw_els, start=1):
                if isinstance(v, dict):
                    idx = v.get("id")
                    if isinstance(idx, int):
                        els[idx] = v
                    else:
                        els[i] = v
        return cls(
            app=str(obs.get("app") or obs.get("activeApp") or ""),
            window_title=str(obs.get("windowTitle") or obs.get("title") or ""),
            url=str(obs.get("url") or ""),
            elements=els,
            truncated=bool(obs.get("truncated", False)),
            hwnd=int(obs.get("hwnd") or 0),
            pid=int(obs.get("pid") or 0),
        )

    def find_by_role(self, roles: set[str] | frozenset[str]) -> list[tuple[int, dict[str, Any]]]:
        norm = {r.casefold() for r in roles}
        return [(n, el) for n, el in self.elements.items() if element_role(el).casefold() in norm]
