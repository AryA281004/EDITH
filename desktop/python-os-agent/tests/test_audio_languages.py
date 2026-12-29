import unittest

from audio.languages import is_confirm_phrase, is_deny_phrase, is_stop_phrase


class TestAudioLanguages(unittest.TestCase):
    def test_english_and_hindi_stop(self):
        for s in ("stop", "STOP please", "cancel", "ruko", "रुको", "band karo"):
            self.assertTrue(is_stop_phrase(s), s)
        self.assertFalse(is_stop_phrase("open Notepad"))

    def test_confirm_and_deny(self):
        for s in ("yes", "send it!", "haan", "हाँ"):
            self.assertTrue(is_confirm_phrase(s), s)
        for s in ("no", "deny", "nahi", "नहीं"):
            self.assertTrue(is_deny_phrase(s), s)


if __name__ == "__main__":
    unittest.main()
