"""Row-band redraw detector excluding the pointer hover box.

Derived from Freefall brain/redraw.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import io
from collections.abc import Sequence

REDRAW_WAIT_S = 1.0
REDRAW_QUIET_S = 0.4
BAND_LEFT_PX = 32
POINTER_BOX = (-8, -8, 32, 32)
PIXEL_DELTA = 48
MIN_PIXELS = 30
MIN_SHARE = 0.003


def band(rect: Sequence[int], width: int, height: int) -> tuple[int, int, int, int] | None:
    """Return clamped (left, top, right, bottom) including left checkbox margin."""
    x, y, w, h = rect
    left, top = max(0, int(x) - BAND_LEFT_PX), max(0, int(y))
    right, bottom = min(int(width), int(x) + int(w)), min(int(height), int(y) + int(h))
    return (left, top, right, bottom) if right > left and bottom > top else None


def band_changed_raw(
    before: Sequence[int],
    after: Sequence[int],
    width: int,
    height: int,
    rect: Sequence[int],
    click: tuple[int, int] | None = None,
) -> bool:
    """Pure-Python greyscale buffer comparison (works without Pillow)."""
    box = band(rect, width, height)
    if box is None:
        return False
    left, top, right, bottom = box
    px_box = None
    if click is not None:
        cx, cy = int(click[0]), int(click[1])
        px_box = (
            cx + POINTER_BOX[0],
            cy + POINTER_BOX[1],
            cx + POINTER_BOX[2],
            cy + POINTER_BOX[3],
        )
    area = (right - left) * (bottom - top)
    changed = 0
    for yy in range(top, bottom):
        row_off = yy * width
        for xx in range(left, right):
            if px_box and px_box[0] <= xx < px_box[2] and px_box[1] <= yy < px_box[3]:
                continue
            idx = row_off + xx
            if idx < len(before) and idx < len(after):
                if abs(int(before[idx]) - int(after[idx])) > PIXEL_DELTA:
                    changed += 1
    return changed >= MIN_PIXELS and changed >= MIN_SHARE * area


def band_changed(
    before: bytes,
    after: bytes,
    rect: Sequence[int],
    size: tuple[int, int],
    click: tuple[int, int] | None = None,
) -> bool:
    """Compare encoded JPEG/PNG bytes via Pillow when installed; else byte-level fallback."""
    box = band(rect, size[0], size[1])
    if box is None:
        return False
    try:
        from PIL import Image, ImageChops  # type: ignore

        with Image.open(io.BytesIO(before)) as ia, Image.open(io.BytesIO(after)) as ib:
            a = ia.convert("L").crop(box)
            b = ib.convert("L").crop(box)
        if a.size != b.size:
            return False
        diff = ImageChops.difference(a, b).point(lambda v: 255 if v > PIXEL_DELTA else 0)
        if click is not None:
            cx, cy = click[0] - box[0], click[1] - box[1]
            dx0, dy0, dx1, dy1 = POINTER_BOX
            diff.paste(0, (max(0, cx + dx0), max(0, cy + dy0), max(0, cx + dx1), max(0, cy + dy1)))
        changed = diff.histogram()[255]
        area = a.size[0] * a.size[1]
        return changed >= MIN_PIXELS and changed >= MIN_SHARE * area
    except ImportError:
        return before != after
    except (OSError, ValueError):
        return False
