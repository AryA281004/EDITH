"""Classify say-only planner turns into narration retry, confirm card, question, or refusal.

Derived from Freefall brain/say_turn.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re

from .table_proof import risky_task

QUESTION_MARKS = ("?", "¿", "？")

CONFIRM_ASK = re.compile(
    r"\b(?:please\s+confirm|can\s+you\s+confirm|could\s+you\s+confirm|confirm\s+(?:that|before|you|if|whether)"
    r"|do\s+you\s+want\s+me\s+to|would\s+you\s+like\s+me\s+to|should\s+i|shall\s+i|are\s+you\s+sure"
    r"|(?:is\s+it\s+)?ok(?:ay)?\s+(?:if\s+i|to)|may\s+i)\b",
    re.IGNORECASE,
)
USER_ASK = re.compile(
    r"\b(?:please|let\s+me\s+know|tell\s+me|could\s+you|can\s+you|would\s+you|i\s+need\s+you\s+to"
    r"|s'il\s+(?:te|vous)\s+pla[iî]t|por\s+favor|bitte)\b",
    re.IGNORECASE,
)
REFUSAL = re.compile(
    r"\b(?:can['’]?t|cannot|can\s+not|won['’]?t|unable|not\s+able|not\s+allowed"
    r"|blocked|denied|refus\w*|need\s+your|your\s+password|your\s+code|your\s+permission)\b",
    re.IGNORECASE,
)
POLITE_ASK = re.compile(
    r"\b(?:m[öo]chten\s+sie|w[üu]rden\s+sie|k[öo]nnen\s+sie|soll\s+ich"
    r"|voulez-vous|souhaitez-vous|pourriez-vous|voudriez-vous|puis-je|dois-je"
    r"|desea|quiere\s+que|podr[íi]a\s+usted|le\s+gustar[íi]a)\b",
    re.IGNORECASE,
)

SAY_ONLY_FEEDBACK = (
    "You only said {said!r} and wrote no command, and a reply with only say lines ends the task. "
    "The task is not done: write the next command now."
)

ACT_KINDS = {
    "delete": re.compile(r"\b(?:delete\w*|remov\w*|trash\w*|eras\w*|bin)\b", re.IGNORECASE),
    "send": re.compile(r"\b(?:send\w*|sent|reply\w*|replies|forward\w*|post|submit\w*)\b", re.IGNORECASE),
    "purchase": re.compile(r"\b(?:buy\w*|purchas\w*|order\w*|check\s?out|subscri\w*)\b", re.IGNORECASE),
    "payment": re.compile(r"\b(?:pay|pays|paying|payment\w*|charge\w*)\b", re.IGNORECASE),
}
SAID_CONFIRM = "the model asks: "


def is_question(text: str) -> bool:
    return any(q in (text or "") for q in QUESTION_MARKS)


def asks_to_confirm(text: str, task: str) -> bool:
    return bool(CONFIRM_ASK.search(text or "")) and risky_task(task)


def narration(said: list[str], task: str, question_task: bool = False) -> bool:
    if question_task or not said:
        return False
    asks = (CONFIRM_ASK, USER_ASK, REFUSAL, POLITE_ASK)
    return not any(is_question(s) or any(r.search(s) for r in asks) for s in said)


def act_kinds(text: str) -> frozenset[str]:
    return frozenset(k for k, rx in ACT_KINDS.items() if rx.search(text or ""))


def confirm_ask(said: list[str], task: str) -> str | None:
    task_kinds = act_kinds(task)
    for line in reversed(said or []):
        if CONFIRM_ASK.search(line) and (act_kinds(line) & task_kinds):
            return line
    return None
