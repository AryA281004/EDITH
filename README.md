# E.D.I.T.H. — Voice HUD, Autonomous Desktop Agent & Workspace

**E.D.I.T.H.** is a full-stack TypeScript / React / Express AI assistant and Windows desktop automation workspace. It combines a real-time duplex voice HUD, a WebGL2 Neural Orb and 3D Sentinel visualizer, multi-provider AI routing, Spotify & Slack integrations, **Skydive-style Instance Access**, and a **Freefall-parity Autonomous Computer Use** system powered by an **Electron desktop app + 100% native Python Win32/UIA OS engine** (zero Rust, zero inbound firewall ports).

---

## Table of Contents

1. [What's Inside](#whats-inside)
2. [Architecture & Project Layout](#architecture--project-layout)
3. [Routes & Surfaces](#routes--surfaces)
4. [Autonomous Computer Use & Skydive Desktop](#autonomous-computer-use--skydive-desktop)
5. [Open-Only Full-Laptop App & File Access](#open-only-full-laptop-app--file-access)
6. [Standalone Python Backend & CLI](#standalone-python-backend--cli)
7. [Safety, Privacy & Approval Bell](#safety-privacy--approval-bell)
8. [Multi-Provider AI Routing](#multi-provider-ai-routing)
9. [Quick Start](#quick-start)
10. [Keyboard Shortcuts & Instant Commands](#keyboard-shortcuts--instant-commands)
11. [Environment Variables](#environment-variables)
12. [Verification Tests](#verification-tests)
13. [Troubleshooting](#troubleshooting)

---

## What's Inside

- **Voice HUD & Streaming Transcription (`/`, `/edith`)**: Duplex WebSocket live voice (`/api/edith/live`), Wispr-style streaming STT (`/api/edith/stt-live`), neural TTS, vocal-band VAD (`handyVad`), acoustic echo suppression, wake-word cleanup, and deterministic **Fast Reflex** queries.
- **3D Sentinel HUD (`/sentinel`)**: Real-time Three.js / WebGL2 bust, cranial synapses, and terrain visualizer synced to listening, thinking, speaking, and executing states.
- **Floating Orb (`/orb`) & Quick Bar (`/launcher`)**: Always-on-top transparent desktop orb (left-click toggles Quick Bar, right-click toggles Live Voice, pulses blue during active `observe` / `plan` / `validate` / `execute` / `verify` phases, amber when approval is needed) plus a compact floating command bar.
- **Autonomous Computer Use (`/computer`, [Detailed Docs](./docs/COMPUTER_USE.md))**: Full `OBSERVE → UNDERSTAND → PLAN → VALIDATE → EXECUTE → VERIFY` loop with `#N` UI Automation/DOM element handles, stuck-loop detection, physical-input take-control hooks, double-Esc emergency stop, and 7-stage latency telemetry.
- **Click-Through HUD Overlay (`desktop/overlay.html`)**: Transparent always-on-top overlay displaying spotlight rings (`point`), bounding highlights, animated virtual cursor, and a crisp top status pill even for non-coordinate actions (`open_app`, `open_file`, `search_files`, window control, media/volume).
- **Spotify Control (`/spotify`)**: Persistent global mini-player, search, queue, device transfer, saved library, recent history, shuffle/repeat/seek, voice playback commands, and OAuth PKCE popup + auto-refresh.
- **Multi-Agent Workflows & Local Knowledge (`/agents`, `/data-sources`, `/apps`)**: Topological DAG workflows, local document chunking/retrieval (`openUltronCore`), and SSRF-safe web app actions.
- **Skydive Instance Access (`/instance`)**: Confined workspace inspection with symlink-escape protection, secret protection, shell-operator blocking, and permission-scoped execution.
- **Slack Integration (`/slack`)**: Mention parsing, Mrkdwn formatting, Socket Mode setup, and bot controls.
- **Live Telemetry & Config (`/dashboard`, `/chat`, `/logs`, `/settings`)**: Multi-provider streaming chat, `⌘K` Command Palette, SSE EventBus logs (`/api/edith/events/stream`), provider health, and model slot routing.

---

## Architecture & Project Layout

```text
.
├── server.ts                      # Express API, WebSockets (Live Voice, STT, Computer Live, Companion), Vite dev mount
├── src/
│   ├── App.tsx                    # React Router routes & floating-surface isolation (/orb, /launcher)
│   ├── pages/
│   │   ├── EdithHudPage.tsx       # Primary Neural Orb voice HUD
│   │   ├── Sentinel3DPage.tsx     # Three.js / WebGL2 Sentinel 3D HUD
│   │   ├── ComputerUsePage.tsx    # Autonomous Computer Use console & Machine Setup Card
│   │   ├── FloatingOrbPage.tsx    # Always-on-top state-reactive floating orb (/orb)
│   │   ├── DesktopLauncherPage.tsx# Compact Quick Command Bar & Live Voice bar (/launcher)
│   │   ├── InstanceAccessPage.tsx # Skydive Instance Access & confined command runner
│   │   ├── SpotifyPage.tsx        # Full Spotify controller & OAuth console
│   │   ├── ChatPage.tsx           # Multi-provider streaming chat workspace
│   │   ├── AgentsPage.tsx         # Workflow DAG agent orchestrator
│   │   ├── DataSourcesPage.tsx    # Local document indexing & RAG retrieval
│   │   ├── AppsPage.tsx           # Web app launchers & webhooks
│   │   ├── SlackBotPage.tsx       # Slack Socket Mode integration
│   │   ├── DashboardPage.tsx      # Workspace overview
│   │   ├── LogsPage.tsx           # Real-time EventBus & audit telemetry
│   │   └── SettingsPage.tsx       # Theme, voice, and provider slot configuration
│   ├── components/
│   │   ├── MachineSetupCard.tsx   # Desktop Accessibility / Screen Recording / Floating Orb setup card
│   │   ├── ComputerOverlay.tsx    # In-browser overlay preview
│   │   ├── ApprovalBell.tsx       # Global fail-closed confirmation queue
│   │   └── CommandPalette.tsx     # Ctrl/Cmd+K quick navigation
│   ├── lib/
│   │   ├── computerUse.ts         # Action schema, open-only file safety, policy validator, loop detector
│   │   ├── freefallProtocol.ts    # Streaming command parser & zero-LLM instant commands
│   │   ├── computerLive.ts        # Gemini Live voice+screen tool specs & validator mapping
│   │   ├── safety.ts              # Secret redaction, Luhn check & approval gating
│   │   ├── providers.ts           # Multi-provider & vision capability routing
│   │   └── *.test.ts              # Unit tests (node:test via tsx)
│   └── server/
│       ├── computerEngine.ts      # Agent loop, latency tracking, overlay updates
│       ├── computerAdapters.ts    # Browser (Playwright), Screen Observer & Windows Companion bridge
│       ├── computerLiveSession.ts # Bidirectional Gemini Live session server
│       ├── computerProviders.ts   # Action planning & verification
│       ├── mcpServer.ts           # Loopback-only JSON-RPC 2.0 MCP server (/api/computer/mcp)
│       ├── instanceOps.ts         # Skydive Instance Access server engine
│       └── db.ts                  # Persistent state & default policies
├── desktop/                       # Electron desktop application
│   ├── main.cjs                   # Local server spawn, tray, hotkeys, orb/launcher/overlay windows, IPC
│   ├── preload.cjs                # Sandboxed renderer bridge (window.edithDesktop)
│   ├── overlay.html               # Click-through transparent HUD overlay
│   ├── win-native-agent.ps1       # PowerShell fallback if Python is unavailable
│   ├── package.json               # Electron scripts & Windows NSIS/portable build config
│   └── python-os-agent/           # 100% Python Win32/UIA OS engine (0 inbound ports)
│       ├── agent.py               # Anonymous stdin/stdout JSON-RPC worker for Electron
│       ├── edith_backend.py       # Unified Python API + standalone CLI + Express HTTP client
│       ├── win32_os.py            # GDI BitBlt capture, UIA #N scan, window snap/focus, app/file discovery
│       ├── win32_hooks.py         # WH_KEYBOARD_LL / WH_MOUSE_LL hooks & SendInput safety release
│       ├── protocol.py            # Shared validation, HMAC envelopes, open-only file/app checks
│       ├── stub_os.py             # Safe non-Windows fallback (Linux/macOS testing)
│       ├── requirements.txt       # Pillow, uiautomation, comtypes, pycaw
│       └── test_protocol.py       # Python unittest suite
├── scripts/
│   ├── launch-desktop.mjs         # Ensures Python venv/deps & launches Electron (`npm run desktop`)
│   └── edith-mcp.ts               # Stdio MCP bridge
└── docs/
    └── COMPUTER_USE.md            # Deep-dive Computer Use documentation
```

---

## Routes & Surfaces

| Route | Purpose |
| :--- | :--- |
| `/` and `/edith` | Primary Voice HUD with live Neural Orb |
| `/sentinel` | 3D Sentinel WebGL2 visualizer |
| `/computer` | Autonomous Computer Use workspace, telemetry & Machine Setup |
| `/orb` | Transparent always-on-top Floating Orb (Electron desktop window) |
| `/launcher` | Compact Quick Command & Live Voice Bar (Electron desktop window) |
| `/dashboard` | System & workspace overview |
| `/chat` | Multi-provider streaming chat |
| `/agents` | Multi-agent workflow DAGs |
| `/data-sources` | Local knowledge indexing & search |
| `/apps` | Web app launchers & webhooks |
| `/instance` | Skydive Instance Access & scoped workspace execution |
| `/spotify` | Spotify playback console & OAuth setup |
| `/slack` | Slack Socket Mode configuration |
| `/logs` | Live EventBus & audit stream |
| `/settings` | Appearance, audio & AI provider slot config |

---

## Autonomous Computer Use & Skydive Desktop

### Execution Modes (Server-Enforced)

| Mode | Behavior |
| :--- | :--- |
| `dry_run` *(default)* | Observes the real screen, highlights intended targets, and validates safety rules — **zero OS mouse/keyboard input**. |
| `guide` | Visual coaching mode: circles and spotlights on-screen targets (`point`) via the overlay without clicking. |
| `background` | Uses DOM / Windows UI Automation (`InvokePattern` / `ValuePattern`) so your physical pointer stays free. |
| `drive` | Direct OS pointer and keyboard control. Immediately yields on physical user input (`user_interrupt`) or Double-Esc. |

### Zero-Inbound-Port Desktop Bridge

- `desktop/python-os-agent/agent.py` opens **0 listening TCP/UDP sockets** and never modifies Windows Firewall rules.
- Electron spawns the Python worker over anonymous local `stdin`/`stdout` pipes (`desktop/main.cjs`).
- Electron connects **outbound** to E.D.I.T.H. over WebSockets (`/api/computer/companion/ws`) secured with Bearer auth + HMAC-SHA256 signed envelopes.
- Inside Electron, screen capture uses GDI `BitBlt` (with a `forceScreenshot` static-frame cache and `desktopCapturer` fallback) so clicking **Share Screen** works natively without browser picker failures.

### Three Adapters

1. **Electron + Python Win32/UIA (`windows_companion`)**: Full native Windows control, multi-monitor GDI capture, UIA `#N` handles, window management, clipboard, media/volume, and open-only app/file access.
2. **Playwright Browser (`browser`)**: Headless Chromium DOM/AX extraction with domain allowlists and gated downloads.
3. **Screen Observer (`screen_observer`)**: Read-only browser screen share or uploaded frame inspection.

### Loopback MCP Server

- Endpoint: `POST /api/computer/mcp` (JSON-RPC 2.0) + stdio bridge (`scripts/edith-mcp.ts`).
- Restricted to loopback (`127.0.0.1` / `::1`) by default and optionally protected by `EDITH_MCP_TOKEN`.

---

## Open-Only Full-Laptop App & File Access

E.D.I.T.H. can discover and **open** safe installed apps, files, and folders across your Windows laptop — while strictly remaining **open-only** (no file edits, deletions, renames, moves, or arbitrary script execution):

- **All safe installed apps (`list_apps`, `open_app`)**:
  - Scans **Start Menu** shortcuts (`.lnk` & `.url` in `APPDATA` and `ProgramData`)
  - Scans **Desktop** shortcuts (`~/Desktop` and `PUBLIC/Desktop`)
  - Scans **Windows Registry `App Paths`** (read-only `winreg` on `HKLM` and `HKCU`)
  - Scans **Microsoft Store / UWP apps** (read-only `Get-StartApps`, launched via `shell:AppsFolder\<AppID>`)
  - Includes per-user fallbacks (such as `%APPDATA%\Spotify\Spotify.exe`, `spotify:` URI, and per-user VS Code).
  - Controlled by `policy.allowAllSafeApps` (default: `true`); disable it to restrict launching to `policy.allowedApps`.
- **Safe file & folder discovery (`search_files`, `open_file`)**:
  - `search_files`: Read-only metadata search (`name`, `path`, `isDir`, `sizeBytes`, `modifiedAt`, `ext`) across `Desktop`, `Documents`, `Downloads`, `Pictures`, `Music`, `Videos`, and `OneDrive` (or a specified safe local `searchRoot`). Never reads file contents.
  - `open_file`: Opens folders in File Explorer and safe files in their default OS viewer via `ShellExecuteW(None, "open", ...)`. Re-checks resolved paths so symlinks cannot bypass safety rules.

---

## Standalone Python Backend & CLI

`desktop/python-os-agent/edith_backend.py` exposes the Python OS engine as both a reusable class (`EdithDesktopBackend`), a zero-dependency Express HTTP client (`EdithServerClient`), and a CLI (defaulting to `--dry-run` unless `--execute` is passed):

```powershell
# Diagnostics & status
python desktop\python-os-agent\edith_backend.py doctor
python desktop\python-os-agent\edith_backend.py status
python desktop\python-os-agent\edith_backend.py sysinfo

# App & file discovery (open-only)
python desktop\python-os-agent\edith_backend.py apps --refresh
python desktop\python-os-agent\edith_backend.py find-file "report"
python desktop\python-os-agent\edith_backend.py --execute open-file "$env:USERPROFILE\Downloads"
python desktop\python-os-agent\edith_backend.py --execute launch "Spotify"

# Window management & media
python desktop\python-os-agent\edith_backend.py windows
python desktop\python-os-agent\edith_backend.py --execute snap left --filter "Code"
python desktop\python-os-agent\edith_backend.py --execute volume 50
python desktop\python-os-agent\edith_backend.py --execute media play_pause

# Server bridge (zero inbound ports)
python desktop\python-os-agent\edith_backend.py server-health
python desktop\python-os-agent\edith_backend.py server-status
python desktop\python-os-agent\edith_backend.py server-command "open Spotify"
```

---

## Safety, Privacy & Approval Bell

- **Blocked apps & utilities**: `1password`, `bitwarden`, `keepass`, `lastpass`, `dashlane`, `enpass`, `roboform`, `uninstall*`, and `regedit` are strictly excluded from discovery, capture, launching, and interaction.
- **Blocked file extensions on `open_file`**: `.exe`, `.msi`, `.msp`, `.bat`, `.cmd`, `.ps1`, `.psm1`, `.vbs`, `.vbe`, `.js`, `.jse`, `.wsf`, `.wsh`, `.hta`, `.reg`, `.scr`, `.com`, `.pif`, `.cpl`, `.lnk`, `.msc`, `.jar`.
- **Blocked directories & sensitive files**: `.ssh`, `.gnupg`, `.aws`, `.azure`, `.kube`, `.git`, `node_modules`, `__pycache__`, `AppData`, `Windows`, `Program Files`, `.env`, `id_rsa*`, `credentials`, browser credential profiles (`Chrome/User Data`, `Edge/User Data`, `Firefox/Profiles`), `.pem`, `.key`, `.pfx`, `.p12`, `.kdbx`, and network UNC paths (`\\server\share`).
- **Secret redaction (`redactSecrets`)**: Masks API keys (`nvapi-`, `sk-`, `AIza`, `ghp_`, `xox*`, `AKIA*`), Bearer tokens, OTPs, passwords, and Luhn-valid card numbers before cloud prompts, clipboard writes, typing, or logs.
- **Password field blackout & prompt-injection fencing**: Password input fields are blacked out and blocked from typing; untrusted screen/DOM text is wrapped inside `<<<UNTRUSTED_*>>>` delimiters.
- **Fail-closed Approval Bell**: `close_window`, `lock_screen`, `download_file`, `send_email`, `delete_*`, `instance_exec`, and form-submit/purchase actions pause for explicit user confirmation.

---

## Multi-Provider AI Routing

Works with **Gemini**, **NVIDIA NIM**, both together, or optional OpenAI / Anthropic / OpenRouter / Ollama / LM Studio / vLLM endpoints:
- Enforces `supportsVision` gating so screenshots never go to text-only models.
- Preserves **NVIDIA VL** auto-routing when configured, and supports **NVIDIA SystemOne** with **Gemini** fallback for secondary risk scoring.

---

## Quick Start

### Web & Server Development
```bash
npm install
npm run dev
```
Starts the Express + Vite server on `http://localhost:3000`.

### Production Build & Start
```bash
npm run build
npm start
```

### Windows Desktop App (Recommended Launcher)
Use `npm run desktop` (not `npm --prefix desktop start`) so `scripts/launch-desktop.mjs` automatically prepares Python dependencies before starting Electron:
```powershell
npm run desktop
```
Build the standalone Windows installer (NSIS) & portable `.exe`:
```powershell
npm run desktop:build
```

### Pairing a Remote / Cloud Instance to Your PC
1. Open **Computer Use → System** in E.D.I.T.H.
2. Click **Generate Pairing Command** (`POST /api/computer/companion/pair`).
3. Run the generated command on your Windows PC:
   ```powershell
   npm run desktop -- --server <url> --token <token>
   ```

---

## Keyboard Shortcuts & Instant Commands

### Global Desktop Hotkeys (Electron)
| Shortcut | Action |
| :--- | :--- |
| `Ctrl+Shift+Space` | Toggle Floating Quick Command Bar |
| `Ctrl+Shift+V` | Toggle Live Voice in Quick Bar |
| `Ctrl+Shift+O` | Show / hide full E.D.I.T.H. workspace |
| `Ctrl+Alt+Esc` | Global Emergency Stop (releases held keys/buttons) |
| `Esc` × 2 | Emergency Stop & yield control |
| `Ctrl+K` / `⌘K` | Open Command Palette (inside workspace) |

### Instant Commands (Zero-LLM)
```text
open Spotify
open WhatsApp
find file resume
open file "C:\Users\me\Documents\report.pdf"
open C:\Users\me\Downloads
list apps
list windows
switch to Code
click #3
type "hello"
volume up / volume down / mute / play pause
system info
```

---

## Environment Variables

Copy [`.env.example`](./.env.example) to `.env` for local configuration (server-side only — never place secrets in `VITE_*` client variables):

- `GEMINI_API_KEY` — Gemini models, Live Voice, TTS, Search grounding
- `NVIDIA_API_KEY` — NVIDIA NIM & SystemOne models
- `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_ACCESS_TOKEN`, `SPOTIFY_REFRESH_TOKEN` — Spotify OAuth & playback
- `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN` — Slack Socket Mode bot
- `EDITH_COMPANION_SECRET` — Optional shared secret for desktop companion pairing
- `EDITH_MCP_TOKEN`, `EDITH_MCP_ALLOW_REMOTE` — Loopback MCP authentication
- `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `OLLAMA_BASE_URL`, `LMSTUDIO_BASE_URL`, `VLLM_BASE_URL`, `OPENAI_COMPAT_BASE_URL`, `OPENAI_COMPAT_API_KEY` — Optional provider slots

---

## Verification Tests

```bash
# TypeScript unit tests (48 tests)
npx --yes tsx --test src/lib/computerLive.test.ts src/lib/computerUse.test.ts src/lib/edith.test.ts src/lib/spotify.test.ts

# Python OS engine & safety tests (9 tests)
python3 -m py_compile desktop/python-os-agent/*.py
python3 -m unittest discover -s desktop/python-os-agent -v

# Electron syntax checks
node --check desktop/main.cjs
node --check desktop/preload.cjs

# Type-check & production build
npm run lint
npm run build
```

> **Platform note**: Win32 GDI capture, UI Automation, `winreg` Registry discovery, Microsoft Store `Get-StartApps`, and low-level keyboard/mouse hooks are Windows-only. On Linux/macOS, `desktop/python-os-agent/stub_os.py` provides safe non-Windows fallbacks for protocol testing and read-only file search.

---

## Troubleshooting

- **`open Spotify` shows `exec:0` (`2ms INSTANT`)**: You are in **Dry-Run** mode (which simulates without executing). Switch to **Drive** or **Background** in the Quick Bar or Computer Use page.
- **Python dependencies missing in Electron**: Launch with **`npm run desktop`** (which runs `scripts/launch-desktop.mjs` to set up Python deps), or run `npm --prefix desktop run setup:python` manually.
- **Screen share fails inside Electron**: Update to the latest `desktop/main.cjs` and `src/pages/ComputerUsePage.tsx` (Electron now captures directly via `window.edithDesktop.captureDesktopFrame()` with a static-screen cache fallback instead of browser `getDisplayMedia`).
- **Floating Orb or overlay not visible on Windows**: Confirm the toggle in **Computer Use → Setup on this machine** or the system tray menu (**Toggle Floating Orb**).
- **Testing Windows-native changes**: Pull/copy updates onto your Windows PC and run `python desktop\python-os-agent\edith_backend.py doctor` to verify `nativeWindowsReady` and `audioControlReady`.
