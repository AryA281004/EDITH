# Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
# Copyright (c) Walid Boulanouar. Adapted for E.D.I.T.H. Windows OS Agent.
"""Windows foreground activation, transient-surface, shell-hit, and Run-box checks."""

from __future__ import annotations

import ctypes
import sys
import time
from typing import Any, Optional

SHELL_CLASSES: frozenset[str] = frozenset(
    {
        "Shell_TrayWnd",
        "Shell_SecondaryTrayWnd",
        "Progman",
        "WorkerW",
    }
)
MENU_CLASS = "#32768"
DIALOG_CLASS = "#32770"

WINDOWS_TRANSIENT_EXES: dict[str, str] = {
    "startmenuexperiencehost.exe": "search",
    "searchhost.exe": "search",
    "searchapp.exe": "search",
    "shellexperiencehost.exe": "popup",
    "textinputhost.exe": "popup",
}

GUI_INMENUMODE = 0x0004
GUI_POPUPMENUMODE = 0x0010
GW_OWNER = 4
GA_ROOT = 2
GWL_STYLE = -16
GWL_EXSTYLE = -20
WS_POPUP = 0x80000000
WS_CAPTION = 0x00C00000
WS_EX_TOOLWINDOW = 0x00000080
SW_RESTORE = 9


def is_shell_class(class_name: str) -> bool:
    """Return True for taskbar or desktop shell window classes."""
    return (class_name or "").strip() in SHELL_CLASSES


def classify_transient_surface(
    *,
    class_name: str = "",
    exe_name: str = "",
    gui_flags: int = 0,
    style: int = 0,
    ex_style: int = 0,
    has_owner: bool = False,
) -> Optional[str]:
    """
    Classify transient surfaces that dismiss on click-elsewhere:
      - 'menu': active menu mode or Win32 menu class (#32768)
      - 'search': Start menu or Windows Search overlay
      - 'popup': shell flyout or owned/tool popup without title bar
      - None: normal top-level application window or dialog
    """
    if int(gui_flags) & (GUI_INMENUMODE | GUI_POPUPMENUMODE):
        return "menu"
    if (class_name or "").strip() == MENU_CLASS:
        return "menu"
    exe_low = (exe_name or "").strip().lower()
    if exe_low in WINDOWS_TRANSIENT_EXES:
        return WINDOWS_TRANSIENT_EXES[exe_low]
    owned = bool(has_owner) or bool(int(ex_style) & WS_EX_TOOLWINDOW)
    if (int(style) & WS_POPUP) and not (int(style) & WS_CAPTION) and owned:
        return "popup"
    return None


def is_run_box_surface(class_name: str, exe_name: str) -> bool:
    """Return True when the foreground window is the Win+R Run dialog owned by explorer.exe."""
    return (class_name or "").strip() == DIALOG_CLASS and (exe_name or "").strip().lower() == "explorer.exe"


def is_planned_app_window(
    *,
    class_name: str = "",
    exe_name: str = "",
    style: int = 0,
    ex_style: int = 0,
    has_owner: bool = False,
) -> bool:
    """Return False for taskbar, desktop, menus, Start/Search, or uncaptioned popups."""
    cls = (class_name or "").strip()
    if not cls or cls in SHELL_CLASSES or cls == MENU_CLASS:
        return False
    exe_low = (exe_name or "").strip().lower()
    if exe_low in WINDOWS_TRANSIENT_EXES:
        return False
    owned = bool(has_owner) or bool(int(ex_style) & WS_EX_TOOLWINDOW)
    if (int(style) & WS_POPUP) and not (int(style) & WS_CAPTION) and owned:
        return False
    return True


