#!/usr/bin/env python3
"""E.D.I.T.H. Native Python Backend Integration Script.

Provides a unified, safe, zero-inbound-port Python layer for:
  1. System control     — volume/mute, media keys, power/RAM/uptime telemetry,
                          secret-redacted clipboard, allowlisted & Start Menu app
                          launch, safe http/https URL open, workstation lock.
  2. Window management  — enumerate visible windows (redacting password managers),
                          reliable foreground focus (AttachThreadInput), minimize,
                          maximize, restore, move, resize, taskbar-aware snap,
                          always-on-top toggle, and guarded WM_CLOSE.
  3. Desktop automation — UIA element indexing (#N), background Invoke/ValuePattern,
                          SendInput pointer/keyboard/hotkey injection (with
                          KEYEVENTF_EXTENDEDKEY), 0..1000 multi-monitor coordinates,
                          identityHash staleness verification, password-field
                          blackout, and physical-input interrupt hooks.
  4. E.D.I.T.H. bridge  — optional stdlib HTTP client (`EdithServerClient`) to
                          communicate with the Express backend and `daemon` mode
                          to run the anonymous stdin/stdout JSON-RPC worker.

Safety defaults:
  - `dry_run=True` by default on `EdithDesktopBackend` and CLI mutation commands
    (pass `--execute` on the CLI or `dry_run=False` in Python to inject real input).
  - Fail-closed approval callback gate before `close_window` and `lock_screen`
    (pass `--confirm` on the CLI to acknowledge destructive commands).
  - Zero inbound listening ports opened anywhere.
"""

from __future__ import annotations

import argparse
import dataclasses
import importlib.util
import json
import os
import platform
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable, Optional

# Ensure sibling modules resolve cleanly regardless of caller CWD
AGENT_DIR = Path(__file__).resolve().parent
if str(AGENT_DIR) not in sys.path:
    sys.path.insert(0, str(AGENT_DIR))

from protocol import (  # noqa: E402
    EXCLUDED_APPS,
    WINDOW_SNAP_PRESETS,
    build_hmac_envelope,
    clamp_volume_percent,
    compute_snap_rect,
    is_excluded_app,
    is_safe_app_name_for_open,
    is_safe_http_url,
    is_safe_open_file_path,
    redact_sensitive_text,
    requires_approval,
    speed_profile,
)

if sys.platform == "win32":
    from win32_os import ENGINE_NAME, WindowsOsEngine as _BaseOsEngine  # noqa: E402
else:
    from stub_os import StubOsEngine as _BaseOsEngine  # noqa: E402

    ENGINE_NAME = _BaseOsEngine.ENGINE_NAME

ApprovalCallback = Callable[[str, dict[str, Any]], bool]

READ_ONLY_ACTIONS: frozenset[str] = frozenset(
    {
        "observe",
        "list_windows",
        "list_apps",
        "search_files",
        "system_info",
        "clipboard_read",
        "get_volume",
        "ping",
    }
)


@dataclasses.dataclass(frozen=True)
class ActionResult:
    """Structured result returned by every EdithDesktopBackend call."""

    ok: bool
    action: str
    engine: str
    message: str
    duration_us: int
    dry_run: bool = False
    requires_approval: bool = False
    data: Any = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "ok": self.ok,
            "action": self.action,
            "engine": self.engine,
            "message": self.message,
            "durationUs": self.duration_us,
            "dryRun": self.dry_run,
            "firewallZeroInboundPorts": True,
        }
        if self.requires_approval:
            out["requiresApproval"] = True
        if self.data is not None:
            out["data"] = self.data
        return out


