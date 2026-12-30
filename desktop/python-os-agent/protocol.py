from __future__ import annotations

import base64
import hashlib
import hmac
import math
import re
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional

EXCLUDED_APPS: tuple[str, ...] = (
    "1password",
    "bitwarden",
    "keepass",
    "lastpass",
    "dashlane",
    "enpass",
    "roboform",
)

ALLOWLIST_APPS: dict[str, str] = {
    "notepad": "notepad.exe",
    "calc": "calc.exe",
    "calculator": "calc.exe",
    "explorer": "explorer.exe",
    "files": "explorer.exe",
    "downloads": "explorer.exe",
    "cmd": "cmd.exe",
    "powershell": "powershell.exe",
    "wt": "wt.exe",
    "terminal": "wt.exe",
    "chrome": "chrome.exe",
    "msedge": "msedge.exe",
    "edge": "msedge.exe",
    "firefox": "firefox.exe",
    "code": "code.exe",
    "vscode": "code.exe",
    "spotify": "spotify.exe",
    "vlc": "vlc.exe",
    "paint": "mspaint.exe",
    "mspaint": "mspaint.exe",
    "snippingtool": "SnippingTool.exe",
    "taskmgr": "taskmgr.exe",
    "settings": "ms-settings:",
}

MEDIA_VIRTUAL_KEYS: dict[str, int] = {
    "play_pause": 0xB3,
    "next": 0xB0,
    "prev": 0xB1,
    "mute": 0xAD,
    "volume_up": 0xAF,
    "volume_down": 0xAE,
}

VIRTUAL_KEYS: dict[str, int] = {
    "enter": 0x0D,
    "return": 0x0D,
    "tab": 0x09,
    "esc": 0x1B,
    "escape": 0x1B,
    "backspace": 0x08,
    "delete": 0x2E,
    "del": 0x2E,
    "insert": 0x2D,
    "space": 0x20,
    "ctrl": 0x11,
    "control": 0x11,
    "rctrl": 0xA3,
    "alt": 0x12,
    "ralt": 0xA5,
    "shift": 0x10,
    "rshift": 0xA1,
    "win": 0x5B,
    "lwin": 0x5B,
    "rwin": 0x5C,
    "meta": 0x5B,
    "cmd": 0x5B,
    "super": 0x5B,
    "capslock": 0x14,
    "caps": 0x14,
    "printscreen": 0x2C,
    "prtsc": 0x2C,
    "up": 0x26,
    "arrowup": 0x26,
    "down": 0x28,
    "arrowdown": 0x28,
    "left": 0x25,
    "arrowleft": 0x25,
    "right": 0x27,
    "arrowright": 0x27,
    "home": 0x24,
    "end": 0x23,
    "pageup": 0x21,
    "pagedown": 0x22,
    "=": 0xBB,
    "+": 0xBB,
    "plus": 0xBB,
    "equal": 0xBB,
    "equals": 0xBB,
    "oem_plus": 0xBB,
    "-": 0xBD,
    "minus": 0xBD,
    "oem_minus": 0xBD,
    ",": 0xBC,
    "comma": 0xBC,
    ".": 0xBE,
    "period": 0xBE,
    "/": 0xBF,
    "slash": 0xBF,
    ";": 0xBA,
    "'": 0xDE,
    "[": 0xDB,
    "]": 0xDD,
    "\\": 0xDC,
    "`": 0xC0,
    **{f"f{i}": 0x6F + i for i in range(1, 13)},
}

