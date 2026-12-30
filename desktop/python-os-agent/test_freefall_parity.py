from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from acting import ActingLockBusyError, exclusive_acting_lock, read_lock_owner
from decide.failure import FailureKind, classify_failure
from done_state import check_done_against_state
from privacy import (
    compute_visible_vault_rects,
    is_password_manager_window,
    paint_blackout_rects_bgra,
    paint_blackout_rects_rgb,
    subtract_rect,
)
from protocol import (
    CLIENT_ERROR_CODES,
    DRIVE_TYPE_MIN_DELAY_MS,
    EDITH_EVENT_TAG,
    MAX_DRIVE_TYPE_CHARS,
    check_drive_type_length,
    is_self_injected_event,
    resolve_drive_char_delay_ms,
    typed_text_log_summary,
)
from recover import RecoveryTracker, format_recovery_hint


class EventTagTests(unittest.TestCase):
    def test_only_tagged_injected_events_count_as_self(self) -> None:
        self.assertTrue(is_self_injected_event(0x10, 0x10, EDITH_EVENT_TAG))
        # Third-party synthetic input (injected flag set, wrong/zero dwExtraInfo) MUST count as user takeover
        self.assertFalse(is_self_injected_event(0x10, 0x10, 0))
        self.assertFalse(is_self_injected_event(0x10, 0x10, 0x1234))
        # Physical hardware event (injected flag clear) MUST never be ignored even if tag matches
        self.assertFalse(is_self_injected_event(0x00, 0x10, EDITH_EVENT_TAG))


class TypingPacingAndErrorCodesTests(unittest.TestCase):
    def test_drive_pacing_floor_and_cap(self) -> None:
        self.assertGreaterEqual(resolve_drive_char_delay_ms("fast"), DRIVE_TYPE_MIN_DELAY_MS)
        self.assertGreaterEqual(resolve_drive_char_delay_ms("normal"), DRIVE_TYPE_MIN_DELAY_MS)
        self.assertGreaterEqual(resolve_drive_char_delay_ms("slow"), 22)
        ok_exact, err_exact = check_drive_type_length("a" * MAX_DRIVE_TYPE_CHARS)
        self.assertTrue(ok_exact)
        self.assertIsNone(err_exact)
        ok_over, err_over = check_drive_type_length("a" * (MAX_DRIVE_TYPE_CHARS + 1))
        self.assertFalse(ok_over)
        self.assertIsNotNone(err_over)

    def test_typed_text_log_never_leaks_content(self) -> None:
        summary = typed_text_log_summary("super-secret-phrase")
        self.assertNotIn("super-secret", summary)
        self.assertIn("19 chars", summary)
        self.assertEqual(typed_text_log_summary("hunter2", is_password=True), "[REDACTED_PASSWORD_FIELD]")

    def test_client_error_codes_complete(self) -> None:
        for code in (
            "stale_target",
            "off_target_window",
            "covered_by_window",
            "system_prompt_in_front",
            "read_only_field",
            "element_disabled",
            "background_focus",
            "acting_lock_busy",
            "secure_field",
            "type_not_delivered",
            "type_too_long",
        ):
            self.assertIn(code, CLIENT_ERROR_CODES)
        self.assertEqual(classify_failure("acting_lock_busy").kind, FailureKind.LOCK_BUSY)
        self.assertIn("lock", format_recovery_hint("click", error_code="acting_lock_busy").lower())