class EdithDesktopBackend:
    """Thread-safe native Python automation & system-control backend for E.D.I.T.H.

    Defaults to `dry_run=True` so accidental mutations cannot fire without
    explicit opt-in. Destructive operations (`close_window`, `lock_screen`)
    additionally require either an approving `approval_callback` or
    `confirm_destructive=True`.
    """

    def __init__(
        self,
        *,
        dry_run: bool = True,
        mode: str = "dry_run",
        speed: str = "normal",
        excluded_apps: Optional[list[str]] = None,
        approval_callback: Optional[ApprovalCallback] = None,
        os_engine: Optional[Any] = None,
    ) -> None:
        self._lock = threading.RLock()
        self._dry_run = bool(dry_run)
        self._mode = mode if mode in ("dry_run", "guide", "background", "drive") else "dry_run"
        self._speed = speed if speed in ("slow", "normal", "fast") else "normal"
        self._excluded_apps: tuple[str, ...] = tuple(
            str(x).strip().lower() for x in (excluded_apps or []) if str(x).strip()
        )
        self._approval_callback = approval_callback
        self._engine = os_engine if os_engine is not None else _BaseOsEngine()
        self._engine_name = getattr(self._engine, "ENGINE_NAME", ENGINE_NAME)

    # ── Configuration ─────────────────────────────────────────────────────

    @property
    def engine_name(self) -> str:
        return self._engine_name

    @property
    def dry_run(self) -> bool:
        with self._lock:
            return self._dry_run

    def set_policy(
        self,
        *,
        dry_run: Optional[bool] = None,
        mode: Optional[str] = None,
        speed: Optional[str] = None,
        excluded_apps: Optional[list[str]] = None,
    ) -> dict[str, Any]:
        with self._lock:
            if dry_run is not None:
                self._dry_run = bool(dry_run)
            if mode is not None:
                norm_mode = mode.strip().lower()
                if norm_mode not in ("dry_run", "guide", "background", "drive"):
                    raise ValueError(
                        f"Unsupported mode '{mode}'. Expected dry_run, guide, background, or drive."
                    )
                self._mode = norm_mode
            if speed is not None:
                norm_speed = speed.strip().lower()
                if norm_speed not in ("slow", "normal", "fast"):
                    raise ValueError(f"Unsupported speed '{speed}'. Expected slow, normal, or fast.")
                self._speed = norm_speed
            if excluded_apps is not None:
                self._excluded_apps = tuple(
                    str(x).strip().lower() for x in excluded_apps if str(x).strip()
                )
            sync_payload = {
                "mode": self._mode,
                "driveActive": (not self._dry_run) and self._mode == "drive",
                "excludedApps": list(self._excluded_apps),
            }
        self._engine.sync_mode(sync_payload)
        return self.get_status()

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            char_delay_ms, drag_steps, drag_step_ms = speed_profile(self._speed)
            return {
                "ok": True,
                "engine": self._engine_name,
                "platform": sys.platform,
                "osRelease": platform.release(),
                "pythonVersion": platform.python_version(),
                "dryRun": self._dry_run,
                "mode": self._mode,
                "speed": self._speed,
                "speedProfile": {
                    "charDelayMs": char_delay_ms,
                    "dragSteps": drag_steps,
                    "dragStepMs": drag_step_ms,
                },
                "excludedApps": sorted(set(EXCLUDED_APPS).union(self._excluded_apps)),
                "firewallZeroInboundPorts": True,
                "inboundSocketsCount": 0,
                "transport": "local_in_process_or_stdio_pipe",
            }

    def doctor(self) -> dict[str, Any]:
        """Inspect host environment and optional native dependency readiness."""
        deps: dict[str, bool] = {}
        for mod in ("PIL", "uiautomation", "comtypes", "pycaw"):
            deps[mod] = importlib.util.find_spec(mod) is not None

        recommendations: list[str] = []
        if sys.platform != "win32":
            recommendations.append(
                f"Host is '{sys.platform}'. Win32/UIA automation runs natively on Windows; non-Windows hosts use the safe stub engine."
            )
        else:
            missing = [m for m, present in deps.items() if not present]
            if missing:
                recommendations.append(
                    f"Missing Python packages ({', '.join(missing)}). Run: pip install -r desktop/python-os-agent/requirements.txt"
                )

        return {
            "ok": True,
            "status": self.get_status(),
            "dependencies": deps,
            "nativeWindowsReady": sys.platform == "win32" and deps["PIL"] and deps["uiautomation"],
            "audioControlReady": sys.platform == "win32" and deps["pycaw"] and deps["comtypes"],
            "recommendations": recommendations,
        }

    # ── Core Dispatch With Safety Guards ──────────────────────────────────

    def dispatch(
        self,
        action: str,
        payload: Optional[dict[str, Any]] = None,
        *,
        confirm_destructive: bool = False,
        force_dry_run: Optional[bool] = None,
    ) -> ActionResult:
        t0 = time.perf_counter_ns()
        act = (action or "").strip().lower()
        body = dict(payload or {})

        with self._lock:
            effective_dry_run = self._dry_run if force_dry_run is None else bool(force_dry_run)
            mode = self._mode
            speed = self._speed
            extra_excluded = self._excluded_apps
            approval_cb = self._approval_callback

        if not act:
            return ActionResult(
                ok=False,
                action="",
                engine=self._engine_name,
                message="Action name is required.",
                duration_us=_elapsed_us(t0),
                dry_run=effective_dry_run,
            )

        # Enforce URL safety before hitting OS or even dry-run echo
        if act == "open_url":
            url = str(body.get("url") or "").strip()
            if not is_safe_http_url(url):
                return ActionResult(
                    ok=False,
                    action=act,
                    engine=self._engine_name,
                    message="Blocked unsafe URL: only http:// and https:// URLs are permitted.",
                    duration_us=_elapsed_us(t0),
                    dry_run=effective_dry_run,
                )

        # Enforce safe open-only app launch validation (even in dry-run)
        if act == "open_app":
            app_name = str(body.get("app") or body.get("appName") or "")
            ok_app, err_app = is_safe_app_name_for_open(app_name, extra_excluded)
            if not ok_app:
                return ActionResult(
                    ok=False,
                    action=act,
                    engine=self._engine_name,
                    message=err_app,
                    duration_us=_elapsed_us(t0),
                    dry_run=effective_dry_run,
                )

        # Enforce read/open-only safety for file/folder opening (even in dry-run)
        if act == "open_file":
            raw_path = str(body.get("filePath") or body.get("path") or "").strip().strip('"')
            p_check = Path(raw_path).expanduser() if raw_path else None
            is_dir = bool(p_check and p_check.is_dir())
            ok_file, err_file = is_safe_open_file_path(
                raw_path, is_dir=is_dir, extra_excluded=extra_excluded
            )
            if not ok_file:
                return ActionResult(
                    ok=False,
                    action=act,
                    engine=self._engine_name,
                    message=err_file,
                    duration_us=_elapsed_us(t0),
                    dry_run=effective_dry_run,
                )

        if act == "search_files":
            query = str(body.get("query") or "").strip()
            if not query:
                return ActionResult(
                    ok=False,
                    action=act,
                    engine=self._engine_name,
                    message="Search query is required.",
                    duration_us=_elapsed_us(t0),
                    dry_run=False,
                )
            root_val = body.get("searchRoot") or body.get("root")
            if root_val:
                ok_root, err_root = is_safe_open_file_path(
                    str(root_val), is_dir=True, extra_excluded=extra_excluded
                )
                if not ok_root:
                    return ActionResult(
                        ok=False,
                        action=act,
                        engine=self._engine_name,
                        message=err_root,
                        duration_us=_elapsed_us(t0),
                        dry_run=False,
                    )

        if act == "clipboard_write":
            _, has_secret = redact_sensitive_text(str(body.get("text") or ""))
            if has_secret:
                return ActionResult(
                    ok=False,
                    action=act,
                    engine=self._engine_name,
                    message="Refused to write detected secret/API key to clipboard.",
                    duration_us=_elapsed_us(t0),
                    dry_run=effective_dry_run,
                )

        # Fail-closed approval gate for destructive desktop operations
        if requires_approval(act, body) and not confirm_destructive and not effective_dry_run:
            approved = False
            if approval_cb is not None:
                try:
                    approved = bool(approval_cb(act, body))
                except Exception:
                    approved = False
            if not approved:
                return ActionResult(
                    ok=False,
                    action=act,
                    engine=self._engine_name,
                    message=f"Approval required before executing destructive action '{act}'.",
                    duration_us=_elapsed_us(t0),
                    dry_run=False,
                    requires_approval=True,
                )

        # Read-only observation & telemetry bypass dry_run
        if act == "observe":
            obs_payload = {
                "mode": mode,
                "excludedApps": list(extra_excluded),
                **body,
            }
            raw = self._engine.observe(obs_payload)
            return ActionResult(
                ok=bool(raw.get("ok", False)),
                action=act,
                engine=str(raw.get("engine") or self._engine_name),
                message=str(raw.get("message") or "Observed desktop state."),
                duration_us=int(raw.get("durationUs") or _elapsed_us(t0)),
                dry_run=False,
                data=raw,
            )

        if act == "ping":
            return ActionResult(
                ok=True,
                action="ping",
                engine=self._engine_name,
                message="pong",
                duration_us=_elapsed_us(t0),
                dry_run=False,
                data={"firewallZeroInboundPorts": True},
            )

        if act == "release_all":
            raw = self._engine.release_all()
            return ActionResult(
                ok=bool(raw.get("ok", True)),
                action=act,
                engine=str(raw.get("engine") or self._engine_name),
                message=str(raw.get("message") or "Released all modifiers."),
                duration_us=int(raw.get("durationUs") or _elapsed_us(t0)),
                dry_run=False,
            )

        if effective_dry_run and act not in READ_ONLY_ACTIONS:
            summary_payload, _ = redact_sensitive_text(json.dumps(body, ensure_ascii=False))
            return ActionResult(
                ok=True,
                action=act,
                engine=self._engine_name,
                message=f"[DRY-RUN] Would execute '{act}' (mode={mode}, speed={speed}) payload={summary_payload}",
                duration_us=_elapsed_us(t0),
                dry_run=True,
                requires_approval=requires_approval(act, body),
                data={"plannedAction": act, "plannedPayload": body},
            )

        exec_payload = {
            "mode": mode,
            "speed": speed,
            **body,
            "action": act,
        }
        raw = self._engine.execute_action(exec_payload)
        return ActionResult(
            ok=bool(raw.get("ok", False)),
            action=act,
            engine=str(raw.get("engine") or self._engine_name),
            message=str(raw.get("message") or ""),
            duration_us=int(raw.get("durationUs") or _elapsed_us(t0)),
            dry_run=False,
            data=raw.get("data"),
        )

    # ── Observation & System Control Helpers ──────────────────────────────

    def observe(
        self,
        *,
        include_screenshot: bool = True,
        monitor_id: Optional[str] = None,
        capture_scope: str = "whole_screen",
        target_app_name: str = "",
        exclude_password_fields: bool = True,
    ) -> ActionResult:
        payload: dict[str, Any] = {
            "includeScreenshot": bool(include_screenshot),
            "captureScope": capture_scope,
            "excludePasswordFields": bool(exclude_password_fields),
        }
        if monitor_id:
            payload["monitorId"] = monitor_id
        if target_app_name:
            payload["targetAppName"] = target_app_name
        return self.dispatch("observe", payload)

    def system_info(self) -> ActionResult:
        return self.dispatch("system_info")

    def list_apps(self, *, refresh: bool = False) -> ActionResult:
        return self.dispatch("list_apps", {"refresh": bool(refresh)})

    def search_files(
        self,
        query: str,
        *,
        root: Optional[str] = None,
        max_results: int = 40,
    ) -> ActionResult:
        payload: dict[str, Any] = {
            "query": str(query),
            "maxResults": max(1, min(100, int(max_results))),
        }
        if root:
            payload["searchRoot"] = str(root)
        return self.dispatch("search_files", payload)

    def open_file(self, path: str, *, force_dry_run: Optional[bool] = None) -> ActionResult:
        return self.dispatch("open_file", {"filePath": str(path)}, force_dry_run=force_dry_run)

    def clipboard_read(self) -> ActionResult:
        return self.dispatch("clipboard_read")

    def clipboard_write(self, text: str, *, force_dry_run: Optional[bool] = None) -> ActionResult:
        return self.dispatch("clipboard_write", {"text": text}, force_dry_run=force_dry_run)

    def set_volume(self, level: int, *, force_dry_run: Optional[bool] = None) -> ActionResult:
        return self.dispatch(
            "set_volume",
            {"volumeLevel": clamp_volume_percent(level)},
            force_dry_run=force_dry_run,
        )

    def get_volume(self) -> ActionResult:
        return self.dispatch("get_volume")

    def set_mute(self, muted: bool, *, force_dry_run: Optional[bool] = None) -> ActionResult:
        return self.dispatch("set_mute", {"muted": bool(muted)}, force_dry_run=force_dry_run)

    def media_key(self, action: str, *, force_dry_run: Optional[bool] = None) -> ActionResult:
        return self.dispatch("media_key", {"mediaAction": action}, force_dry_run=force_dry_run)

    def launch_app(self, app_name: str, *, force_dry_run: Optional[bool] = None) -> ActionResult:
        return self.dispatch("open_app", {"app": app_name}, force_dry_run=force_dry_run)

    def open_url(self, url: str, *, force_dry_run: Optional[bool] = None) -> ActionResult:
        return self.dispatch("open_url", {"url": url}, force_dry_run=force_dry_run)

    def lock_screen(
        self, *, confirm_destructive: bool = False, force_dry_run: Optional[bool] = None
    ) -> ActionResult:
        return self.dispatch(
            "lock_screen",
            {},
            confirm_destructive=confirm_destructive,
            force_dry_run=force_dry_run,
        )

    def release_all(self) -> ActionResult:
        return self.dispatch("release_all")

    # ── Window Management Helpers ─────────────────────────────────────────

    def list_windows(self) -> ActionResult:
        return self.dispatch("list_windows")

    def focus_window(
        self,
        *,
        hwnd: Optional[int] = None,
        window_filter: Optional[str] = None,
        force_dry_run: Optional[bool] = None,
    ) -> ActionResult:
        return self.dispatch(
            "focus_window",
            _window_selector(hwnd, window_filter),
            force_dry_run=force_dry_run,
        )

    def minimize_window(
        self,
        *,
        hwnd: Optional[int] = None,
        window_filter: Optional[str] = None,
        force_dry_run: Optional[bool] = None,
    ) -> ActionResult:
        return self.dispatch(
            "minimize_window",
            _window_selector(hwnd, window_filter),
            force_dry_run=force_dry_run,
        )

    def maximize_window(
        self,
        *,
        hwnd: Optional[int] = None,
        window_filter: Optional[str] = None,
        force_dry_run: Optional[bool] = None,
    ) -> ActionResult:
        return self.dispatch(
            "maximize_window",
            _window_selector(hwnd, window_filter),
            force_dry_run=force_dry_run,
        )

    def restore_window(
        self,
        *,
        hwnd: Optional[int] = None,
        window_filter: Optional[str] = None,
        force_dry_run: Optional[bool] = None,
    ) -> ActionResult:
        return self.dispatch(
            "restore_window",
            _window_selector(hwnd, window_filter),
            force_dry_run=force_dry_run,
        )

    def close_window(
        self,
        *,
        hwnd: Optional[int] = None,
        window_filter: Optional[str] = None,
        confirm_destructive: bool = False,
        force_dry_run: Optional[bool] = None,
    ) -> ActionResult:
        return self.dispatch(
            "close_window",
            _window_selector(hwnd, window_filter),
            confirm_destructive=confirm_destructive,
            force_dry_run=force_dry_run,
        )

    def snap_window(
        self,
        preset: str,
        *,
        hwnd: Optional[int] = None,
        window_filter: Optional[str] = None,
        force_dry_run: Optional[bool] = None,
    ) -> ActionResult:
        # Validate preset eagerly so callers get clear errors in dry-run too
        compute_snap_rect(preset, 0, 0, 1920, 1080)
        payload = _window_selector(hwnd, window_filter)
        payload["snap"] = preset
        return self.dispatch("snap_window", payload, force_dry_run=force_dry_run)

    def move_window(
        self,
        x: int,
        y: int,
        *,
        width: Optional[int] = None,
        height: Optional[int] = None,
        hwnd: Optional[int] = None,
        window_filter: Optional[str] = None,
        force_dry_run: Optional[bool] = None,
    ) -> ActionResult:
        payload = _window_selector(hwnd, window_filter)
        payload["x"] = int(x)
        payload["y"] = int(y)
        if width is not None and height is not None:
            payload["width"] = int(width)
            payload["height"] = int(height)
        return self.dispatch("move_window", payload, force_dry_run=force_dry_run)

    def resize_window(
        self,
        width: int,
        height: int,
        *,
        hwnd: Optional[int] = None,
        window_filter: Optional[str] = None,
        force_dry_run: Optional[bool] = None,
    ) -> ActionResult:
        payload = _window_selector(hwnd, window_filter)
        payload["width"] = int(width)
        payload["height"] = int(height)
        return self.dispatch("resize_window", payload, force_dry_run=force_dry_run)

    def set_topmost(
        self,
        topmost: bool = True,
        *,
        hwnd: Optional[int] = None,
        window_filter: Optional[str] = None,
        force_dry_run: Optional[bool] = None,
    ) -> ActionResult:
        payload = _window_selector(hwnd, window_filter)
        payload["topmost"] = bool(topmost)
        return self.dispatch("set_topmost", payload, force_dry_run=force_dry_run)

    # ── Desktop Automation Helpers ────────────────────────────────────────

    def click(
        self,
        *,
        target_handle: Optional[str] = None,
        expected_identity_hash: Optional[str] = None,
        x: Optional[float] = None,
        y: Optional[float] = None,
        normalized: bool = False,
        button: str = "left",
        click_count: int = 1,
        force_dry_run: Optional[bool] = None,
    ) -> ActionResult:
        payload: dict[str, Any] = {
            "button": button,
            "clickCount": max(1, int(click_count)),
            "normalized": bool(normalized),
        }
        if target_handle:
            payload["targetHandle"] = target_handle
            if expected_identity_hash:
                payload["expectedIdentityHash"] = expected_identity_hash
        elif x is not None and y is not None:
            payload["x"] = float(x)
            payload["y"] = float(y)
        else:
            return ActionResult(
                ok=False,
                action="click",
                engine=self._engine_name,
                message="click requires either target_handle (e.g. '#1') or x/y coordinates.",
                duration_us=1,
                dry_run=self.dry_run if force_dry_run is None else force_dry_run,
            )
        return self.dispatch("click", payload, force_dry_run=force_dry_run)

    def type_text(
        self,
        text: str,
        *,
        target_handle: Optional[str] = None,
        expected_identity_hash: Optional[str] = None,
        force_dry_run: Optional[bool] = None,
    ) -> ActionResult:
        payload: dict[str, Any] = {"text": str(text)}
        if target_handle:
            payload["targetHandle"] = target_handle
            if expected_identity_hash:
                payload["expectedIdentityHash"] = expected_identity_hash
        return self.dispatch("type", payload, force_dry_run=force_dry_run)

    def press_key(self, key: str, *, force_dry_run: Optional[bool] = None) -> ActionResult:
        return self.dispatch("press", {"key": key}, force_dry_run=force_dry_run)

    def hotkey(self, keys: Any, *, force_dry_run: Optional[bool] = None) -> ActionResult:
        payload = {"keys": list(keys)} if isinstance(keys, (list, tuple)) else {"key": str(keys)}
        return self.dispatch("hotkey", payload, force_dry_run=force_dry_run)

    def drag(
        self,
        x: float,
        y: float,
        x2: float,
        y2: float,
        *,
        normalized: bool = False,
        force_dry_run: Optional[bool] = None,
    ) -> ActionResult:
        return self.dispatch(
            "drag",
            {
                "x": float(x),
                "y": float(y),
                "x2": float(x2),
                "y2": float(y2),
                "normalized": bool(normalized),
            },
            force_dry_run=force_dry_run,
        )

    def scroll(
        self,
        dy: int = 240,
        dx: int = 0,
        *,
        x: Optional[float] = None,
        y: Optional[float] = None,
        normalized: bool = False,
        force_dry_run: Optional[bool] = None,
    ) -> ActionResult:
        payload: dict[str, Any] = {"dy": int(dy), "dx": int(dx), "normalized": bool(normalized)}
        if x is not None and y is not None:
            payload["x"] = float(x)
            payload["y"] = float(y)
        return self.dispatch("scroll", payload, force_dry_run=force_dry_run)


