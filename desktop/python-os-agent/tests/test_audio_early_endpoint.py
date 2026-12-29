import unittest

from audio.early import EarlyClauseEmitter
from audio.endpoint import FAST_END_MS, INCOMPLETE_END_MS, NORMAL_END_MS, recommended_silence_ms


class TestAudioEarlyAndEndpoint(unittest.TestCase):
    def test_early_clause_emits_once(self):
        emitter = EarlyClauseEmitter()
        self.assertIsNone(emitter.feed_partial("open Notepad"))
        self.assertEqual(emitter.feed_partial("open Notepad and type hello"), "open Notepad")
        self.assertIsNone(emitter.feed_partial("open Notepad and type hello world"))
        emitter.reset()
        self.assertEqual(emitter.feed_partial("open Notepad and type hello"), "open Notepad")

    def test_recommended_silence_ms(self):
        self.assertEqual(recommended_silence_ms("open Notepad"), FAST_END_MS)
        self.assertEqual(recommended_silence_ms("open WhatsApp and"), INCOMPLETE_END_MS)
        self.assertEqual(recommended_silence_ms("open Chrome and search for python tutorials"), NORMAL_END_MS)


if __name__ == "__main__":
    unittest.main()
