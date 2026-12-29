"""Compact planner prompt builder fencing untrusted screen context + #N elements.

Derived from Freefall brain/prompt.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from elements import ElementTable, element_name, element_role
from safety.prompt_firewall import fence_untrusted_screen_text


def format_element_table(table: ElementTable, *, max_items: int = 80) -> str:
    lines: list[str] = []
    for idx, el in list(table.elements.items())[:max_items]:
        role = element_role(el) or "el"
        name = element_name(el)
        val = str(el.get("value") or "").strip()
        if el.get("isPassword") or el.get("password"):
            val = "[PASSWORD]"
        parts = [f"#{idx}", role]
        if name:
            parts.append(f'"{name[:60]}"')
        if val and val != name:
            parts.append(f'value="{val[:40]}"')
        if el.get("enabled") is False:
            parts.append("[disabled]")
        lines.append(" ".join(parts))
    return "\n".join(lines) if lines else "(no #N elements observed)"


def build_planner_prompt(
    task: str,
    table: ElementTable,
    *,
    tips: list[str] | None = None,
    feedback: list[str] | None = None,
) -> str:
    raw_screen = (
        f"App: {table.app or 'Unknown'}\n"
        f"Window: {table.window_title or 'Untitled'}\n"
        f"URL: {table.url}\n"
        f"Elements:\n{format_element_table(table)}"
    )
    fenced, _ = fence_untrusted_screen_text(raw_screen)
    sections = [f"TASK: {task.strip()}", fenced]
    if tips:
        sections.append("TIPS:\n" + "\n".join(f"- {t}" for t in tips))
    if feedback:
        sections.append("FEEDBACK:\n" + "\n".join(f"- {f}" for f in feedback))
    return "\n\n".join(sections)
