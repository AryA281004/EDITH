from __future__ import annotations

import json
import os
import sys
import threading
from pathlib import Path
from typing import Any

# Ensure sibling modules resolve cleanly regardless of caller CWD
AGENT_DIR = Path(__file__).resolve().parent
if str(AGENT_DIR) not in sys.path:
    sys.path.insert(0, str(AGENT_DIR))

if sys.platform == "win32":
    from win32_hooks import spawn_win32_hooks
    from win32_os import ENGINE_NAME, WindowsOsEngine as OsEngine
else:
    from stub_os import StubOsEngine as OsEngine

    ENGINE_NAME = OsEngine.ENGINE_NAME

    def spawn_win32_hooks(_cb: Any) -> None:
        return None


_STDOUT_LOCK = threading.Lock()


def _write_json_line(obj: dict[str, Any]) -> None:
    line = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    with _STDOUT_LOCK:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")

    try:
        engine = OsEngine()
    except Exception as exc:
        sys.stderr.write(f"Fatal init error: {exc}\n")
        sys.stderr.flush()
        return 1

    if sys.platform == "win32":
        def _on_hook(event_name: str, reason: str) -> None:
            _write_json_line({"event": event_name, "reason": reason})

        spawn_win32_hooks(_on_hook)

    _write_json_line(
        {
            "ready": True,
            "engine": ENGINE_NAME,
            "version": "1.0.0",
            "pid": os.getpid(),
            "firewall_zero_ports": True,
            "firewallZeroInboundPorts": True,
        }
    )

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue

        try:
            req = json.loads(line)
            if not isinstance(req, dict):
                raise ValueError("Request line must be a JSON object")
        except Exception as exc:
            _write_json_line(
                {
                    "id": "",
                    "result": {
                        "ok": False,
                        "engine": ENGINE_NAME,
                        "message": f"Invalid JSON: {exc}",
                    },
                }
            )
            continue

        req_id = str(req.get("id") or "")
        op = str(req.get("op") or "")
        payload = req.get("payload")
        if not isinstance(payload, dict):
            payload = {}

        if op == "observe":
            res = engine.observe(payload)
        elif op == "release_all":
            res = engine.release_all()
        elif op == "sync_mode":
            res = engine.sync_mode(payload)
        elif op == "cancel_pending":
            res = engine.cancel_pending()
        elif op == "action":
            res = engine.execute_action(payload)
        elif op == "ping":
            res = {
                "ok": True,
                "engine": ENGINE_NAME,
                "message": "pong",
                "firewallZeroInboundPorts": True,
            }
        else:
            res = {
                "ok": False,
                "engine": ENGINE_NAME,
                "message": f"Unknown op '{op}'",
            }

        _write_json_line({"id": req_id, "result": res})

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
