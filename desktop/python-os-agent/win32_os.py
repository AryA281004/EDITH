from __future__ import annotations

import ctypes
import io
import json
import os
import subprocess
import sys
import threading
import time
from ctypes import wintypes
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from acting import ActingLockBusyError, exclusive_acting_lock
from focus_win import run_box_front, transient_front
from permission_prompts import detect_prompt_guard
from safety.gate import SafetyGate
from privacy import (
    compute_visible_vault_rects,
    is_password_manager_window,
    paint_blackout_rects_bgra,
)
from settle import has_busy_indicator
from protocol import (
    BLOCKED_DIR_NAMES,
    DRIVE_TYPE_MIN_DELAY_MS,
    READ_ONLY_OS_ACTIONS,
    base64_encode,
    build_detected_element,
    check_drive_type_length,
    clamp_volume_percent,
    compute_snap_rect,
    fnv1a_64_hex,
    is_excluded_app,
    is_paste_hotkey,
    is_safe_app_name_for_open,
    is_safe_apps_folder_id,
    is_safe_http_url,
    is_safe_open_file_path,
    is_sensitive_path,
    map_media_virtual_key,
    map_virtual_key,
    parse_hotkey_vks,
    redact_sensitive_text,
    resolve_allowlisted_app,
    resolve_drive_char_delay_ms,
    resolve_screen_point,
    resolve_scroll_deltas,
    resolve_volume_level,
    sanitize_shortcut_name,
    should_clear_user_interrupt,
    speed_profile,
    typed_text_log_summary,
)
from win32_hooks import (
    MOUSEEVENTF_HWHEEL,
    MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MIDDLEDOWN,
    MOUSEEVENTF_MIDDLEUP,
    MOUSEEVENTF_RIGHTDOWN,
    MOUSEEVENTF_RIGHTUP,
    MOUSEEVENTF_WHEEL,
    any_modifier_held,
    clear_user_interrupt,
    emergency_release_modifiers,
    interruptible_sleep_ms,
    is_user_interrupted,
    note_programmatic_move,
    send_key_vk,
    send_mouse_flags,
    send_unicode_code_unit,
    set_drive_monitoring,
    set_user_interrupt,
)


class ClientActionError(RuntimeError):
    """Typed OS-agent failure carrying a Freefall-style client errorCode."""

    def __init__(self, message: str, error_code: Optional[str] = None) -> None:
        super().__init__(message)
        self.error_code = error_code

try:
    from PIL import Image, ImageDraw  # type: ignore
except Exception:  # pragma: no cover
    Image = None  # type: ignore
    ImageDraw = None  # type: ignore

try:
    import uiautomation as auto  # type: ignore
except Exception:  # pragma: no cover
    auto = None  # type: ignore

ENGINE_NAME = "python_win32_uia"

CF_UNICODETEXT = 13
GMEM_MOVEABLE = 0x0002
SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79
SW_SHOWNORMAL = 1
SW_SHOWMAXIMIZED = 3
SW_MINIMIZE = 6
SW_RESTORE = 9
HWND_TOP = 0
HWND_TOPMOST = -1
HWND_NOTOPMOST = -2
SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010
SWP_SHOWWINDOW = 0x0040
WM_CLOSE = 0x0010
BI_RGB = 0
DIB_RGB_COLORS = 0
SRCCOPY = 0x00CC0020
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
MONITORINFOF_PRIMARY = 1
GWL_STYLE = -16
GWL_EXSTYLE = -20
WS_EX_LAYERED = 0x00080000
ES_PASSWORD = 0x0020
LWA_ALPHA = 0x00000002
DWMWA_CLOAKED = 14
CURSOR_SHOWING = 0x00000001
IDC_WAIT = 32514
IDC_APPSTARTING = 32650

INTERACTIVE_UIA_TYPES = {
    "ButtonControl",
    "EditControl",
    "ComboBoxControl",
    "CheckBoxControl",
    "RadioButtonControl",
    "MenuItemControl",
    "TabItemControl",
    "HyperlinkControl",
    "ListItemControl",
    "TreeItemControl",
}

user32 = ctypes.WinDLL("user32", use_last_error=True)
gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
shell32 = ctypes.WinDLL("shell32", use_last_error=True)

try:
    shcore = ctypes.WinDLL("shcore", use_last_error=True)
except Exception:
    shcore = None


def _init_dpi_awareness() -> None:
    if shcore is not None:
        try:
            shcore.SetProcessDpiAwareness.argtypes = [ctypes.c_int]
            shcore.SetProcessDpiAwareness.restype = ctypes.c_long
            shcore.SetProcessDpiAwareness(2)  # PROCESS_PER_MONITOR_DPI_AWARE
            return
        except Exception:
            pass
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD),
        ("biWidth", wintypes.LONG),
        ("biHeight", wintypes.LONG),
        ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD),
        ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD),
        ("biXPelsPerMeter", wintypes.LONG),
        ("biYPelsPerMeter", wintypes.LONG),
        ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


class BITMAPINFO(ctypes.Structure):
    _fields_ = [
        ("bmiHeader", BITMAPINFOHEADER),
        ("bmiColors", wintypes.DWORD * 3),
    ]


class MONITORINFOEXW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("rcMonitor", wintypes.RECT),
        ("rcWork", wintypes.RECT),
        ("dwFlags", wintypes.DWORD),
        ("szDevice", wintypes.WCHAR * 32),
    ]


class MEMORYSTATUSEX(ctypes.Structure):
    _fields_ = [
        ("dwLength", wintypes.DWORD),
        ("dwMemoryLoad", wintypes.DWORD),
        ("ullTotalPhys", ctypes.c_uint64),
        ("ullAvailPhys", ctypes.c_uint64),
        ("ullTotalPageFile", ctypes.c_uint64),
        ("ullAvailPageFile", ctypes.c_uint64),
        ("ullTotalVirtual", ctypes.c_uint64),
        ("ullAvailVirtual", ctypes.c_uint64),
        ("ullAvailExtendedVirtual", ctypes.c_uint64),
    ]


class SYSTEM_POWER_STATUS(ctypes.Structure):
    _fields_ = [
        ("ACLineStatus", ctypes.c_ubyte),
        ("BatteryFlag", ctypes.c_ubyte),
        ("BatteryLifePercent", ctypes.c_ubyte),
        ("SystemStatusFlag", ctypes.c_ubyte),
        ("BatteryLifeTime", wintypes.DWORD),
        ("BatteryFullLifeTime", wintypes.DWORD),
    ]


class CURSORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("hCursor", wintypes.HANDLE),
        ("ptScreenPos", wintypes.POINT),
    ]


# Configure 64-bit safe argtypes/restypes for every Win32 call
user32.GetForegroundWindow.argtypes = []
user32.GetForegroundWindow.restype = wintypes.HWND
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetWindowTextW.restype = ctypes.c_int
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetWindowThreadProcessId.restype = wintypes.DWORD
user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
user32.GetWindowRect.restype = wintypes.BOOL
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.IsWindowVisible.restype = wintypes.BOOL
user32.IsIconic.argtypes = [wintypes.HWND]
user32.IsIconic.restype = wintypes.BOOL
user32.IsZoomed.argtypes = [wintypes.HWND]
user32.IsZoomed.restype = wintypes.BOOL
user32.SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
user32.SetCursorPos.restype = wintypes.BOOL
user32.SetForegroundWindow.argtypes = [wintypes.HWND]
user32.SetForegroundWindow.restype = wintypes.BOOL
user32.BringWindowToTop.argtypes = [wintypes.HWND]
user32.BringWindowToTop.restype = wintypes.BOOL
user32.SetWindowPos.argtypes = [
    wintypes.HWND,
    wintypes.HWND,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    wintypes.UINT,
]
user32.SetWindowPos.restype = wintypes.BOOL
user32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
user32.AttachThreadInput.restype = wintypes.BOOL
user32.AllowSetForegroundWindow.argtypes = [wintypes.DWORD]
user32.AllowSetForegroundWindow.restype = wintypes.BOOL
user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
user32.ShowWindow.restype = wintypes.BOOL
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, ctypes.c_size_t, ctypes.c_ssize_t]
user32.PostMessageW.restype = wintypes.BOOL
user32.GetSystemMetrics.argtypes = [ctypes.c_int]
user32.GetSystemMetrics.restype = ctypes.c_int
user32.GetDC.argtypes = [wintypes.HWND]
user32.GetDC.restype = wintypes.HDC
user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
user32.ReleaseDC.restype = ctypes.c_int
user32.LockWorkStation.argtypes = []
user32.LockWorkStation.restype = wintypes.BOOL
user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
user32.GetWindowLongW.restype = wintypes.LONG
user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetClassNameW.restype = ctypes.c_int
user32.FindWindowExW.argtypes = [wintypes.HWND, wintypes.HWND, wintypes.LPCWSTR, wintypes.LPCWSTR]
user32.FindWindowExW.restype = wintypes.HWND
try:
    user32.GetCursorInfo.argtypes = [ctypes.POINTER(CURSORINFO)]
    user32.GetCursorInfo.restype = wintypes.BOOL
    user32.LoadCursorW.argtypes = [wintypes.HINSTANCE, ctypes.c_void_p]
    user32.LoadCursorW.restype = wintypes.HANDLE
except Exception:
    pass
_BUSY_CURSOR_HANDLES: Optional[set[int]] = None


def _is_cursor_busy() -> bool:
    global _BUSY_CURSOR_HANDLES
    try:
        if _BUSY_CURSOR_HANDLES is None:
            handles: set[int] = set()
            for res_id in (IDC_WAIT, IDC_APPSTARTING):
                h = user32.LoadCursorW(None, ctypes.c_void_p(res_id))
                if h:
                    handles.add(int(h))
            _BUSY_CURSOR_HANDLES = handles
        if not _BUSY_CURSOR_HANDLES:
            return False
        ci = CURSORINFO()
        ci.cbSize = ctypes.sizeof(CURSORINFO)
        if not user32.GetCursorInfo(ctypes.byref(ci)):
            return False
        if not (ci.flags & CURSOR_SHOWING):
            return False
        return bool(ci.hCursor) and int(ci.hCursor) in _BUSY_CURSOR_HANDLES
    except Exception:
        return False


