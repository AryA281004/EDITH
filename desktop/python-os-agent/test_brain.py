from __future__ import annotations

import sys
import unittest
from pathlib import Path

AGENT_DIR = Path(__file__).resolve().parent
if str(AGENT_DIR) not in sys.path:
    sys.path.insert(0, str(AGENT_DIR))

from readback import FAILED, OK, UNREAD, verify_action_readback
from settle import evaluate_settle, has_busy_indicator, wait_until_settled


class BrainReliabilityTests(unittest.TestCase):
    def test_settle_waits_for_changes_busy_and_caps_at_max(self) -> None:
        self.assertTrue(has_busy_indicator([{"role": "progress bar", "name": ""}]))
        self.assertTrue(has_busy_indicator([{"role": "status", "name": "Loading messages..."}]))
        self.assertFalse(has_busy_indicator([{"role": "button", "name": "Save"}]))

        # Busy indicator forces wait until max_wait_s
        self.assertTrue(
            evaluate_settle(before_hash="h1", before_hwnd=1, samples=[], elapsed_s=0.5, has_busy=True, max_wait_s=1.5).should_wait
        )
        self.assertFalse(
            evaluate_settle(before_hash="h1", before_hwnd=1, samples=[], elapsed_s=1.5, has_busy=True, max_wait_s=1.5).should_wait
        )

        # Simulated clock: screen changes at 0.1s and 0.2s, then stays quiet -> settles after quiet_s
        t = [0.0]
        seq = [
            {"frameHash": "h1", "hwnd": 1, "windowTitle": "Notepad"},
            {"frameHash": "h2", "hwnd": 1, "windowTitle": "Notepad"},
            {"frameHash": "h3", "hwnd": 1, "windowTitle": "Notepad"},
            {"frameHash": "h3", "hwnd": 1, "windowTitle": "Notepad"},
            {"frameHash": "h3", "hwnd": 1, "windowTitle": "Notepad"},
            {"frameHash": "h3", "hwnd": 1, "windowTitle": "Notepad"},
            {"frameHash": "h3", "hwnd": 1, "windowTitle": "Notepad"},
            {"frameHash": "h3", "hwnd": 1, "windowTitle": "Notepad"},
        ]
        idx = [0]

        def obs() -> dict:
            val = seq[min(idx[0], len(seq) - 1)]
            idx[0] += 1
            return val

        def sleep_fn(dt: float) -> None:
            t[0] += dt

        res = wait_until_settled(
            obs,
            before_hash="h1",
            before_hwnd=1,
            max_wait_s=1.2,
            quiet_s=0.2,
            poll_s=0.1,
            sleep_fn=sleep_fn,
            clock_fn=lambda: t[0],
        )
        self.assertTrue(res.settled)
        self.assertFalse(res.timed_out)
        self.assertTrue(res.changed_after_action)
        self.assertLess(res.waited_s, 1.0)

        # Hard upper limit when constantly changing
        c = [0]
        t2 = [0.0]
        res_cap = wait_until_settled(
            lambda: {"frameHash": f"h{c.__setitem__(0, c[0] + 1) or c[0]}", "hwnd": 1},
            before_hash="h0",
            before_hwnd=1,
            max_wait_s=0.4,
            quiet_s=0.2,
            poll_s=0.1,
            sleep_fn=lambda dt: t2.__setitem__(0, t2[0] + dt),
            clock_fn=lambda: t2[0],
        )
        self.assertTrue(res_cap.timed_out)
        self.assertFalse(res_cap.settled)

        # Stops immediately on interrupt
        res_int = wait_until_settled(
            lambda: {"frameHash": "h0", "hwnd": 1},
            is_interrupted_fn=lambda: True,
            before_hash="h0",
        )
        self.assertTrue(res_int.interrupted)

    def test_readback_verifies_typing_clicks_opens_and_blocks_password_reads(self) -> None:
        # Password field must never be read back
        pw = verify_action_readback(
            {"action": "type", "text": "hunter2"},
            {"focusedIsPassword": True},
            {"focusedIsPassword": True, "focusedValue": ""},
        )
        self.assertEqual(pw.status, OK)
        self.assertEqual(pw.kind, "secure")

        # Typing confirmed in field
        ok_type = verify_action_readback(
            {"action": "type_element", "text": "hello world"},
            {"focusedValue": ""},
            {"focusedValue": "hello world"},
        )
        self.assertEqual(ok_type.status, OK)

        # Typing missing from field stops batch
        bad_type = verify_action_readback(
            {"action": "type", "text": "hello"},
            {"focusedValue": ""},
            {"focusedValue": "other text"},
        )
        self.assertEqual(bad_type.status, FAILED)
        self.assertTrue(bad_type.should_stop_batch)

        # Click with no change stops batch
        noop_click = verify_action_readback(
            {"action": "click_element"},
            {"frameHash": "a", "hwnd": 1, "windowTitle": "Notepad", "elementCount": 5},
            {"frameHash": "a", "hwnd": 1, "windowTitle": "Notepad", "elementCount": 5},
        )
        self.assertEqual(noop_click.status, FAILED)
        self.assertTrue(noop_click.should_stop_batch)

        # Click with changed frame passes
        ok_click = verify_action_readback(
            {"action": "click_element"},
            {"frameHash": "a", "hwnd": 1, "windowTitle": "Notepad"},
            {"frameHash": "b", "hwnd": 1, "windowTitle": "Notepad"},
        )
        self.assertEqual(ok_click.status, OK)

        # Open app missing fails, open app visible passes
        bad_open = verify_action_readback(
            {"action": "open_app", "appName": "Spotify"},
            {"appName": "explorer.exe", "windowTitle": "Desktop", "frameHash": "x"},
            {"appName": "explorer.exe", "windowTitle": "Desktop", "frameHash": "x"},
        )
        self.assertEqual(bad_open.status, FAILED)
        ok_open = verify_action_readback(
            {"action": "open_app", "appName": "Spotify"},
            {"appName": "explorer.exe", "windowTitle": "Desktop", "frameHash": "x"},
            {"appName": "Spotify.exe", "windowTitle": "Spotify", "frameHash": "y"},
        )
        self.assertEqual(ok_open.status, OK)

        # Quiet shortcut skips diff
        quiet = verify_action_readback({"action": "hotkey", "keys": ["ctrl", "c"]}, {}, {})
        self.assertEqual(quiet.status, OK)

        # Missing observation returns unread for click
        unread = verify_action_readback({"action": "click"}, {}, {})
        self.assertEqual(unread.status, UNREAD)

    def test_instant_command_parser(self) -> None:
        from instant import parse_instant_command, split_first_complete_command  # noqa: PLC0415

        # Simple instant commands parse with zero model call
        c_open = parse_instant_command("open Spotify")
        self.assertIsNotNone(c_open)
        self.assertEqual(c_open.action, "open_app")
        self.assertEqual(c_open.params["appName"], "Spotify")

        c_vol0 = parse_instant_command("volume 0")
        self.assertIsNotNone(c_vol0)
        self.assertEqual(c_vol0.action, "set_volume")
        self.assertEqual(c_vol0.params["volumeLevel"], 0)

        c_scroll = parse_instant_command("scroll down 2 pages", viewport_height=1000)
        self.assertIsNotNone(c_scroll)
        self.assertEqual(c_scroll.action, "scroll")
        self.assertEqual(c_scroll.params["dx"], 0)
        self.assertGreater(c_scroll.params["dy"], 1000)

        c_tab = parse_instant_command("next tab")
        self.assertIsNotNone(c_tab)
        self.assertEqual(c_tab.params["keys"], ["ctrl", "tab"])

        # Browser-only shortcut rejected in non-browser apps
        self.assertIsNone(parse_instant_command("reload", active_app="notepad.exe"))
        self.assertIsNotNone(parse_instant_command("reload", active_app="chrome.exe"))

        c_type = parse_instant_command("type hello world")
        self.assertIsNotNone(c_type)
        self.assertEqual(c_type.action, "type")
        self.assertEqual(c_type.params["text"], "hello world")

        c_click = parse_instant_command("click #3")
        self.assertIsNotNone(c_click)
        self.assertEqual(c_click.action, "click_element")
        self.assertEqual(c_click.params["elementIndex"], 3)

        # Compound commands go to planner (and split_first_complete_command extracts the first step)
        self.assertIsNone(parse_instant_command("open Notepad and type hello"))
        first, rest = split_first_complete_command("open Notepad and type hello")
        self.assertEqual(first, "open Notepad")
        self.assertEqual(rest, "type hello")

        # Excluded apps never run via instant command
        self.assertIsNone(parse_instant_command("open 1Password"))


if __name__ == "__main__":
    unittest.main()
