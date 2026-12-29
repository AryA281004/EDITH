"""End-to-end eval harness & Freefall+ Windows hardening tests."""

from __future__ import annotations

import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from eval_harness.runner import run_eval_suite
from eval_harness.scenarios import ALL_SCENARIOS
from brain.win_compat import (
    canonical_app,
    is_dangerous_global_shortcut,
    is_message_field,
    is_search_field,
    names_app,
    open_address,
    same_app,
)


class TestFreefallPlusEvalSuite(unittest.TestCase):
    def test_all_windows_app_and_adversarial_scenarios(self):
        report = run_eval_suite(ALL_SCENARIOS)
        failures = [f"{r.name}: {r.detail}" for r in report.failed]
        self.assertEqual(failures, [], f"{report.summary()} | Failures: {failures}")

    def test_win_compat_helpers(self):
        self.assertEqual(canonical_app("Google Chrome"), "chrome")
        self.assertTrue(same_app("msedge.exe", "Microsoft Edge"))
        self.assertTrue(names_app("open whatsapp and msg Priya", "WhatsApp.Root.exe"))
        self.assertTrue(is_dangerous_global_shortcut(["ctrl", "alt", "del"]))
        self.assertEqual(open_address("github.com"), "https://github.com")
        self.assertTrue(is_search_field({"role": "edit", "label": "Search chats"}))
        self.assertTrue(is_message_field({"role": "edit", "label": "Type a message"}))


if __name__ == "__main__":
    unittest.main()