class EdithServerClient:
    """Zero-dependency HTTP client for a running E.D.I.T.H. Express backend.

    Never opens any inbound listening socket — strictly outbound requests to the
    configured local or remote E.D.I.T.H. API URL.
    """

    def __init__(
        self,
        base_url: str = "http://127.0.0.1:3000",
        *,
        bearer_token: Optional[str] = None,
        timeout_sec: float = 8.0,
    ) -> None:
        parsed = urllib.parse.urlparse(base_url.strip())
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ValueError(f"Invalid E.D.I.T.H. server URL: '{base_url}'")
        self.base_url = base_url.rstrip("/")
        self.bearer_token = bearer_token or os.environ.get("EDITH_COMPANION_SECRET", "")
        self.timeout_sec = max(1.0, float(timeout_sec))

    def _request(
        self,
        method: str,
        path: str,
        body: Optional[dict[str, Any]] = None,
        *,
        sign_kind: Optional[str] = None,
    ) -> dict[str, Any]:
        url = f"{self.base_url}{path}"
        headers = {"Accept": "application/json"}
        data: Optional[bytes] = None
        if self.bearer_token:
            headers["Authorization"] = f"Bearer {self.bearer_token}"
        if body is not None:
            payload_obj: dict[str, Any] = body
            if sign_kind and self.bearer_token:
                payload_obj = build_hmac_envelope(
                    self.bearer_token,
                    sign_kind,
                    body,
                    req_id=f"py-{int(time.time() * 1000)}",
                    ts_ms=int(time.time() * 1000),
                )
            data = json.dumps(payload_obj, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"

        req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_sec) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw.strip() else {"ok": True}
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:500]
            return {"ok": False, "status": exc.code, "error": detail or exc.reason}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def health(self) -> dict[str, Any]:
        return self._request("GET", "/api/edith/health")

    def computer_status(self) -> dict[str, Any]:
        return self._request("GET", "/api/computer/status")

    def send_command(self, text: str) -> dict[str, Any]:
        return self._request("POST", "/api/computer/command", {"command": text})

    def update_policy(self, policy: dict[str, Any]) -> dict[str, Any]:
        return self._request("PUT", "/api/computer/policy", policy)

    def pending_approvals(self) -> dict[str, Any]:
        return self._request("GET", "/api/edith/approvals")