EXTENDED_VIRTUAL_KEYS: frozenset[int] = frozenset(
    {
        0x21,  # VK_PRIOR (PageUp)
        0x22,  # VK_NEXT (PageDown)
        0x23,  # VK_END
        0x24,  # VK_HOME
        0x25,  # VK_LEFT
        0x26,  # VK_UP
        0x27,  # VK_RIGHT
        0x28,  # VK_DOWN
        0x2C,  # VK_SNAPSHOT (PrintScreen)
        0x2D,  # VK_INSERT
        0x2E,  # VK_DELETE
        0x5B,  # VK_LWIN
        0x5C,  # VK_RWIN
        0xA3,  # VK_RCONTROL
        0xA5,  # VK_RMENU (Right Alt)
        0xAD,  # VK_VOLUME_MUTE
        0xAE,  # VK_VOLUME_DOWN
        0xAF,  # VK_VOLUME_UP
        0xB0,  # VK_MEDIA_NEXT_TRACK
        0xB1,  # VK_MEDIA_PREV_TRACK
        0xB3,  # VK_MEDIA_PLAY_PAUSE
    }
)


def is_extended_virtual_key(vk: int) -> bool:
    """Return True when Win32 SendInput requires KEYEVENTF_EXTENDEDKEY."""
    return (int(vk) & 0xFFFF) in EXTENDED_VIRTUAL_KEYS


DESTRUCTIVE_ACTIONS: frozenset[str] = frozenset({"close_window", "lock_screen"})


def requires_approval(action: str, payload: Optional[dict[str, Any]] = None) -> bool:
    """Fail-closed check identifying desktop actions requiring explicit operator confirmation."""
    act = (action or "").strip().lower()
    if act in DESTRUCTIVE_ACTIONS:
        return True
    if payload and bool(payload.get("destructive")):
        return True
    return False


WINDOW_SNAP_PRESETS: frozenset[str] = frozenset(
    {
        "left",
        "right",
        "top",
        "bottom",
        "center",
        "top_left",
        "top_right",
        "bottom_left",
        "bottom_right",
        "maximize",
    }
)


