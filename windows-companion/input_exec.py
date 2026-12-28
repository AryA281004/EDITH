"""
Win32 Input Executor, Held-Key Cleanup, Double-Esc Emergency Stop Hook,
and Pointer Takeover Detector.
"""

from __future__ import annotations

import ctypes
import subprocess
import sys
import threading
import time
from typing import Callable, Dict, Set

from accessibility import invoke_element_by_index

try:
    import pynput  # type: ignore
    from pynput import keyboard, mouse
except ImportError:
    pynput = None
    keyboard = None
    mouse = None

# Strictly allowlisted launchable apps on Windows (never arbitrary shell execution)
ALLOWLIST_APPS: Dict[str, list[str]] = {
    "notepad": ["notepad.exe"],
    "calc": ["calc.exe"],
    "calculator": ["calc.exe"],
    "explorer": ["explorer.exe"],
    "downloads": ["explorer.exe", "shell:Downloads"],
    "chrome": ["cmd", "/c", "start", "", "chrome"],
    "msedge": ["cmd", "/c", "start", "", "msedge"],
    "edge": ["cmd", "/c", "start", "", "msedge"],
}


class WinInputExecutor:
    def __init__(self, on_emergency_stop: Callable[[], None], on_user_interrupt: Callable[[str], None]) -> None:
        self.on_emergency_stop = on_emergency_stop
        self.on_user_interrupt = on_user_interrupt
        self.held_keys: Set[str] = set()
        self.last_agent_pos: tuple[int, int] | None = None
        self.last_agent_move_ts = 0.0
        self._last_esc_ts = 0.0
        self._kb_controller = keyboard.Controller() if keyboard else None
        self._ms_controller = mouse.Controller() if mouse else None
        self._kb_listener = None
        self._ms_listener = None
        self._active = False

    def start_hooks(self) -> None:
        if keyboard is None or mouse is None:
            return

        def on_key_press(key: object) -> None:
            if key == keyboard.Key.esc:
                now = time.time()
                if now - self._last_esc_ts <= 1.0:
                    self._last_esc_ts = 0.0
                    self.release_all()
                    threading.Thread(target=self.on_emergency_stop, daemon=True).start()
                else:
                    self._last_esc_ts = now
            elif self._active and (time.time() - self.last_agent_move_ts > 0.15):
                threading.Thread(target=lambda: self.on_user_interrupt("User pressed key"), daemon=True).start()

        def on_move(x: int, y: int) -> None:
            if not self._active or self.last_agent_pos is None:
                return
            if time.time() - self.last_agent_move_ts < 0.12:
                return
            dx = abs(x - self.last_agent_pos[0])
            dy = abs(y - self.last_agent_pos[1])
            if (dx * dx + dy * dy) ** 0.5 > 18:
                self._active = False
                threading.Thread(target=lambda: self.on_user_interrupt("User moved mouse"), daemon=True).start()

        self._kb_listener = keyboard.Listener(on_press=on_key_press)
        self._kb_listener.daemon = True
        self._kb_listener.start()

        self._ms_listener = mouse.Listener(on_move=on_move)
        self._ms_listener.daemon = True
        self._ms_listener.start()

    def stop_hooks(self) -> None:
        if self._kb_listener:
            self._kb_listener.stop()
        if self._ms_listener:
            self._ms_listener.stop()

    def _map_key(self, token: str):
        if keyboard is None:
            return token
        low = token.lower()
        mapping = {
            "control": keyboard.Key.ctrl,
            "ctrl": keyboard.Key.ctrl,
            "shift": keyboard.Key.shift,
            "alt": keyboard.Key.alt,
            "meta": keyboard.Key.cmd,
            "win": keyboard.Key.cmd,
            "enter": keyboard.Key.enter,
            "return": keyboard.Key.enter,
            "tab": keyboard.Key.tab,
            "escape": keyboard.Key.esc,
            "esc": keyboard.Key.esc,
            "space": keyboard.Key.space,
            "backspace": keyboard.Key.backspace,
            "delete": keyboard.Key.delete,
            "arrowup": keyboard.Key.up,
            "arrowdown": keyboard.Key.down,
            "arrowleft": keyboard.Key.left,
            "arrowright": keyboard.Key.right,
        }
        return mapping.get(low, token)

    def release_all(self) -> list[str]:
        released: list[str] = []
        self._active = False
        if self._kb_controller:
            for k in list(self.held_keys):
                try:
                    self._kb_controller.release(self._map_key(k))
                    released.append(f"key:{k}")
                except Exception:
                    pass
        self.held_keys.clear()
        return released

    def execute(self, payload: dict) -> tuple[bool, str]:
        action = str(payload.get("action", ""))
        self._active = True
        try:
            if action in ("click_element", "focus_element", "type_element"):
                idx = int(payload.get("elementIndex", 0))
                act = "type" if action == "type_element" else "focus" if action == "focus_element" else "click"
                return invoke_element_by_index(idx, text=payload.get("text"), action=act)

            if action == "open_app":
                name = str(payload.get("appName", "")).strip().lower()
                if name not in ALLOWLIST_APPS:
                    return False, f"App '{name}' is not in companion ALLOWLIST_APPS"
                subprocess.Popen(ALLOWLIST_APPS[name], shell=False)
                return True, f"Launched {name}"

            if action == "open_url":
                url = str(payload.get("url", ""))
                if not url.startswith(("https://", "http://")):
                    return False, "Only http/https URLs permitted"
                if sys.platform == "win32":
                    import webbrowser
                    webbrowser.open(url)
                    return True, f"Opened URL {url}"
                return False, "Non-Windows host"

            if not self._ms_controller or not self._kb_controller:
                return False, "pynput not installed; run pip install -r requirements.txt"

            if action == "move":
                x, y = int(payload.get("x", 0)), int(payload.get("y", 0))
                self.last_agent_move_ts = time.time()
                self.last_agent_pos = (x, y)
                self._ms_controller.position = (x, y)
                return True, f"Moved cursor to ({x}, {y})"

            if action in ("click", "double_click", "right_click"):
                x = payload.get("x")
                y = payload.get("y")
                if x is not None and y is not None:
                    self.last_agent_move_ts = time.time()
                    self.last_agent_pos = (int(x), int(y))
                    self._ms_controller.position = (int(x), int(y))
                btn = mouse.Button.right if action == "right_click" else mouse.Button.left
                cnt = 2 if action == "double_click" else int(payload.get("clickCount", 1))
                self._ms_controller.click(btn, cnt)
                return True, f"{action} executed"

            if action == "scroll":
                dx = int(payload.get("dx", 0)) // 120
                dy = -int(payload.get("dy", 420)) // 120
                self._ms_controller.scroll(dx, dy)
                return True, f"Scrolled dx={dx}, dy={dy}"

            if action == "type_text":
                text = str(payload.get("text", ""))
                self._kb_controller.type(text)
                return True, f"Typed {len(text)} chars"

            if action == "press_key":
                k = self._map_key(str(payload.get("key", "")))
                self._kb_controller.press(k)
                self._kb_controller.release(k)
                return True, f"Pressed {payload.get('key')}"

            if action == "hotkey":
                keys = [self._map_key(str(t)) for t in payload.get("keys", [])]
                for k in keys:
                    self._kb_controller.press(k)
                for k in reversed(keys):
                    self._kb_controller.release(k)
                return True, f"Pressed hotkey {payload.get('keys')}"

            if action == "hold_key":
                tok = str(payload.get("key", ""))
                self._kb_controller.press(self._map_key(tok))
                self.held_keys.add(tok)
                return True, f"Holding {tok}"

            if action == "release_key":
                tok = str(payload.get("key", ""))
                self._kb_controller.release(self._map_key(tok))
                self.held_keys.discard(tok)
                return True, f"Released {tok}"

            if action == "wait":
                ms = min(10000, max(50, int(payload.get("waitMs", 500))))
                time.sleep(ms / 1000.0)
                return True, f"Waited {ms}ms"

            return False, f"Unsupported native action: {action}"
        except Exception as exc:
            return False, str(exc)
        finally:
            self.last_agent_move_ts = time.time()
