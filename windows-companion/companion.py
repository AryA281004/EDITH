"""
E.D.I.T.H. Windows Native Companion Agent.

Connects securely to the E.D.I.T.H. server via authenticated WebSocket (with HTTP fallback),
verifies HMAC-SHA256 signatures on EVERY command envelope, stores the pairing secret using
Windows Credential Manager (DPAPI via keyring), and streams real Desktop Duplication frames
+ UI Automation #N handles to E.D.I.T.H.

Usage:
  python companion.py --server http://localhost:3000
  (Secret read from Windows Credential Manager or EDITH_COMPANION_SECRET env var — never logged.)
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import platform
import socket
import sys
import time
import urllib.parse
import urllib.request

from accessibility import inspect_foreground_elements
from capture import DesktopCapturer, list_monitors
from input_exec import WinInputExecutor

try:
    import keyring  # type: ignore
except ImportError:
    keyring = None

try:
    import websocket  # type: ignore
except ImportError:
    websocket = None


SERVICE_NAME = "EDITH-Windows-Companion"
KEYRING_USER = "pairing_secret"


def load_secret() -> str:
    env_val = os.environ.get("EDITH_COMPANION_SECRET", "").strip()
    if env_val:
        return env_val
    if keyring is not None:
        try:
            saved = keyring.get_password(SERVICE_NAME, KEYRING_USER)
            if saved:
                return saved.strip()
        except Exception:
            pass
    return ""


def verify_envelope_signature(env: dict, secret: str) -> bool:
    sig = str(env.get("signature", ""))
    if not secret or not sig:
        return False
    canonical = json.dumps(
        {
            "id": env.get("id"),
            "ts": env.get("ts"),
            "kind": env.get("kind"),
            "payload": env.get("payload"),
        },
        separators=(",", ":"),
    ).encode("utf-8")
    expected = hmac.new(secret.encode("utf-8"), canonical, hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig, expected)


def main() -> None:
    parser = argparse.ArgumentParser(description="E.D.I.T.H. Windows Native Companion")
    parser.add_argument("--server", default=os.environ.get("EDITH_SERVER_URL", "http://localhost:3000"))
    parser.add_argument("--save-secret", action="store_true", help="Save EDITH_COMPANION_SECRET into Windows Credential Manager")
    parser.add_argument("--interval", type=float, default=1.0, help="Heartbeat/capture interval in seconds")
    parser.add_argument("--scope", choices=["whole_screen", "single_app"], default="whole_screen")
    args = parser.parse_args()

    secret = load_secret()
    if not secret:
        print("ERROR: Set EDITH_COMPANION_SECRET matching your E.D.I.T.H. server (never commit it).", file=sys.stderr)
        sys.exit(2)

    if args.save_secret and keyring is not None:
        keyring.set_password(SERVICE_NAME, KEYRING_USER, secret)
        print("Saved pairing secret into Windows Credential Manager (DPAPI).")

    capturer = DesktopCapturer(max_width=1280, quality=68)
    monitors = list_monitors()
    ws_ref: dict[str, object] = {"ws": None}

    def emit_event(evt_type: str, payload: dict | None = None) -> None:
        ws = ws_ref.get("ws")
        if ws is not None:
            try:
                ws.send(json.dumps({"type": evt_type, "payload": payload or {}}))
            except Exception:
                pass

    executor = WinInputExecutor(
        on_emergency_stop=lambda: emit_event("emergency_stop"),
        on_user_interrupt=lambda reason: emit_event("user_interrupt", {"reason": reason}),
    )
    executor.start_hooks()

    def build_heartbeat() -> dict:
        frag, _ = capturer.capture(capture_scope=args.scope)
        obs = None
        if frag and not frag.get("blockedByPrivacy"):
            vp = frag["viewport"]
            active = frag["activeApp"]
            els = inspect_foreground_elements(vp["width"], vp["height"], active["appName"], active["windowTitle"])
            obs = {
                "id": f"win-{int(time.time() * 1000)}",
                "ts": int(time.time() * 1000),
                "source": "windows_companion",
                "adapter": "windows_companion",
                "activeApp": active,
                "viewport": vp,
                "monitors": monitors,
                "screenshotDataUrl": frag.get("screenshotDataUrl"),
                "frameHash": frag["frameHash"],
                "changedFromPrevious": frag.get("changedFromPrevious", True),
                "loading": False,
                "dialogs": [],
                "errors": [],
                "summary": f"{active['appName']} — {active['windowTitle']} ({len(els)} UIA elements)",
                "visibleText": "",
                "elements": els,
                "redactedTypes": [],
                "captureScope": args.scope,
                "excludedAppsApplied": ["1password", "bitwarden", "keepass", "lastpass", "dashlane"],
            }
        return {
            "hostName": socket.gethostname(),
            "osVersion": platform.platform(),
            "version": "1.0.0",
            "monitors": monitors,
            "capabilities": ["desktop_duplication", "uia_handles", "send_input", "double_esc", "pointer_takeover"],
            "activeApp": frag["activeApp"] if frag else None,
            "observation": obs,
        }

    def handle_envelope(env: dict) -> dict:
        if not verify_envelope_signature(env, secret):
            return {"ok": False, "adapter": "windows_companion", "message": "HMAC signature verification failed", "durationMs": 0}
        t0 = time.time()
        kind = env.get("kind")
        if kind == "release_all":
            rel = executor.release_all()
            return {"ok": True, "adapter": "windows_companion", "message": f"Released {rel}", "durationMs": int((time.time() - t0) * 1000)}
        if kind == "action":
            ok, msg = executor.execute(env.get("payload") or {})
            return {"ok": ok, "adapter": "windows_companion", "message": msg, "durationMs": int((time.time() - t0) * 1000)}
        return {"ok": True, "adapter": "windows_companion", "message": "pong", "durationMs": 0}

    base = args.server.rstrip("/")
    parsed = urllib.parse.urlparse(base)
    ws_scheme = "wss" if parsed.scheme == "https" else "ws"
    ws_url = f"{ws_scheme}://{parsed.netloc}/api/computer/companion/ws"

    print(f"E.D.I.T.H. Windows Companion starting ({platform.platform()}) -> {base}")
    if websocket is not None:
        while True:
            try:
                ws = websocket.create_connection(ws_url, header=[f"Authorization: Bearer {secret}"], timeout=10)
                ws_ref["ws"] = ws
                print("Connected via authenticated WebSocket.")
                last_hb = 0.0
                ws.settimeout(0.5)
                while True:
                    now = time.time()
                    if now - last_hb >= args.interval:
                        ws.send(json.dumps({"type": "heartbeat", "payload": build_heartbeat()}))
                        last_hb = now
                    try:
                        raw = ws.recv()
                        if raw:
                            env = json.loads(raw)
                            res = handle_envelope(env)
                            ws.send(json.dumps({"type": "result", "commandId": env.get("id"), "result": res}))
                    except websocket.WebSocketTimeoutException:
                        continue
            except KeyboardInterrupt:
                break
            except Exception as exc:
                print(f"WS disconnected ({exc}); retrying in 3s...")
                ws_ref["ws"] = None
                time.sleep(3)
    else:
        print("websocket-client not installed; falling back to authenticated HTTP polling.")
        while True:
            try:
                data = json.dumps(build_heartbeat()).encode("utf-8")
                req = urllib.request.Request(
                    f"{base}/api/computer/companion/heartbeat",
                    data=data,
                    headers={"Authorization": f"Bearer {secret}", "Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=10) as resp:
                    body = json.loads(resp.read().decode("utf-8"))
                for env in body.get("commands", []):
                    res = handle_envelope(env)
                    rreq = urllib.request.Request(
                        f"{base}/api/computer/companion/result",
                        data=json.dumps({"commandId": env.get("id"), "result": res}).encode("utf-8"),
                        headers={"Authorization": f"Bearer {secret}", "Content-Type": "application/json"},
                        method="POST",
                    )
                    urllib.request.urlopen(rreq, timeout=10).read()
                time.sleep(args.interval)
            except KeyboardInterrupt:
                break
            except Exception as exc:
                print(f"Heartbeat error: {exc}")
                time.sleep(3)

    executor.release_all()
    executor.stop_hooks()


if __name__ == "__main__":
    main()
