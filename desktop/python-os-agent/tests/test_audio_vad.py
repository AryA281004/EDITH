import struct
import unittest

from audio.vad import EnergyVAD, pcm16_rms


class TestAudioVAD(unittest.TestCase):
    def test_rms_handles_empty_odd_silence_and_loud(self):
        self.assertEqual(pcm16_rms(b""), 0.0)
        self.assertEqual(pcm16_rms(b"\x01"), 0.0)
        self.assertEqual(pcm16_rms(bytes(640)), 0.0)
        loud = struct.pack("<320h", *([16000] * 320))
        self.assertAlmostEqual(pcm16_rms(loud), 16000 / 32768.0, places=3)

    def test_hangover_prevents_flicker_drop(self):
        silence = bytes(640)
        speech = struct.pack("<320h", *([5000] * 320))
        vad = EnergyVAD(threshold=0.02, hangover_frames=2, min_speech_frames=2)
        self.assertFalse(vad.feed(speech))
        self.assertTrue(vad.feed(speech))
        self.assertTrue(vad.feed(silence))  # hangover 2 -> 1
        self.assertTrue(vad.feed(silence))  # hangover 1 -> 0
        self.assertFalse(vad.feed(silence))
        vad.reset()
        self.assertFalse(vad.speaking)


if __name__ == "__main__":
    unittest.main()
