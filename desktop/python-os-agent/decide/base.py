"""Core decision record type for offline and model-backed deciders.

Derived from Freefall decide/base.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Decision:
    answer: bool
    confidence: float
    reason: str
    source: str = "local"
