import unittest

from act.keys import WIN_VK_CODES, is_modifier, normalize_chord, normalize_key, vk_for_key


class TestActKeys(unittest.TestCase):
    def test_all_letters_and_digits_have_vk_codes(self):
        for ch in "abcdefghijklmnopqrstuvwxyz0123456789":
            self.assertIn(ch, WIN_VK_CODES)
            self.assertEqual(vk_for_key(ch), ord(ch.upper()))

    def test_function_keys_f1_to_f24(self):
        for i in range(1, 25):
            self.assertEqual(vk_for_key(f"f{i}"), 0x6F + i)

    def test_aliases_map_to_canonical_windows_names(self):
        cases = {
            "cmd": "win", "command": "win", "super": "win", "meta": "win", "windows": "win",
            "ctrl": "control", "ctl": "control", "alt": "alt", "option": "alt", "opt": "alt",
            "enter": "return", "ret": "return", "esc": "escape", "del": "forwarddelete",
            "bksp": "backspace", "pgup": "pageup", "pgdn": "pagedown",
            "arrowup": "up", "arrowdown": "down", "arrowleft": "left", "arrowright": "right",
            "volup": "volumeup", "voldown": "volumedown", "volmute": "mute",
        }
        for raw, expected in cases.items():
            self.assertEqual(normalize_key(raw), expected, raw)

    def test_chords_deduplicate_and_preserve_order(self):
        self.assertEqual(normalize_chord("Ctrl+Shift+Ctrl+Esc"), ("control", "shift", "escape"))
        self.assertEqual(normalize_chord(["alt", "Tab"]), ("alt", "tab"))
        self.assertEqual(normalize_chord("+"), ("+",))
        self.assertEqual(normalize_chord("-"), ("-",))
        self.assertEqual(normalize_chord(""), ())

    def test_punctuation_and_modifiers(self):
        self.assertTrue(is_modifier("ctrl"))
        self.assertTrue(is_modifier("win"))
        self.assertTrue(is_modifier("leftshift"))
        self.assertFalse(is_modifier("enter"))
        self.assertIsNotNone(vk_for_key(";"))
        self.assertIsNotNone(vk_for_key("/"))
        self.assertIsNone(vk_for_key("nonexistentkey"))


if __name__ == "__main__":
    unittest.main()