def _compute_region_hashes_bgra(
    raw_bytes: bytes,
    width: int,
    height: int,
    cols: int = 8,
    rows: int = 6,
) -> list[str]:
    if not raw_bytes or width < cols or height < rows:
        return []
    hashes: list[str] = []
    tile_w = width / float(cols)
    tile_h = height / float(rows)
    step_x = max(1, int(tile_w // 8))
    step_y = max(1, int(tile_h // 8))
    buf_len = len(raw_bytes)
    for r in range(rows):
        y0 = int(r * tile_h)
        y1 = min(height, int((r + 1) * tile_h))
        for c in range(cols):
            x0 = int(c * tile_w)
            x1 = min(width, int((c + 1) * tile_w))
            h = 0x811C9DC5
            for y in range(y0, y1, step_y):
                row_off = y * width * 4
                for x in range(x0, x1, step_x):
                    i = row_off + x * 4
                    if i + 2 >= buf_len:
                        continue
                    h ^= raw_bytes[i] & 0xFC
                    h = (h * 0x01000193) & 0xFFFFFFFF
                    h ^= raw_bytes[i + 1] & 0xFC
                    h = (h * 0x01000193) & 0xFFFFFFFF
                    h ^= raw_bytes[i + 2] & 0xFC
                    h = (h * 0x01000193) & 0xFFFFFFFF
            hashes.append(f"{h:08x}")
    return hashes
try:
    user32.GetLayeredWindowAttributes.argtypes = [
        wintypes.HWND,
        ctypes.POINTER(wintypes.DWORD),
        ctypes.POINTER(ctypes.c_ubyte),
        ctypes.POINTER(wintypes.DWORD),
    ]
    user32.GetLayeredWindowAttributes.restype = wintypes.BOOL
except Exception:
    pass
try:
    _dwmapi = ctypes.WinDLL("dwmapi", use_last_error=True)
    _dwmapi.DwmGetWindowAttribute.argtypes = [
        wintypes.HWND,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
    ]
    _dwmapi.DwmGetWindowAttribute.restype = ctypes.c_long
except Exception:
    _dwmapi = None

ENUM_WINDOWS_PROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, ctypes.c_ssize_t)
MONITOR_ENUM_PROC = ctypes.WINFUNCTYPE(
    wintypes.BOOL, wintypes.HMONITOR, wintypes.HDC, ctypes.POINTER(wintypes.RECT), ctypes.c_ssize_t
)

user32.EnumWindows.argtypes = [ENUM_WINDOWS_PROC, ctypes.c_ssize_t]
user32.EnumWindows.restype = wintypes.BOOL
user32.EnumDisplayMonitors.argtypes = [
    wintypes.HDC,
    ctypes.POINTER(wintypes.RECT),
    MONITOR_ENUM_PROC,
    ctypes.c_ssize_t,
]
user32.EnumDisplayMonitors.restype = wintypes.BOOL
user32.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.POINTER(MONITORINFOEXW)]
user32.GetMonitorInfoW.restype = wintypes.BOOL

user32.OpenClipboard.argtypes = [wintypes.HWND]
user32.OpenClipboard.restype = wintypes.BOOL
user32.CloseClipboard.argtypes = []
user32.CloseClipboard.restype = wintypes.BOOL
user32.EmptyClipboard.argtypes = []
user32.EmptyClipboard.restype = wintypes.BOOL
user32.GetClipboardData.argtypes = [wintypes.UINT]
user32.GetClipboardData.restype = wintypes.HANDLE
user32.SetClipboardData.argtypes = [wintypes.UINT, wintypes.HANDLE]
user32.SetClipboardData.restype = wintypes.HANDLE

gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
gdi32.CreateCompatibleDC.restype = wintypes.HDC
gdi32.CreateCompatibleBitmap.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int]
gdi32.CreateCompatibleBitmap.restype = wintypes.HBITMAP
gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
gdi32.SelectObject.restype = wintypes.HGDIOBJ
gdi32.BitBlt.argtypes = [
    wintypes.HDC,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    wintypes.HDC,
    ctypes.c_int,
    ctypes.c_int,
    wintypes.DWORD,
]
gdi32.BitBlt.restype = wintypes.BOOL
gdi32.GetDIBits.argtypes = [
    wintypes.HDC,
    wintypes.HBITMAP,
    wintypes.UINT,
    wintypes.UINT,
    ctypes.c_void_p,
    ctypes.POINTER(BITMAPINFO),
    wintypes.UINT,
]
gdi32.GetDIBits.restype = ctypes.c_int
gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]
gdi32.DeleteObject.restype = wintypes.BOOL
gdi32.DeleteDC.argtypes = [wintypes.HDC]
gdi32.DeleteDC.restype = wintypes.BOOL

kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel32.OpenProcess.restype = wintypes.HANDLE
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
kernel32.CloseHandle.restype = wintypes.BOOL
kernel32.QueryFullProcessImageNameW.argtypes = [
    wintypes.HANDLE,
    wintypes.DWORD,
    wintypes.LPWSTR,
    ctypes.POINTER(wintypes.DWORD),
]
kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
kernel32.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
kernel32.GlobalAlloc.restype = wintypes.HGLOBAL
kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
kernel32.GlobalLock.restype = ctypes.c_void_p
kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
kernel32.GlobalUnlock.restype = wintypes.BOOL
kernel32.GlobalMemoryStatusEx.argtypes = [ctypes.POINTER(MEMORYSTATUSEX)]
kernel32.GlobalMemoryStatusEx.restype = wintypes.BOOL
kernel32.GetSystemPowerStatus.argtypes = [ctypes.POINTER(SYSTEM_POWER_STATUS)]
kernel32.GetSystemPowerStatus.restype = wintypes.BOOL
kernel32.GetCurrentThreadId.argtypes = []
kernel32.GetCurrentThreadId.restype = wintypes.DWORD
kernel32.GetTickCount64.argtypes = []
kernel32.GetTickCount64.restype = ctypes.c_uint64

shell32.ShellExecuteW.argtypes = [
    wintypes.HWND,
    wintypes.LPCWSTR,
    wintypes.LPCWSTR,
    wintypes.LPCWSTR,
    wintypes.LPCWSTR,
    ctypes.c_int,
]
shell32.ShellExecuteW.restype = ctypes.c_ssize_t


def _read_window_title(hwnd: Any) -> str:
    if not hwnd:
        return ""
    buf = ctypes.create_unicode_buffer(512)
    length = user32.GetWindowTextW(hwnd, buf, 512)
    return buf.value[:length] if length > 0 else ""


def _process_name_from_pid(pid: int) -> Optional[str]:
    if not pid:
        return None
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return None
    try:
        buf = ctypes.create_unicode_buffer(1024)
        size = wintypes.DWORD(1024)
        if kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)) and size.value > 0:
            full = buf.value[: size.value]
            stem = Path(full).stem
            return stem or None
        return None
    finally:
        kernel32.CloseHandle(handle)


def _virtual_screen_bounds() -> tuple[int, int, int, int]:
    vx = int(user32.GetSystemMetrics(SM_XVIRTUALSCREEN))
    vy = int(user32.GetSystemMetrics(SM_YVIRTUALSCREEN))
    w = max(1, int(user32.GetSystemMetrics(SM_CXVIRTUALSCREEN)))
    h = max(1, int(user32.GetSystemMetrics(SM_CYVIRTUALSCREEN)))
    return vx, vy, w, h


def _virtual_screen_dimensions() -> tuple[int, int]:
    _, _, w, h = _virtual_screen_bounds()
    return w, h


def _select_capture_bounds(
    monitors: list[dict[str, Any]], monitor_id: Optional[str] = None
) -> tuple[int, int, int, int]:
    target = None
    if monitor_id:
        target = next((m for m in monitors if m["id"] == monitor_id), None)
    if target is None:
        target = next((m for m in monitors if m.get("primary")), None)
    if target is None and monitors:
        target = monitors[0]
    if target:
        return (
            int(target["x"]),
            int(target["y"]),
            max(1, int(target["width"])),
            max(1, int(target["height"])),
        )
    return _virtual_screen_bounds()


def _enumerate_monitors() -> list[dict[str, Any]]:
    monitors: list[dict[str, Any]] = []

    def _cb(hmon: Any, _hdc: Any, _rect: Any, _data: int) -> bool:
        info = MONITORINFOEXW()
        info.cbSize = ctypes.sizeof(MONITORINFOEXW)
        if user32.GetMonitorInfoW(hmon, ctypes.byref(info)):
            r = info.rcMonitor
            wa = info.rcWork
            idx = len(monitors) + 1
            raw_name = info.szDevice.rstrip("\x00").strip()
            monitors.append(
                {
                    "id": f"mon-{idx}",
                    "name": raw_name or f"Display {idx}",
                    "x": int(r.left),
                    "y": int(r.top),
                    "width": int(r.right - r.left),
                    "height": int(r.bottom - r.top),
                    "primary": bool(info.dwFlags & MONITORINFOF_PRIMARY),
                    "workArea": {
                        "x": int(wa.left),
                        "y": int(wa.top),
                        "width": int(wa.right - wa.left),
                        "height": int(wa.bottom - wa.top),
                    },
                }
            )
        return True

    cb = MONITOR_ENUM_PROC(_cb)
    user32.EnumDisplayMonitors(None, None, cb, 0)
    return monitors


def _window_class_name(hwnd: Any) -> str:
    if not hwnd:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(256)
        n = int(user32.GetClassNameW(hwnd, buf, 256))
        return buf.value[:n] if n > 0 else ""
    except Exception:
        return ""


def _resolve_uwp_core_window(hwnd: int) -> int:
    """Resolve UWP ApplicationFrameWindow host hwnd to its inner CoreWindow child when present."""
    if not hwnd:
        return 0
    try:
        if _window_class_name(hwnd) == "ApplicationFrameWindow":
            child = user32.FindWindowExW(hwnd, None, "Windows.UI.Core.CoreWindow", None)
            if child:
                return int(child)
    except Exception:
        pass
    return int(hwnd)


def _hwnd_has_es_password(hwnd: Any) -> bool:
    """Return True if a Win32 Edit control carries the ES_PASSWORD style bit."""
    if not hwnd:
        return False
    try:
        style = int(user32.GetWindowLongW(hwnd, GWL_STYLE))
        return bool(style & ES_PASSWORD)
    except Exception:
        return False


def _window_privacy_flags(hwnd: Any) -> tuple[bool, bool, int]:
    """Return (cloaked, layered, alpha) for z-order occlusion checks."""
    cloaked = False
    if _dwmapi is not None:
        try:
            val = wintypes.DWORD(0)
            hr = _dwmapi.DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, ctypes.byref(val), ctypes.sizeof(val))
            cloaked = hr == 0 and bool(val.value)
        except Exception:
            pass
    layered = False
    alpha = 255
    try:
        ex_style = int(user32.GetWindowLongW(hwnd, GWL_EXSTYLE))
        if ex_style & WS_EX_LAYERED:
            layered = True
            cr = wintypes.DWORD(0)
            b_alpha = ctypes.c_ubyte(255)
            flags = wintypes.DWORD(0)
            if user32.GetLayeredWindowAttributes(hwnd, ctypes.byref(cr), ctypes.byref(b_alpha), ctypes.byref(flags)):
                if flags.value & LWA_ALPHA:
                    alpha = int(b_alpha.value)
                    if alpha >= 255:
                        layered = False
    except Exception:
        pass
    return cloaked, layered, alpha


