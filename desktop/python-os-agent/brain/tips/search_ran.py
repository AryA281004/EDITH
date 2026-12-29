"""Search-already-ran tip when the address bar confirms query submission.

Derived from Freefall brain/tips/search_ran.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

from typing import Any

from .. import table_proof

NOTE = (
    "The address field now shows a results URL whose query holds your search terms: the search already ran "
    "(many pages clear the search box after submitting). Do not type or press Search again."
)


def tip(task: str, table: Any, lines: list[Any]) -> str | None:
    start = next(
        (
            getattr(r, "table", None)
            for r in sorted(lines or [], key=lambda x: getattr(x, "turn", 0))
            if getattr(r, "table", None) is not None
        ),
        None,
    )
    if start is None or table is None:
        return None
    rows_after = list(getattr(table, "elements", {}).values())
    rows_before = list(getattr(start, "elements", {}).values())
    if table_proof.search_proved(task, lines, rows_after, rows_before):
        return NOTE
    return None
