# E.D.I.T.H. Windows Native Companion

Connects a **Windows 10/11 desktop** to E.D.I.T.H.'s Freefall-parity Computer Use engine with:

- **Desktop Duplication capture** (`dxcam`, automatic `mss` fallback) with multi-monitor support & change gating.
- **Excluded-app privacy blocking** (skips password managers before any pixels are encoded).
- **Windows UI Automation (`uiautomation`)** exposing stable `#1, #2, #3` handles with password isolation.
- **Background Invoke / ValuePattern** so E.D.I.T.H. can click/type without moving your pointer.
- **Double-Esc Emergency Stop hook** & **pointer takeover detection**.
- **HMAC-SHA256–signed command envelopes** + **Windows Credential Manager (DPAPI)** secret storage.

## Quick Start (Windows PowerShell)

1. Set the same random `EDITH_COMPANION_SECRET` on your E.D.I.T.H. server and locally:
   ```powershell
   $env:EDITH_COMPANION_SECRET = "your-strong-random-secret"
   ```
2. Run:
   ```powershell
   cd windows-companion
   .\start.ps1 -ServerUrl "http://localhost:3000"
   ```
3. To bundle a standalone `.exe`:
   ```powershell
   .\build_exe.ps1
   ```
