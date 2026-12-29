# Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
# Copyright (c) Walid Boulanouar. Adapted for E.D.I.T.H. Windows OS Agent.
"""Password-manager vault rectangle detection, occlusion subtraction, and pixel blackout."""

from __future__ import annotations

from typing import Any, Iterable, Sequence

Rect = tuple[int, int, int, int]  # (x, y, w, h)

PASSWORD_MANAGER_PROCESSES: frozenset[str] = frozenset(
    {
        "1password",
        "1password.exe",
        "bitwarden",
        "bitwarden.exe",
        "keepassxc",
        "keepassxc.exe",
        "keepass",
        "keepass.exe",
        "dashlane",
        "dashlane.exe",
        "lastpass",
        "lastpass.exe",
        "protonpass",
        "proton pass",
        "protonpass.exe",
        "enpass",
        "enpass.exe",
        "roboform",
        "roboform.exe",
        "credentialuibroker",
        "credentialuibroker.exe",
    }
)

PASSWORD_MANAGER_TITLE_HINTS: tuple[str, ...] = (
    "1password",
    "bitwarden",
    "keepassxc",
    "keepass",
    "dashlane",
    "lastpass",
    "proton pass",
    "credential manager",
    "windows security",
)


def is_password_manager_window(
    app_name: str,
    window_title: str = "",
    *,
    extra_excluded: Iterable[str] = (),
) -> bool:
    """Return True if a top-level window belongs to a password vault or OS credential prompt."""
    app_low = (app_name or "").strip().lower()
    title_low = (window_title or "").strip().lower()

    if app_low in PASSWORD_MANAGER_PROCESSES:
        return True
    if any(
        proc.removesuffix(".exe") in app_low
        for proc in PASSWORD_MANAGER_PROCESSES
        if len(proc.removesuffix(".exe")) >= 4
    ):
        return True

    # Explorer hosts Control Panel's "Credential Manager" window.
    if "explorer" in app_low and "credential manager" in title_low:
        return True

    for hint in PASSWORD_MANAGER_TITLE_HINTS:
        if hint in title_low:
            return True

    for pat in extra_excluded:
        clean = str(pat or "").strip().lower()
        if clean and (clean in app_low or clean in title_low):
            return True
    return False


def _rect_intersect(a: Rect, b: Rect) -> Rect | None:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    x1 = max(ax, bx)
    y1 = max(ay, by)
    x2 = min(ax + aw, bx + bw)
    y2 = min(ay + ah, by + bh)
    if x2 <= x1 or y2 <= y1:
        return None
    return (x1, y1, x2 - x1, y2 - y1)


def subtract_rect(base: Rect, occluder: Rect) -> list[Rect]:
    """Return up to 4 disjoint rectangles representing `base \\ occluder`."""
    hit = _rect_intersect(base, occluder)
    if hit is None:
        return [base]

    bx, by, bw, bh = base
    hx, hy, hw, hh = hit
    bx2, by2 = bx + bw, by + bh
    hx2, hy2 = hx + hw, hy + hh

    out: list[Rect] = []
    # Top strip
    if hy > by:
        out.append((bx, by, bw, hy - by))
    # Bottom strip
    if hy2 < by2:
        out.append((bx, hy2, bw, by2 - hy2))
    # Left strip (clipped to overlap Y span)
    if hx > bx:
        out.append((bx, hy, hx - bx, hh))
    # Right strip (clipped to overlap Y span)
    if hx2 < bx2:
        out.append((hx2, hy, bx2 - hx2, hh))
    return out


def _box_to_rect(box: dict[str, Any]) -> Rect | None:
    try:
        x = int(box["x"])
        y = int(box["y"])
        w = int(box["w"])
        h = int(box["h"])
    except Exception:
        return None
    if w <= 0 or h <= 0:
        return None
    return (x, y, w, h)


