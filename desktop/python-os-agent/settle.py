"""Adaptive screen settle wait adapted from Freefall (MIT).

Original design reference: https://github.com/walidboulanouar/freefall
src/freefall/brain/settle.py — MIT License (c) Walid Boulanouar.

Replaces fixed sleeps after actions with a bounded polling loop that waits while:
- the screen frame hash is still changing (last change < quiet_s),
- a UIA busy/progress indicator is present, or
- a new foreground window appeared less than open_s ago.

Every wait ends cleanly at `max_wait_s` (hard upper limit) or immediately when
`is_interrupted()` returns True.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any, Callable, Optional, Sequence

QUIET_S = 0.30
OPEN_S = 0.35
SETTLE_MAX_S = 1.50
POLL_S = 0.05

BUSY_ROLES: frozenset[str] = frozenset(
    {
        "progressbar",
        "progress bar",
        "busy",
        "spinner",
        "axbusyindicator",
        "axprogressindicator",
    }
)

_BUSY_KEYWORDS: tuple[str, ...] = ("loading", "please wait", "working on it", "updating")


@dataclass
class FrameSample:
    ts_s: float
    frame_hash: str
    hwnd: int = 0
    window_title: str = ""


@dataclass
class SettleDecision:
    should_wait: bool
    reason: str


@dataclass
class SettleResult:
    settled: bool
    timed_out: bool
    interrupted: bool
    reason: str
    waited_s: float
    polls: int
    last_frame_hash: str
    changed_after_action: bool
    window_changed: bool


def has_busy_indicator(elements: Optional[Sequence[dict[str, Any]]]) -> bool:
    """Return True when UIA elements expose an active busy/loading/progress control."""
    if not elements:
        return False
    for el in elements:
        role = str(el.get("role") or "").strip().lower()
        if role in BUSY_ROLES:
            return True
        name = str(el.get("name") or el.get("label") or "").strip().lower()
        if role in ("status", "text", "label") and any(kw in name for kw in _BUSY_KEYWORDS):
            return True
    return False


def evaluate_settle(
    *,
    before_hash: str,
    before_hwnd: int,
    samples: Sequence[FrameSample],
    elapsed_s: float,
    has_busy: bool = False,
    last_change_age_s: Optional[float] = None,
    window_open_age_s: Optional[float] = None,
    max_wait_s: float = SETTLE_MAX_S,
    quiet_s: float = QUIET_S,
    open_s: float = OPEN_S,
) -> SettleDecision:
    """Pure act-or-wait decision with no clock or I/O dependencies."""
    if elapsed_s >= max_wait_s:
        return SettleDecision(False, "max_wait_reached")
    if has_busy:
        return SettleDecision(True, "busy_indicator")
    if window_open_age_s is not None and window_open_age_s < open_s:
        return SettleDecision(True, "window_opening")
    if last_change_age_s is not None and last_change_age_s < quiet_s:
        return SettleDecision(True, "screen_changing")
    if not samples:
        return SettleDecision(True, "awaiting_first_sample")
    newest = samples[-1]
    saw_change = (newest.frame_hash != before_hash) or (
        before_hwnd > 0 and newest.hwnd > 0 and newest.hwnd != before_hwnd
    )
    if not saw_change and elapsed_s < min(max_wait_s, max(0.18, quiet_s)):
        return SettleDecision(True, "awaiting_reaction")
    return SettleDecision(False, "settled_quiet" if saw_change else "settled_no_change")


def wait_until_settled(
    observe_fn: Callable[[], dict[str, Any]],
    *,
    is_interrupted_fn: Optional[Callable[[], bool]] = None,
    before_hash: str = "",
    before_hwnd: int = 0,
    max_wait_s: float = SETTLE_MAX_S,
    quiet_s: float = QUIET_S,
    open_s: float = OPEN_S,
    poll_s: float = POLL_S,
    sleep_fn: Callable[[float], None] = time.sleep,
    clock_fn: Callable[[], float] = time.monotonic,
) -> SettleResult:
    """Poll `observe_fn` until the UI settles, hits `max_wait_s`, or is interrupted."""
    start = clock_fn()
    samples: list[FrameSample] = []
    last_hash = before_hash
    last_hwnd = before_hwnd
    last_change_ts: Optional[float] = None
    window_open_ts: Optional[float] = None
    polls = 0
    changed_after = False
    window_changed = False

    while True:
        if is_interrupted_fn and is_interrupted_fn():
            return SettleResult(
                settled=False,
                timed_out=False,
                interrupted=True,
                reason="interrupted",
                waited_s=max(0.0, clock_fn() - start),
                polls=polls,
                last_frame_hash=last_hash,
                changed_after_action=changed_after,
                window_changed=window_changed,
            )

        snap = observe_fn() or {}
        now = clock_fn()
        polls += 1
        cur_hash = str(snap.get("frameHash") or "")
        cur_hwnd = int(snap.get("hwnd") or 0)
        cur_title = str(snap.get("windowTitle") or "")
        elements = snap.get("elements") if isinstance(snap.get("elements"), list) else None
        busy = bool(snap.get("loading")) or has_busy_indicator(elements)

        if cur_hash and cur_hash != before_hash:
            changed_after = True
        if before_hwnd > 0 and cur_hwnd > 0 and cur_hwnd != before_hwnd:
            window_changed = True

        if not samples:
            if (cur_hash and cur_hash != before_hash) or window_changed:
                last_change_ts = now
            if window_changed:
                window_open_ts = now
        else:
            prev = samples[-1]
            if cur_hash != prev.frame_hash or cur_title != prev.window_title:
                last_change_ts = now
            if cur_hwnd > 0 and prev.hwnd > 0 and cur_hwnd != prev.hwnd:
                window_open_ts = now
                last_change_ts = now

        last_hash = cur_hash or last_hash
        last_hwnd = cur_hwnd or last_hwnd
        samples.append(FrameSample(ts_s=now, frame_hash=last_hash, hwnd=last_hwnd, window_title=cur_title))

        elapsed = max(0.0, now - start)
        decision = evaluate_settle(
            before_hash=before_hash,
            before_hwnd=before_hwnd,
            samples=samples,
            elapsed_s=elapsed,
            has_busy=busy,
            last_change_age_s=(now - last_change_ts) if last_change_ts is not None else None,
            window_open_age_s=(now - window_open_ts) if window_open_ts is not None else None,
            max_wait_s=max_wait_s,
            quiet_s=quiet_s,
            open_s=open_s,
        )

        if not decision.should_wait:
            return SettleResult(
                settled=decision.reason != "max_wait_reached",
                timed_out=decision.reason == "max_wait_reached",
                interrupted=False,
                reason=decision.reason,
                waited_s=elapsed,
                polls=polls,
                last_frame_hash=last_hash,
                changed_after_action=changed_after,
                window_changed=window_changed,
            )

        remaining = max_wait_s - elapsed
        if remaining <= 0:
            return SettleResult(
                settled=False,
                timed_out=True,
                interrupted=False,
                reason="max_wait_reached",
                waited_s=elapsed,
                polls=polls,
                last_frame_hash=last_hash,
                changed_after_action=changed_after,
                window_changed=window_changed,
            )
        sleep_fn(min(poll_s, remaining))
