import unittest

from act.planned_window import PlannedWindow, keeps_window
from ff_types import Command


class TestActPlannedWindow(unittest.TestCase):
    def test_in_window_keys_and_shortcuts(self):
        self.assertTrue(keeps_window(Command("type", {"text": "abc"})))
        self.assertFalse(keeps_window(Command("type", {"text": "line1\nline2"})))
        self.assertTrue(keeps_window(Command("press", {"keys": ["control", "a"]})))
        self.assertTrue(keeps_window(Command("press", {"keys": ["control", "l"]})))
        self.assertTrue(keeps_window(Command("press", {"keys": ["shift", "left"]})))
        self.assertFalse(keeps_window(Command("press", {"keys": ["return"]})))
        self.assertFalse(keeps_window(Command("press", {"keys": ["win"]})))
        self.assertFalse(keeps_window(Command("press", {"keys": ["alt", "tab"]})))
        self.assertTrue(keeps_window(Command("scroll", {"amount": 200})))
        self.assertTrue(keeps_window(Command("wait", {"ms": 100})))

    def test_binding_lifecycle_and_replaced_window(self):
        pw = PlannedWindow()
        win_a = (10, 100)
        win_dialog = (11, 100)
        win_other = (20, 200)
        pw.clicked(win_a)
        pw.look(win_a)
        self.assertEqual(pw.at_prompt(win_other).window, win_a)
        self.assertFalse(pw.at_prompt(win_other).replaced)
        self.assertTrue(pw.at_prompt(win_dialog).replaced)
        self.assertIsNone(pw.at_prompt(win_dialog, kind="menu"))
        pw.look(win_other)
        self.assertIsNone(pw.at_prompt(win_other))


if __name__ == "__main__":
    unittest.main()