def _window_selector(
    hwnd: Optional[int], window_filter: Optional[str]
) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if hwnd is not None and int(hwnd) > 0:
        out["hwnd"] = int(hwnd)
    if window_filter:
        out["windowFilter"] = str(window_filter).strip()
    return out


def _elapsed_us(t0_ns: int) -> int:
    return max(1, (time.perf_counter_ns() - t0_ns) // 1000)


def _print_json(obj: Any) -> None:
    print(json.dumps(obj, indent=2, ensure_ascii=False))


def _build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="edith_backend.py",
        description="E.D.I.T.H. Native Python System Control, Window Management & Desktop Automation CLI.",
    )
    parser.add_argument(
        "--execute",
        action="store_true",
        help="Disable dry_run default and execute real OS actions on Windows.",
    )
    parser.add_argument(
        "--confirm",
        action="store_true",
        help="Explicitly confirm destructive actions (close-window, lock).",
    )
    parser.add_argument(
        "--mode",
        choices=("dry_run", "guide", "background", "drive"),
        default="dry_run",
        help="Execution policy mode (default: dry_run).",
    )
    parser.add_argument(
        "--speed",
        choices=("slow", "normal", "fast"),
        default="normal",
        help="Typing and drag speed profile (default: normal).",
    )
    parser.add_argument(
        "--server",
        default="http://127.0.0.1:3000",
        help="E.D.I.T.H. Express backend URL for server-* commands.",
    )

    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("doctor", help="Check host platform, Python packages, and security posture.")
    sub.add_parser("status", help="Show current backend policy and engine status.")
    sub.add_parser("sysinfo", help="Read OS/RAM/battery/monitor telemetry.")
    sub.add_parser("windows", help="List visible desktop windows (excluded apps redacted).")
    p_apps = sub.add_parser(
        "apps",
        help="Discover installed safe apps (Start Menu, Desktop, Registry, Microsoft Store).",
    )
    p_apps.add_argument("--refresh", action="store_true", help="Bypass the 60s app discovery cache.")

    p_find = sub.add_parser(
        "find-file",
        help="Read-only metadata search for files and folders in safe user directories.",
    )
    p_find.add_argument("query", help="Substring to match against file or folder names.")
    p_find.add_argument("--root", default=None, help="Optional local folder root to search inside.")
    p_find.add_argument("--max", dest="max_results", type=int, default=40, help="Max results (1-100).")

    p_open_file = sub.add_parser(
        "open-file",
        help="Open a local safe file or folder with the OS default viewer (open-only, never modifies).",
    )
    p_open_file.add_argument("path", help="Full path to a safe local file or folder.")

    p_obs = sub.add_parser("observe", help="Capture desktop metadata/UIA elements (and optional JPEG).")
    p_obs.add_argument("--no-screenshot", action="store_true")
    p_obs.add_argument("--monitor-id", default=None)

    for name, help_txt in (
        ("focus", "Bring a window to the foreground reliably."),
        ("minimize", "Minimize a window."),
        ("maximize", "Maximize a window."),
        ("restore", "Restore a window."),
        ("close-window", "Request WM_CLOSE on a window (requires --confirm)."),
    ):
        pw = sub.add_parser(name, help=help_txt)
        pw.add_argument("--hwnd", type=int, default=None)
        pw.add_argument("--filter", default=None, help="Match app name or window title substring.")

    p_snap = sub.add_parser("snap", help="Snap a window inside its monitor work area.")
    p_snap.add_argument("preset", choices=sorted(WINDOW_SNAP_PRESETS))
    p_snap.add_argument("--hwnd", type=int, default=None)
    p_snap.add_argument("--filter", default=None)

    p_move = sub.add_parser("move-window", help="Move (and optionally resize) a window.")
    p_move.add_argument("x", type=int)
    p_move.add_argument("y", type=int)
    p_move.add_argument("--width", type=int, default=None)
    p_move.add_argument("--height", type=int, default=None)
    p_move.add_argument("--hwnd", type=int, default=None)
    p_move.add_argument("--filter", default=None)

    p_resize = sub.add_parser("resize-window", help="Resize a window.")
    p_resize.add_argument("width", type=int)
    p_resize.add_argument("height", type=int)
    p_resize.add_argument("--hwnd", type=int, default=None)
    p_resize.add_argument("--filter", default=None)

    p_top = sub.add_parser("topmost", help="Set or clear always-on-top on a window.")
    p_top.add_argument("state", choices=("on", "off"))
    p_top.add_argument("--hwnd", type=int, default=None)
    p_top.add_argument("--filter", default=None)

    p_click = sub.add_parser("click", help="Click a UIA handle (#N) or screen coordinates.")
    p_click.add_argument("--handle", default=None)
    p_click.add_argument("--identity-hash", default=None)
    p_click.add_argument("--x", type=float, default=None)
    p_click.add_argument("--y", type=float, default=None)
    p_click.add_argument("--normalized", action="store_true")
    p_click.add_argument("--button", choices=("left", "right", "middle"), default="left")
    p_click.add_argument("--count", type=int, default=1)

    p_type = sub.add_parser("type", help="Type Unicode text (blocked on password fields).")
    p_type.add_argument("text")
    p_type.add_argument("--handle", default=None)
    p_type.add_argument("--identity-hash", default=None)

    p_hk = sub.add_parser("hotkey", help="Press a key chord such as Ctrl+Shift+T.")
    p_hk.add_argument("combo")

    p_press = sub.add_parser("press", help="Press a single key such as Enter or Escape.")
    p_press.add_argument("key")

    p_scroll = sub.add_parser("scroll", help="Scroll mouse wheel vertically/horizontally.")
    p_scroll.add_argument("--dy", type=int, default=240)
    p_scroll.add_argument("--dx", type=int, default=0)
    p_scroll.add_argument("--x", type=float, default=None)
    p_scroll.add_argument("--y", type=float, default=None)
    p_scroll.add_argument("--normalized", action="store_true")

    p_drag = sub.add_parser("drag", help="Drag pointer from (x, y) to (x2, y2).")
    p_drag.add_argument("x", type=float)
    p_drag.add_argument("y", type=float)
    p_drag.add_argument("x2", type=float)
    p_drag.add_argument("y2", type=float)
    p_drag.add_argument("--normalized", action="store_true")

    sub.add_parser("clipboard-read", help="Read Windows clipboard with secret redaction.")
    p_cw = sub.add_parser("clipboard-write", help="Write text to clipboard (blocks secrets).")
    p_cw.add_argument("text")

    p_vol = sub.add_parser("volume", help="Get/set master volume or mute state.")
    p_vol.add_argument("value", nargs="?", help="0-100, 'get', 'mute', or 'unmute'.")

    p_med = sub.add_parser("media", help="Send hardware media key.")
    p_med.add_argument("action", choices=("play_pause", "next", "prev", "mute", "volume_up", "volume_down"))

    p_launch = sub.add_parser("launch", help="Launch an allowlisted or Start Menu app.")
    p_launch.add_argument("app")

    p_url = sub.add_parser("url", help="Open an http/https URL in the default browser.")
    p_url.add_argument("url")

    sub.add_parser("lock", help="Lock Windows workstation (requires --confirm).")
    sub.add_parser("release-all", help="Release all modifier keys and mouse buttons.")
    sub.add_parser("daemon", help="Run the anonymous stdin/stdout JSON-RPC worker (agent.py).")

    sub.add_parser("server-health", help="Query GET /api/edith/health on E.D.I.T.H. backend.")
    sub.add_parser("server-status", help="Query GET /api/computer/status on E.D.I.T.H. backend.")
    p_scmd = sub.add_parser("server-command", help="Send POST /api/computer/command.")
    p_scmd.add_argument("text")

    return parser


