"""Per-stage latency telemetry aggregator (hear, plan, act, settle, verify).

Derived from Freefall telemetry.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from collections import defaultdict


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    idx = min(len(s) - 1, max(0, int(round((pct / 100.0) * (len(s) - 1)))))
    return round(s[idx], 2)


class LatencyTelemetry:
    def __init__(self) -> None:
        self._stages: dict[str, list[float]] = defaultdict(list)

    def record(self, stage: str, ms: float) -> None:
        self._stages[stage].append(max(0.0, float(ms)))

    def summary(self) -> dict[str, dict[str, float]]:
        out: dict[str, dict[str, float]] = {}
        for stage, vals in self._stages.items():
            out[stage] = {
                "count": float(len(vals)),
                "p50_ms": _percentile(vals, 50),
                "p95_ms": _percentile(vals, 95),
                "max_ms": round(max(vals), 2) if vals else 0.0,
            }
        return out
