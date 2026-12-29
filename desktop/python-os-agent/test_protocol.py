from __future__ import annotations

import hashlib
import hmac
import json
import subprocess
import sys
import unittest
from pathlib import Path

AGENT_DIR = Path(__file__).resolve().parent
if str(AGENT_DIR) not in sys.path:
    sys.path.insert(0, str(AGENT_DIR))

from protocol import (
    DoubleEscTracker,
    base64_encode,
    build_detected_element,
    build_hmac_envelope,
    clamp_volume_percent,
    compute_element_identity_hash,
    compute_snap_rect,
    fnv1a_64_hex,
    is_excluded_app,
    is_extended_virtual_key,
    is_safe_app_name_for_open,
    is_safe_apps_folder_id,
    is_safe_http_url,
    is_safe_open_file_path,
    is_sensitive_path,
    map_media_virtual_key,
    map_virtual_key,
    normalize_box,
    parse_hotkey_vks,
    redact_sensitive_text,
    requires_approval,
    resolve_allowlisted_app,
    resolve_screen_point,
    sanitize_shortcut_name,
    speed_profile,
    verify_hmac_hex,
)
from edith_backend import EdithDesktopBackend


class ProtocolUnitTests(unittest.TestCase):
    def test_excluded_apps_and_shortcuts(self) -> None:
        self.assertTrue(is_excluded_app("1Password"))
        self.assertTrue(is_excluded_app("Bitwarden.exe"))
        self.assertTrue(is_excluded_app("MyCustomVault", ("customvault",)))
        self.assertFalse(is_excluded_app("notepad"))
        self.assertIsNone(sanitize_shortcut_name("Uninstall App"))
        self.assertIsNone(sanitize_shortcut_name("1Password"))
        self.assertIsNone(sanitize_shortcut_name("..\\bad"))
        self.assertEqual(sanitize_shortcut_name("Google Chrome"), "Google Chrome")

    def test_allowlist_urls_media_and_volume(self) -> None:
        self.assertEqual(resolve_allowlisted_app("notepad"), "notepad.exe")
        self.assertIsNone(resolve_allowlisted_app("rm -rf /"))
        self.assertTrue(is_safe_http_url("https://example.com"))
        self.assertFalse(is_safe_http_url("javascript:alert(1)"))
        self.assertEqual(map_media_virtual_key("play_pause"), 0xB3)
        self.assertIsNone(map_media_virtual_key("unknown"))
        self.assertEqual(clamp_volume_percent(150), 100)
        self.assertEqual(clamp_volume_percent(-5), 0)
        self.assertEqual(map_virtual_key("Enter"), 0x0D)
        self.assertEqual(map_virtual_key("c"), ord("C"))
        self.assertEqual(parse_hotkey_vks(["Control", "="]), [0x11, 0xBB])
        self.assertEqual(parse_hotkey_vks("Ctrl+Shift+T"), [0x11, 0x10, ord("T")])
        self.assertEqual(parse_hotkey_vks("Control++"), [0x11, 0xBB])
        self.assertEqual(parse_hotkey_vks(["Alt", "F4"]), [0x12, 0x73])
        self.assertTrue(is_extended_virtual_key(0x25))  # Left arrow
        self.assertTrue(is_extended_virtual_key(0x2E))  # Delete
        self.assertFalse(is_extended_virtual_key(ord("A")))

    def test_redact_base64_hash_and_double_esc(self) -> None:
        clean, hit = redact_sensitive_text("token is sk-123456789012345678901234 ok")
        self.assertTrue(hit)
        self.assertNotIn("sk-123456789012345678901234", clean)
        self.assertEqual(base64_encode(b"edith"), "ZWRpdGg=")
        self.assertEqual(len(fnv1a_64_hex(b"frame-bytes")), 16)

        tracker = DoubleEscTracker(900)
        self.assertFalse(tracker.register_esc(1000))
        self.assertTrue(tracker.register_esc(1500))
        self.assertFalse(tracker.register_esc(2600))

    def test_hmac_speed_points_and_detected_element(self) -> None:
        secret = "test-secret"
        payload = '{"id":"1","ts":100,"kind":"action","payload":{}}'
        sig = hmac.new(secret.encode(), payload.encode(), hashlib.sha256).hexdigest()
        self.assertTrue(verify_hmac_hex(secret, payload, sig))
        self.assertFalse(verify_hmac_hex(secret, payload, "0000"))

        env = build_hmac_envelope(secret, "action", {"action": "click"}, req_id="r9", ts_ms=1234)
        canonical = json.dumps(
            {"id": env["id"], "ts": env["ts"], "kind": env["kind"], "payload": env["payload"]},
            ensure_ascii=False,
            separators=(",", ":"),
        )
        self.assertTrue(verify_hmac_hex(secret, canonical, env["signature"]))

        self.assertEqual(speed_profile("slow"), (22, 28, 14))
        self.assertEqual(speed_profile(None), (15, 14, 8))
        self.assertEqual(speed_profile("fast"), (15, 6, 4))
        self.assertEqual(
            normalize_box(640, 360, 128, 72, 1280, 720),
            {"x": 500, "y": 500, "w": 100, "h": 100},
        )
        px, py = resolve_screen_point(
            500, 500, normalized=True, origin_x=-1920, origin_y=0, width=1920, height=1080
        )
        self.assertEqual((px, py), (-960, 540))
        self.assertEqual(
            resolve_screen_point(120, 240, normalized=False, origin_x=0, origin_y=0, width=1920, height=1080),
            (120, 240),
        )

        el = build_detected_element(
            index=1,
            role="button",
            name="Save Changes",
            label="Save Changes",
            box={"x": -960, "y": 540, "w": 192, "h": 54},
            cap_origin_x=-1920,
            cap_origin_y=0,
            cap_w=1920,
            cap_h=1080,
            enabled=True,
            focused=False,
            is_password=False,
            app_name="chrome.exe",
            window_title="Settings",
            automation_id="saveBtn",
            can_type=False,
        )
        self.assertEqual(el["index"], 1)
        self.assertEqual(el["handle"], "#1")
        self.assertEqual(el["interactive"], True)
        self.assertEqual(el["availableActions"], ["click", "focus"])
        self.assertEqual(el["normalizedBox"], {"x": 500, "y": 500, "w": 100, "h": 50})
        self.assertEqual(
            el["identityHash"],
            compute_element_identity_hash(
                role="button",
                name="Save Changes",
                app_name="chrome.exe",
                selector="saveBtn",
                box={"x": -960, "y": 540, "w": 192, "h": 54},
            ),
        )
        self.assertEqual(len(el["identityHash"]), 8)

    def test_snap_rects_and_approval_gates(self) -> None:
        self.assertEqual(compute_snap_rect("left", 0, 0, 1920, 1040), {"x": 0, "y": 0, "w": 960, "h": 1040})
        self.assertEqual(compute_snap_rect("right", 0, 0, 1920, 1040), {"x": 960, "y": 0, "w": 960, "h": 1040})
        self.assertEqual(
            compute_snap_rect("bottom_right", 100, 50, 1000, 800),
            {"x": 600, "y": 450, "w": 500, "h": 400},
        )
        with self.assertRaises(ValueError):
            compute_snap_rect("diagonal", 0, 0, 1920, 1080)

        self.assertTrue(requires_approval("close_window"))
        self.assertTrue(requires_approval("lock_screen"))
        self.assertTrue(requires_approval("click", {"destructive": True}))
        self.assertFalse(requires_approval("focus_window"))

    def test_edith_backend_safety_and_dry_run(self) -> None:
        backend = EdithDesktopBackend(dry_run=True)
        self.assertTrue(backend.get_status()["firewallZeroInboundPorts"])
        self.assertTrue(backend.doctor()["ok"])

        # Dry-run simulates mutations without executing native OS calls
        r_click = backend.click(target_handle="#1", expected_identity_hash="abcd1234")
        self.assertTrue(r_click.ok)
        self.assertTrue(r_click.dry_run)
        self.assertIn("[DRY-RUN]", r_click.message)

        r_snap = backend.snap_window("left", window_filter="chrome")
        self.assertTrue(r_snap.ok)
        self.assertTrue(r_snap.dry_run)

        # Security blocks run even in dry-run mode
        r_url = backend.open_url("javascript:alert(1)")
        self.assertFalse(r_url.ok)

        r_app = backend.launch_app("1Password")
        self.assertFalse(r_app.ok)

        r_secret = backend.clipboard_write("sk-123456789012345678901234567890")
        self.assertFalse(r_secret.ok)

        # Destructive action requires approval when dry_run=False
        live_backend = EdithDesktopBackend(dry_run=False)
        r_close = live_backend.close_window(window_filter="notepad")
        self.assertFalse(r_close.ok)
        self.assertTrue(r_close.requires_approval)

        # Policy update validation
        with self.assertRaises(ValueError):
            backend.set_policy(mode="invalid_mode")

    def test_backend_cli_doctor_and_dry_run_snap(self) -> None:
        proc = subprocess.run(
            [sys.executable, "-u", str(AGENT_DIR / "edith_backend.py"), "doctor"],
            text=True,
            capture_output=True,
            timeout=10,
            check=True,
        )
        doc = json.loads(proc.stdout)
        self.assertTrue(doc["ok"])
        self.assertIn("dependencies", doc)
        self.assertTrue(doc["status"]["firewallZeroInboundPorts"])

        proc2 = subprocess.run(
            [sys.executable, "-u", str(AGENT_DIR / "edith_backend.py"), "snap", "left", "--filter", "code"],
            text=True,
            capture_output=True,
            timeout=10,
            check=True,
        )
        res = json.loads(proc2.stdout)
        self.assertTrue(res["ok"])
        self.assertTrue(res["dryRun"])

    def test_agent_stdio_roundtrip(self) -> None:
        requests = "\n".join(
            [
                json.dumps({"id": "r1", "op": "ping", "payload": {}}),
                json.dumps({"id": "r2", "op": "observe", "payload": {"includeScreenshot": False}}),
                json.dumps({"id": "r3", "op": "sync_mode", "payload": {"mode": "drive"}}),
                json.dumps({"id": "r4", "op": "release_all", "payload": {}}),
                "",
            ]
        )
        proc = subprocess.run(
            [sys.executable, "-u", str(AGENT_DIR / "agent.py")],
            input=requests,
            text=True,
            capture_output=True,
            timeout=10,
            check=True,
        )
        lines = [json.loads(line) for line in proc.stdout.strip().splitlines() if line.strip()]
        self.assertGreaterEqual(len(lines), 5)
        self.assertTrue(lines[0]["ready"])
        self.assertTrue(lines[0]["firewallZeroInboundPorts"])
        self.assertEqual(lines[1]["id"], "r1")
        self.assertTrue(lines[1]["result"]["ok"])
        self.assertEqual(lines[2]["id"], "r2")
        self.assertTrue(lines[2]["result"]["ok"])
        self.assertEqual(lines[3]["id"], "r3")
        self.assertTrue(lines[3]["result"]["ok"])
        self.assertEqual(lines[4]["id"], "r4")
        self.assertTrue(lines[4]["result"]["ok"])

    def test_open_only_file_and_app_safety(self) -> None:
        import tempfile  # noqa: PLC0415

        # Safe documents and folders pass open-only validation
        self.assertTrue(is_safe_open_file_path(r"C:\Users\me\Documents\report.pdf")[0])
        self.assertTrue(is_safe_open_file_path(r"C:\Users\me\Pictures\photo.png")[0])
        self.assertTrue(is_safe_open_file_path(r"C:\Users\me\Downloads", is_dir=True)[0])

        # Executables, scripts, registry files, UNC paths, and sensitive paths are blocked
        for bad in (
            r"C:\Users\me\Downloads\installer.exe",
            r"C:\Users\me\Downloads\setup.msi",
            r"C:\Users\me\Desktop\script.ps1",
            r"C:\Users\me\Desktop\run.bat",
            r"C:\Users\me\Desktop\hack.reg",
            r"\\server\share\doc.pdf",
            r"C:\Users\me\.ssh\id_rsa",
            r"C:\Users\me\.ssh",
            r"C:\Users\me\project\.env",
            r"C:\Users\me\AppData\Local\Google\Chrome\User Data\Default\Login Data",
            r"C:\Users\me\vault.kdbx",
        ):
            self.assertFalse(is_safe_open_file_path(bad)[0], f"Expected blocked: {bad}")

        self.assertTrue(is_sensitive_path(r"C:\Users\me\.aws\credentials"))
        self.assertTrue(is_safe_apps_folder_id("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify"))
        self.assertFalse(is_safe_apps_folder_id("..\\bad!app"))
        self.assertFalse(is_safe_apps_folder_id("bad;whoami"))

        self.assertTrue(is_safe_app_name_for_open("WhatsApp")[0])
        self.assertTrue(is_safe_app_name_for_open("Spotify")[0])
        self.assertTrue(is_safe_app_name_for_open("Blender 4.2")[0])
        self.assertFalse(is_safe_app_name_for_open("1Password")[0])
        self.assertFalse(is_safe_app_name_for_open("Uninstall Spotify")[0])
        self.assertFalse(is_safe_app_name_for_open("cmd; whoami")[0])
        self.assertFalse(is_safe_app_name_for_open("regedit")[0])

        # Real read-only search inside a temporary folder skips sensitive/blocked entries
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "report_q4.pdf").write_text("ok", encoding="utf-8")
            (root / ".env").write_text("SECRET=1", encoding="utf-8")
            ssh_dir = root / ".ssh"
            ssh_dir.mkdir()
            (ssh_dir / "report_secret.txt").write_text("nope", encoding="utf-8")
            nm_dir = root / "node_modules"
            nm_dir.mkdir()
            (nm_dir / "report_pkg.js").write_text("nope", encoding="utf-8")

            backend = EdithDesktopBackend(dry_run=True)
            res = backend.search_files("report", root=str(root))
            self.assertTrue(res.ok)
            self.assertFalse(res.dry_run)
            names = [item["name"] for item in res.data["items"]]
            self.assertEqual(names, ["report_q4.pdf"])

            # Blocked executable rejected even in dry-run
            bad_open = backend.open_file(str(root / "bad.ps1"))
            self.assertFalse(bad_open.ok)

            # Safe file passes dry-run preview
            ok_open = backend.open_file(str(root / "report_q4.pdf"))
            self.assertTrue(ok_open.ok)
            self.assertTrue(ok_open.dry_run)

    def test_phase0_bugfix_helpers(self) -> None:
        from protocol import (  # noqa: PLC0415
            is_paste_hotkey,
            resolve_scroll_deltas,
            resolve_volume_level,
            should_clear_user_interrupt,
        )

        # volume 0 must remain 0 (not 50)
        self.assertEqual(resolve_volume_level(0), 0)
        self.assertEqual(resolve_volume_level("0"), 0)
        self.assertEqual(resolve_volume_level(None), 50)
        self.assertEqual(resolve_volume_level(""), 50)
        self.assertEqual(resolve_volume_level(125), 100)
        self.assertEqual(resolve_volume_level(-10), 0)

        # horizontal-only scroll must not also scroll down
        self.assertEqual(resolve_scroll_deltas(120, None), (120, 0))
        self.assertEqual(resolve_scroll_deltas(-120, None), (-120, 0))
        # dy=0 must NOT scroll up
        self.assertEqual(resolve_scroll_deltas(None, 0), (0, 0))
        self.assertEqual(resolve_scroll_deltas(0, 0), (0, 0))
        self.assertEqual(resolve_scroll_deltas(50, 0), (120, 0))
        # both omitted defaults to scroll down
        self.assertEqual(resolve_scroll_deltas(None, None), (0, -120))
        # explicit vertical directions
        self.assertEqual(resolve_scroll_deltas(None, 100), (0, -120))
        self.assertEqual(resolve_scroll_deltas(None, -100), (0, 120))

        # paste hotkeys blocked in password fields
        self.assertTrue(is_paste_hotkey(["Control", "v"]))
        self.assertTrue(is_paste_hotkey("Ctrl+V"))
        self.assertTrue(is_paste_hotkey("Ctrl+Shift+V"))
        self.assertTrue(is_paste_hotkey(["Shift", "Insert"]))
        self.assertTrue(is_paste_hotkey("shift+ins"))
        self.assertFalse(is_paste_hotkey("Ctrl+C"))
        self.assertFalse(is_paste_hotkey("Ctrl+A"))
        self.assertFalse(is_paste_hotkey("Enter"))

        # interrupt latch clears only for explicit new task/command
        self.assertFalse(should_clear_user_interrupt(None))
        self.assertFalse(should_clear_user_interrupt({}))
        self.assertFalse(should_clear_user_interrupt({"action": "click"}))
        self.assertTrue(should_clear_user_interrupt({"newTask": True}))
        self.assertTrue(should_clear_user_interrupt({"clearInterrupt": True}))
        self.assertTrue(should_clear_user_interrupt({"resetInterrupt": True}))

    def test_hold_to_talk_tracker(self) -> None:
        from protocol import HOLD_TO_TALK_VK_DEFAULT, HoldToTalkTracker  # noqa: PLC0415

        ptt = HoldToTalkTracker()
        self.assertIsNone(ptt.handle_key_event(0x41, False))  # wrong key
        self.assertIsNone(ptt.handle_key_event(HOLD_TO_TALK_VK_DEFAULT, False, injected=True))
        self.assertEqual(ptt.handle_key_event(HOLD_TO_TALK_VK_DEFAULT, False), "start")
        self.assertIsNone(ptt.handle_key_event(HOLD_TO_TALK_VK_DEFAULT, False))  # auto-repeat ignored
        self.assertEqual(ptt.handle_key_event(HOLD_TO_TALK_VK_DEFAULT, True), "end")
        self.assertIsNone(ptt.handle_key_event(HOLD_TO_TALK_VK_DEFAULT, True))  # duplicate keyup ignored


if __name__ == "__main__":
    unittest.main()
