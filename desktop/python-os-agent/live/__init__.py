"""Live voice element resolution and echo filtering ported from Freefall live/.

Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
"""

from .echo import PlaybackMatch, is_echo_transcript
from .resolve import resolve_element

__all__ = ["PlaybackMatch", "is_echo_transcript", "resolve_element"]