class ActingLockTests(unittest.TestCase):
    def test_cross_process_lock_contention(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            lock_file = Path(td) / "test.acting.lock"
            with exclusive_acting_lock(lock_file, non_blocking=True):
                # Same process contention fails immediately
                with self.assertRaises(ActingLockBusyError):
                    with exclusive_acting_lock(lock_file, non_blocking=True):
                        pass
                # Second OS process contention also fails immediately
                script = (
                    "import sys; sys.path.insert(0, %r); "
                    "from acting import exclusive_acting_lock, ActingLockBusyError; "
                    "\ntry:\n"
                    "    with exclusive_acting_lock(%r, non_blocking=True): pass\n"
                    "    sys.exit(2)\n"
                    "except ActingLockBusyError:\n"
                    "    sys.exit(0)\n"
                ) % (str(Path(__file__).parent), str(lock_file))
                proc = subprocess.run([sys.executable, "-c", script], check=False)
                self.assertEqual(proc.returncode, 0)
            # Re-acquiring after release succeeds cleanly
            with exclusive_acting_lock(lock_file, non_blocking=True):
                self.assertTrue(lock_file.exists())
                owner = read_lock_owner(lock_file)
                self.assertIsNotNone(owner)
                self.assertEqual(owner["pid"], os.getpid())
            self.assertIsNone(read_lock_owner(lock_file))

    def test_wait_retries_until_short_lock_releases_and_reports_owner_pid(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            lock_file = Path(td) / "retry.acting.lock"
            # Hold lock in a subprocess for 0.18s; waiter with wait_s=1.0 must succeed
            holder_script = (
                "import sys, time\n"
                "sys.path.insert(0, %r)\n"
                "from acting import exclusive_acting_lock\n"
                "with exclusive_acting_lock(%r, non_blocking=True):\n"
                "    print('LOCKED', flush=True)\n"
                "    time.sleep(0.18)\n"
            ) % (str(Path(__file__).parent), str(lock_file))
            with subprocess.Popen(
                [sys.executable, "-c", holder_script],
                stdout=subprocess.PIPE,
                text=True,
            ) as proc:
                assert proc.stdout is not None
                self.assertEqual(proc.stdout.readline().strip(), "LOCKED")
                # Short timeout must fail with owner PID reported
                with self.assertRaises(ActingLockBusyError) as ctx:
                    with exclusive_acting_lock(lock_file, non_blocking=True, wait_s=0.05):
                        pass
                self.assertIn(f"PID {proc.pid}", str(ctx.exception))
                # Longer timeout waits for release and succeeds cleanly
                with exclusive_acting_lock(lock_file, non_blocking=True, wait_s=1.5):
                    self.assertEqual(read_lock_owner(lock_file)["pid"], os.getpid())
                proc.wait(timeout=5)
            # Cleanup also runs when an exception escapes the locked body
            with self.assertRaises(RuntimeError):
                with exclusive_acting_lock(lock_file, non_blocking=True):
                    raise RuntimeError("boom")
            self.assertIsNone(read_lock_owner(lock_file))
            with exclusive_acting_lock(lock_file, non_blocking=True):
                pass


class HeldInputTrackingTests(unittest.TestCase):
    def test_only_actually_held_injected_inputs_are_released(self) -> None:
        from win32_hooks import (
            note_injected_key,
            note_injected_mouse_button,
            release_held_inputs,
            take_tracked_held_inputs,
        )

        # Start clean — nothing held means emergency release must emit zero UP events (no phantom RIGHTUP!)
        take_tracked_held_inputs()
        keys_up: list[int] = []
        btns_up: list[str] = []
        release_held_inputs(keys_up.append, btns_up.append)
        self.assertEqual(keys_up, [])
        self.assertEqual(btns_up, [])

        # Complete left click (down + up) leaves nothing stuck and sends zero button-ups
        note_injected_mouse_button("left", False)
        note_injected_mouse_button("left", True)
        release_held_inputs(keys_up.append, btns_up.append)
        self.assertEqual(keys_up, [])
        self.assertEqual(btns_up, [])

        # Held left button ONLY sends ONLY LEFTUP (no RIGHTUP or MIDDLEUP)
        note_injected_mouse_button("left", False)
        release_held_inputs(keys_up.append, btns_up.append)
        self.assertEqual(keys_up, [])
        self.assertEqual(btns_up, ["left"])

        # Subsequent release emits nothing (no duplicate release)
        keys_up.clear()
        btns_up.clear()
        release_held_inputs(keys_up.append, btns_up.append)
        self.assertEqual(keys_up, [])
        self.assertEqual(btns_up, [])

        # Stuck drag + modifier releases ONLY those exact inputs (non-modifier ignored)
        note_injected_mouse_button("left", False)
        note_injected_key(0x11, False)  # VK_CONTROL
        note_injected_key(0x41, False)  # 'A' (non-modifier ignored)
        release_held_inputs(keys_up.append, btns_up.append)
        self.assertEqual(keys_up, [0x11])
        self.assertEqual(btns_up, ["left"])



class PrivacyBlackoutTests(unittest.TestCase):
    def test_vault_detection(self) -> None:
        self.assertTrue(is_password_manager_window("1Password", "Personal"))
        self.assertTrue(is_password_manager_window("Bitwarden", "Vault"))
        self.assertTrue(is_password_manager_window("KeePassXC", "Passwords.kdbx"))
        self.assertTrue(is_password_manager_window("explorer", "Credential Manager"))
        self.assertTrue(is_password_manager_window("CredentialUIBroker", "Windows Security"))
        self.assertFalse(is_password_manager_window("Notepad", "todo.txt"))

    def test_occlusion_subtraction_respects_opacity_and_cloaking(self) -> None:
        self.assertEqual(subtract_rect((0, 0, 100, 100), (0, 0, 50, 100)), [(50, 0, 50, 100)])
        windows = [
            # Front opaque window covers left half of Bitwarden
            {"appName": "Notepad", "windowTitle": "notes", "box": {"x": 0, "y": 0, "w": 200, "h": 400}, "layered": False, "alpha": 255},
            # Semi-transparent layered window must NOT subtract vault pixels
            {"appName": "Overlay", "windowTitle": "HUD", "box": {"x": 200, "y": 0, "w": 200, "h": 400}, "layered": True, "alpha": 180},
            # Cloaked window must NOT subtract vault pixels
            {"appName": "Ghost", "windowTitle": "Hidden", "box": {"x": 200, "y": 0, "w": 200, "h": 400}, "cloaked": True},
            # Vault window behind them
            {"appName": "Bitwarden", "windowTitle": "My Vault", "box": {"x": 0, "y": 0, "w": 400, "h": 400}},
        ]
        rects = compute_visible_vault_rects(windows)
        self.assertEqual(rects, [{"x": 200, "y": 0, "w": 200, "h": 400}])

    def test_pixel_blackout_rgb_and_bgra(self) -> None:
        rgb = bytearray([255] * (4 * 4 * 3))
        count_rgb = paint_blackout_rects_rgb(rgb, 4, 4, [{"x": 1, "y": 1, "w": 2, "h": 2}], fill=(12, 16, 24))
        self.assertEqual(count_rgb, 1)
        # (1,1) is blacked out; (0,0) untouched
        self.assertEqual(tuple(rgb[0:3]), (255, 255, 255))
        idx = (1 * 4 + 1) * 3
        self.assertEqual(tuple(rgb[idx : idx + 3]), (12, 16, 24))

        bgra = bytearray([255] * (4 * 4 * 4))
        count_bgra = paint_blackout_rects_bgra(bgra, 4, 4, [{"x": 0, "y": 0, "w": 2, "h": 1}], fill=(12, 16, 24))
        self.assertEqual(count_bgra, 1)
        self.assertEqual(tuple(bgra[0:4]), (24, 16, 12, 255))
        self.assertEqual(tuple(bgra[8:12]), (255, 255, 255, 255))


class RecoveryAndDoneStateTests(unittest.TestCase):
    def test_recovery_tracker_hints_and_stuck(self) -> None:
        tr = RecoveryTracker(max_same_attempts=2)
        first = tr.record_failure("click", target="#3", error_code="stale_target")
        self.assertFalse(first["stuck"])
        self.assertTrue(first["skipRemainingBatch"])
        self.assertIn("observe", str(first["hint"]).lower())

        second = tr.record_failure("click", target="#3", error_code="stale_target")
        self.assertTrue(second["stuck"])
        self.assertIn("too_long", format_recovery_hint("type", error_code="type_too_long").lower().replace("1,000-character", "too_long"))

        tr.record_success()
        after_reset = tr.record_failure("click", target="#3")
        self.assertFalse(after_reset["stuck"])

    def test_done_state_guards(self) -> None:
        # 1. Timer mismatch
        r1 = check_done_against_state(
            "set a 5 minute timer",
            active_app="Clock",
            window_title="Timer",
            visible_text="10:00",
        )
        self.assertFalse(r1["allowed"])
        self.assertEqual(r1["code"], "timer_mismatch")

        # Valid running timer
        r1_ok = check_done_against_state(
            "set a 5 minute timer",
            active_app="Clock",
            window_title="Timer",
            visible_text="04:58",
        )
        self.assertTrue(r1_ok["allowed"])

        # 2. Settings search-only screen
        r2 = check_done_against_state(
            "turn on night light in Settings",
            active_app="SystemSettings",
            visible_text="Search results for night light",
            elements=[{"role": "listitem", "label": "Night light settings"}],
        )
        self.assertFalse(r2["allowed"])
        self.assertEqual(r2["code"], "settings_search_only")

        # 3. Reminders scheduled count 0
        r3 = check_done_against_state(
            "add a reminder to buy milk",
            active_app="Reminders",
            visible_text="0 scheduled",
        )
        self.assertFalse(r3["allowed"])
        self.assertEqual(r3["code"], "reminder_count_zero")

        # 4. Calendar popover still open
        r4 = check_done_against_state(
            "add calendar event standup",
            active_app="Calendar",
            elements=[
                {"role": "textbox", "label": "Event title"},
                {"role": "button", "label": "Save event"},
            ],
        )
        self.assertFalse(r4["allowed"])
        self.assertEqual(r4["code"], "calendar_popover_open")

        # 5. Glued typed text
        r5 = check_done_against_state(
            "type 1.0",
            active_app="Calc",
            elements=[{"role": "edit", "value": "0.01.0"}],
            recent_actions=[{"action": "type", "text": "1.0"}],
        )
        self.assertFalse(r5["allowed"])
        self.assertEqual(r5["code"], "glued_typed_text")

        # 6. Reply body typed into Subject field
        r6 = check_done_against_state(
            "reply to the email",
            active_app="Mail",
            elements=[
                {
                    "role": "edit",
                    "label": "Subject",
                    "value": "Re: Project update — thanks for sending this over, I will review the full plan and follow up tomorrow morning with feedback.",
                }
            ],
        )
        self.assertFalse(r6["allowed"])
        self.assertEqual(r6["code"], "reply_in_subject")


if __name__ == "__main__":
    unittest.main()
