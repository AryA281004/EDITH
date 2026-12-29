"""Create private directories with restrictive permissions (owner-only on POSIX).

Derived from Freefall private_dir.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import os
from pathlib import Path


def ensure_private_dir(path: str | Path) -> Path:
    p = Path(path)
    p.mkdir(parents=True, exist_ok=True)
    if os.name == "posix":
        os.chmod(p, 0o700)
    return p