def _enumerate_windows(extra_excluded: tuple[str, ...] = ()) -> list[dict[str, Any]]:
    windows: list[dict[str, Any]] = []

    def _cb(hwnd: Any, _data: int) -> bool:
        if len(windows) >= 48 or not user32.IsWindowVisible(hwnd):
            return True
        title = _read_window_title(hwnd)
        if not title.strip():
            return True
        rect = wintypes.RECT()
        if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
            return True
        w = int(rect.right - rect.left)
        h = int(rect.bottom - rect.top)
        if w < 50 or h < 30:
            return True
        pid = wintypes.DWORD(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        app_name = _process_name_from_pid(int(pid.value)) or "window"
        excluded = is_excluded_app(app_name, extra_excluded) or is_password_manager_window(
            app_name, title, extra_excluded=extra_excluded
        )
        cloaked, layered, alpha = _window_privacy_flags(hwnd)
        windows.append(
            {
                "hwnd": int(hwnd) if hwnd else 0,
                "appName": app_name,
                "windowTitle": "[Redacted Excluded App]" if excluded else title,
                "pid": int(pid.value),
                "box": {"x": int(rect.left), "y": int(rect.top), "w": w, "h": h},
                "minimized": bool(user32.IsIconic(hwnd)),
                "maximized": bool(user32.IsZoomed(hwnd)),
                "cloaked": cloaked,
                "layered": layered,
                "alpha": alpha,
                "excluded": excluded,
            }
        )
        return True

    cb = ENUM_WINDOWS_PROC(_cb)
    user32.EnumWindows(cb, 0)
    return windows


def _move_cursor(x: int, y: int) -> None:
    note_programmatic_move(x, y)
    user32.SetCursorPos(int(x), int(y))


def _click_left() -> None:
    send_mouse_flags(MOUSEEVENTF_LEFTDOWN, 0)
    send_mouse_flags(MOUSEEVENTF_LEFTUP, 0)


def _type_unicode_str(
    text: str,
    char_delay_ms: int,
    *,
    expected_hwnd: Optional[int] = None,
) -> tuple[bool, Optional[str], str]:
    """
    Pace Unicode typing char-by-char (floor 15 ms in Drive mode) with pre-char abort on:
      - operator interrupt
      - foreground window focus drift
      - physical modifier hold (Ctrl/Alt/Shift/Win)
    """
    if not text:
        return (True, None, "")
    delay = max(DRIVE_TYPE_MIN_DELAY_MS, int(char_delay_ms or 0))
    initial_hwnd = int(expected_hwnd) if expected_hwnd is not None else int(user32.GetForegroundWindow() or 0)
    encoded = text.encode("utf-16-le")
    for idx in range(0, len(encoded), 2):
        if is_user_interrupted():
            return (False, None, "Aborted typing: operator took physical control.")
        if any_modifier_held():
            return (False, "off_target_window", "Aborted typing: operator held a modifier key.")
        if initial_hwnd and int(user32.GetForegroundWindow() or 0) != initial_hwnd:
            return (False, "off_target_window", "Aborted typing: foreground window changed mid-type.")
        code_unit = int.from_bytes(encoded[idx : idx + 2], "little")
        if not send_unicode_code_unit(code_unit):
            return (False, "type_not_delivered", "SendInput did not deliver typed character.")
        if delay > 0 and not interruptible_sleep_ms(delay):
            return (False, None, "Aborted typing: operator took physical control.")
    if is_user_interrupted():
        return (False, None, "Aborted typing: operator took physical control.")
    return (True, None, "")


def _shell_execute_open(target: str) -> None:
    res = shell32.ShellExecuteW(None, "open", target, None, None, SW_SHOWNORMAL)
    if int(res) <= 32:
        raise RuntimeError(f"ShellExecuteW failed with code {int(res)}")


def _read_clipboard_text() -> str:
    opened = False
    for _ in range(3):
        if user32.OpenClipboard(None):
            opened = True
            break
        time.sleep(0.01)
    if not opened:
        raise RuntimeError("Could not open Windows clipboard.")
    try:
        handle = user32.GetClipboardData(CF_UNICODETEXT)
        if not handle:
            raise RuntimeError("Clipboard does not contain Unicode text.")
        ptr = kernel32.GlobalLock(handle)
        if not ptr:
            raise RuntimeError("Failed to lock clipboard memory.")
        try:
            text = ctypes.wstring_at(ptr)
            return text[:16384]
        finally:
            kernel32.GlobalUnlock(handle)
    finally:
        user32.CloseClipboard()


def _write_clipboard_text(text: str) -> None:
    buf = (text + "\x00").encode("utf-16-le")
    opened = False
    for _ in range(3):
        if user32.OpenClipboard(None):
            opened = True
            break
        time.sleep(0.01)
    if not opened:
        raise RuntimeError("Could not open Windows clipboard.")
    try:
        if not user32.EmptyClipboard():
            raise RuntimeError("Could not empty Windows clipboard.")
        hmem = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(buf))
        if not hmem:
            raise RuntimeError("GlobalAlloc failed.")
        ptr = kernel32.GlobalLock(hmem)
        if not ptr:
            raise RuntimeError("GlobalLock failed.")
        try:
            ctypes.memmove(ptr, buf, len(buf))
        finally:
            kernel32.GlobalUnlock(hmem)
        if not user32.SetClipboardData(CF_UNICODETEXT, hmem):
            raise RuntimeError("SetClipboardData failed.")
    finally:
        user32.CloseClipboard()


def _get_pycaw_volume_interface() -> Any:
    from ctypes import POINTER, cast  # noqa: PLC0415
    from comtypes import CLSCTX_ALL  # type: ignore  # noqa: PLC0415
    from pycaw.pycaw import AudioUtilities, IAudioEndpointVolume  # type: ignore  # noqa: PLC0415

    devices = AudioUtilities.GetSpeakers()
    interface = devices.Activate(IAudioEndpointVolume._iid_, CLSCTX_ALL, None)
    return cast(interface, POINTER(IAudioEndpointVolume))


def _set_master_volume_percent(percent: int) -> None:
    scalar = max(0.0, min(1.0, float(percent) / 100.0))
    try:
        volume = _get_pycaw_volume_interface()
        volume.SetMasterVolumeLevelScalar(scalar, None)
        return
    except ImportError as exc:
        raise RuntimeError(
            "pycaw/comtypes is not installed; run `pip install -r desktop/python-os-agent/requirements.txt` for master volume control."
        ) from exc
    except Exception as exc:
        raise RuntimeError(f"SetMasterVolumeLevelScalar failed: {exc}") from exc


def _get_master_volume_info() -> dict[str, Any]:
    try:
        volume = _get_pycaw_volume_interface()
        level = int(round(float(volume.GetMasterVolumeLevelScalar()) * 100.0))
        muted = bool(volume.GetMute())
        return {"level": clamp_volume_percent(level), "muted": muted}
    except ImportError as exc:
        raise RuntimeError(
            "pycaw/comtypes is not installed; run `pip install -r desktop/python-os-agent/requirements.txt` for master volume control."
        ) from exc
    except Exception as exc:
        raise RuntimeError(f"GetMasterVolumeLevelScalar failed: {exc}") from exc


def _set_master_mute(muted: bool) -> None:
    try:
        volume = _get_pycaw_volume_interface()
        volume.SetMute(1 if muted else 0, None)
    except ImportError as exc:
        raise RuntimeError(
            "pycaw/comtypes is not installed; run `pip install -r desktop/python-os-agent/requirements.txt` for master mute control."
        ) from exc
    except Exception as exc:
        raise RuntimeError(f"SetMute failed: {exc}") from exc


def _focus_window_reliable(hwnd: wintypes.HWND, minimized: bool = False) -> bool:
    """Reliably bring a window to the foreground, working around Windows foreground lock."""
    if minimized:
        user32.ShowWindow(hwnd, SW_RESTORE)
    fg_hwnd = user32.GetForegroundWindow()
    if fg_hwnd and int(fg_hwnd) == int(hwnd):
        return True
    cur_tid = int(kernel32.GetCurrentThreadId())
    fg_tid = int(user32.GetWindowThreadProcessId(fg_hwnd, None)) if fg_hwnd else 0
    attached = False
    try:
        user32.AllowSetForegroundWindow(0xFFFFFFFF)
        if fg_tid and fg_tid != cur_tid:
            attached = bool(user32.AttachThreadInput(fg_tid, cur_tid, True))
        user32.BringWindowToTop(hwnd)
        ok = bool(user32.SetForegroundWindow(hwnd))
        if not ok:
            user32.ShowWindow(hwnd, SW_RESTORE)
            ok = bool(user32.SetForegroundWindow(hwnd))
        return ok
    finally:
        if attached and fg_tid and fg_tid != cur_tid:
            user32.AttachThreadInput(fg_tid, cur_tid, False)


def _select_monitor_for_window(
    monitors: list[dict[str, Any]], box: dict[str, int]
) -> dict[str, Any]:
    cx = int(box["x"]) + int(box["w"]) // 2
    cy = int(box["y"]) + int(box["h"]) // 2
    for m in monitors:
        if m["x"] <= cx < m["x"] + m["width"] and m["y"] <= cy < m["y"] + m["height"]:
            return m
    primary = next((m for m in monitors if m.get("primary")), None)
    if primary:
        return primary
    if monitors:
        return monitors[0]
    vx, vy, vw, vh = _virtual_screen_bounds()
    return {
        "x": vx,
        "y": vy,
        "width": vw,
        "height": vh,
        "workArea": {"x": vx, "y": vy, "width": vw, "height": vh},
    }