def compute_snap_rect(
    preset: str, work_x: int, work_y: int, work_w: int, work_h: int
) -> dict[str, int]:
    """Compute a taskbar-aware window target rectangle inside a monitor work area."""
    p = (preset or "").strip().lower().replace("-", "_")
    if p not in WINDOW_SNAP_PRESETS:
        raise ValueError(
            f"Unsupported snap preset '{preset}'. Expected one of: {', '.join(sorted(WINDOW_SNAP_PRESETS))}"
        )
    wx, wy = int(work_x), int(work_y)
    ww, wh = max(1, int(work_w)), max(1, int(work_h))
    hw, hh = ww // 2, wh // 2

    if p == "left":
        return {"x": wx, "y": wy, "w": hw, "h": wh}
    if p == "right":
        return {"x": wx + hw, "y": wy, "w": ww - hw, "h": wh}
    if p == "top":
        return {"x": wx, "y": wy, "w": ww, "h": hh}
    if p == "bottom":
        return {"x": wx, "y": wy + hh, "w": ww, "h": wh - hh}
    if p == "top_left":
        return {"x": wx, "y": wy, "w": hw, "h": hh}
    if p == "top_right":
        return {"x": wx + hw, "y": wy, "w": ww - hw, "h": hh}
    if p == "bottom_left":
        return {"x": wx, "y": wy + hh, "w": hw, "h": wh - hh}
    if p == "bottom_right":
        return {"x": wx + hw, "y": wy + hh, "w": ww - hw, "h": wh - hh}
    if p == "center":
        cw = max(320, int(round(ww * 0.72)))
        ch = max(240, int(round(wh * 0.78)))
        return {"x": wx + (ww - cw) // 2, "y": wy + (wh - ch) // 2, "w": cw, "h": ch}
    return {"x": wx, "y": wy, "w": ww, "h": wh}



EDITH_EVENT_TAG = 0x45444954  # ASCII 'EDIT' stamped into SendInput dwExtraInfo
MAX_DRIVE_TYPE_CHARS = 1000
DRIVE_TYPE_MIN_DELAY_MS = 15

CLIENT_ERROR_CODES: frozenset[str] = frozenset(
    {
        "stale_target",
        "off_target_window",
        "covered_by_window",
        "system_prompt_in_front",
        "read_only_field",
        "element_disabled",
        "background_focus",
        "acting_lock_busy",
        "secure_field",
        "type_not_delivered",
        "type_too_long",
    }
)


def is_self_injected_event(flags: int, injected_mask: int, extra_info: int) -> bool:
    """Return True ONLY when Windows marks the event injected AND it carries our EVENT_TAG."""
    return (int(flags) & int(injected_mask)) != 0 and int(extra_info) == EDITH_EVENT_TAG


def resolve_drive_char_delay_ms(speed: Optional[str]) -> int:
    """Return safe Drive-mode per-character typing delay (floor 15 ms/char to avoid Win11 drops)."""
    normalized = (speed or "").strip().lower()
    if normalized == "slow":
        return 22
    if normalized == "fast":
        return DRIVE_TYPE_MIN_DELAY_MS
    return DRIVE_TYPE_MIN_DELAY_MS


def check_drive_type_length(text: str, max_chars: int = MAX_DRIVE_TYPE_CHARS) -> tuple[bool, Optional[str]]:
    """Enforce single-type character cap so Drive typing stays responsive and interruptible."""
    if len(text or "") > max_chars:
        return (
            False,
            f"Text length {len(text)} exceeds the {max_chars}-character single-type cap. Split into chunks.",
        )
    return (True, None)


def typed_text_log_summary(text: str, *, is_password: bool = False) -> str:
    """Return a privacy-safe log description without ever exposing raw typed characters."""
    if is_password:
        return "[REDACTED_PASSWORD_FIELD]"
    return f"{len(text or '')} chars"


def speed_profile(speed: Optional[str]) -> tuple[int, int, int]:
    """Return (char_delay_ms, drag_steps, drag_step_ms) matching desktop policy."""
    normalized = (speed or "").strip().lower()
    if normalized == "slow":
        return (22, 28, 14)
    if normalized == "fast":
        return (DRIVE_TYPE_MIN_DELAY_MS, 6, 4)
    return (DRIVE_TYPE_MIN_DELAY_MS, 14, 8)


def is_excluded_app(
    app_name: str, extra_excluded: Optional[Iterable[str]] = None
) -> bool:
    lower = (app_name or "").strip().lower()
    if not lower:
        return False
    patterns = list(EXCLUDED_APPS)
    if extra_excluded:
        patterns.extend(str(p).strip().lower() for p in extra_excluded if str(p).strip())
    return any(pat in lower for pat in patterns)


def resolve_allowlisted_app(name: str) -> Optional[str]:
    return ALLOWLIST_APPS.get((name or "").strip().lower())


BLOCKED_FILE_EXTENSIONS: frozenset[str] = frozenset(
    {
        ".exe",
        ".msi",
        ".msp",
        ".bat",
        ".cmd",
        ".ps1",
        ".psm1",
        ".vbs",
        ".vbe",
        ".js",
        ".jse",
        ".wsf",
        ".wsh",
        ".hta",
        ".reg",
        ".scr",
        ".com",
        ".pif",
        ".cpl",
        ".lnk",
        ".msc",
        ".jar",
    }
)

BLOCKED_DIR_NAMES: frozenset[str] = frozenset(
    {
        ".ssh",
        ".gnupg",
        ".aws",
        ".azure",
        ".kube",
        ".git",
        "node_modules",
        "__pycache__",
        "venv",
        ".venv",
        "windows",
        "system32",
        "syswow64",
        "program files",
        "program files (x86)",
        "programdata",
        "appdata",
        "$recycle.bin",
        "system volume information",
    }
)

SENSITIVE_FILE_PATTERNS: tuple[str, ...] = (
    ".env",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
    "authorized_keys",
    "known_hosts",
    "credentials",
    "login data",
    "cookies",
    "web data",
    "keychain",
    "wallet.dat",
    ".pem",
    ".key",
    ".pfx",
    ".p12",
    ".kdbx",
)

_SHELL_META_RE = re.compile(r"[;&|`$><\r\n\x00]")
_APPS_FOLDER_ID_RE = re.compile(r"^[A-Za-z0-9._! -]{2,180}$")


def is_sensitive_path(
    raw_path: str, extra_excluded: Optional[Iterable[str]] = None
) -> bool:
    """Return True if a path references credential stores, secrets, or excluded apps."""
    norm = (raw_path or "").replace("/", "\\").strip().lower()
    if not norm:
        return False
    parts = [p for p in norm.split("\\") if p]
    if not parts:
        return False
    name = parts[-1]
    if is_excluded_app(norm, extra_excluded):
        return True
    for part in parts:
        if part in (".ssh", ".gnupg", ".aws", ".azure", ".kube"):
            return True
    for pat in SENSITIVE_FILE_PATTERNS:
        if pat.startswith("."):
            if name == pat or name.startswith(pat + ".") or name.endswith(pat):
                return True
        elif pat in name:
            return True
    # Block browser credential profiles even if reached explicitly
    if ("chrome\\user data" in norm or "edge\\user data" in norm or "firefox\\profiles" in norm):
        return True
    return False


def is_safe_open_file_path(
    raw_path: str,
    *,
    is_dir: bool = False,
    extra_excluded: Optional[Iterable[str]] = None,
) -> tuple[bool, str]:
    """Validate that a local file or folder path is safe for read/open-only access."""
    clean = (raw_path or "").strip()
    if not clean:
        return (False, "File or folder path is required.")
    if "\x00" in clean or "\r" in clean or "\n" in clean:
        return (False, "Path contains invalid control characters.")
    if len(clean) > 512:
        return (False, "Path exceeds maximum allowed length.")
    # Reject UNC network shares (\\server\share) and device paths (\\.\)
    norm_slashes = clean.replace("/", "\\")
    if norm_slashes.startswith("\\\\"):
        return (False, "Network UNC and device paths are blocked for safety.")
    if is_sensitive_path(clean, extra_excluded):
        return (False, "Blocked sensitive credential or excluded app path.")
    if not is_dir:
        dot_idx = norm_slashes.rfind(".")
        slash_idx = norm_slashes.rfind("\\")
        if dot_idx > slash_idx:
            ext = norm_slashes[dot_idx:].lower()
            if ext in BLOCKED_FILE_EXTENSIONS:
                return (
                    False,
                    f"Blocked executable/script file type '{ext}' in open_file. Use app launch for installed apps.",
                )
    return (True, "")


def is_safe_app_name_for_open(
    raw_name: str, extra_excluded: Optional[Iterable[str]] = None
) -> tuple[bool, str]:
    """Validate an application name before safe open-only discovery/launch."""
    clean = (raw_name or "").strip()
    if not clean:
        return (False, "Application name is required.")
    if len(clean) > 80:
        return (False, "Application name exceeds 80 characters.")
    if _SHELL_META_RE.search(clean) or "/" in clean or "\\" in clean or ".." in clean:
        return (False, "Application name contains disallowed path or shell characters.")
    lower = clean.lower()
    if "uninstall" in lower or "regedit" in lower:
        return (False, f"Blocked dangerous utility '{clean}'.")
    if is_excluded_app(lower, extra_excluded):
        return (False, f"App '{clean}' is excluded for credential safety.")
    return (True, "")


def is_safe_apps_folder_id(app_id: str) -> bool:
    """Validate a Windows AppUserModelID before launching via shell:AppsFolder."""
    clean = (app_id or "").strip()
    if not clean or ".." in clean or "/" in clean or "\\" in clean:
        return False
    return bool(_APPS_FOLDER_ID_RE.match(clean))


def sanitize_shortcut_name(
    raw_name: str, extra_excluded: Optional[Iterable[str]] = None
) -> Optional[str]:
    clean = (raw_name or "").strip()
    if not clean or len(clean) > 80:
        return None
    lower = clean.lower()
    if "uninstall" in lower or "regedit" in lower or is_excluded_app(lower, extra_excluded):
        return None
    if ".." in clean or "/" in clean or "\\" in clean or "\x00" in clean:
        return None
    return clean


def is_safe_http_url(url: str) -> bool:
    trimmed = (url or "").strip().lower()
    return trimmed.startswith("http://") or trimmed.startswith("https://")


def map_media_virtual_key(action: str) -> Optional[int]:
    return MEDIA_VIRTUAL_KEYS.get((action or "").strip().lower())


def clamp_volume_percent(level: int) -> int:
    return max(0, min(100, int(level)))


def resolve_volume_level(raw_level: Any, default: int = 50) -> int:
    """Resolve volumeLevel without treating 0 as falsy."""
    if raw_level is None or raw_level == "":
        return clamp_volume_percent(default)
    return clamp_volume_percent(int(raw_level))


def resolve_scroll_deltas(dx: Any, dy: Any, default_dy: int = 240) -> tuple[int, int]:
    """Return (wheel_x, wheel_y) Win32 wheel deltas; 0 means do not emit that axis.

    - Horizontal-only scroll (dx set, dy None) returns (wheel_x, 0) instead of also scrolling down.
    - Explicit dy=0 returns wheel_y=0 instead of scrolling up.
    - Both omitted defaults to vertical scroll down by default_dy.
    """
    has_dx = dx is not None
    has_dy = dy is not None
    dx_val = int(dx) if has_dx else 0
    if not has_dx and not has_dy:
        dy_val = int(default_dy)
    else:
        dy_val = int(dy) if has_dy else 0
    wheel_x = 0 if dx_val == 0 else (120 if dx_val > 0 else -120)
    wheel_y = 0 if dy_val == 0 else (-120 if dy_val > 0 else 120)
    return (wheel_x, wheel_y)


def is_paste_hotkey(keys_or_str: Any) -> bool:
    """Return True when a hotkey chord pastes from clipboard (Ctrl+V, Ctrl+Shift+V, Shift+Insert)."""
    if isinstance(keys_or_str, (list, tuple)):
        tokens = [str(p).strip().lower() for p in keys_or_str if str(p).strip()]
    else:
        raw = str(keys_or_str or "").strip().lower()
        tokens = [p.strip() for p in raw.split("+") if p.strip()]
    norm = set()
    for tok in tokens:
        if tok in ("control", "ctrl", "rctrl"):
            norm.add("ctrl")
        elif tok in ("rshift", "shift"):
            norm.add("shift")
        elif tok in ("ralt", "alt"):
            norm.add("alt")
        elif tok in ("ins", "insert"):
            norm.add("insert")
        else:
            norm.add(tok)
    if "ctrl" in norm and "v" in norm:
        return True
    if "shift" in norm and "insert" in norm:
        return True
    return False


READ_ONLY_OS_ACTIONS: frozenset[str] = frozenset(
    {
        "list_windows",
        "list_apps",
        "search_files",
        "system_info",
        "get_volume",
        "clipboard_read",
    }
)


def should_clear_user_interrupt(payload: Optional[dict[str, Any]]) -> bool:
    """Only clear the operator interrupt latch when a genuinely new task/command begins."""
    if not isinstance(payload, dict):
        return False
    return bool(
        payload.get("newTask")
        or payload.get("clearInterrupt")
        or payload.get("resetInterrupt")
    )


def normalize_box(
    x: int, y: int, w: int, h: int, vw: int, vh: int
) -> dict[str, int]:
    safe_w = float(max(1, vw))
    safe_h = float(max(1, vh))
    return {
        "x": max(0, min(1000, int(round((x / safe_w) * 1000.0)))),
        "y": max(0, min(1000, int(round((y / safe_h) * 1000.0)))),
        "w": max(0, min(1000, int(round((w / safe_w) * 1000.0)))),
        "h": max(0, min(1000, int(round((h / safe_h) * 1000.0)))),
    }


def resolve_screen_point(
    x: float,
    y: float,
    *,
    normalized: bool = False,
    origin_x: int = 0,
    origin_y: int = 0,
    width: int = 1920,
    height: int = 1080,
) -> tuple[int, int]:
    """Translate either 0..1000 normalized or raw pixel coordinates to desktop screen coordinates."""
    safe_w = max(1, int(width))
    safe_h = max(1, int(height))
    if normalized:
        nx = max(0.0, min(1000.0, float(x)))
        ny = max(0.0, min(1000.0, float(y)))
        px = int(origin_x) + int(round((nx / 1000.0) * (safe_w - 1)))
        py = int(origin_y) + int(round((ny / 1000.0) * (safe_h - 1)))
        return (px, py)
    return (int(origin_x) + int(round(float(x))), int(origin_y) + int(round(float(y))))


def compute_element_identity_hash(
    role: str,
    name: str,
    app_name: str = "",
    selector: str = "",
    box: Optional[dict[str, int]] = None,
) -> str:
    """Matches TypeScript `computeElementIdentityHash` FNV-1a 32-bit digest for staleness checks."""
    bx = int((box or {}).get("x", 0))
    by = int((box or {}).get("y", 0))
    rx = math.floor(bx / 10.0 + 0.5)
    ry = math.floor(by / 10.0 + 0.5)
    raw = f"{app_name or ''}|{role}|{name[:80]}|{selector or ''}|{rx},{ry}"
    h = 2166136261
    for ch in raw:
        h ^= ord(ch)
        h = (h * 16777619) & 0xFFFFFFFF
    return f"{h:08x}"


def build_detected_element(
    *,
    index: int,
    role: str,
    name: str,
    label: str,
    box: dict[str, int],
    cap_origin_x: int,
    cap_origin_y: int,
    cap_w: int,
    cap_h: int,
    enabled: bool,
    focused: bool,
    is_password: bool,
    app_name: str,
    window_title: str,
    automation_id: str,
    can_type: bool = False,
) -> dict[str, Any]:
    actions = ["click", "focus"]
    if can_type and not is_password:
        actions.append("type")
    rel_x = int(box["x"]) - int(cap_origin_x)
    rel_y = int(box["y"]) - int(cap_origin_y)
    return {
        "index": int(index),
        "id": f"win-el-{int(index)}",
        "handle": f"#{int(index)}",
        "role": role,
        "name": name,
        "label": label,
        "box": box,
        "normalizedBox": normalize_box(rel_x, rel_y, int(box["w"]), int(box["h"]), cap_w, cap_h),
        "enabled": bool(enabled),
        "focused": bool(focused),
        "interactive": True,
        "isPassword": bool(is_password),
        "availableActions": actions,
        "appName": app_name,
        "windowTitle": window_title,
        "automationId": automation_id,
        "identityHash": compute_element_identity_hash(
            role=role,
            name=name,
            app_name=app_name,
            selector=automation_id,
            box=box,
        ),
    }


def map_virtual_key(name: str) -> Optional[int]:
    k = (name or "").strip().lower()
    if k in VIRTUAL_KEYS:
        return VIRTUAL_KEYS[k]
    if len(k) == 1:
        up = k.upper()
        code = ord(up)
        if ord("0") <= code <= ord("9") or ord("A") <= code <= ord("Z"):
            return code
    return None


def parse_hotkey_vks(keys_or_str: Any) -> list[int]:
    """Resolve either ['Control', 'c'] or 'Ctrl+Shift+T' to Win32 virtual-key codes."""
    if isinstance(keys_or_str, (list, tuple)):
        tokens = [str(p).strip() for p in keys_or_str if str(p).strip()]
    else:
        raw = str(keys_or_str or "").strip()
        if raw == "+":
            tokens = ["+"]
        else:
            # Handle combos ending in '+' like 'Control++' cleanly
            if raw.endswith("++"):
                parts = [p.strip() for p in raw[:-1].split("+") if p.strip()]
                parts.append("+")
                tokens = parts
            else:
                tokens = [p.strip() for p in raw.split("+") if p.strip()]
    vks: list[int] = []
    for tok in tokens:
        vk = map_virtual_key(tok)
        if vk is not None:
            vks.append(vk)
    return vks


def redact_sensitive_text(input_text: str) -> tuple[str, bool]:
    """Redact common API keys/JWTs while preserving surrounding whitespace."""
    if not input_text:
        return ("", False)
    redacted = False
    parts = re.split(r"(\s+)", input_text)
    out: list[str] = []
    for part in parts:
        if not part or part.isspace():
            out.append(part)
            continue
        looks_secret = (
            (part.startswith("sk-") and len(part) > 20)
            or (part.startswith("AIza") and len(part) > 24)
            or (part.startswith("ghp_") and len(part) > 20)
            or (part.startswith("AKIA") and len(part) >= 16)
            or (part.startswith("eyJ") and part.count(".") == 2 and len(part) > 36)
        )
        if looks_secret:
            redacted = True
            out.append("[REDACTED_SECRET]")
        else:
            out.append(part)
    return ("".join(out), redacted)


def verify_hmac_hex(secret: str, canonical_json: str, signature_hex: str) -> bool:
    if not secret or not signature_hex:
        return False
    expected = hmac.new(
        secret.encode("utf-8"), canonical_json.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(expected, signature_hex.strip().lower())


def build_hmac_envelope(
    secret: str,
    kind: str,
    payload: dict[str, Any],
    *,
    req_id: str,
    ts_ms: int,
) -> dict[str, Any]:
    """Build an HMAC-SHA256 signed envelope matching desktop/main.cjs verifyEnvelopeSignature."""
    import json  # noqa: PLC0415

    canonical = json.dumps(
        {"id": req_id, "ts": int(ts_ms), "kind": kind, "payload": payload},
        ensure_ascii=False,
        separators=(",", ":"),
    )
    signature = hmac.new(
        secret.encode("utf-8"), canonical.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    return {
        "id": req_id,
        "ts": int(ts_ms),
        "kind": kind,
        "payload": payload,
        "signature": signature,
    }


def fnv1a_64_hex(data: bytes) -> str:
    """Fast frame hashing; uses FNV-1a (or blake2b fallback for large raw frames)."""
    # Using native Python hash on strided sample keeps frame hashing <2ms for 1280x720 RGB!
    if len(data) > 65536:
        step = max(1, len(data) // 16384)
        sample = data[::step]
        return hashlib.blake2b(sample, digest_size=8).hexdigest()
    h = 0xCBF29CE484222325
    mask = 0xFFFFFFFFFFFFFFFF
    prime = 0x100000001B3
    for b in data:
        h ^= b
        h = (h * prime) & mask
    return f"{h:016x}"


def base64_encode(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


@dataclass
class DoubleEscTracker:
    window_ms: int = 900
    last_esc_ms: int = 0

    def register_esc(self, now_ms: int) -> bool:
        if self.last_esc_ms > 0 and (now_ms - self.last_esc_ms) <= self.window_ms:
            self.last_esc_ms = 0
            return True
        self.last_esc_ms = now_ms
        return False


HOLD_TO_TALK_VK_DEFAULT = 0x77  # VK_F8


@dataclass
class HoldToTalkTracker:
    """Tracks physical keydown/keyup edges for hold-to-talk, ignoring OS key auto-repeat."""

    hotkey_vk: int = HOLD_TO_TALK_VK_DEFAULT
    active: bool = False

    def handle_key_event(self, vk_code: int, is_key_up: bool, *, injected: bool = False) -> Optional[str]:
        if injected or int(vk_code) != int(self.hotkey_vk):
            return None
        if not is_key_up:
            if self.active:
                return None
            self.active = True
            return "start"
        if self.active:
            self.active = False
            return "end"
        return None


def clip_rect_dict(x: int, y: int, w: int, h: int) -> dict[str, int]:
    return {"x": int(x), "y": int(y), "w": int(w), "h": int(h)}


@dataclass
class ActionContext:
    extra_excluded: tuple[str, ...] = field(default_factory=tuple)

    def to_payload(self, raw: Optional[dict[str, Any]]) -> dict[str, Any]:
        return raw if isinstance(raw, dict) else {}
