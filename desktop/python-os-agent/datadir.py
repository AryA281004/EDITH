"""Cross-platform application data directory resolver.

Derived from Freefall datadir.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path


def app_data_dir(app_name: str = "EDITH") -> Path:
    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
        if base:
            return Path(base) / app_name
    xdg = os.environ.get("XDG_DATA_HOME")
    if xdg:
        return Path(xdg) / app_name.lower()
    return Path.home() / f".{app_name.lower()}"
