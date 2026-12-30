from __future__ import annotations

import ctypes
import sys
import threading
import time
from typing import Callable, Optional

from protocol import (
    EDITH_EVENT_TAG,
    HoldToTalkTracker,
    is_extended_virtual_key,
    is_self_injected_event,
)

_DRIVE_ACTIVE = False
_USER_INTERRUPTED = threading.Event()
_STATE_LOCK = threading.Lock()
_LAST_ESC_MS = 0
_LAST_INT_MS = 0
_SELF_MOVE_UNTIL_MS = 0
_SELF_MOVE_POS: tuple[int, int] = (0, 0)
_HELD_LOCK = threading.Lock()
_HELD_VKS: set[int] = set()
_HELD_BUTTONS: set[str] = set()
_TRACKED_MODIFIER_VKS: frozenset[int] = frozenset(
    {0x10, 0x11, 0x12, 0x5B, 0x5C, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5}
)


def note_injected_key(vk: int, up: bool) -> None:
    key = int(vk) & 0xFFFF
    if key not in _TRACKED_MODIFIER_VKS:
        return
    with _HELD_LOCK:
        if up:
            _HELD_VKS.discard(key)
        else:
            _HELD_VKS.add(key)


def note_injected_mouse_button(button: str, up: bool) -> None:
    btn = button.strip().lower()
    if btn not in ("left", "right", "middle"):
        return
    with _HELD_LOCK:
        if up:
            _HELD_BUTTONS.discard(btn)
        else:
            _HELD_BUTTONS.add(btn)


def take_tracked_held_inputs() -> tuple[list[int], list[str]]:
    """Atomically drain only the modifier VKs and mouse buttons E.D.I.T.H. actually pressed down."""
    with _HELD_LOCK:
        vks = sorted(_HELD_VKS)
        buttons = sorted(_HELD_BUTTONS)
        _HELD_VKS.clear()
        _HELD_BUTTONS.clear()
    return vks, buttons


def release_held_inputs(
    send_key_up: Callable[[int], None],
    send_button_up: Callable[[str], None],
) -> tuple[list[int], list[str]]:
    """Release ONLY the modifier VKs and mouse buttons E.D.I.T.H. actually pressed down."""
    vks, buttons = take_tracked_held_inputs()
    for vk in vks:
        send_key_up(vk)
    for btn in buttons:
        send_button_up(btn)
    return vks, buttons


def _now_ms() -> int:
    return int(time.monotonic() * 1000)


def set_drive_monitoring(active: bool) -> None:
    global _DRIVE_ACTIVE
    with _STATE_LOCK:
        _DRIVE_ACTIVE = bool(active)


def clear_user_interrupt() -> None:
    _USER_INTERRUPTED.clear()


def set_user_interrupt() -> None:
    _USER_INTERRUPTED.set()


def is_user_interrupted() -> bool:
    return _USER_INTERRUPTED.is_set()


def note_programmatic_move(x: int, y: int, ttl_ms: int = 120) -> None:
    global _SELF_MOVE_UNTIL_MS, _SELF_MOVE_POS
    with _STATE_LOCK:
        _SELF_MOVE_POS = (int(x), int(y))
        _SELF_MOVE_UNTIL_MS = _now_ms() + max(20, ttl_ms)


def interruptible_sleep_ms(ms: int) -> bool:
    remaining = max(0, int(ms))
    step = 10
    while remaining > 0:
        if _USER_INTERRUPTED.is_set():
            return False
        slice_ms = min(remaining, step)
        time.sleep(slice_ms / 1000.0)
        remaining -= slice_ms
    return not _USER_INTERRUPTED.is_set()


