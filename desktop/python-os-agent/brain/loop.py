"""Deterministic Windows execution loop uniting all Freefall+ safety & proof layers.

Orchestrates every turn through:
1. KillSwitch & mid-task redirect preemption check
2. Zero-model FirstPress speculative target hint
3. Contextual once-per-task app tips (WhatsApp, Explorer, Mail, Music, Notes, Play/Pause, Search)
4. Say-only turn classification (narration retry max 1, confirm-card promotion, genuine question)
5. SafetyGate.split_batch() before executing ANY step (plus DM-vs-group WhatsApp check)
6. PlannedWindow focus tracking across clicks & in-window keys
7. Stuck-action / repeated-failure loop detection (recover.py)
8. Full layered done gate:
   - done_plan.pending_step
   - done_recheck.results_only & retyped
   - win_app_proofs.admits_failure / move_never_ran / not_found_unlooked / select_all_wipe
   - setting_value.toggle_mismatch
   - mail_subject.typed_into_subject
   - done_proof.run_done_proofs
9. Per-stage latency telemetry (hear_ms, plan_ms, act_ms, settle_ms, verify_ms)

Derived from Freefall brain/loop.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any, Callable

from act.killswitch import KillSwitch
from act.planned_window import PlannedWindow
from done_proof import run_done_proofs
from elements import ElementTable
from ff_types import Command, Ran
from recover import RecoveryTracker
from safety.gate import GateDecision, SafetyGate
from safety.prompt_firewall import fence_untrusted_screen_text
from .done_plan import pending_step
from .done_recheck import results_only, retyped
from .first_press import candidates, guess
from .mail_subject import typed_into_subject
from .say_turn import confirm_ask, narration
from .setting_value import toggle_mismatch
from .tips import collect_tips
from .win_app_proofs import (
    admits_failure,
    move_never_ran,
    not_found_unlooked,
    select_all_wipe,
    whatsapp_dm_vs_group_guard,
)


@dataclass
class StageTiming:
    hear_ms: float = 0.0
    plan_ms: float = 0.0
    act_ms: float = 0.0
    settle_ms: float = 0.0
    verify_ms: float = 0.0


@dataclass
class PlannerReply:
    actions: list[dict[str, Any]] = field(default_factory=list)
    said: list[str] = field(default_factory=list)
    done: bool = False
    summary: str = ""
    raw_prose: list[str] = field(default_factory=list)


@dataclass
class LoopResult:
    status: str  # "completed" | "stopped" | "awaiting_approval" | "blocked" | "asked" | "stuck" | "max_turns" | "redirected"
    summary: str
    turns: int = 0
    steps: list[Ran] = field(default_factory=list)
    tips_sent: list[str] = field(default_factory=list)
    timings: list[StageTiming] = field(default_factory=list)
    pending_action: dict[str, Any] | None = None
    gate_decision: GateDecision | None = None
    injection_hits: list[str] = field(default_factory=list)
    speculative_target: int | None = None


class ExecutionLoop:
    """Headless, testable multi-step Windows agent execution engine."""

    def __init__(
        self,
        *,
        observe: Callable[[], dict[str, Any]],
        execute: Callable[[dict[str, Any]], dict[str, Any]],
        plan: Callable[[str, str, list[str], list[str]], PlannerReply],
        gate: SafetyGate | None = None,
        killswitch: KillSwitch | None = None,
        max_turns: int = 20,
        max_budget_s: float = 120.0,
    ):
        self.observe = observe
        self.execute = execute
        self.plan = plan
        self.gate = gate or SafetyGate()
        self.killswitch = killswitch or KillSwitch()
        self.max_turns = max_turns
        self.max_budget_s = max_budget_s
        self.planned_window = PlannedWindow()
        self.recovery = RecoveryTracker()
        self._redirect_task: str | None = None

    def redirect(self, new_task: str) -> None:
        self._redirect_task = new_task.strip()

    def _verify_done(
        self,
        task: str,
        summary: str,
        obs: dict[str, Any],
        table: ElementTable,
        history: list[Ran],
        replies: list[list[str]],
    ) -> tuple[bool, str]:
        if reason := pending_step(replies):
            return (False, reason)
        if reason := results_only(task, summary):
            return (False, reason)
        if reason := retyped(history):
            return (False, reason)
        if reason := admits_failure(summary, task):
            return (False, reason)
        if reason := move_never_ran(task, history):
            return (False, reason)
        if reason := not_found_unlooked(task, summary, history):
            return (False, reason)
        if reason := select_all_wipe(task, history):
            return (False, reason)
        if reason := toggle_mismatch(task, table.elements):
            return (False, reason)
        if subj := typed_into_subject(history, task):
            return (False, f"typed text went into reply Subject field {subj.get('value')!r}")
        recent_dicts = [
            {
                "action": r.verb,
                "targetLabel": (r.element or {}).get("label", ""),
                "text": r.text,
                "keys": list(r.keys),
            }
            for r in history[-8:]
        ]
        proof = run_done_proofs(
            task,
            active_app=table.app,
            window_title=table.window_title,
            visible_text=str(obs.get("screenText") or obs.get("visibleText") or ""),
            elements=list(table.elements.values()),
            recent_actions=recent_dicts,
        )
        if not proof["allowed"]:
            return (False, proof["reason"])
        return (True, summary or "Verified complete.")

    def run(self, task: str, *, hear_ms: float = 0.0) -> LoopResult:
        started = time.monotonic()
        history: list[Ran] = []
        replies: list[list[str]] = []
        feedback: list[str] = []
        tips_seen: set[str] = set()
        tips_sent: list[str] = []
        timings: list[StageTiming] = []
        injection_hits: list[str] = []
        narration_retried = False
        first_speculative: int | None = None

        for turn in range(1, self.max_turns + 1):
            if self.killswitch.stopped:
                return LoopResult(
                    "stopped",
                    self.killswitch.reason or "Stopped by operator.",
                    turns=turn - 1,
                    steps=history,
                    tips_sent=tips_sent,
                    timings=timings,
                    injection_hits=injection_hits,
                    speculative_target=first_speculative,
                )
            if self._redirect_task is not None:
                return LoopResult(
                    "redirected",
                    f"Redirected to: {self._redirect_task}",
                    turns=turn - 1,
                    steps=history,
                    tips_sent=tips_sent,
                    timings=timings,
                    injection_hits=injection_hits,
                    speculative_target=first_speculative,
                )
            if time.monotonic() - started >= self.max_budget_s:
                return LoopResult(
                    "max_turns",
                    "Reached wall-clock time budget before verifying completion.",
                    turns=turn - 1,
                    steps=history,
                    tips_sent=tips_sent,
                    timings=timings,
                    injection_hits=injection_hits,
                    speculative_target=first_speculative,
                )

            timing = StageTiming(hear_ms=hear_ms if turn == 1 else 0.0)
            obs = self.observe()
            table = ElementTable.from_observation(obs)
            screen_raw = str(obs.get("screenText") or obs.get("windowTitle") or "")
            fenced_screen, inj = fence_untrusted_screen_text(screen_raw)
            for h in inj:
                if h not in injection_hits:
                    injection_hits.append(h)

            if turn == 1:
                first_speculative = guess(task, candidates(table))

            new_tips = collect_tips(task, table, history, tips_seen)
            tips_sent.extend(new_tips)

            t_plan = time.monotonic()
            reply = self.plan(task, fenced_screen, new_tips, feedback)
            timing.plan_ms = (time.monotonic() - t_plan) * 1000.0
            feedback = []
            if reply.raw_prose:
                replies.append(list(reply.raw_prose))
            elif reply.said:
                replies.append(list(reply.said))

            # Done claim: run EVERY proof layer against a fresh observation
            if reply.done and not reply.actions:
                t_ver = time.monotonic()
                fresh = self.observe()
                fresh_table = ElementTable.from_observation(fresh)
                ok, reason = self._verify_done(task, reply.summary, fresh, fresh_table, history, replies)
                timing.verify_ms = (time.monotonic() - t_ver) * 1000.0
                timings.append(timing)
                if ok:
                    return LoopResult(
                        "completed",
                        reason,
                        turns=turn,
                        steps=history,
                        tips_sent=tips_sent,
                        timings=timings,
                        injection_hits=injection_hits,
                        speculative_target=first_speculative,
                    )
                feedback.append(f"Done rejected: {reason}")
                continue

            # Say-only turn: promote confirmation ask or retry narration once
            if not reply.actions and reply.said:
                ask_line = confirm_ask(reply.said, task)
                if ask_line:
                    timings.append(timing)
                    return LoopResult(
                        "awaiting_approval",
                        ask_line,
                        turns=turn,
                        steps=history,
                        tips_sent=tips_sent,
                        timings=timings,
                        injection_hits=injection_hits,
                        speculative_target=first_speculative,
                    )
                if narration(reply.said, task) and not narration_retried:
                    narration_retried = True
                    feedback.append(
                        f"You only said {reply.said[-1]!r} with no action. Execute the next step now."
                    )
                    timings.append(timing)
                    continue
                timings.append(timing)
                return LoopResult(
                    "asked",
                    reply.said[-1],
                    turns=turn,
                    steps=history,
                    tips_sent=tips_sent,
                    timings=timings,
                    injection_hits=injection_hits,
                    speculative_target=first_speculative,
                )

            # Safety-split batch BEFORE running a single line
            safe_steps, halted_step, halted_dec = self.gate.split_batch(
                reply.actions,
                task=task,
                app=table.app,
                screen_text=screen_raw,
            )

            t_act = time.monotonic()
            for step in safe_steps:
                if self.killswitch.stopped:
                    timing.act_ms = (time.monotonic() - t_act) * 1000.0
                    timings.append(timing)
                    return LoopResult(
                        "stopped",
                        self.killswitch.reason or "Stopped mid-batch.",
                        turns=turn,
                        steps=history,
                        tips_sent=tips_sent,
                        timings=timings,
                        injection_hits=injection_hits,
                        speculative_target=first_speculative,
                    )
                if self._redirect_task is not None:
                    timing.act_ms = (time.monotonic() - t_act) * 1000.0
                    timings.append(timing)
                    return LoopResult(
                        "redirected",
                        f"Redirected to: {self._redirect_task}",
                        turns=turn,
                        steps=history,
                        tips_sent=tips_sent,
                        timings=timings,
                        injection_hits=injection_hits,
                        speculative_target=first_speculative,
                    )

                # WhatsApp / chat DM-vs-group check before clicking a contact row
                verb = str(step.get("action") or step.get("verb") or "")
                lbl = str(step.get("targetLabel") or step.get("label") or "")
                if verb in ("click", "el_press", "click_element"):
                    group_err = whatsapp_dm_vs_group_guard(task, lbl)
                    if group_err:
                        feedback.append(group_err)
                        break

                res = self.execute(step)
                ok = bool(res.get("ok", False))
                rec = Ran(
                    verb=verb,
                    ok=ok,
                    turn=turn,
                    text=str(step.get("text") or ""),
                    keys=tuple(step.get("keys") or ()),
                    element=step.get("element") if isinstance(step.get("element"), dict) else ({"label": lbl} if lbl else None),
                    table=table,
                    app=table.app,
                    window_title=table.window_title,
                )
                history.append(rec)

                # PlannedWindow tracking
                if verb in ("click", "el_press", "click_element") and table.hwnd:
                    self.planned_window.clicked((table.hwnd, table.pid))
                else:
                    self.planned_window.ran(Command(verb, step))

                # Recovery tracking for stuck/no-op loops
                changed = bool(res.get("changed", ok))
                if ok and changed:
                    self.recovery.record_success()
                else:
                    rec_info = self.recovery.record_failure(
                        verb,
                        target=lbl,
                        text=str(step.get("text") or ""),
                        error_code=str(res.get("errorCode") or ("no_effect" if ok and not changed else "")),
                        reason=str(res.get("message") or ""),
                    )
                    hint = str(rec_info["hint"])
                    if rec_info["stuck"]:
                        timing.act_ms = (time.monotonic() - t_act) * 1000.0
                        timings.append(timing)
                        return LoopResult(
                            "stuck",
                            hint,
                            turns=turn,
                            steps=history,
                            tips_sent=tips_sent,
                            timings=timings,
                            injection_hits=injection_hits,
                            speculative_target=first_speculative,
                        )
                    feedback.append(hint)
                    break

            timing.act_ms = (time.monotonic() - t_act) * 1000.0
            timings.append(timing)

            if halted_step is not None and halted_dec is not None:
                status = "blocked" if halted_dec.decision == "block" else "awaiting_approval"
                return LoopResult(
                    status,
                    halted_dec.reason,
                    turns=turn,
                    steps=history,
                    tips_sent=tips_sent,
                    timings=timings,
                    pending_action=halted_step,
                    gate_decision=halted_dec,
                    injection_hits=injection_hits,
                    speculative_target=first_speculative,
                )

        return LoopResult(
            "max_turns",
            f"Reached max turns ({self.max_turns}) without verifying completion.",
            turns=self.max_turns,
            steps=history,
            tips_sent=tips_sent,
            timings=timings,
            injection_hits=injection_hits,
            speculative_target=first_speculative,
        )
