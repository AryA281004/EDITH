"""Validated typed configuration with fail-closed safe defaults for E.D.I.T.H.

Derived from Freefall config.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class AgentConfig:
    dry_run: bool = True
    consent_granted: bool = False
    execution_speed: str = "normal"
    max_turns: int = 20
    max_budget_s: float = 120.0
    kill_switch_window_s: float = 1.0
    mouse_interrupt_px: float = 32.0
    allow_remote_endpoint: bool = False

    def validate(self) -> None:
        if self.execution_speed not in ("careful", "normal", "fast", "drive"):
            raise ValueError(f"Invalid execution_speed: {self.execution_speed!r}")
        if self.max_turns < 1 or self.max_turns > 100:
            raise ValueError("max_turns must be between 1 and 100")
        if self.max_budget_s <= 0 or self.max_budget_s > 600:
            raise ValueError("max_budget_s must be between 0 and 600")