if sys.platform == "win32":
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)

    LRESULT = ctypes.c_ssize_t
    WPARAM = ctypes.c_size_t
    LPARAM = ctypes.c_ssize_t
    ULONG_PTR = ctypes.c_size_t
    HHOOK = wintypes.HANDLE

    WH_KEYBOARD_LL = 13
    WH_MOUSE_LL = 14
    WM_KEYDOWN = 0x0100
    WM_KEYUP = 0x0101
    WM_SYSKEYDOWN = 0x0104
    WM_SYSKEYUP = 0x0105
    WM_MOUSEMOVE = 0x0200
    WM_LBUTTONDOWN = 0x0201
    WM_RBUTTONDOWN = 0x0204
    WM_MBUTTONDOWN = 0x0207
    WM_MOUSEWHEEL = 0x020A

    LLKHF_INJECTED = 0x10
    LLMHF_INJECTED = 0x01

    INPUT_MOUSE = 0
    INPUT_KEYBOARD = 1
    KEYEVENTF_EXTENDEDKEY = 0x0001
    KEYEVENTF_KEYUP = 0x0002
    KEYEVENTF_UNICODE = 0x0004
    MOUSEEVENTF_LEFTDOWN = 0x0002
    MOUSEEVENTF_LEFTUP = 0x0004
    MOUSEEVENTF_RIGHTDOWN = 0x0008
    MOUSEEVENTF_RIGHTUP = 0x0010
    MOUSEEVENTF_MIDDLEDOWN = 0x0020
    MOUSEEVENTF_MIDDLEUP = 0x0040
    MOUSEEVENTF_WHEEL = 0x0800
    MOUSEEVENTF_HWHEEL = 0x01000

    class MOUSEINPUT(ctypes.Structure):
        _fields_ = [
            ("dx", wintypes.LONG),
            ("dy", wintypes.LONG),
            ("mouseData", wintypes.DWORD),
            ("dwFlags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ULONG_PTR),
        ]

    class KEYBDINPUT(ctypes.Structure):
        _fields_ = [
            ("wVk", wintypes.WORD),
            ("wScan", wintypes.WORD),
            ("dwFlags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ULONG_PTR),
        ]

    class HARDWAREINPUT(ctypes.Structure):
        _fields_ = [
            ("uMsg", wintypes.DWORD),
            ("wParamL", wintypes.WORD),
            ("wParamH", wintypes.WORD),
        ]

    class _INPUT_UNION(ctypes.Union):
        _fields_ = [
            ("mi", MOUSEINPUT),
            ("ki", KEYBDINPUT),
            ("hi", HARDWAREINPUT),
        ]

    class INPUT(ctypes.Structure):
        _anonymous_ = ("_u",)
        _fields_ = [
            ("type", wintypes.DWORD),
            ("_u", _INPUT_UNION),
        ]

    class KBDLLHOOKSTRUCT(ctypes.Structure):
        _fields_ = [
            ("vkCode", wintypes.DWORD),
            ("scanCode", wintypes.DWORD),
            ("flags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ULONG_PTR),
        ]

    class MSLLHOOKSTRUCT(ctypes.Structure):
        _fields_ = [
            ("pt", wintypes.POINT),
            ("mouseData", wintypes.DWORD),
            ("flags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ULONG_PTR),
        ]

    HOOKPROC = ctypes.WINFUNCTYPE(LRESULT, ctypes.c_int, WPARAM, LPARAM)

    user32.SetWindowsHookExW.argtypes = [ctypes.c_int, HOOKPROC, wintypes.HINSTANCE, wintypes.DWORD]
    user32.SetWindowsHookExW.restype = HHOOK
    user32.CallNextHookEx.argtypes = [HHOOK, ctypes.c_int, WPARAM, LPARAM]
    user32.CallNextHookEx.restype = LRESULT
    user32.UnhookWindowsHookEx.argtypes = [HHOOK]
    user32.UnhookWindowsHookEx.restype = wintypes.BOOL
    user32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT]
    user32.GetMessageW.restype = wintypes.BOOL
    user32.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
    user32.TranslateMessage.restype = wintypes.BOOL
    user32.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
    user32.DispatchMessageW.restype = LRESULT
    user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int]
    user32.SendInput.restype = wintypes.UINT

    user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
    user32.GetAsyncKeyState.restype = ctypes.c_short

    def any_modifier_held() -> bool:
        """Return True if the user is physically holding Ctrl, Alt, Shift, or Win."""
        for vk in (0x10, 0x11, 0x12, 0x5B, 0x5C, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5):
            if user32.GetAsyncKeyState(vk) & 0x8000:
                return True
        return False

    def _send_inputs(items: list[INPUT]) -> bool:
        if not items:
            return True
        arr = (INPUT * len(items))(*items)
        sent = int(user32.SendInput(len(items), arr, ctypes.sizeof(INPUT)))
        return sent == len(items)

    def send_key_vk(vk: int, up: bool = False) -> bool:
        flags = KEYEVENTF_KEYUP if up else 0
        if is_extended_virtual_key(vk):
            flags |= KEYEVENTF_EXTENDEDKEY
        inp = INPUT(
            type=INPUT_KEYBOARD,
            ki=KEYBDINPUT(
                wVk=vk & 0xFFFF,
                wScan=0,
                dwFlags=flags,
                time=0,
                dwExtraInfo=EDITH_EVENT_TAG,
            ),
        )
        ok = _send_inputs([inp])
        if ok or up:
            note_injected_key(vk, up)
        return ok

    def send_unicode_code_unit(code_unit: int) -> bool:
        down = INPUT(
            type=INPUT_KEYBOARD,
            ki=KEYBDINPUT(
                wVk=0,
                wScan=code_unit & 0xFFFF,
                dwFlags=KEYEVENTF_UNICODE,
                time=0,
                dwExtraInfo=EDITH_EVENT_TAG,
            ),
        )
        up = INPUT(
            type=INPUT_KEYBOARD,
            ki=KEYBDINPUT(
                wVk=0,
                wScan=code_unit & 0xFFFF,
                dwFlags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                time=0,
                dwExtraInfo=EDITH_EVENT_TAG,
            ),
        )
        return _send_inputs([down, up])

    def send_mouse_flags(flags: int, mouse_data: int = 0) -> bool:
        inp = INPUT(
            type=INPUT_MOUSE,
            mi=MOUSEINPUT(
                dx=0,
                dy=0,
                mouseData=mouse_data & 0xFFFFFFFF,
                dwFlags=flags,
                time=0,
                dwExtraInfo=EDITH_EVENT_TAG,
            ),
        )
        ok = _send_inputs([inp])
        if ok or (flags & (MOUSEEVENTF_LEFTUP | MOUSEEVENTF_RIGHTUP | MOUSEEVENTF_MIDDLEUP)):
            if flags & MOUSEEVENTF_LEFTDOWN:
                note_injected_mouse_button("left", False)
            if flags & MOUSEEVENTF_LEFTUP:
                note_injected_mouse_button("left", True)
            if flags & MOUSEEVENTF_RIGHTDOWN:
                note_injected_mouse_button("right", False)
            if flags & MOUSEEVENTF_RIGHTUP:
                note_injected_mouse_button("right", True)
            if flags & MOUSEEVENTF_MIDDLEDOWN:
                note_injected_mouse_button("middle", False)
            if flags & MOUSEEVENTF_MIDDLEUP:
                note_injected_mouse_button("middle", True)
        return ok

    def emergency_release_modifiers() -> None:
        # Release ONLY modifiers and mouse buttons E.D.I.T.H. actually injected DOWN.
        # Sending unconditional MOUSEEVENTF_RIGHTUP emits phantom WM_RBUTTONUP context menus
        # right under the user's physical left click!
        def _send_btn_up(btn: str) -> None:
            if btn == "left":
                send_mouse_flags(MOUSEEVENTF_LEFTUP, 0)
            elif btn == "right":
                send_mouse_flags(MOUSEEVENTF_RIGHTUP, 0)
            elif btn == "middle":
                send_mouse_flags(MOUSEEVENTF_MIDDLEUP, 0)

        release_held_inputs(lambda vk: send_key_vk(vk, True), _send_btn_up)

    def spawn_win32_hooks(emit_event: Callable[[str, str], None]) -> threading.Thread:
        def _hook_loop() -> None:
            global _LAST_ESC_MS, _LAST_INT_MS, _DRIVE_ACTIVE
            ptt_tracker = HoldToTalkTracker()

            def _kb_handler(code: int, wparam: int, lparam: int) -> int:
                global _LAST_ESC_MS, _LAST_INT_MS, _DRIVE_ACTIVE
                try:
                    if code >= 0 and lparam:
                        info = ctypes.cast(lparam, ctypes.POINTER(KBDLLHOOKSTRUCT)).contents
                        injected = is_self_injected_event(
                            info.flags, LLKHF_INJECTED, info.dwExtraInfo
                        )
                        is_down = wparam in (WM_KEYDOWN, WM_SYSKEYDOWN)
                        is_up = wparam in (WM_KEYUP, WM_SYSKEYUP)
                        if not injected and (is_down or is_up):
                            ptt_edge = ptt_tracker.handle_key_event(info.vkCode, is_up, injected=injected)
                            if ptt_edge == "start":
                                emit_event("hold_to_talk_start", "Global hold-to-talk hotkey F8 pressed")
                                return user32.CallNextHookEx(None, code, wparam, lparam)
                            if ptt_edge == "end":
                                emit_event("hold_to_talk_end", "Global hold-to-talk hotkey F8 released")
                                return user32.CallNextHookEx(None, code, wparam, lparam)
                        if not injected and is_down:
                            now = _now_ms()
                            if info.vkCode == 0x1B:  # VK_ESCAPE
                                emit_stop = False
                                with _STATE_LOCK:
                                    prev = _LAST_ESC_MS
                                    if prev > 0 and (now - prev) <= 900:
                                        _LAST_ESC_MS = 0
                                        _DRIVE_ACTIVE = False
                                        emit_stop = True
                                    else:
                                        _LAST_ESC_MS = now
                                if emit_stop:
                                    _USER_INTERRUPTED.set()
                                    emergency_release_modifiers()
                                    emit_event(
                                        "emergency_stop",
                                        "Global Windows Double-Esc detected by Python hook",
                                    )
                            else:
                                emit_int = False
                                with _STATE_LOCK:
                                    if _DRIVE_ACTIVE:
                                        _USER_INTERRUPTED.set()
                                        if (now - _LAST_INT_MS) >= 450:
                                            _LAST_INT_MS = now
                                            _DRIVE_ACTIVE = False
                                            emit_int = True
                                if emit_int:
                                    emit_event(
                                        "user_interrupt",
                                        "Physical keyboard input detected while in Drive mode",
                                    )
                except Exception:
                    pass
                return user32.CallNextHookEx(None, code, wparam, lparam)

            def _ms_handler(code: int, wparam: int, lparam: int) -> int:
                global _LAST_INT_MS, _DRIVE_ACTIVE
                try:
                    if code >= 0 and lparam:
                        with _STATE_LOCK:
                            drive_on = _DRIVE_ACTIVE
                            move_until = _SELF_MOVE_UNTIL_MS
                            move_pos = _SELF_MOVE_POS
                        if drive_on and wparam in (
                            WM_MOUSEMOVE,
                            WM_LBUTTONDOWN,
                            WM_RBUTTONDOWN,
                            WM_MBUTTONDOWN,
                            WM_MOUSEWHEEL,
                        ):
                            info = ctypes.cast(lparam, ctypes.POINTER(MSLLHOOKSTRUCT)).contents
                            injected = is_self_injected_event(
                                info.flags, LLMHF_INJECTED, info.dwExtraInfo
                            )
                            now = _now_ms()
                            self_move = (
                                wparam == WM_MOUSEMOVE
                                and now <= move_until
                                and abs(int(info.pt.x) - move_pos[0]) <= 3
                                and abs(int(info.pt.y) - move_pos[1]) <= 3
                            )
                            if not injected and not self_move:
                                _USER_INTERRUPTED.set()
                                emit_int = False
                                with _STATE_LOCK:
                                    if (now - _LAST_INT_MS) >= 450:
                                        _LAST_INT_MS = now
                                        _DRIVE_ACTIVE = False
                                        emit_int = True
                                if emit_int:
                                    emit_event(
                                        "user_interrupt",
                                        "Physical mouse movement/click detected while in Drive mode",
                                    )
                except Exception:
                    pass
                return user32.CallNextHookEx(None, code, wparam, lparam)

            # Retain strong references to callbacks for the full lifetime of the hook loop.
            kb_cb = HOOKPROC(_kb_handler)
            ms_cb = HOOKPROC(_ms_handler)
            k_hook = user32.SetWindowsHookExW(WH_KEYBOARD_LL, kb_cb, None, 0)
            m_hook = user32.SetWindowsHookExW(WH_MOUSE_LL, ms_cb, None, 0)

            msg = wintypes.MSG()
            while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                user32.TranslateMessage(ctypes.byref(msg))
                user32.DispatchMessageW(ctypes.byref(msg))

            if k_hook:
                user32.UnhookWindowsHookEx(k_hook)
            if m_hook:
                user32.UnhookWindowsHookEx(m_hook)

        t = threading.Thread(target=_hook_loop, name="edith-win32-hooks", daemon=True)
        t.start()
        return t

else:  # pragma: no cover

    def any_modifier_held() -> bool:
        return False

    def send_key_vk(vk: int, up: bool = False) -> None:
        return None

    def send_unicode_code_unit(code_unit: int) -> None:
        return None

    def send_mouse_flags(flags: int, mouse_data: int = 0) -> None:
        return None

    def emergency_release_modifiers() -> None:
        return None

    def spawn_win32_hooks(emit_event: Callable[[str, str], None]) -> Optional[threading.Thread]:
        return None
