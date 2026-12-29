"""Flush terminal typeahead before reading confirmation answers so stray 'y' never confirms.

Derived from Freefall safety/terminal.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import sys

_MAX_DRAIN = 65536


def discard_typeahead(stream=None) -> None:
    stream = sys.stdin if stream is None else stream
    if stream is None or not getattr(stream, "isatty", lambda: False)():
        return
    if sys.platform == "win32":
        import msvcrt

        for _ in range(_MAX_DRAIN):
            if not msvcrt.kbhit():
                return
            msvcrt.getwch()
        raise OSError("console input kept arriving while discarding it")
    import termios

    termios.tcflush(stream.fileno(), termios.TCIFLUSH)


def ask_line(prompt: str) -> str:
    discard_typeahead()
    return input(prompt)