def _collect_system_telemetry(monitors: list[dict[str, Any]]) -> dict[str, Any]:
    mem = MEMORYSTATUSEX()
    mem.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
    kernel32.GlobalMemoryStatusEx(ctypes.byref(mem))

    pwr = SYSTEM_POWER_STATUS()
    kernel32.GetSystemPowerStatus(ctypes.byref(pwr))
    battery_pct: Optional[int] = (
        int(pwr.BatteryLifePercent) if int(pwr.BatteryLifePercent) <= 100 else None
    )
    ac_power = int(pwr.ACLineStatus) == 1
    uptime_sec = int(kernel32.GetTickCount64() // 1000)

    return {
        "os": "Windows",
        "uptimeSec": uptime_sec,
        "cpuCores": os.cpu_count() or 1,
        "memoryTotalMb": int(mem.ullTotalPhys // (1024 * 1024)),
        "memoryAvailMb": int(mem.ullAvailPhys // (1024 * 1024)),
        "memoryLoadPct": int(mem.dwMemoryLoad),
        "batteryPct": battery_pct,
        "acPower": ac_power,
        "monitorCount": len(monitors),
        "firewallZeroInboundPorts": True,
        "inboundSocketsCount": 0,
        "transport": "local_anonymous_stdio_pipe",
    }


def _collect_shortcuts_recursive(
    directory: Path,
    depth: int,
    out: list[dict[str, str]],
    seen: set[str],
    mapping: dict[str, dict[str, str]],
    extra_excluded: tuple[str, ...],
    *,
    source: str = "start_menu",
    max_depth: int = 4,
    max_items: int = 500,
) -> None:
    if depth > max_depth or len(out) >= max_items or not directory.is_dir():
        return
    try:
        entries = list(directory.iterdir())
    except Exception:
        return
    for entry in entries:
        if len(out) >= max_items:
            break
        try:
            if entry.is_dir():
                _collect_shortcuts_recursive(
                    entry,
                    depth + 1,
                    out,
                    seen,
                    mapping,
                    extra_excluded,
                    source=source,
                    max_depth=max_depth,
                    max_items=max_items,
                )
            elif entry.suffix.lower() in (".lnk", ".url"):
                safe_name = sanitize_shortcut_name(entry.stem, extra_excluded)
                if not safe_name:
                    continue
                key = safe_name.lower()
                if key in seen:
                    continue
                seen.add(key)
                info = {
                    "name": safe_name,
                    "launchTarget": str(entry),
                    "source": source,
                }
                mapping[key] = info
                out.append(info)
        except Exception:
            continue


def _collect_registry_app_paths(
    out: list[dict[str, str]],
    seen: set[str],
    mapping: dict[str, dict[str, str]],
    extra_excluded: tuple[str, ...],
    *,
    max_items: int = 500,
) -> None:
    """Read-only scan of Windows Registry App Paths (HKLM & HKCU)."""
    try:
        import winreg  # type: ignore  # noqa: PLC0415
    except Exception:
        return

    subkey = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths"
    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        if len(out) >= max_items:
            break
        try:
            with winreg.OpenKey(hive, subkey, 0, winreg.KEY_READ) as root:
                idx = 0
                while len(out) < max_items:
                    try:
                        app_key_name = winreg.EnumKey(root, idx)
                    except OSError:
                        break
                    idx += 1
                    stem = Path(app_key_name).stem
                    safe_name = sanitize_shortcut_name(stem, extra_excluded)
                    if not safe_name:
                        continue
                    key = safe_name.lower()
                    if key in seen:
                        continue
                    try:
                        with winreg.OpenKey(root, app_key_name, 0, winreg.KEY_READ) as app_key:
                            val, _ = winreg.QueryValueEx(app_key, "")
                            target = str(val or "").strip().strip('"')
                            if not target or not target.lower().endswith(".exe"):
                                continue
                            if not Path(target).exists():
                                continue
                            seen.add(key)
                            info = {
                                "name": safe_name,
                                "launchTarget": target,
                                "source": "registry",
                            }
                            mapping[key] = info
                            out.append(info)
                    except Exception:
                        continue
        except Exception:
            continue


def _collect_store_apps(
    out: list[dict[str, str]],
    seen: set[str],
    mapping: dict[str, dict[str, str]],
    extra_excluded: tuple[str, ...],
    *,
    max_items: int = 500,
) -> None:
    """Read-only discovery of Microsoft Store / UWP apps via Get-StartApps."""
    if len(out) >= max_items:
        return
    try:
        proc = subprocess.run(
            [
                "powershell",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress",
            ],
            capture_output=True,
            text=True,
            timeout=4.5,
            check=False,
        )
        raw = (proc.stdout or "").strip()
        if not raw or proc.returncode != 0:
            return
        parsed = json.loads(raw)
        items = parsed if isinstance(parsed, list) else [parsed]
        for item in items:
            if len(out) >= max_items or not isinstance(item, dict):
                break
            raw_name = str(item.get("Name") or "").strip()
            app_id = str(item.get("AppID") or "").strip()
            safe_name = sanitize_shortcut_name(raw_name, extra_excluded)
            if not safe_name or not is_safe_apps_folder_id(app_id):
                continue
            key = safe_name.lower()
            if key in seen:
                continue
            seen.add(key)
            info = {
                "name": safe_name,
                "launchTarget": f"shell:AppsFolder\\{app_id}",
                "source": "store",
            }
            mapping[key] = info
            out.append(info)
    except Exception:
        return


def _default_user_search_roots() -> list[Path]:
    home = Path.home()
    candidates = [
        home / "Desktop",
        home / "Documents",
        home / "Downloads",
        home / "Pictures",
        home / "Music",
        home / "Videos",
        home / "OneDrive",
    ]
    seen: set[str] = set()
    roots: list[Path] = []
    for p in candidates:
        try:
            if p.is_dir():
                resolved = str(p.resolve()).lower()
                if resolved not in seen:
                    seen.add(resolved)
                    roots.append(p)
        except Exception:
            continue
    return roots


def _search_files_readonly(
    query: str,
    *,
    root: Optional[str] = None,
    max_results: int = 40,
    max_depth: int = 5,
    extra_excluded: tuple[str, ...] = (),
) -> list[dict[str, Any]]:
    """Read-only metadata search across user folders (never reads or modifies contents)."""
    needle = (query or "").strip().lower()
    if not needle:
        raise RuntimeError("Search query is required.")
    cap = max(1, min(100, int(max_results)))
    depth_cap = max(1, min(8, int(max_depth)))
    deadline = time.monotonic() + 3.5

    if root and root.strip():
        root_path = Path(root.strip()).expanduser()
        ok, err = is_safe_open_file_path(str(root_path), is_dir=True, extra_excluded=extra_excluded)
        if not ok:
            raise RuntimeError(err)
        if not root_path.is_dir():
            raise RuntimeError(f"Folder does not exist: {root}")
        roots = [root_path]
    else:
        roots = _default_user_search_roots()

    results: list[dict[str, Any]] = []
    seen: set[str] = set()

    def walk(directory: Path, depth: int) -> None:
        if len(results) >= cap or depth > depth_cap or time.monotonic() > deadline:
            return
        try:
            with os.scandir(directory) as it:
                entries = list(it)
        except Exception:
            return
        for entry in entries:
            if len(results) >= cap or time.monotonic() > deadline:
                break
            try:
                entry_path = entry.path
                entry_name = entry.name
                entry_lower = entry_name.lower()
                is_dir = entry.is_dir(follow_symlinks=False)
                if is_dir and entry_lower in BLOCKED_DIR_NAMES:
                    continue
                if is_sensitive_path(entry_path, extra_excluded):
                    continue
                if needle in entry_lower:
                    norm_key = entry_path.lower()
                    if norm_key not in seen:
                        seen.add(norm_key)
                        st = entry.stat(follow_symlinks=False)
                        ext = "" if is_dir else Path(entry_name).suffix.lower()
                        results.append(
                            {
                                "name": entry_name,
                                "path": entry_path,
                                "isDir": is_dir,
                                "sizeBytes": 0 if is_dir else int(st.st_size),
                                "modifiedAt": datetime.fromtimestamp(
                                    st.st_mtime, tz=timezone.utc
                                ).isoformat(),
                                "ext": ext,
                            }
                        )
                if is_dir and depth < depth_cap:
                    walk(Path(entry_path), depth + 1)
            except Exception:
                continue

    for base in roots:
        if len(results) >= cap or time.monotonic() > deadline:
            break
        walk(base, 0)

    return results


class WindowsOsEngine:
    def __init__(self) -> None:
        _init_dpi_awareness()
        self._lock = threading.Lock()
        self._last_frame_hash = ""
        self._capture_bounds: tuple[int, int, int, int] = _select_capture_bounds(
            _enumerate_monitors(), None
        )
        self._app_cache: dict[str, dict[str, str]] = {}
        self._app_list_cache: list[dict[str, str]] = []
        self._app_cache_ts: float = 0.0
        self._extra_excluded: tuple[str, ...] = ()
        self._uia_init = None
        if auto is not None:
            try:
                self._uia_init = auto.UIAutomationInitializerInThread()
            except Exception:
                self._uia_init = None

    def active_window_info(self) -> dict[str, Any]:
        hwnd = user32.GetForegroundWindow()
        title = _read_window_title(hwnd)
        pid = wintypes.DWORD(0)
        if hwnd:
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        app_name = _process_name_from_pid(int(pid.value)) or "Desktop"
        return {
            "hwnd": int(hwnd) if hwnd else 0,
            "appName": app_name,
            "windowTitle": title,
            "pid": int(pid.value),
        }

    def observe(self, payload: dict[str, Any]) -> dict[str, Any]:
        t0 = time.perf_counter_ns()
        if "mode" in payload and isinstance(payload["mode"], str):
            set_drive_monitoring(payload["mode"] == "drive")
        if isinstance(payload.get("excludedApps"), list):
            self._extra_excluded = tuple(
                str(x).strip().lower() for x in payload["excludedApps"] if str(x).strip()
            )

        active = self.active_window_info()
        monitors = _enumerate_monitors()
        windows = _enumerate_windows(self._extra_excluded)
        cap_x, cap_y, cap_w, cap_h = _select_capture_bounds(
            monitors, payload.get("monitorId")
        )
        self._capture_bounds = (cap_x, cap_y, cap_w, cap_h)

        if is_excluded_app(active["appName"], self._extra_excluded):
            return {
                "ok": True,
                "engine": ENGINE_NAME,
                "activeApp": {
                    "hwnd": active["hwnd"],
                    "appName": active["appName"],
                    "windowTitle": "[Redacted Excluded App]",
                    "pid": active["pid"],
                },
                "excluded": True,
                "viewport": {"width": cap_w, "height": cap_h},
                "monitors": monitors,
                "windows": windows,
                "elements": [],
                "frameChanged": False,
                "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
            }

        elements, _ = self._scan_uia_elements(active, cap_x, cap_y, cap_w, cap_h)
        excluded_rects = compute_visible_vault_rects(
            windows, extra_excluded=self._extra_excluded
        )
        if payload.get("excludePasswordFields", True):
            for el in elements:
                if el.get("isPassword") and isinstance(el.get("box"), dict):
                    excluded_rects.append(el["box"])

        if (
            payload.get("captureScope") == "single_app"
            and isinstance(payload.get("targetAppName"), str)
            and payload["targetAppName"].strip()
        ):
            target_needle = payload["targetAppName"].strip().lower()
            has_target = any(
                target_needle in str(w.get("appName", "")).lower()
                or target_needle in str(w.get("windowTitle", "")).lower()
                for w in windows
            )
            if has_target:
                for w in windows:
                    if w.get("minimized"):
                        continue
                    hay = f"{w.get('appName', '')} {w.get('windowTitle', '')}".lower()
                    if target_needle not in hay:
                        excluded_rects.append(w["box"])

        include_ss = bool(payload.get("includeScreenshot", True))
        include_regions = bool(payload.get("includeRegions", False) or include_ss)
        force_ss = bool(payload.get("forceScreenshot", False))
        screenshot_data_url, frame_changed, frame_hash, region_hashes = self._capture_screen_internal(
            (cap_x, cap_y, cap_w, cap_h),
            excluded_rects,
            include_ss,
            force_encode=force_ss,
            include_regions=include_regions,
        )
        cursor_busy = _is_cursor_busy()
        loading = bool(cursor_busy or has_busy_indicator(elements))

        out: dict[str, Any] = {
            "ok": True,
            "engine": ENGINE_NAME,
            "activeApp": active,
            "excluded": False,
            "viewport": {"width": cap_w, "height": cap_h},
            "monitors": monitors,
            "windows": windows,
            "elements": elements,
            "frameChanged": frame_changed,
            "cursorBusy": cursor_busy,
            "loading": loading,
            "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
        }
        if screenshot_data_url:
            out["screenshotDataUrl"] = screenshot_data_url
        if frame_hash:
            out["frameHash"] = frame_hash
        if region_hashes:
            out["regionHashes"] = region_hashes
        return out

    def _capture_screen_internal(
        self,
        bounds: tuple[int, int, int, int],
        excluded_rects: list[dict[str, int]],
        encode_jpeg: bool,
        force_encode: bool = False,
        include_regions: bool = False,
    ) -> tuple[Optional[str], bool, Optional[str], list[str]]:
        src_x, src_y, src_w, src_h = bounds

        max_w = 1280
        if src_w > max_w:
            ratio = max_w / float(src_w)
            dst_w = max_w
            dst_h = max(1, int(round(src_h * ratio)))
        else:
            dst_w, dst_h = src_w, src_h

        hdc_screen = user32.GetDC(None)
        if not hdc_screen:
            return (None, False, None, [])
        hdc_mem = gdi32.CreateCompatibleDC(hdc_screen)
        hbm = gdi32.CreateCompatibleBitmap(hdc_screen, src_w, src_h)
        if not hdc_mem or not hbm:
            if hbm:
                gdi32.DeleteObject(hbm)
            if hdc_mem:
                gdi32.DeleteDC(hdc_mem)
            user32.ReleaseDC(None, hdc_screen)
            return (None, False, None, [])

        old = gdi32.SelectObject(hdc_mem, hbm)
        gdi32.BitBlt(hdc_mem, 0, 0, src_w, src_h, hdc_screen, src_x, src_y, SRCCOPY)

        bmi = BITMAPINFO()
        bmi.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
        bmi.bmiHeader.biWidth = src_w
        bmi.bmiHeader.biHeight = -src_h
        bmi.bmiHeader.biPlanes = 1
        bmi.bmiHeader.biBitCount = 32
        bmi.bmiHeader.biCompression = BI_RGB

        buf_size = src_w * src_h * 4
        bgra = (ctypes.c_ubyte * buf_size)()
        lines = gdi32.GetDIBits(
            hdc_mem, hbm, 0, src_h, ctypes.byref(bgra), ctypes.byref(bmi), DIB_RGB_COLORS
        )

        gdi32.SelectObject(hdc_mem, old)
        gdi32.DeleteObject(hbm)
        gdi32.DeleteDC(hdc_mem)
        user32.ReleaseDC(None, hdc_screen)

        if lines == 0:
            return (None, False, None, [])

        raw_ba = bytearray(bytes(bgra))
        if excluded_rects:
            # Paint vault/password blackout directly into raw pixels BEFORE hashing/resize/JPEG encode.
            paint_blackout_rects_bgra(
                raw_ba,
                src_w,
                src_h,
                excluded_rects,
                origin_x=src_x,
                origin_y=src_y,
                fill=(12, 16, 24),
            )
        raw_bytes = bytes(raw_ba)
        frame_hash = fnv1a_64_hex(raw_bytes)
        region_hashes = _compute_region_hashes_bgra(raw_bytes, src_w, src_h) if include_regions else []
        with self._lock:
            changed = self._last_frame_hash != frame_hash
            self._last_frame_hash = frame_hash

        if not encode_jpeg or (not changed and not force_encode) or Image is None:
            return (None, changed, frame_hash, region_hashes)

        try:
            img = Image.frombuffer("RGBA", (src_w, src_h), raw_bytes, "raw", "BGRA", 0, 1).convert(
                "RGB"
            )
            if dst_w != src_w or dst_h != src_h:
                resample = getattr(getattr(Image, "Resampling", Image), "BILINEAR")
                img = img.resize((dst_w, dst_h), resample)

            out_buf = io.BytesIO()
            img.save(out_buf, format="JPEG", quality=74)
            data_url = f"data:image/jpeg;base64,{base64_encode(out_buf.getvalue())}"
            return (data_url, changed, frame_hash, region_hashes)
        except Exception:
            return (None, changed, frame_hash, region_hashes)

    def _invalidate_uia_cache(self) -> None:
        self._uia_cache: Optional[dict[str, Any]] = None

    def _scan_uia_elements(
        self,
        active: dict[str, Any],
        cap_origin_x: int,
        cap_origin_y: int,
        cap_w: int,
        cap_h: int,
        *,
        force_rescan: bool = False,
    ) -> tuple[list[dict[str, Any]], list[Any]]:
        hwnd = int(active.get("hwnd") or 0)
        title = str(active.get("windowTitle") or "")
        cached = getattr(self, "_uia_cache", None)
        now_m = time.monotonic()
        if (
            not force_rescan
            and isinstance(cached, dict)
            and cached.get("hwnd") == hwnd
            and cached.get("windowTitle") == title
            and cached.get("bounds") == (cap_origin_x, cap_origin_y, cap_w, cap_h)
            and (now_m - float(cached.get("scannedAt", 0.0))) < 3.0
        ):
            return list(cached.get("elements") or []), list(cached.get("rawControls") or [])

        elements: list[dict[str, Any]] = []
        raw_controls: list[Any] = []
        if auto is None:
            return elements, raw_controls

        try:
            target_hwnd = _resolve_uwp_core_window(hwnd) if hwnd else 0
            root = auto.ControlFromHandle(target_hwnd) if target_hwnd else auto.GetForegroundControl()
            if not root:
                return elements, raw_controls

            deadline = time.monotonic() + 0.45
            visited = 0

            def walk(ctrl: Any, depth: int = 0) -> None:
                nonlocal visited
                if len(elements) >= 120 or depth > 12 or visited >= 900 or time.monotonic() > deadline:
                    return
                visited += 1
                try:
                    if getattr(ctrl, "IsOffscreen", False):
                        return
                    ctype = ctrl.ControlTypeName or ""
                    if ctype in INTERACTIVE_UIA_TYPES:
                        rect = ctrl.BoundingRectangle
                        w = int(rect.right - rect.left)
                        h = int(rect.bottom - rect.top)
                        if w >= 4 and h >= 4:
                            is_pwd = False
                            try:
                                is_pwd = bool(ctrl.IsPassword)
                            except Exception:
                                pass
                            if not is_pwd and ctype == "EditControl":
                                try:
                                    nhwnd = int(getattr(ctrl, "NativeWindowHandle", 0) or 0)
                                    if nhwnd and _hwnd_has_es_password(nhwnd):
                                        is_pwd = True
                                except Exception:
                                    pass
                            enabled = True
                            try:
                                enabled = bool(ctrl.IsEnabled)
                            except Exception:
                                pass
                            focused = False
                            try:
                                focused = bool(ctrl.HasKeyboardFocus)
                            except Exception:
                                pass
                            role_raw = (
                                str(getattr(ctrl, "LocalizedControlType", "") or "")
                                or ctype.replace("Control", "")
                                or "control"
                            ).lower()
                            auto_id = str(getattr(ctrl, "AutomationId", "") or "")
                            if is_pwd:
                                label = "[Password Field]"
                            else:
                                raw_name = str(getattr(ctrl, "Name", "") or "").strip()
                                label = raw_name or role_raw
                            if len(label) > 80:
                                label = label[:80]

                            idx = len(elements) + 1
                            box = {
                                "x": int(rect.left),
                                "y": int(rect.top),
                                "w": w,
                                "h": h,
                            }
                            elements.append(
                                build_detected_element(
                                    index=idx,
                                    role=role_raw,
                                    name=label,
                                    label=label,
                                    box=box,
                                    cap_origin_x=cap_origin_x,
                                    cap_origin_y=cap_origin_y,
                                    cap_w=cap_w,
                                    cap_h=cap_h,
                                    enabled=enabled,
                                    focused=focused,
                                    is_password=is_pwd,
                                    app_name=active["appName"],
                                    window_title=active["windowTitle"],
                                    automation_id=auto_id,
                                    can_type=ctype in ("EditControl", "ComboBoxControl"),
                                )
                            )
                            raw_controls.append(ctrl)
                    for child in ctrl.GetChildren():
                        if len(elements) >= 120 or visited >= 900 or time.monotonic() > deadline:
                            break
                        walk(child, depth + 1)
                except Exception:
                    return

            walk(root, 0)
            self._uia_cache = {
                "hwnd": hwnd,
                "windowTitle": title,
                "bounds": (cap_origin_x, cap_origin_y, cap_w, cap_h),
                "scannedAt": time.monotonic(),
                "elements": elements,
                "rawControls": raw_controls,
            }
        except Exception:
            pass
        return elements, raw_controls

    def _focused_element_is_password(self) -> bool:
        if auto is None:
            return False
        try:
            focused = auto.GetFocusedControl()
            if not focused:
                return False
            if bool(getattr(focused, "IsPassword", False)):
                return True
            nhwnd = int(getattr(focused, "NativeWindowHandle", 0) or 0)
            if nhwnd and _hwnd_has_es_password(nhwnd):
                return True
            return False
        except Exception:
            return False

    def release_all(self) -> dict[str, Any]:
        t0 = time.perf_counter_ns()
        set_user_interrupt()
        set_drive_monitoring(False)
        self._invalidate_uia_cache()
        emergency_release_modifiers()
        return {
            "ok": True,
            "engine": ENGINE_NAME,
            "message": "Released all held modifier keys and mouse buttons.",
            "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
        }

    def sync_mode(self, payload: dict[str, Any]) -> dict[str, Any]:
        t0 = time.perf_counter_ns()
        drive = payload.get("mode") == "drive" or bool(payload.get("driveActive"))
        if isinstance(payload.get("excludedApps"), list):
            self._extra_excluded = tuple(
                str(x).strip().lower() for x in payload["excludedApps"] if str(x).strip()
            )
        set_drive_monitoring(drive)
        clear_user_interrupt()
        return {
            "ok": True,
            "engine": ENGINE_NAME,
            "message": f"Synced native hook monitoring (drive={str(drive).lower()}).",
            "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
        }

    def cancel_pending(self) -> dict[str, Any]:
        res = self.release_all()
        res["message"] = "Cancelled pending native OS action and released modifiers."
        return res

    def _discover_all_apps(self, force_refresh: bool = False) -> list[dict[str, str]]:
        now = time.monotonic()
        with self._lock:
            if not force_refresh and self._app_list_cache and (now - self._app_cache_ts) < 60.0:
                return list(self._app_list_cache)

        apps: list[dict[str, str]] = []
        seen: set[str] = set()
        mapping: dict[str, dict[str, str]] = {}

        # 1. Start Menu shortcuts (.lnk & .url)
        for env_key in ("APPDATA", "ProgramData"):
            base = os.environ.get(env_key)
            if not base:
                continue
            start_dir = (
                Path(base)
                / "Microsoft"
                / "Windows"
                / "Start Menu"
                / "Programs"
            )
            _collect_shortcuts_recursive(
                start_dir, 0, apps, seen, mapping, self._extra_excluded, source="start_menu"
            )

        # 2. Desktop shortcuts (.lnk & .url)
        desktop_dirs = [Path.home() / "Desktop"]
        public_dir = os.environ.get("PUBLIC")
        if public_dir:
            desktop_dirs.append(Path(public_dir) / "Desktop")
        for d_dir in desktop_dirs:
            _collect_shortcuts_recursive(
                d_dir, 0, apps, seen, mapping, self._extra_excluded, source="desktop", max_depth=2
            )

        # 3. Windows Registry App Paths (read-only)
        _collect_registry_app_paths(apps, seen, mapping, self._extra_excluded)

        # 4. Microsoft Store / UWP apps (read-only Get-StartApps)
        _collect_store_apps(apps, seen, mapping, self._extra_excluded)

        with self._lock:
            self._app_cache = mapping
            self._app_list_cache = apps
            self._app_cache_ts = now
        return list(apps)

    def _discover_start_menu_apps(self) -> list[dict[str, str]]:
        return self._discover_all_apps()

    def _lookup_cached_app(self, needle: str) -> Optional[dict[str, str]]:
        with self._lock:
            exact = self._app_cache.get(needle)
            if exact is not None:
                return exact
            prefix = next((v for k, v in self._app_cache.items() if k.startswith(needle)), None)
            if prefix is not None:
                return prefix
            return next((v for k, v in self._app_cache.items() if needle in k), None)

    def _launch_app_safely(self, app_key: str) -> str:
        ok, err = is_safe_app_name_for_open(app_key, self._extra_excluded)
        if not ok:
            raise RuntimeError(err)
        needle = (app_key or "").strip().lower()

        errors: list[str] = []
        allowlisted = resolve_allowlisted_app(needle)
        if allowlisted:
            try:
                _shell_execute_open(allowlisted)
                return f"Launched allowlisted app {app_key}"
            except Exception as exc:
                errors.append(f"{allowlisted}: {exc}")

        # Try known per-user install paths, Store AppIDs, and URI handlers for common Windows apps
        extra_targets: list[str] = []
        if needle in ("whatsapp", "whatsapp desktop", "wa"):
            extra_targets.extend([
                "whatsapp:",
                r"shell:AppsFolder\5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App",
            ])
        elif needle == "spotify":
            appdata = os.environ.get("APPDATA", "")
            if appdata:
                extra_targets.append(str(Path(appdata) / "Spotify" / "Spotify.exe"))
            extra_targets.append("spotify:")
        elif needle in ("code", "vscode", "vs code"):
            local_app = os.environ.get("LOCALAPPDATA", "")
            if local_app:
                extra_targets.append(
                    str(Path(local_app) / "Programs" / "Microsoft VS Code" / "Code.exe")
                )
        elif needle in ("telegram", "telegram desktop"):
            extra_targets.append("tg:")
        elif needle == "discord":
            extra_targets.append("discord:")
        elif needle == "slack":
            extra_targets.append("slack:")
        elif needle in ("teams", "microsoft teams", "ms teams"):
            extra_targets.append("msteams:")
        elif needle in ("settings", "windows settings"):
            extra_targets.append("ms-settings:")
        elif needle in ("store", "microsoft store", "windows store"):
            extra_targets.append("ms-windows-store:")
        elif needle in ("clock", "timer", "alarm", "alarms"):
            extra_targets.append("ms-clock:")
        elif needle == "camera":
            extra_targets.append("microsoft.windows.camera:")
        elif needle == "photos":
            extra_targets.append("ms-photos:")
        elif needle in ("mail", "outlook"):
            extra_targets.append("outlook:")

        for target in extra_targets:
            if target.endswith(":") or target.lower().startswith("shell:appsfolder\\"):
                if target.lower().startswith("shell:appsfolder\\"):
                    app_id = target.split("\\", 1)[1]
                    if not is_safe_apps_folder_id(app_id):
                        continue
                try:
                    _shell_execute_open(target)
                    return f"Launched {app_key} via URI ({target})"
                except Exception as exc:
                    errors.append(f"{target}: {exc}")
            elif Path(target).exists():
                try:
                    _shell_execute_open(target)
                    return f"Launched {app_key} from {target}"
                except Exception as exc:
                    errors.append(f"{target}: {exc}")

        with self._lock:
            cache_empty = len(self._app_cache) == 0
        if cache_empty:
            self._discover_all_apps()

        entry = self._lookup_cached_app(needle)
        if entry is None and not cache_empty:
            # Refresh once in case an app was installed recently
            self._discover_all_apps(force_refresh=True)
            entry = self._lookup_cached_app(needle)

        if entry is not None:
            _shell_execute_open(entry["launchTarget"])
            return f"Launched {entry.get('source', 'installed')} app {entry['name']}"

        if errors:
            raise RuntimeError(
                f"Could not launch '{app_key}' ({'; '.join(errors)})."
            )
        raise RuntimeError(
            f"App '{app_key}' was not found in allowlist, Start Menu, Desktop, Registry, or Microsoft Store apps."
        )

    def _open_file_safely(self, raw_path: str) -> str:
        clean = (raw_path or "").strip().strip('"')
        p = Path(clean).expanduser() if clean else None
        is_dir = bool(p and p.is_dir())
        ok, err = is_safe_open_file_path(clean, is_dir=is_dir, extra_excluded=self._extra_excluded)
        if not ok:
            raise RuntimeError(err)
        if p is None or not p.exists():
            raise RuntimeError(f"File or folder does not exist: {clean}")
        resolved = p.resolve()
        # Re-check resolved target so symlinks cannot bypass extension or credential blocks
        ok_res, err_res = is_safe_open_file_path(
            str(resolved), is_dir=resolved.is_dir(), extra_excluded=self._extra_excluded
        )
        if not ok_res:
            raise RuntimeError(err_res)
        _shell_execute_open(str(resolved))
        kind = "folder" if resolved.is_dir() else "file"
        return f"Opened {kind} (read/open-only): {resolved.name}"

    def _control_window(
        self,
        act: str,
        hwnd_opt: Any,
        filter_opt: Optional[str],
        payload: Optional[dict[str, Any]] = None,
    ) -> tuple[str, Optional[dict[str, Any]]]:
        p = payload or {}
        windows = _enumerate_windows(self._extra_excluded)
        target = None
        if isinstance(hwnd_opt, int) and hwnd_opt > 0:
            target = next((w for w in windows if w["hwnd"] == hwnd_opt), None)
        elif filter_opt:
            needle = filter_opt.strip().lower()
            target = next(
                (
                    w
                    for w in windows
                    if not w["excluded"]
                    and (
                        needle in w["appName"].lower()
                        or needle in w["windowTitle"].lower()
                    )
                ),
                None,
            )
        else:
            active = self.active_window_info()
            target = next((w for w in windows if w["hwnd"] == active["hwnd"]), None)

        if target is None:
            raise RuntimeError("No matching desktop window found.")
        if target["excluded"]:
            raise RuntimeError(
                f"Refusing window control on excluded app {target['appName']}."
            )

        hwnd = wintypes.HWND(target["hwnd"])
        if act == "focus_window":
            focused = _focus_window_reliable(hwnd, minimized=bool(target["minimized"]))
            suffix = "" if focused else " (best effort; OS foreground lock active)"
            return (f"Focused window: {target['windowTitle']} ({target['appName']}){suffix}", target)
        if act == "minimize_window":
            user32.ShowWindow(hwnd, SW_MINIMIZE)
            return (f"Minimized window: {target['appName']}", target)
        if act == "maximize_window":
            user32.ShowWindow(hwnd, SW_SHOWMAXIMIZED)
            return (f"Maximized window: {target['appName']}", target)
        if act == "restore_window":
            user32.ShowWindow(hwnd, SW_RESTORE)
            return (f"Restored window: {target['appName']}", target)
        if act == "close_window":
            if not user32.PostMessageW(hwnd, WM_CLOSE, 0, 0):
                raise RuntimeError("WM_CLOSE failed.")
            return (f"Sent WM_CLOSE to {target['appName']}", target)
        if act == "snap_window":
            preset = str(p.get("snap") or p.get("position") or "left")
            if preset.strip().lower() == "maximize":
                user32.ShowWindow(hwnd, SW_SHOWMAXIMIZED)
                return (f"Maximized window: {target['appName']}", target)
            monitors = _enumerate_monitors()
            mon = _select_monitor_for_window(monitors, target["box"])
            wa = mon.get("workArea") or {
                "x": mon["x"],
                "y": mon["y"],
                "width": mon["width"],
                "height": mon["height"],
            }
            rect = compute_snap_rect(preset, wa["x"], wa["y"], wa["width"], wa["height"])
            if target["minimized"] or target["maximized"]:
                user32.ShowWindow(hwnd, SW_RESTORE)
            ok = user32.SetWindowPos(
                hwnd,
                wintypes.HWND(HWND_TOP),
                rect["x"],
                rect["y"],
                rect["w"],
                rect["h"],
                SWP_NOZORDER | SWP_SHOWWINDOW,
            )
            if not ok:
                raise RuntimeError(f"SetWindowPos failed snapping {target['appName']} to '{preset}'.")
            return (
                f"Snapped {target['appName']} to {preset} ({rect['x']},{rect['y']} {rect['w']}x{rect['h']})",
                {"window": target, "rect": rect, "preset": preset},
            )
        if act == "move_window":
            x, y = p.get("x"), p.get("y")
            if x is None or y is None:
                raise RuntimeError("move_window requires x and y coordinates.")
            if target["minimized"] or target["maximized"]:
                user32.ShowWindow(hwnd, SW_RESTORE)
            flags = SWP_NOZORDER | SWP_NOSIZE | SWP_SHOWWINDOW
            w_arg, h_arg = 0, 0
            if p.get("width") is not None and p.get("height") is not None:
                flags = SWP_NOZORDER | SWP_SHOWWINDOW
                w_arg = max(120, int(p["width"]))
                h_arg = max(80, int(p["height"]))
            ok = user32.SetWindowPos(hwnd, wintypes.HWND(HWND_TOP), int(x), int(y), w_arg, h_arg, flags)
            if not ok:
                raise RuntimeError(f"SetWindowPos failed moving {target['appName']}.")
            return (f"Moved {target['appName']} to ({int(x)}, {int(y)})", target)
        if act == "resize_window":
            w_val = p.get("width") or p.get("w")
            h_val = p.get("height") or p.get("h")
            if w_val is None or h_val is None:
                raise RuntimeError("resize_window requires width and height.")
            if target["minimized"] or target["maximized"]:
                user32.ShowWindow(hwnd, SW_RESTORE)
            w_i, h_i = max(120, int(w_val)), max(80, int(h_val))
            ok = user32.SetWindowPos(
                hwnd,
                wintypes.HWND(HWND_TOP),
                0,
                0,
                w_i,
                h_i,
                SWP_NOZORDER | SWP_NOMOVE | SWP_SHOWWINDOW,
            )
            if not ok:
                raise RuntimeError(f"SetWindowPos failed resizing {target['appName']}.")
            return (f"Resized {target['appName']} to {w_i}x{h_i}", target)
        if act == "set_topmost":
            topmost = bool(p.get("topmost", True))
            insert_after = wintypes.HWND(HWND_TOPMOST if topmost else HWND_NOTOPMOST)
            ok = user32.SetWindowPos(
                hwnd, insert_after, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE
            )
            if not ok:
                raise RuntimeError(f"SetWindowPos failed updating topmost for {target['appName']}.")
            state = "always-on-top" if topmost else "normal z-order"
            return (f"Set {target['appName']} to {state}", {"window": target, "topmost": topmost})
        raise RuntimeError(f"Unsupported window op {act}")

    def _try_uia_background_action(
        self, ctrl: Any, act: str, text: str, meta: dict[str, Any]
    ) -> str:
        if act in ("click", "click_element"):
            for getter_name, method_name, verb in (
                ("GetInvokePattern", "Invoke", "invoked"),
                ("GetTogglePattern", "Toggle", "toggled"),
                ("GetSelectionItemPattern", "Select", "selected"),
                ("GetExpandCollapsePattern", "Expand", "expanded"),
            ):
                try:
                    getter = getattr(ctrl, getter_name, None)
                    pat = getter() if callable(getter) else None
                    if pat:
                        if getter_name == "GetExpandCollapsePattern":
                            state = getattr(pat, "ExpandCollapseState", None)
                            # 1 == Expanded in UIA ExpandCollapseState enum
                            if state == 1 and hasattr(pat, "Collapse"):
                                pat.Collapse()
                                return f"Background collapsed {meta['handle']} ({meta['label']})"
                        fn = getattr(pat, method_name, None)
                        if callable(fn):
                            fn()
                            return f"Background {verb} {meta['handle']} ({meta['label']})"
                except Exception:
                    pass
            try:
                legacy = ctrl.GetLegacyIAccessiblePattern()
                if legacy and hasattr(legacy, "DoDefaultAction"):
                    legacy.DoDefaultAction()
                    return f"Background default-action {meta['handle']} ({meta['label']})"
            except Exception:
                pass
        elif act in ("type", "type_element"):
            ok_len, len_err = check_drive_type_length(text)
            if not ok_len:
                raise ClientActionError(len_err or "Text too long.", "type_too_long")
            try:
                vp = ctrl.GetValuePattern()
                if vp:
                    if getattr(vp, "IsReadOnly", False):
                        raise ClientActionError(
                            f"Element {meta['handle']} is read-only.",
                            "read_only_field",
                        )
                    vp.SetValue(text)
                    return f"Background set value on {meta['handle']} ({typed_text_log_summary(text)})"
            except ClientActionError:
                raise
            except Exception:
                pass
            try:
                ctrl.SetFocus()
            except Exception:
                pass

        box = meta["box"]
        cx = box["x"] + box["w"] // 2
        cy = box["y"] + box["h"] // 2
        _move_cursor(cx, cy)
        _click_left()
        if act in ("type", "type_element"):
            ok_type, err_code, reason = _type_unicode_str(text, DRIVE_TYPE_MIN_DELAY_MS)
            if not ok_type:
                raise ClientActionError(reason, err_code)
            return f"Typed {typed_text_log_summary(text)} into {meta['handle']}"
        return f"Interacted with {meta['handle']} ({meta['label']})"

    def execute_action(self, payload: dict[str, Any]) -> dict[str, Any]:
        t0 = time.perf_counter_ns()
        if should_clear_user_interrupt(payload):
            clear_user_interrupt()
        if isinstance(payload.get("mode"), str):
            set_drive_monitoring(payload["mode"] == "drive")
        char_delay_ms, drag_steps, drag_step_ms = speed_profile(payload.get("speed"))
        char_delay_ms = max(resolve_drive_char_delay_ms(payload.get("speed")), char_delay_ms)

        act = str(payload.get("action") or "")
        if act not in READ_ONLY_OS_ACTIONS:
            self._invalidate_uia_cache()
        if is_user_interrupted() and act not in READ_ONLY_OS_ACTIONS:
            return {
                "ok": False,
                "engine": ENGINE_NAME,
                "message": "Paused after operator interrupt. Give a new command to resume.",
                "data": {"interrupted": True},
                "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
            }
        if act not in READ_ONLY_OS_ACTIONS:
            try:
                with exclusive_acting_lock(non_blocking=True, wait_s=0.75):
                    return self._execute_action_locked(
                        payload, act, t0, char_delay_ms, drag_steps, drag_step_ms
                    )
            except ActingLockBusyError as exc:
                return {
                    "ok": False,
                    "engine": ENGINE_NAME,
                    "errorCode": "acting_lock_busy",
                    "message": str(exc),
                    "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
                }
        return self._execute_action_locked(
            payload, act, t0, char_delay_ms, drag_steps, drag_step_ms
        )

    def _execute_action_locked(
        self,
        payload: dict[str, Any],
        act: str,
        t0: int,
        char_delay_ms: int,
        drag_steps: int,
        drag_step_ms: int,
    ) -> dict[str, Any]:
        active = self.active_window_info()

        if act == "list_windows":
            windows = _enumerate_windows(self._extra_excluded)
            return {
                "ok": True,
                "engine": ENGINE_NAME,
                "message": f"Enumerated {len(windows)} visible desktop windows.",
                "data": windows,
                "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
            }
        if act == "list_apps":
            force_refresh = bool(payload.get("refresh", False))
            apps = self._discover_all_apps(force_refresh=force_refresh)
            sources: dict[str, int] = {}
            for a in apps:
                src = str(a.get("source") or "other")
                sources[src] = sources.get(src, 0) + 1
            return {
                "ok": True,
                "engine": ENGINE_NAME,
                "message": f"Discovered {len(apps)} safe installed apps ({', '.join(f'{k}={v}' for k, v in sorted(sources.items())) or 'none'}).",
                "data": {"count": len(apps), "sources": sources, "apps": apps},
                "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
            }
        if act == "search_files":
            try:
                query = str(payload.get("query") or "")
                root = payload.get("searchRoot") or payload.get("root")
                max_results = int(payload.get("maxResults") or 40)
                items = _search_files_readonly(
                    query,
                    root=str(root) if root else None,
                    max_results=max_results,
                    extra_excluded=self._extra_excluded,
                )
                return {
                    "ok": True,
                    "engine": ENGINE_NAME,
                    "message": f"Found {len(items)} matching files/folders for '{query}' (read-only).",
                    "data": {"query": query, "count": len(items), "items": items},
                    "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
                }
            except Exception as exc:
                return {
                    "ok": False,
                    "engine": ENGINE_NAME,
                    "message": str(exc),
                    "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
                }
        if act == "system_info":
            info = _collect_system_telemetry(_enumerate_monitors())
            return {
                "ok": True,
                "engine": ENGINE_NAME,
                "message": "Collected system telemetry (0 inbound ports, firewall untouched).",
                "data": info,
                "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
            }
        if act == "clipboard_read":
            try:
                raw = _read_clipboard_text()
                scrubbed, redacted = redact_sensitive_text(raw)
                msg = (
                    "Read Windows clipboard (detected secrets redacted)."
                    if redacted
                    else f"Read {len(scrubbed)} characters from Windows clipboard."
                )
                return {
                    "ok": True,
                    "engine": ENGINE_NAME,
                    "message": msg,
                    "data": {"text": scrubbed, "redacted": redacted},
                    "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
                }
            except Exception as exc:
                return {
                    "ok": False,
                    "engine": ENGINE_NAME,
                    "message": str(exc),
                    "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
                }

        if is_excluded_app(active["appName"], self._extra_excluded) and act not in (
            "focus_window",
            "minimize_window",
            "media_key",
            "set_volume",
        ):
            return {
                "ok": False,
                "engine": ENGINE_NAME,
                "errorCode": "secure_field",
                "message": f"Blocked action inside excluded app {active['appName']}.",
                "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
            }

        if act not in READ_ONLY_OS_ACTIONS and act not in ("focus_window", "minimize_window", "media_key", "set_volume"):
            prompt_hit = detect_prompt_guard(
                str(active.get("appName") or ""),
                str(active.get("windowTitle") or ""),
                control_name=str(payload.get("targetLabel") or ""),
                user_task=str(payload.get("userTask") or ""),
            )
            if prompt_hit is not None:
                return {
                    "ok": False,
                    "engine": ENGINE_NAME,
                    "errorCode": prompt_hit["errorCode"],
                    "message": prompt_hit["reason"],
                    "data": {"promptKind": prompt_hit["kind"]},
                    "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
                }
            gate_hit = SafetyGate().evaluate(
                action=str(act),
                task=str(payload.get("userTask") or ""),
                app=str(active.get("appName") or ""),
                target_label=str(payload.get("targetLabel") or ""),
                text=str(payload.get("text") or ""),
                keys=tuple(payload.get("keys") or ()),
                element=payload.get("element") if isinstance(payload.get("element"), dict) else None,
                screen_text=str(active.get("windowTitle") or ""),
            )
            if gate_hit.decision == "block":
                return {
                    "ok": False,
                    "engine": ENGINE_NAME,
                    "errorCode": gate_hit.code,
                    "message": gate_hit.reason,
                    "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
                }

        bg_mode = payload.get("mode") == "background"
        cap_x, cap_y, cap_w, cap_h = self._capture_bounds
        if payload.get("monitorId"):
            cap_x, cap_y, cap_w, cap_h = _select_capture_bounds(
                _enumerate_monitors(), payload.get("monitorId")
            )
        is_norm = bool(payload.get("normalized"))
        data: Any = None

        try:
            if act in (
                "focus_window",
                "minimize_window",
                "maximize_window",
                "restore_window",
                "close_window",
                "snap_window",
                "move_window",
                "resize_window",
                "set_topmost",
            ):
                msg, data = self._control_window(
                    act, payload.get("hwnd"), payload.get("windowFilter"), payload
                )
            elif act == "clipboard_write":
                text = str(payload.get("text") or "")
                _, has_secret = redact_sensitive_text(text)
                if has_secret:
                    raise RuntimeError(
                        "Refused to write detected secret/API key to clipboard."
                    )
                _write_clipboard_text(text)
                msg = f"Copied {len(text)} characters to clipboard"
            elif act == "media_key":
                ma = str(payload.get("mediaAction") or "play_pause")
                vk = map_media_virtual_key(ma)
                if vk is None:
                    raise RuntimeError(f"Unsupported media action '{ma}'")
                send_key_vk(vk, False)
                send_key_vk(vk, True)
                msg = f"Dispatched hardware media key {ma}"
            elif act == "set_volume":
                lvl = resolve_volume_level(payload.get("volumeLevel"))
                _set_master_volume_percent(lvl)
                msg = f"System master volume set to {lvl}%"
                data = {"level": lvl}
            elif act == "get_volume":
                vol_info = _get_master_volume_info()
                msg = f"Master volume is {vol_info['level']}% (muted={vol_info['muted']})"
                data = vol_info
            elif act == "set_mute":
                muted = bool(payload.get("muted", True))
                _set_master_mute(muted)
                msg = f"System master audio {'muted' if muted else 'unmuted'}"
                data = {"muted": muted}
            elif act == "lock_screen":
                if not user32.LockWorkStation():
                    raise RuntimeError("LockWorkStation failed.")
                msg = "Workstation locked cleanly."
            elif act == "move":
                x, y = payload.get("x"), payload.get("y")
                if x is None or y is None:
                    raise RuntimeError("Missing coordinates for move")
                px, py = resolve_screen_point(
                    float(x),
                    float(y),
                    normalized=is_norm,
                    origin_x=cap_x,
                    origin_y=cap_y,
                    width=cap_w,
                    height=cap_h,
                )
                _move_cursor(px, py)
                msg = f"Moved pointer to ({px}, {py})"
            elif (
                act
                in (
                    "click",
                    "double_click",
                    "right_click",
                    "focus",
                    "type",
                    "click_element",
                    "focus_element",
                    "type_element",
                )
                and payload.get("targetHandle") is not None
            ):
                handle = str(payload.get("targetHandle") or "")
                elems, raw_ctrls = self._scan_uia_elements(active, cap_x, cap_y, cap_w, cap_h)
                match_idx = next(
                    (
                        i
                        for i, e in enumerate(elems)
                        if e["handle"] == handle or e["id"] == handle
                    ),
                    None,
                )
                if match_idx is None:
                    raise ClientActionError(
                        f"Element {handle} is no longer present on desktop.",
                        "stale_target",
                    )
                meta = elems[match_idx]
                if meta["isPassword"]:
                    raise ClientActionError(
                        "Password field interaction blocked for security.",
                        "secure_field",
                    )
                if not meta.get("enabled", True):
                    raise ClientActionError(
                        f"Element {handle} ({meta['label']}) is disabled.",
                        "element_disabled",
                    )
                expected_hash = str(
                    payload.get("expectedIdentityHash") or payload.get("identityHash") or ""
                ).strip().lower()
                if expected_hash and expected_hash != str(meta.get("identityHash", "")).lower():
                    raise ClientActionError(
                        f"Stale element handle {handle}: identityHash changed (expected {expected_hash}, got {meta.get('identityHash')}). Re-observe before acting.",
                        "stale_target",
                    )
                if bg_mode and act in ("click", "click_element", "type", "type_element"):
                    msg = self._try_uia_background_action(
                        raw_ctrls[match_idx],
                        act,
                        str(payload.get("text") or ""),
                        meta,
                    )
                else:
                    box = meta["box"]
                    cx = box["x"] + box["w"] // 2
                    cy = box["y"] + box["h"] // 2
                    _move_cursor(cx, cy)
                    time.sleep(0.015)
                    if act in ("click", "click_element"):
                        btn = str(payload.get("button") or "left").lower()
                        if btn == "right":
                            send_mouse_flags(MOUSEEVENTF_RIGHTDOWN, 0)
                            send_mouse_flags(MOUSEEVENTF_RIGHTUP, 0)
                            msg = f"Right-clicked {meta['handle']} ({meta['label']})"
                        elif btn == "middle":
                            send_mouse_flags(MOUSEEVENTF_MIDDLEDOWN, 0)
                            send_mouse_flags(MOUSEEVENTF_MIDDLEUP, 0)
                            msg = f"Middle-clicked {meta['handle']} ({meta['label']})"
                        elif int(payload.get("clickCount") or 1) >= 2:
                            _click_left()
                            time.sleep(0.045)
                            _click_left()
                            msg = f"Double-clicked {meta['handle']} ({meta['label']})"
                        else:
                            _click_left()
                            msg = f"Clicked {meta['handle']} ({meta['label']})"
                    elif act == "double_click":
                        _click_left()
                        time.sleep(0.045)
                        _click_left()
                        msg = f"Double-clicked {meta['handle']} ({meta['label']})"
                    elif act == "right_click":
                        send_mouse_flags(MOUSEEVENTF_RIGHTDOWN, 0)
                        send_mouse_flags(MOUSEEVENTF_RIGHTUP, 0)
                        msg = f"Right-clicked {meta['handle']} ({meta['label']})"
                    elif act in ("focus", "focus_element"):
                        try:
                            raw_ctrls[match_idx].SetFocus()
                        except Exception:
                            pass
                        msg = f"Focused {meta['handle']} ({meta['label']})"
                    else:  # type / type_element
                        txt_el = str(payload.get("text") or "")
                        ok_len, len_err = check_drive_type_length(txt_el)
                        if not ok_len:
                            raise ClientActionError(len_err or "Text too long.", "type_too_long")
                        _click_left()
                        interruptible_sleep_ms(25)
                        ok_type, err_code, reason = _type_unicode_str(
                            txt_el, char_delay_ms, expected_hwnd=active.get("hwnd")
                        )
                        if ok_type:
                            msg = f"Typed {typed_text_log_summary(txt_el)} into {meta['handle']}"
                        else:
                            raise ClientActionError(reason, err_code)
            elif act == "click":
                x, y = payload.get("x"), payload.get("y")
                if x is None or y is None:
                    raise RuntimeError("Missing coordinates for click")
                px, py = resolve_screen_point(
                    float(x),
                    float(y),
                    normalized=is_norm,
                    origin_x=cap_x,
                    origin_y=cap_y,
                    width=cap_w,
                    height=cap_h,
                )
                _move_cursor(px, py)
                time.sleep(0.012)
                btn = str(payload.get("button") or "left").lower()
                if btn == "right":
                    send_mouse_flags(MOUSEEVENTF_RIGHTDOWN, 0)
                    send_mouse_flags(MOUSEEVENTF_RIGHTUP, 0)
                    msg = f"Right-clicked ({px}, {py})"
                elif btn == "middle":
                    send_mouse_flags(MOUSEEVENTF_MIDDLEDOWN, 0)
                    send_mouse_flags(MOUSEEVENTF_MIDDLEUP, 0)
                    msg = f"Middle-clicked ({px}, {py})"
                elif int(payload.get("clickCount") or 1) >= 2:
                    _click_left()
                    time.sleep(0.045)
                    _click_left()
                    msg = f"Double-clicked ({px}, {py})"
                else:
                    _click_left()
                    msg = f"Clicked ({px}, {py})"
            elif act == "double_click":
                x, y = payload.get("x"), payload.get("y")
                if x is None or y is None:
                    raise RuntimeError("Missing coordinates for double_click")
                px, py = resolve_screen_point(
                    float(x),
                    float(y),
                    normalized=is_norm,
                    origin_x=cap_x,
                    origin_y=cap_y,
                    width=cap_w,
                    height=cap_h,
                )
                _move_cursor(px, py)
                time.sleep(0.012)
                _click_left()
                time.sleep(0.045)
                _click_left()
                msg = f"Double-clicked ({px}, {py})"
            elif act == "right_click":
                x, y = payload.get("x"), payload.get("y")
                if x is None or y is None:
                    raise RuntimeError("Missing coordinates for right_click")
                px, py = resolve_screen_point(
                    float(x),
                    float(y),
                    normalized=is_norm,
                    origin_x=cap_x,
                    origin_y=cap_y,
                    width=cap_w,
                    height=cap_h,
                )
                _move_cursor(px, py)
                time.sleep(0.012)
                send_mouse_flags(MOUSEEVENTF_RIGHTDOWN, 0)
                send_mouse_flags(MOUSEEVENTF_RIGHTUP, 0)
                msg = f"Right-clicked ({px}, {py})"
            elif act == "drag":
                x1, y1 = payload.get("x"), payload.get("y")
                x2, y2 = payload.get("x2"), payload.get("y2")
                if None in (x1, y1, x2, y2):
                    raise RuntimeError("Missing drag coordinates")
                x1i, y1i = resolve_screen_point(
                    float(x1),
                    float(y1),
                    normalized=is_norm,
                    origin_x=cap_x,
                    origin_y=cap_y,
                    width=cap_w,
                    height=cap_h,
                )
                x2i, y2i = resolve_screen_point(
                    float(x2),
                    float(y2),
                    normalized=is_norm,
                    origin_x=cap_x,
                    origin_y=cap_y,
                    width=cap_w,
                    height=cap_h,
                )
                _move_cursor(x1i, y1i)
                interruptible_sleep_ms(15)
                send_mouse_flags(MOUSEEVENTF_LEFTDOWN, 0)
                aborted = False
                for step in range(1, drag_steps + 1):
                    if is_user_interrupted():
                        aborted = True
                        break
                    ix = x1i + ((x2i - x1i) * step) // drag_steps
                    iy = y1i + ((y2i - y1i) * step) // drag_steps
                    _move_cursor(ix, iy)
                    if not interruptible_sleep_ms(drag_step_ms):
                        aborted = True
                        break
                send_mouse_flags(MOUSEEVENTF_LEFTUP, 0)
                if aborted:
                    raise RuntimeError("Aborted drag: operator took physical control.")
                msg = f"Dragged ({x1i},{y1i}) -> ({x2i},{y2i})"
            elif act == "scroll":
                if payload.get("x") is not None and payload.get("y") is not None:
                    px, py = resolve_screen_point(
                        float(payload["x"]),
                        float(payload["y"]),
                        normalized=is_norm,
                        origin_x=cap_x,
                        origin_y=cap_y,
                        width=cap_w,
                        height=cap_h,
                    )
                    _move_cursor(px, py)
                wheel_x, wheel_y = resolve_scroll_deltas(payload.get("dx"), payload.get("dy"))
                if wheel_x != 0:
                    send_mouse_flags(MOUSEEVENTF_HWHEEL, wheel_x)
                if wheel_y != 0:
                    send_mouse_flags(MOUSEEVENTF_WHEEL, wheel_y)
                if wheel_x == 0 and wheel_y == 0:
                    msg = "No scroll emitted (dx=0, dy=0)"
                else:
                    msg = f"Scrolled wheel (dx={wheel_x}, dy={wheel_y})"
            elif act in ("type", "type_text"):
                if self._focused_element_is_password():
                    raise ClientActionError(
                        "Blocked autonomous typing into a password field.",
                        "secure_field",
                    )
                txt = str(payload.get("text") or "")
                ok_len, len_err = check_drive_type_length(txt)
                if not ok_len:
                    raise ClientActionError(len_err or "Text too long.", "type_too_long")
                ok_type, err_code, reason = _type_unicode_str(
                    txt, char_delay_ms, expected_hwnd=active.get("hwnd")
                )
                if ok_type:
                    msg = f"Typed {typed_text_log_summary(txt)}"
                else:
                    raise ClientActionError(reason, err_code)
            elif act == "hotkey":
                raw_keys = payload.get("keys") if isinstance(payload.get("keys"), list) else payload.get("key")
                if is_paste_hotkey(raw_keys) and self._focused_element_is_password():
                    raise ClientActionError(
                        "Blocked clipboard paste hotkey into a password field.",
                        "secure_field",
                    )
                vks = parse_hotkey_vks(raw_keys)
                if not vks:
                    raise RuntimeError(f"Unknown hotkey: {raw_keys}")
                for vk in vks:
                    send_key_vk(vk, False)
                for vk in reversed(vks):
                    send_key_vk(vk, True)
                label = "+".join(str(k) for k in raw_keys) if isinstance(raw_keys, list) else str(raw_keys)
                msg = f"Pressed hotkey {label}"
            elif act in ("press", "press_key"):
                raw = str(payload.get("key") or "")
                if is_paste_hotkey(raw) and self._focused_element_is_password():
                    raise ClientActionError(
                        "Blocked clipboard paste hotkey into a password field.",
                        "secure_field",
                    )
                vks = parse_hotkey_vks(raw)
                if not vks:
                    raise RuntimeError(f"Unknown key: {raw}")
                for vk in vks:
                    send_key_vk(vk, False)
                for vk in reversed(vks):
                    send_key_vk(vk, True)
                msg = f"Pressed {raw}"
            elif act in ("hold", "hold_key"):
                raw = str(payload.get("key") or "")
                vk = map_virtual_key(raw)
                if vk is None:
                    raise RuntimeError(f"Unknown hold key: {raw}")
                send_key_vk(vk, False)
                msg = f"Held {raw}"
            elif act in ("release", "release_key"):
                raw = str(payload.get("key") or "")
                vk = map_virtual_key(raw)
                if vk is None:
                    raise RuntimeError(f"Unknown release key: {raw}")
                send_key_vk(vk, True)
                msg = f"Released {raw}"
            elif act == "open_app":
                app_key = str(payload.get("app") or payload.get("appName") or "")
                msg = self._launch_app_safely(app_key)
            elif act == "open_file":
                raw_path = str(payload.get("filePath") or payload.get("path") or "")
                msg = self._open_file_safely(raw_path)
            elif act == "open_url":
                url = str(payload.get("url") or "").strip()
                if not is_safe_http_url(url):
                    raise RuntimeError("Only http/https URLs are allowed.")
                _shell_execute_open(url)
                msg = f"Opened URL {url}"
            elif act == "wait":
                ms = max(50, min(10000, int(payload.get("waitMs") or payload.get("ms") or 250)))
                if not interruptible_sleep_ms(ms):
                    raise RuntimeError("Wait interrupted by operator input.")
                msg = f"Waited {ms}ms"
            else:
                raise RuntimeError(f"Action '{act}' not supported natively.")

            out_res: dict[str, Any] = {
                "ok": True,
                "engine": ENGINE_NAME,
                "message": msg,
                "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
            }
            if data is not None:
                out_res["data"] = data
            return out_res
        except ClientActionError as exc:
            err_out: dict[str, Any] = {
                "ok": False,
                "engine": ENGINE_NAME,
                "message": str(exc),
                "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
            }
            if exc.error_code:
                err_out["errorCode"] = exc.error_code
            return err_out
        except Exception as exc:
            return {
                "ok": False,
                "engine": ENGINE_NAME,
                "message": str(exc),
                "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
            }
