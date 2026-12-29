"""Windows and cross-platform action helpers ported from Freefall act/.

Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
"""

from .keys import ALIASES, WIN_VK_CODES, normalize_key, normalize_chord, vk_for_key
from .killswitch import KillSwitch
from .mapping import Mapping
from .planned_window import Binding, PlannedWindow, keeps_window

__all__ = [
    "ALIASES",
    "WIN_VK_CODES",
    "normalize_key",
    "normalize_chord",
    "vk_for_key",
    "KillSwitch",
    "Mapping",
    "Binding",
    "PlannedWindow",
    "keeps_window",
]
