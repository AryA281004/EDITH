"""Visual guide-mode pointer gestures and wire serializer for Electron overlay.

Derived from Freefall point/ (https://github.com/walidboulanouar/freefall), MIT License.
"""

from .gestures import drag_arrow, highlight_box, ripple, spotlight
from .wire import encode_overlay_event

__all__ = ["drag_arrow", "highlight_box", "ripple", "spotlight", "encode_overlay_event"]
