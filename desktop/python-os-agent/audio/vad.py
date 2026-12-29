"""Pure-Python PCM16 RMS Voice Activity Detector with hangover and barge-in sensitivity.

Derived from Freefall audio/vad.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import math
import sys
from array import array


def pcm16_rms(pcm: bytes | bytearray) -> float:
    if not pcm or len(pcm) < 2:
        return 0.0
    usable = pcm[: len(pcm) - (len(pcm) % 2)]
    samples = array("h", usable)
    if sys.byteorder != "little":
        samples.byteswap()
    if not samples:
        return 0.0
    sq = sum(s * s for s in samples)
    return math.sqrt(sq / len(samples)) / 32768.0


class EnergyVAD:
    def __init__(
        self,
        threshold: float = 0.018,
        hangover_frames: int = 8,
        min_speech_frames: int = 2,
    ):
        self.threshold = threshold
        self.hangover_frames = hangover_frames
        self.min_speech_frames = min_speech_frames
        self._active_streak = 0
        self._hangover = 0
        self.speaking = False

    def feed(self, pcm: bytes | bytearray) -> bool:
        energy = pcm16_rms(pcm)
        if energy >= self.threshold:
            self._active_streak += 1
            self._hangover = self.hangover_frames
            if self._active_streak >= self.min_speech_frames:
                self.speaking = True
        else:
            self._active_streak = 0
            if self._hangover > 0:
                self._hangover -= 1
            else:
                self.speaking = False
        return self.speaking

    def reset(self) -> None:
        self._active_streak = 0
        self._hangover = 0
        self.speaking = False
