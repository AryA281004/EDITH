# E.D.I.T.H. Native Desktop Application

E.D.I.T.H. can run as a **standalone Windows Desktop Application** (`.exe` installer or portable app) with a **firewall-safe native Rust OS engine (`desktop/rust-os-agent`)** for multi-monitor GDI screen capture, Win32 low-level safety hooks (`WH_KEYBOARD_LL` / `WH_MOUSE_LL`), COM UI Automation (`IUIAutomation`), Win32 `SendInput`, window management, native clipboard, Start Menu launching, COM audio/media controls, and click-through desktop HUD overlays.

## Two Ways to Run

### 1. Local Standalone Desktop App (Direct OS Access)
Run on your Windows PC from this repository:
```powershell
npm run desktop
```
On launch, Electron automatically:
- Compiles and stages `desktop/rust-os-agent` (`edith-os-agent.exe`) when Rust/Cargo is installed (falling back cleanly to `win-native-agent.ps1` if Cargo is absent).
- Generates an ephemeral `EDITH_COMPANION_SECRET` in memory.
- Starts the E.D.I.T.H. server locally, verifies `/api/edith/health`, and opens the Desktop HUD directly.
- Attaches native Rust multi-monitor GDI JPEG capture (with automatic blackout over excluded password managers), COM UI Automation (`#1, #2, #3...` handles), Win32 `SendInput`, global Double-Esc & physical-input hooks, click-through Guide/Dry-Run overlays, System Tray, and global `Ctrl+Alt+Esc` Emergency Stop.

### 2. Cloud-Linked Desktop App (Attach to Hosted Server)
1. Open **Computer Use → System → Desktop Application & Direct OS Access** in your hosted E.D.I.T.H. URL.
2. Click **Generate Pairing Command** to mint a single-session pairing secret (`POST /api/computer/companion/pair`).
3. Run the copied command on your Windows PC:
```powershell
npm run desktop -- --server https://your-edith-url --token <pairing-token>
```
Pass `--save-config` to persist the pairing across restarts, or `--clear-config` to reset.

## Build Windows Installer / Portable `.exe`
```powershell
npm run desktop:build
```
Outputs `dist-desktop/E.D.I.T.H. Setup *.exe` and portable `.exe`.

## Firewall & Security Guarantees
- **Zero Inbound Ports / Firewall Untouched**: `edith-os-agent.exe` opens **0 listening TCP/UDP sockets** and never modifies Windows Defender Firewall rules. It communicates strictly with Electron over anonymous local OS `stdin`/`stdout` pipes (`stdio: ['pipe', 'pipe', 'pipe']`), and Electron connects outbound only over WebSocket.
- **Zero Shell Spawning**: Application and URL launching use direct Win32 `ShellExecuteW` and strict allowlists (`resolve_allowlisted_app`) — never `cmd.exe` or PowerShell subshells.
- **Privacy Masking & Secret Blocking**: Password managers (`1password`, `bitwarden`, `keepass`, `lastpass`, `dashlane`, `enpass`, `roboform`) and `IsPassword` fields are excluded from capture and typing; excluded window rectangles are blacked out directly in Rust GDI frames; clipboard reads scrub secrets and clipboard writes refuse detected keys/cards.
- **Cryptographic Envelope Auth**: Every server command envelope is authenticated with Bearer token + **HMAC-SHA256** (`crypto.timingSafeEqual`) before native execution.
- **Approval Bell & Instant Stop**: `close_window` and `lock_screen` queue into the Approval Bell; global **Double-Esc** (`WH_KEYBOARD_LL`) or **`Ctrl+Alt+Esc`** immediately releases held keys/buttons (`release_all`) and halts execution.
