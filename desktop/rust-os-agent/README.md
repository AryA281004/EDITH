# E.D.I.T.H. Native Rust OS Engine (`edith-os-agent`)

High-speed, **firewall-safe** Windows whole-PC automation daemon compiled directly to native machine code using Microsoft's official `windows` crate + pure-Rust `jpeg-encoder`:

- **Zero Inbound Ports / Firewall Untouched**: `edith-os-agent` opens **0 listening sockets** and never modifies Windows Defender Firewall rules or spawns `cmd.exe` / PowerShell. It communicates strictly with Electron over anonymous OS `stdin`/`stdout` pipes (`stdio: ['pipe', 'pipe', 'pipe']`).
- **Multi-Monitor GDI BitBlt + Privacy Masking**: Captures virtual desktop frames, encodes scaled JPEG buffers directly in Rust with FNV-1a frame diffing, and blacks out excluded password manager windows before returning images.
- **Native Low-Level Safety Hooks (`WH_KEYBOARD_LL` + `WH_MOUSE_LL`)**: Detects global Double-Esc for instant `release_all` emergency stop and monitors physical non-injected user mouse/key input during Drive mode (`user_interrupt`).
- **Direct COM UI Automation (`IUIAutomation`) & Window Management**: Enumerates interactive controls (`#1, #2, #3...`), enumerates top-level desktop windows (`list_windows`), and switches/minimizes/maximizes/restores/closes windows (`focus_window`, `minimize_window`, `maximize_window`, `restore_window`, `close_window`).
- **Whole-PC Utilities**: Native Unicode Win32 Clipboard (`clipboard_read` with secret scrubbing, `clipboard_write` refusing detected secrets), Start Menu `.lnk` app discovery (`list_apps`) + direct `ShellExecuteW` launching, COM `IAudioEndpointVolume` master volume + hardware media keys (`media_key`, `set_volume`), system RAM/battery/uptime telemetry (`system_info`), and approval-gated `lock_screen`.

## Build & Test on Windows

```powershell
cd desktop\rust-os-agent
cargo test
cargo build --release
```

Electron (`desktop/main.cjs`) automatically detects `target/release/edith-os-agent.exe` (or packaged `resources/edith-os-agent.exe`) and uses it as the primary OS engine, falling back to `win-native-agent.ps1` only if the Rust binary has not been compiled yet.
