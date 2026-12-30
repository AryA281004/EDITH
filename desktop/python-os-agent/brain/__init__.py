"""Planner verification, proof, and guard modules ported from Freefall brain/.

Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
"""

from .done_plan import latest_words, pending_step
from .done_recheck import results_only, retyped
from .first_press import candidates, guess
from .mail_subject import is_subject, kept_subject, typed_into_subject
from .redraw import band, band_changed
from .say_turn import asks_to_confirm, confirm_ask, is_question, narration
from .setting_value import row_hint, toggle_mismatch
from .start_launch import StartLaunch, is_return, is_start_key, planned, planned_in_open_search, typed_name
from .stream_guard import Delta, StreamGuard
from .table_proof import extract_urls, query_matches_url, risky_task, search_proved
from .win_app_proofs import (
    admits_failure,
    form_fill_proof,
    move_never_ran,
    not_found_unlooked,
    scroll_progress_proof,
    select_all_wipe,
    tab_or_window_change_proof,
    whatsapp_dm_vs_group_guard,
)
from .win_compat import canonical_app, is_dangerous_global_shortcut, names_app, open_address, same_app

_LAZY_LOOP = frozenset({"ExecutionLoop", "LoopResult", "PlannerReply", "StageTiming"})


def __getattr__(name: str):
    if name in _LAZY_LOOP:
        from . import loop as _loop

        return getattr(_loop, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

__all__ = [
    "latest_words",
    "pending_step",
    "results_only",
    "retyped",
    "candidates",
    "guess",
    "is_subject",
    "kept_subject",
    "typed_into_subject",
    "band",
    "band_changed",
    "asks_to_confirm",
    "confirm_ask",
    "is_question",
    "narration",
    "row_hint",
    "toggle_mismatch",
    "StartLaunch",
    "is_return",
    "is_start_key",
    "planned",
    "planned_in_open_search",
    "typed_name",
    "Delta",
    "StreamGuard",
    "ExecutionLoop",
    "LoopResult",
    "PlannerReply",
    "StageTiming",
    "extract_urls",
    "query_matches_url",
    "risky_task",
    "search_proved",
    "admits_failure",
    "form_fill_proof",
    "move_never_ran",
    "not_found_unlooked",
    "scroll_progress_proof",
    "select_all_wipe",
    "tab_or_window_change_proof",
    "whatsapp_dm_vs_group_guard",
    "canonical_app",
    "is_dangerous_global_shortcut",
    "names_app",
    "open_address",
    "same_app",
]
