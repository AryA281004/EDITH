import unittest

from audio.utterance import clean_transcript, is_complete_command


class TestAudioUtterance(unittest.TestCase):
    def test_clean_transcript_removes_fillers(self):
        self.assertEqual(clean_transcript("um open uhh Notepad   please"), "open Notepad please")
        self.assertEqual(clean_transcript("hmm er close Chrome"), "close Chrome")
        self.assertEqual(clean_transcript(""), "")

    def test_incomplete_trailing_words(self):
        for s in ("open Chrome and", "message Priya saying", "go to", "find the", "scroll down then"):
            self.assertFalse(is_complete_command(s), s)

    def test_complete_commands(self):
        for s in ("open Notepad.", "close tab!", "scroll down", "message Priya saying hey"):
            self.assertTrue(is_complete_command(s), s)
        self.assertFalse(is_complete_command("um uh"))


if __name__ == "__main__":
    unittest.main()
