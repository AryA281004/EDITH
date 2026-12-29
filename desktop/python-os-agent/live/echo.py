"""Conservative PCM16 echo suppression and transcript echo matching for Live voice sessions.

Never mutes soft user barge-in ("stop") while blocking self-heard playback.
Derived from Freefall live/echo.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import math
import operator
import re
import sys
from array import array

_RATE = 24000
_STRIDE = 8
_LAG = 0.4
_RESIDUAL = 0.02
_STOP_WORDS = frozenset({"stop", "cancel", "halt", "wait", "pause", "no", "enough", "quit", "abort"})
_WORD_RE = re.compile(r"[a-z0-9]+")


def _samples(pcm: bytes | bytearray) -> array:
    samples = array("h", pcm)
    if sys.byteorder != "little":
        samples.byteswap()
    return samples


def _downsample(pcm: bytes | bytearray) -> list[int]:
    samples = _samples(pcm)
    return [sum(samples[i : i + _STRIDE]) for i in range(0, len(samples) - _STRIDE + 1, _STRIDE)]


def _dot(a: list[int], b: list[int]) -> int:
    if sys.version_info >= (3, 12):
        return math.sumprod(a, b)
    return sum(map(operator.mul, a, b))


class PlaybackMatch:
    def __init__(self) -> None:
        self.reference = bytearray()
        self.end = 0.0
        self.delay: int | None = None

    def clear(self) -> None:
        self.reference.clear()
        self.end = 0.0
        self.delay = None

    def append(self, pcm: bytes, now: float) -> None:
        if not pcm or len(pcm) % 2:
            return
        if now > self.end + _LAG:
            self.clear()
        self.end = max(now, self.end) + len(pcm) / (2 * _RATE)
        self.reference.extend(pcm)
        max_bytes = 12 * 2 * _RATE
        if len(self.reference) > max_bytes:
            del self.reference[: len(self.reference) - max_bytes]

    def filter(self, pcm: bytes, now: float) -> bytes:
        if now > self.end + _LAG:
            self.clear()
        if not self.reference or not 960 <= len(pcm) <= 1920 or len(pcm) % 2:
            return pcm
        end = len(self.reference) - round(max(0.0, self.end - now) * _RATE) * 2
        if end < len(pcm):
            return pcm
        start = max(0, end - len(pcm) - int(_LAG * _RATE) * 2)
        mic = _downsample(pcm)
        power = _dot(mic, mic)
        if not power:
            return pcm
        ref = _downsample(self.reference[start:end])
        n = len(mic)
        if len(ref) < n:
            return pcm
        energy = _dot(ref[:n], ref[:n])
        best = 0.76**2
        offset = None
        for i in range(len(ref) - n + 1):
            if i:
                energy += ref[i + n - 1] ** 2 - ref[i - 1] ** 2
            if energy > power:
                score = _dot(mic, ref[i : i + n]) ** 2 / (power * energy)
                if score > best:
                    best = score
                    offset = start // 2 + i * _STRIDE
        if offset is None:
            self.delay = None
            return pcm
        raw = _samples(pcm).tolist()
        target = _dot(raw, raw)
        first = max(0, offset - _STRIDE // 2)
        last = offset + _STRIDE // 2
        reference = _samples(self.reference[first * 2 : last * 2 + len(pcm)]).tolist()
        for i in range(len(reference) - len(raw) + 1):
            part = reference[i : i + len(raw)]
            strength = _dot(part, part)
            if strength <= target:
                continue
            dot = _dot(raw, part)
            if dot <= 0:
                continue
            fit = dot**2 / (target * strength)
            if fit >= 0.98 and (1.0 - fit) <= _RESIDUAL:
                return bytes(len(pcm))
        return pcm


def is_echo_transcript(heard: str, spoken_recent: str) -> bool:
    """True when `heard` is almost certainly speaker bleed of `spoken_recent`."""
    heard_words = _WORD_RE.findall((heard or "").casefold())
    if not heard_words:
        return True
    if any(w in _STOP_WORDS for w in heard_words):
        return False
    spoken_set = set(_WORD_RE.findall((spoken_recent or "").casefold()))
    if not spoken_set:
        return False
    overlap = sum(1 for w in heard_words if w in spoken_set)
    return overlap / len(heard_words) >= 0.85 and len(heard_words) >= 2