def main(argv: Optional[list[str]] = None) -> int:
    parser = _build_arg_parser()
    args = parser.parse_args(argv)

    if args.cmd == "daemon":
        from agent import main as agent_main  # noqa: PLC0415

        return agent_main()

    if args.cmd.startswith("server-"):
        client = EdithServerClient(args.server)
        if args.cmd == "server-health":
            res = client.health()
        elif args.cmd == "server-status":
            res = client.computer_status()
        else:
            res = client.send_command(args.text)
        _print_json(res)
        return 0 if res.get("ok", True) else 1

    backend = EdithDesktopBackend(
        dry_run=not args.execute,
        mode=args.mode,
        speed=args.speed,
    )

    cmd = args.cmd
    if cmd == "doctor":
        out = backend.doctor()
        _print_json(out)
        return 0
    if cmd == "status":
        _print_json(backend.get_status())
        return 0

    if cmd == "sysinfo":
        result = backend.system_info()
    elif cmd == "windows":
        result = backend.list_windows()
    elif cmd == "apps":
        result = backend.list_apps(refresh=args.refresh)
    elif cmd == "find-file":
        result = backend.search_files(args.query, root=args.root, max_results=args.max_results)
    elif cmd == "open-file":
        result = backend.open_file(args.path)
    elif cmd == "observe":
        result = backend.observe(
            include_screenshot=not args.no_screenshot,
            monitor_id=args.monitor_id,
        )
    elif cmd == "focus":
        result = backend.focus_window(hwnd=args.hwnd, window_filter=args.filter)
    elif cmd == "minimize":
        result = backend.minimize_window(hwnd=args.hwnd, window_filter=args.filter)
    elif cmd == "maximize":
        result = backend.maximize_window(hwnd=args.hwnd, window_filter=args.filter)
    elif cmd == "restore":
        result = backend.restore_window(hwnd=args.hwnd, window_filter=args.filter)
    elif cmd == "close-window":
        result = backend.close_window(
            hwnd=args.hwnd, window_filter=args.filter, confirm_destructive=args.confirm
        )
    elif cmd == "snap":
        result = backend.snap_window(args.preset, hwnd=args.hwnd, window_filter=args.filter)
    elif cmd == "move-window":
        result = backend.move_window(
            args.x, args.y, width=args.width, height=args.height, hwnd=args.hwnd, window_filter=args.filter
        )
    elif cmd == "resize-window":
        result = backend.resize_window(
            args.width, args.height, hwnd=args.hwnd, window_filter=args.filter
        )
    elif cmd == "topmost":
        result = backend.set_topmost(
            args.state == "on", hwnd=args.hwnd, window_filter=args.filter
        )
    elif cmd == "click":
        result = backend.click(
            target_handle=args.handle,
            expected_identity_hash=args.identity_hash,
            x=args.x,
            y=args.y,
            normalized=args.normalized,
            button=args.button,
            click_count=args.count,
        )
    elif cmd == "type":
        result = backend.type_text(
            args.text,
            target_handle=args.handle,
            expected_identity_hash=args.identity_hash,
        )
    elif cmd == "hotkey":
        result = backend.hotkey(args.combo)
    elif cmd == "press":
        result = backend.press_key(args.key)
    elif cmd == "scroll":
        result = backend.scroll(
            dy=args.dy, dx=args.dx, x=args.x, y=args.y, normalized=args.normalized
        )
    elif cmd == "drag":
        result = backend.drag(
            args.x, args.y, args.x2, args.y2, normalized=args.normalized
        )
    elif cmd == "clipboard-read":
        result = backend.clipboard_read()
    elif cmd == "clipboard-write":
        result = backend.clipboard_write(args.text)
    elif cmd == "volume":
        val = (args.value or "get").strip().lower()
        if val == "get":
            result = backend.get_volume()
        elif val in ("mute", "unmute"):
            result = backend.set_mute(val == "mute")
        else:
            result = backend.set_volume(int(val))
    elif cmd == "media":
        result = backend.media_key(args.action)
    elif cmd == "launch":
        result = backend.launch_app(args.app)
    elif cmd == "url":
        result = backend.open_url(args.url)
    elif cmd == "lock":
        result = backend.lock_screen(confirm_destructive=args.confirm)
    elif cmd == "release-all":
        result = backend.release_all()
    else:  # pragma: no cover
        parser.error(f"Unhandled command: {cmd}")
        return 2

    _print_json(result.to_dict())
    return 0 if result.ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
