"""Adaptive silence endpointing tuned for complete vs trailing utterances.

Derived from Freefall audio/endpoint.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from .utterance import is_complete_command

FAST_END_MS = 450
NORMAL_END_MS = 750
INCOMPLETE_END_MS = 1400


def recommended_silence_ms(transcript: str) -> int:
    text = (transcript or "").strip()
    if not text:
        return NORMAL_END_MS
    if not is_complete_command(text):
        return INCOMPLETE_END_MS
    if len(text.split()) <= 3:
        return FAST_END_MS
    return NORMAL_END_MS