if sys.platform == "win32":  # pragma: no cover
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    class GUITHREADINFO(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.DWORD),
            ("flags", wintypes.DWORD),
            ("hwndActive", wintypes.HWND),
            ("hwndFocus", wintypes.HWND),
            ("hwndCapture", wintypes.HWND),
            ("hwndMenuOwner", wintypes.HWND),
            ("hwndMoveSize", wintypes.HWND),
            ("hwndCaret", wintypes.HWND),
            ("rcCaret", wintypes.RECT),
        ]

    user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetClassNameW.restype = ctypes.c_int
    user32.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
    user32.GetWindow.restype = wintypes.HWND
    user32.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
    user32.GetAncestor.restype = wintypes.HWND
    user32.WindowFromPoint.argtypes = [wintypes.POINT]
    user32.WindowFromPoint.restype = wintypes.HWND
    user32.GetGUIThreadInfo.argtypes = [wintypes.DWORD, ctypes.POINTER(GUITHREADINFO)]
    user32.GetGUIThreadInfo.restype = wintypes.BOOL
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.GetWindowLongW.restype = ctypes.c_long
    user32.GetForegroundWindow.argtypes = []
    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    user32.SetForegroundWindow.restype = wintypes.BOOL
    user32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
    user32.AttachThreadInput.restype = wintypes.BOOL
    user32.IsIconic.argtypes = [wintypes.HWND]
    user32.IsIconic.restype = wintypes.BOOL
    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.ShowWindow.restype = wintypes.BOOL
    user32.IsWindow.argtypes = [wintypes.HWND]
    user32.IsWindow.restype = wintypes.BOOL
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.IsWindowVisible.restype = wintypes.BOOL
    kernel32.GetCurrentThreadId.argtypes = []
    kernel32.GetCurrentThreadId.restype = wintypes.DWORD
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

    def _cls(hwnd: Any) -> str:
        buf = ctypes.create_unicode_buffer(256)
        n = int(user32.GetClassNameW(hwnd, buf, 256))
        return buf.value[:n] if n > 0 else ""

    def _exe_of(hwnd: Any) -> str:
        pid = wintypes.DWORD(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not pid.value:
            return ""
        handle = kernel32.OpenProcess(0x1000, False, pid.value)
        if not handle:
            return ""
        try:
            size = wintypes.DWORD(1024)
            buf = ctypes.create_unicode_buffer(1024)
            if kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)) and size.value:
                return buf.value[: size.value].rsplit("\\", 1)[-1].lower()
            return ""
        finally:
            kernel32.CloseHandle(handle)

    def transient_front() -> Optional[str]:
        try:
            hwnd = user32.GetForegroundWindow()
            if not hwnd:
                return None
            thread = user32.GetWindowThreadProcessId(hwnd, None)
            gui_flags = 0
            if thread:
                info = GUITHREADINFO(cbSize=ctypes.sizeof(GUITHREADINFO))
                if user32.GetGUIThreadInfo(thread, ctypes.byref(info)):
                    gui_flags = int(info.flags)
            style = int(user32.GetWindowLongW(hwnd, GWL_STYLE)) & 0xFFFFFFFF
            ex = int(user32.GetWindowLongW(hwnd, GWL_EXSTYLE)) & 0xFFFFFFFF
            return classify_transient_surface(
                class_name=_cls(hwnd),
                exe_name=_exe_of(hwnd),
                gui_flags=gui_flags,
                style=style,
                ex_style=ex,
                has_owner=bool(user32.GetWindow(hwnd, GW_OWNER)),
            )
        except Exception:
            return None

    def shell_at(x: float, y: float) -> bool:
        try:
            hwnd = user32.WindowFromPoint(wintypes.POINT(int(round(x)), int(round(y))))
            root = user32.GetAncestor(hwnd, GA_ROOT) if hwnd else None
            return bool(root) and is_shell_class(_cls(root))
        except Exception:
            return False

    def run_box_front() -> bool:
        try:
            hwnd = user32.GetForegroundWindow()
            return bool(hwnd) and is_run_box_surface(_cls(hwnd), _exe_of(hwnd))
        except Exception:
            return False

    def window_at(x: float, y: float) -> Optional[tuple[int, int]]:
        try:
            hwnd = user32.WindowFromPoint(wintypes.POINT(int(round(x)), int(round(y))))
            root = user32.GetAncestor(hwnd, GA_ROOT) if hwnd else None
            if not root:
                return None
            style = int(user32.GetWindowLongW(root, GWL_STYLE)) & 0xFFFFFFFF
            ex = int(user32.GetWindowLongW(root, GWL_EXSTYLE)) & 0xFFFFFFFF
            if not is_planned_app_window(
                class_name=_cls(root),
                exe_name=_exe_of(root),
                style=style,
                ex_style=ex,
                has_owner=bool(user32.GetWindow(root, GW_OWNER)),
            ):
                return None
            pid = wintypes.DWORD(0)
            user32.GetWindowThreadProcessId(root, ctypes.byref(pid))
            return (int(root), int(pid.value)) if pid.value else None
        except Exception:
            return None

    def activate_window_verified(hwnd: int, timeout_s: float = 0.8) -> bool:
        if not hwnd or not user32.IsWindow(hwnd):
            return False
        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, SW_RESTORE)
        deadline = time.monotonic() + max(0.15, timeout_s)
        while time.monotonic() <= deadline:
            if int(user32.GetForegroundWindow() or 0) == int(hwnd):
                return True
            me = kernel32.GetCurrentThreadId()
            front = user32.GetForegroundWindow()
            theirs = user32.GetWindowThreadProcessId(front, None) if front else 0
            attached = bool(theirs) and theirs != me and bool(user32.AttachThreadInput(me, theirs, True))
            try:
                user32.SetForegroundWindow(hwnd)
            finally:
                if attached:
                    user32.AttachThreadInput(me, theirs, False)
            time.sleep(0.05)
        return int(user32.GetForegroundWindow() or 0) == int(hwnd)

else:

    def transient_front() -> Optional[str]:
        return None

    def shell_at(x: float, y: float) -> bool:
        return False

    def run_box_front() -> bool:
        return False

    def window_at(x: float, y: float) -> Optional[tuple[int, int]]:
        return None

    def activate_window_verified(hwnd: int, timeout_s: float = 0.8) -> bool:
        return False
