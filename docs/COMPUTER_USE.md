# E.D.I.T.H. Autonomous Computer Use (Freefall-Parity Architecture)

This module extends **E.D.I.T.H.** with real-time screen perception, Freefall-style streaming command execution, element handle addressing (`#1, #2, #3...`), multi-provider routing, privacy consent controls, fail-closed safety gating, loopback MCP integration, and a standalone **Windows Native Companion** helper.

> **Attribution**: Behavioral architecture inspired by the open-source MIT project [`walidboulanouar/freefall`](https://github.com/walidboulanouar/freefall). No proprietary code was copied; all runtime modules are implemented natively for E.D.I.T.H.'s TypeScript/React/Express + Python Windows architecture.

## Execution Modes

| Mode | Default | Injects OS Input? | Behavior |
|---|---|---|---|
| **Dry-Run** (`dry_run`) | Yes | No | Observes real screen, streams plans, highlights intended targets safely. |
| **Background** (`background`) | No | Yes (Accessibility/DOM) | Operates target controls without taking over the physical mouse pointer. |
| **Drive** (`drive`) | No | Yes (Direct) | Controls mouse & keyboard directly; yields instantly on user input or double-Esc. |
| **Guide** (`guide`) | No | No | Highlights & circles recommended UI targets with coaching cues. |

## Freefall Streaming Command Protocol

Commands are parsed **line-by-line as the LLM streams them** (`StreamingCommandParser`) — never waiting for the entire generation to finish:

- Pointer & Keyboard: `move X Y`, `click X Y`, `double X Y`, `right-click X Y`, `drag X1 Y1 X2 Y2`, `scroll X Y DX DY`, `type "text"`, `press Key[+Key]`, `hold Key`, `release Key`, `wait MS`
- Accessibility / DOM Handles (revalidated before execution): `click #N`, `focus #N`, `type #N "text"`
- Whole-PC Windows, Clipboard, Apps & Media (Python OS Engine): `list windows`, `focus window "Title"`, `minimize window "Title"`, `maximize window "Title"`, `restore window "Title"`, `close window "Title"` (Approval Bell), `clipboard read`, `clipboard write "text"`, `list apps`, `media play_pause|next|prev|stop|mute|vol_up|vol_down`, `set volume 0-100`, `system info`, `lock screen` (Approval Bell)
- Perception & Control: `inspect X Y W H`, `open "URL"`, `open "app"`, `extract`, `point "instruction"`, `say "text"`, `note "text"`, `done "summary"`
- Task Memory: `task add "desc"`, `task activate ID`, `task done ID`

Simple commands (`scroll down`, `next tab`, `zoom in`, `click #1`, `open downloads`, `list windows`, `system info`, `volume up`, `mute`, `play pause`, `a little more`) bypass LLM inference entirely via `tryParseInstantCommand`.

## Safety, Privacy & Consent

- **Default Safe Mode**: `dry_run`.
- **Hosted Frame Consent**: Raw screenshots are never sent to hosted vision providers (NVIDIA, Gemini, OpenAI, Anthropic, OpenRouter) until the operator explicitly grants consent in **Computer Use → Safety**.
- **Privacy Exclusions**: Password managers (`1password`, `bitwarden`, `keepass`, `lastpass`, `dashlane`) and password input fields are excluded from capture and autonomous interaction, and excluded window rectangles are blacked out directly in Python GDI frames.
- **Emergency Stop**: Pressing **Esc twice within 1 second** (global `WH_KEYBOARD_LL` Python hook, or `Ctrl+Alt+Esc`, or **Stop (Esc×2)**) aborts the loop, releases held keys/buttons, and clears the companion queue.
- **Firewall-Zero-Port Architecture**: `desktop/python-os-agent/agent.py` opens zero listening TCP/UDP sockets, never touches Windows Defender Firewall rules, and never launches `cmd.exe` — communicating strictly over anonymous local stdin/stdout pipes with Electron.
- **Fail-Closed Approval Bell**: Destructive actions (delete, purchase/payment, AWS/cloud changes, downloads, outbound messages, form submits, `close_window`, `lock_screen`) pause and queue into E.D.I.T.H.'s existing Approval Bell.
- **Zero Arbitrary Shell Exec**: All commands validate strictly against `validateComputerAction` and allowlists.
- **Prompt Injection Fencing**: Screen text and accessibility trees are wrapped in `<<<UNTRUSTED_*>>>` delimiters and scrubbed with `redactSecrets`.

## E.D.I.T.H. Desktop Application & Native Python OS Engine

Running E.D.I.T.H. as a browser tab restricts control to the sandboxed browser viewport. To grant direct, firewall-safe Windows OS access (multi-monitor GDI capture, `WH_KEYBOARD_LL`/`WH_MOUSE_LL` hooks, UI Automation `#N` handles, window control, native clipboard, Start Menu apps, CoreAudio volume/media, click-through HUD overlays, and global `Ctrl+Alt+Esc` stop), run E.D.I.T.H. as a standalone **Electron + Python Desktop Application** (`desktop/` + `desktop/python-os-agent/`):

- **Local Standalone Mode** (sets up `desktop/python-os-agent/.venv`, starts E.D.I.T.H., and attaches native Python Win32/UIA OS control):
  ```powershell
  npm run desktop
  ```
- **Build Windows `.exe` Installer & Portable App**:
  ```powershell
  npm run desktop:build
  ```
- **Cloud-Linked Pairing Mode**: Open **Computer Use → System → Desktop Application & Direct OS Access** and click **Generate Pairing Command** (`POST /api/computer/companion/pair`), then run the generated `npm run desktop -- --server <url> --token <token>` command on your Windows PC.

## Optional Python Windows Companion

Alternatively, `windows-companion/start.ps1` provides a Python-only companion helper:

```powershell
$env:EDITH_COMPANION_SECRET = "your-strong-random-secret"
cd windows-companion
.\start.ps1 -ServerUrl "http://localhost:3000"
```

All desktop/companion envelopes are authenticated with **Bearer secret** + **HMAC-SHA256 signatures**.

## Optional Loopback MCP Server

Endpoint: `POST http://127.0.0.1:3000/api/computer/mcp` (JSON-RPC 2.0)

- Restricted to loopback addresses (`127.0.0.1` / `::1`) unless `EDITH_MCP_ALLOW_REMOTE="true"`.
- Protected by `EDITH_MCP_TOKEN` Bearer auth when configured.
- Optional stdio bridge: `npx tsx scripts/edith-mcp.ts`.
- All MCP tool calls (`observe_screen`, `inspect_active_app`, `create_task`, `get_task_status`, `send_command`, `set_mode`, `emergency_stop`, `get_action_history`) pass through the exact same safety engine.

## Environment Variables (Server-Side Only)

Existing E.D.I.T.H. keys (`GEMINI_API_KEY`, `NVIDIA_API_KEY`) are reused automatically. Optional extras:

- `EDITH_COMPANION_SECRET` — shared HMAC/Bearer secret for `windows-companion/`
- `EDITH_MCP_TOKEN` — optional Bearer token for `/api/computer/mcp`
- `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`
- `OLLAMA_BASE_URL`, `LMSTUDIO_BASE_URL`, `VLLM_BASE_URL`, `OPENAI_COMPAT_BASE_URL`, `OPENAI_COMPAT_API_KEY`

## Verification Boundary Matrix

- **Tested Live in Container**: Pure grammar & streaming parser, instant commands, 4 modes, fail-closed safety & AWS/delete/download approvals, `#N` staleness revalidation, double-Esc detector, pointer take-control, prompt fencing, `isSafePublicUrl` hardening, NVIDIA VL auto-routing preservation, MCP loopback/Bearer auth, Task/Note CRUD, Headless Chromium Playwright adapter, `/api/computer/*` API & CSRF origin protection, `/computer` desktop & mobile UI screenshots.
- **Provided as Runnable Windows Source (Requires User Windows PC)**: Desktop Duplication (`dxcam`), Win32 `SendInput`, Windows UI Automation COM handles, DPAPI `keyring` storage, global double-Esc OS hook (`windows-companion/`).
