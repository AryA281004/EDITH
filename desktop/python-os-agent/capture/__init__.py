"""Capture ring buffer and multi-monitor geometry helpers.

Derived from Freefall capture/ (https://github.com/walidboulanouar/freefall), MIT License.
"""

from .displays_win import enumerate_displays, virtual_bounds
from .ring import FrameRing

__all__ = ["FrameRing", "enumerate_displays", "virtual_bounds"]
