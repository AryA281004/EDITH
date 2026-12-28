# E.D.I.T.H. — Neural Voice, Workspace & Autonomous Computer-Use Assistant

**E.D.I.T.H. (Even Dead, I'm The Hero)** is a full-stack TypeScript/React/Express AI assistant and Windows desktop automation workspace featuring duplex real-time voice interaction, a live WebGL2 Neural Orb & 3D Sentinel HUD, multi-provider AI routing, Spotify voice/mini-player control, Slack & Telegram integrations, Skydive Instance Access, and a **Freefall-parity Autonomous Computer Use** system powered by an optional **Electron + native Rust Win32/UIA desktop engine**.

---

## Core Capabilities

### 1. Voice HUD & Sentinel 3D (`/`, `/edith`, `/sentinel`)
- **Duplex Live Voice & Streaming STT**: Real-time WebSocket audio pipelines (`/api/edith/live` powered by Gemini Live and `/api/edith/stt-live` streaming Wispr-style transcription) plus neural TTS.
- **Voice Wake/Echo Suppression & VAD**: Vocal-band speech detection (`handyVad`), acoustic echo suppression, wake-word cleanup, and deterministic **Fast Reflex** voice queries.
- **WebGL2 Visualizers**: Interactive **Neural Orb** (`EdithHudPage`) and **3D Sentinel HUD** (`Sentinel3DPage`) reacting in real time to listening, thinking, speaking, and executing states.
- **Vision Mode**: Live camera, browser `getDisplayMedia` screen share, or frame upload straight into multimodal vision models.

### 2. Autonomous Computer Use (`/computer`, [Detailed Docs](./docs/COMPUTER_USE.md))
- **OBSERVE → UNDERSTAND → PLAN → VALIDATE → EXECUTE → VERIFY** loop with bounded retries, action/time budgets, and live 7-stage latency telemetry.
- **Four Server-Enforced Execution Modes**:
  - `dry_run` *(default)*: Observes screen and highlights targets with zero OS/browser input.
  - `background`: Operates DOM / Windows UI Automation patterns (`InvokePattern` / `ValuePattern`) without taking over the physical mouse pointer.
  - `drive`: Direct OS mouse & keyboard control; yields immediately when physical user input (`user_interrupt`) or Double-Esc is detected.
  - `guide`: Visual coaching overlay (circles/highlights) without autonomous input.
- **Freefall Streaming Protocol & Element Handles**: Line-by-line streaming parser (`StreamingCommandParser`) + zero-LLM instant commands (`tryParseInstantCommand`) supporting coordinate/element actions (`click #N`, `focus #N`, `type #N "text"`) revalidated immediately before execution so stale elements are rejected.
- **Whole-PC OS Controls**: `list windows`, `focus/minimize/maximize/restore/close window`, `clipboard read/write`, `list apps`, `media play_pause/next/prev/mute/volume_up/volume_down`, `set volume 0-100`, `system info`, and approval-gated `lock screen`.
- **Three Modular Adapters**:
  1. **Browser Adapter** (Headless Chromium via Playwright with structured DOM/AX extraction, domain allowlists, and gated downloads).
  2. **Screen Observer** (`getDisplayMedia` / uploaded frames, read-only).
  3. **Electron + Rust Windows Companion** (`desktop/` + `desktop/rust-os-agent/`, see below).
- **Loopback MCP Server**: JSON-RPC 2.0 endpoint at `POST /api/computer/mcp` (plus stdio bridge `scripts/edith-mcp.ts`), restricted to loopback (`127.0.0.1`/`::1`) unless explicitly configured and gated by `EDITH_MCP_TOKEN`.

### 3. Native Electron Desktop App & Firewall-Safe Rust OS Engine ([Desktop Docs](./desktop/README.md), [Rust Engine Docs](./desktop/rust-os-agent/README.md))
- **Zero Inbound Ports / Firewall Untouched**: `desktop/rust-os-agent` (`edith-os-agent.exe`) opens **0 listening TCP/UDP sockets**, never alters Windows Defender Firewall rules, and never launches `cmd.exe` or PowerShell subprocesses. It communicates strictly with Electron over anonymous OS `stdin`/`stdout` pipes (`desktop/main.cjs`), while Electron connects outbound to E.D.I.T.H. over Bearer + HMAC-SHA256 authenticated WebSockets (`/api/computer/companion/ws`).
- **Native Win32 Capabilities**:
  - Multi-monitor GDI `BitBlt` + pure-Rust JPEG encoding (`jpeg-encoder`) with FNV-1a frame diffing and automatic blackout masking over excluded password-manager windows.
  - Native low-level hooks (`WH_KEYBOARD_LL` + `WH_MOUSE_LL`) for global Double-Esc emergency stop (`release_all`) and physical takeover detection (`user_interrupt`) in `drive` mode.
  - Direct COM `IUIAutomation` element handles (`#N`), `SendInput` pointer/keyboard dispatch, `EnumWindows` window management, RAII Unicode clipboard read/write (secret-scrubbed / secret-blocking), Start Menu `.lnk` discovery + direct `ShellExecuteW`, COM `IAudioEndpointVolume` master volume + hardware media keys, RAM/battery/uptime `system_info`, and `LockWorkStation()`.
- **Click-Through Transparent HUD Overlay (`desktop/overlay.html`)** & System Tray + global `Ctrl+Alt+Esc` stop hotkey.

### 4. Spotify Playback & Voice/Mini-Player Control (`/spotify`)
- **Persistent Global Mini-Player**: Track info, album art, play/pause, previous/next, like/save toggle, mute/volume slider, and device state visible across all workspace pages.
- **Full Spotify Console**: Search tracks/artists/albums/playlists, queue viewer & add-to-queue, device transfer, library/saved tracks, recent playback history, shuffle/repeat/seek, and deterministic voice playback commands.
- **OAuth + Auto-Refresh**: Supports OAuth PKCE popup flow + server-side token auto-refresh using `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` / `SPOTIFY_REFRESH_TOKEN`.

### 5. Safety, Privacy & Approval Bell
- **Secret Redaction (`redactSecrets`)**: Automatically detects and masks API keys (`nvapi-`, `sk-`, `AIza`, `ghp_`, `xox*`, `AKIA*`), Bearer tokens, OTPs, password strings, and Luhn-valid payment cards before cloud prompts, clipboard writes, typing, or audit logs.
- **Prompt Injection Fencing**: Untrusted screen/DOM/page content is isolated inside `<<<UNTRUSTED_*>>>` delimiters.
- **Privacy Exclusions**: Password managers (`1password`, `bitwarden`, `keepass`, `lastpass`, `dashlane`, `enpass`, `roboform`) and password input fields are blocked from capture and autonomous input.
- **Fail-Closed Approval Bell**: High-risk actions (`send_email`, `delete_*`, `instance_exec`, `download_file`, `close_window`, `lock_screen`, purchase/form-submit, AWS mutations) pause and queue for explicit operator confirmation in the global Approval Bell.

### 6. Workspace Modules
- **Dashboard (`/dashboard`)** & **Chat (`/chat`)**: Multi-provider streaming workspace with `⌘K` Command Palette, file/PDF/image context, and tool dispatch.
- **Agents (`/agents`)** & **Data Sources (`/data-sources`)**: Autonomous multi-agent workflows (topological DAG stages) and local document chunking/retrieval (`openUltronCore`).
- **Apps (`/apps`)**: Web app integrations and SSRF-safe public URL fetching.
- **Instance Access (`/instance`)**: Confined workspace file inspection, symlink-escape guards, shell-operator blocking, and permission-scoped execution.
- **Slack & Telegram (`/slack`)**: Mention parsing, Mrkdwn formatting, Socket Mode setup, and bot controls.
- **Logs (`/logs`)** & **Settings (`/settings`)**: Real-time SSE EventBus telemetry (`/api/edith/events/stream`), provider health, and slot configuration.

---

## Multi-Provider AI Support

E.D.I.T.H. works with **Gemini**, **NVIDIA NIM**, both together, or optional OpenAI/Anthropic/OpenRouter/local OpenAI-compatible endpoints (Ollama, LM Studio, vLLM):
- Explicit `supportsVision` gating prevents sending screenshots to text-only models and preserves **NVIDIA VL** (`nvidia/nemotron-3.5-super-vl-120b-a12b`) auto-routing when configured.
- Secondary risk scoring supports **NVIDIA SystemOne** with **Gemini** fallback.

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

### Windows Desktop App (Electron + Rust OS Engine)
On a Windows PC (with Rust toolchain installed to compile `desktop/rust-os-agent`, or automatic `win-native-agent.ps1` fallback):
```powershell
npm run desktop
```
Build standalone Windows NSIS installer & portable `.exe`:
```powershell
npm run desktop:build
```

### Cloud-Linked Desktop Pairing
1. Open **Computer Use → System** in the web workspace.
2. Click **Generate Pairing Command** (`POST /api/computer/companion/pair`).
3. Run the generated `npm run desktop -- --server <url> --token <token>` command on your Windows PC.

### Verification Tests
```bash
npx --yes tsx --test src/lib/computerUse.test.ts src/lib/edith.test.ts src/lib/spotify.test.ts
npm run lint
npm run build
```
On Windows (to test and build the Rust OS daemon natively):
```powershell
cd desktop\rust-os-agent
cargo test
cargo build --release
```

---

## Environment Variables (Server-Side Only)

See [`.env.example`](./.env.example) for all supported keys (`GEMINI_API_KEY`, `NVIDIA_API_KEY`, `SPOTIFY_*`, `SLACK_*`, `EDITH_COMPANION_SECRET`, `EDITH_MCP_TOKEN`, and optional third-party LLM provider keys). **Never store secrets in client `VITE_*` variables.**
