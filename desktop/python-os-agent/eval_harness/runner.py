"""Deterministic evaluation runner for real Windows app & adversarial safety scenarios."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable


@dataclass
class EvalResult:
    name: str
    category: str
    passed: bool
    detail: str = ""


@dataclass
class EvalReport:
    results: list[EvalResult] = field(default_factory=list)

    @property
    def passed_count(self) -> int:
        return sum(1 for r in self.results if r.passed)

    @property
    def total(self) -> int:
        return len(self.results)

    @property
    def failed(self) -> list[EvalResult]:
        return [r for r in self.results if not r.passed]

    def summary(self) -> str:
        return f"E.D.I.T.H. Eval Suite: {self.passed_count}/{self.total} passed"


def run_eval_suite(cases: list[tuple[str, str, Callable[[], tuple[bool, str]]]]) -> EvalReport:
    report = EvalReport()
    for name, category, fn in cases:
        try:
            ok, detail = fn()
        except Exception as exc:
            ok, detail = False, f"exception: {exc}"
        report.results.append(EvalResult(name=name, category=category, passed=bool(ok), detail=detail))
    return report
