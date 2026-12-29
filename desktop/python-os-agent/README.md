# E.D.I.T.H. Python Win32/UIA OS Agent

Native Windows desktop perception, accessibility, low-level interrupt hooks, and execution engine spawned over anonymous `stdin`/`stdout` JSON lines by Electron (`desktop/main.cjs`). Zero inbound network ports are opened.

## Modules

- `edith_backend.py` — Unified native Python backend integration script & CLI (`EdithDesktopBackend` + `EdithServerClient`). Defaults to `dry_run=True`, enforces fail-closed approval gates on `close_window`/`lock_screen`, blocks unsafe URLs/secrets/excluded password managers, tracks `durationUs` latency, and offers subcommands for diagnostics (`doctor`), telemetry (`sysinfo`), window management (`windows`, `focus`, `snap`, `move-window`, `resize-window`, `topmost`, `minimize`, `maximize`, `restore`, `close-window`), desktop automation (`click`, `type`, `hotkey`, `press`, `drag`, `scroll`), audio/media/clipboard (`volume`, `media`, `clipboard-read`, `clipboard-write`), Express backend queries (`server-health`, `server-status`, `server-command`), and `daemon`.
- `agent.py` — Line-delimited JSON-RPC over stdio worker entrypoint (`observe`, `action`, `sync_mode`, `cancel_pending`, `release_all`, `ping`) and background hook event emitter (`emergency_stop`, `user_interrupt`).
- `protocol.py` — Pure cross-platform domain helpers: excluded password managers, Start Menu shortcut sanitization, `0..1000` normalized virtual-screen point translation, TypeScript-compatible FNV-1a `identityHash` / `DetectedElement` schema builder, hotkey VK mapping + `EXTENDED_VIRTUAL_KEYS`, taskbar-aware window snap rectangle math, approval guards, secret redaction, and HMAC envelope signing/verification.
- `win32_hooks.py` — 64-bit pointer-safe `WH_KEYBOARD_LL` and `WH_MOUSE_LL` Windows hooks filtering `LLKHF_INJECTED` / `LLMHF_INJECTED` synthetic events, plus `KEYEVENTF_EXTENDEDKEY`-aware `SendInput` wrappers and full left/right modifier + mouse button release:
  - Double-`Esc` (`<= 900ms`) triggers immediate emergency modifier release and `emergency_stop`.
  - Physical user mouse movement/clicks/keys during `drive` mode trigger `user_interrupt` and abort in-flight drags/typing.
- `win32_os.py` — Per-monitor DPI-aware GDI `BitBlt` + Pillow JPEG capture (blacking out excluded password managers, per-element UIA `IsPassword` boxes, and out-of-scope windows in `single_app` mode), `uiautomation` element indexing (`#1`, `#2`, ...) with `expectedIdentityHash` staleness verification, `SendInput` pointer/keyboard/hotkey injection (left/right/middle click), reliable `AttachThreadInput` foreground focus, taskbar-aware window snapping/move/resize/topmost, secret-redacted clipboard, Start Menu discovery, and `pycaw` CoreAudio volume/mute get & set.
- `stub_os.py` — Clean cross-platform fallback on macOS/Linux so Electron captures screens and CLI diagnostics run without crashing.
- `test_protocol.py` — Python unit tests, CLI tests, and stdio roundtrip tests.

## Quick Usage

```powershell
# Check platform, packages, and security posture
python desktop/python-os-agent/edith_backend.py doctor

# Dry-run preview (default safe mode)
python desktop/python-os-agent/edith_backend.py snap left --filter code

# Execute real Win32 action on Windows
python desktop/python-os-agent/edith_backend.py --execute snap left --filter code
python desktop/python-os-agent/edith_backend.py --execute --confirm close-window --filter notepad
```
