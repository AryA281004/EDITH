"""Shared dataclasses for E.D.I.T.H.'s Freefall-parity OS agent.

Derived in part from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class DisplayGeometry:
    display_id: int = 0
    x: float = 0.0
    y: float = 0.0
    width_pt: float = 1920.0
    height_pt: float = 1080.0
    scale: float = 1.0
    is_primary: bool = True


@dataclass
class Frame:
    width: int
    height: int
    data: bytes = b""
    t: float = field(default_factory=time.monotonic)
    seq: int = 0
    changed: bool = False
    display: DisplayGeometry | None = None
    meta: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class Command:
    verb: str
    args: dict[str, Any] = field(default_factory=dict)
    raw: str = ""


@dataclass
class Ran:
    """Record of one executed action step for done-proof and tip checks."""

    verb: str
    ok: bool = True
    turn: int = 0
    text: str = ""
    keys: tuple[str, ...] = ()
    element: dict[str, Any] | None = None
    table: Any | None = None
    url: str = ""
    window_title: str = ""
    app: str = ""
    raw: str = ""