def compute_visible_vault_rects(
    windows_top_to_bottom: Sequence[dict[str, Any]],
    *,
    extra_excluded: Iterable[str] = (),
) -> list[dict[str, int]]:
    """
    Compute the visible screen regions of password-manager/vault windows after
    subtracting opaque, non-layered, non-cloaked windows stacked in front of them.

    Input order MUST be Z-order front-to-back (EnumWindows order).
    Each entry supports:
      - appName, windowTitle, box ({x, y, w, h})
      - minimized (bool), cloaked (bool), layered (bool), alpha (int 0..255)
      - excluded (bool, optional)
    """
    opaque_front: list[Rect] = []
    blackout: list[dict[str, int]] = []

    for win in windows_top_to_bottom:
        if win.get("minimized") or win.get("cloaked"):
            continue
        box = win.get("box")
        if not isinstance(box, dict):
            continue
        rect = _box_to_rect(box)
        if rect is None:
            continue

        is_vault = bool(win.get("excluded")) or is_password_manager_window(
            str(win.get("appName") or ""),
            str(win.get("windowTitle") or ""),
            extra_excluded=extra_excluded,
        )
        if is_vault:
            remaining: list[Rect] = [rect]
            for occ in opaque_front:
                next_rem: list[Rect] = []
                for piece in remaining:
                    next_rem.extend(subtract_rect(piece, occ))
                remaining = next_rem
                if not remaining:
                    break
            for rx, ry, rw, rh in remaining:
                blackout.append({"x": rx, "y": ry, "w": rw, "h": rh})
            continue

        # Only subtract genuinely opaque normal windows in front of a vault.
        layered = bool(win.get("layered", False))
        alpha = int(win.get("alpha", 255))
        if not layered and alpha >= 255:
            opaque_front.append(rect)

    return blackout


def paint_blackout_rects_rgb(
    buf: bytearray,
    width: int,
    height: int,
    rects: Sequence[dict[str, int]],
    *,
    origin_x: int = 0,
    origin_y: int = 0,
    fill: tuple[int, int, int] = (12, 16, 24),
) -> int:
    """Black out pixel rects in a packed RGB buffer in-place. Returns count of rects painted."""
    if width <= 0 or height <= 0 or not rects:
        return 0
    row_bytes = width * 3
    if len(buf) < row_bytes * height:
        return 0
    r_b, g_b, b_b = fill[0] & 0xFF, fill[1] & 0xFF, fill[2] & 0xFF
    painted = 0
    for r in rects:
        x1 = max(0, int(r["x"]) - origin_x)
        y1 = max(0, int(r["y"]) - origin_y)
        x2 = min(width, int(r["x"]) + int(r["w"]) - origin_x)
        y2 = min(height, int(r["y"]) + int(r["h"]) - origin_y)
        if x2 <= x1 or y2 <= y1:
            continue
        span = bytes((r_b, g_b, b_b)) * (x2 - x1)
        for y in range(y1, y2):
            start = y * row_bytes + x1 * 3
            buf[start : start + len(span)] = span
        painted += 1
    return painted


def paint_blackout_rects_bgra(
    buf: bytearray,
    width: int,
    height: int,
    rects: Sequence[dict[str, int]],
    *,
    origin_x: int = 0,
    origin_y: int = 0,
    fill: tuple[int, int, int] = (12, 16, 24),
) -> int:
    """Black out pixel rects in a packed BGRA DIB buffer in-place before JPEG encode."""
    if width <= 0 or height <= 0 or not rects:
        return 0
    row_bytes = width * 4
    if len(buf) < row_bytes * height:
        return 0
    r_b, g_b, b_b = fill[0] & 0xFF, fill[1] & 0xFF, fill[2] & 0xFF
    pixel = bytes((b_b, g_b, r_b, 255))
    painted = 0
    for r in rects:
        x1 = max(0, int(r["x"]) - origin_x)
        y1 = max(0, int(r["y"]) - origin_y)
        x2 = min(width, int(r["x"]) + int(r["w"]) - origin_x)
        y2 = min(height, int(r["y"]) + int(r["h"]) - origin_y)
        if x2 <= x1 or y2 <= y1:
            continue
        span = pixel * (x2 - x1)
        for y in range(y1, y2):
            start = y * row_bytes + x1 * 4
            buf[start : start + len(span)] = span
        painted += 1
    return painted
