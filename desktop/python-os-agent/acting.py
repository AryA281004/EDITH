# Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
# Copyright (c) Walid Boulanouar. Adapted for E.D.I.T.H. Windows OS Agent.
"""Exclusive cross-process acting lock so only one OS input agent drives at a time."""

from __future__ import annotations

import os
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator, Optional

DEFAULT_LOCK_PATH = Path(tempfile.gettempdir()) / "edith-os-agent.acting.lock"
_THREAD_LOCK = threading.Lock()


class ActingLockBusyError(RuntimeError):
    """Raised when another EDITH process already holds the exclusive OS acting lock."""


def _acquire_file_lock(fd: int, non_blocking: bool) -> None:
    if os.name == "nt":  # pragma: no cover
        import msvcrt

        mode = msvcrt.LK_NBLCK if non_blocking else msvcrt.LK_LOCK
        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, mode, 1)
    else:
        import fcntl

        flags = fcntl.LOCK_EX | (fcntl.LOCK_NB if non_blocking else 0)
        fcntl.flock(fd, flags)


def _release_file_lock(fd: int) -> None:
    if os.name == "nt":  # pragma: no cover
        import msvcrt

        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
    else:
        import fcntl

        fcntl.flock(fd, fcntl.LOCK_UN)


@contextmanager
def exclusive_acting_lock(
    path: Optional[os.PathLike[str] | str] = None,
    *,
    non_blocking: bool = True,
) -> Iterator[Path]:
    """Acquire a cross-process + in-process exclusive lock around OS input execution."""
    lock_path = Path(path) if path is not None else DEFAULT_LOCK_PATH
    lock_path.parent.mkdir(parents=True, exist_ok=True)

    got_thread = _THREAD_LOCK.acquire(blocking=not non_blocking)
    if not got_thread:
        raise ActingLockBusyError("Another OS action is already executing in this process.")

    fd: Optional[int] = None
    locked = False
    try:
        fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o600)
        try:
            os.ftruncate(fd, 1) if os.fstat(fd).st_size == 0 else None
        except OSError:
            pass
        try:
            _acquire_file_lock(fd, non_blocking=non_blocking)
            locked = True
        except OSError as exc:
            raise ActingLockBusyError(
                f"Another EDITH process holds the OS acting lock ({lock_path})."
            ) from exc
        yield lock_path
    finally:
        if fd is not None:
            if locked:
                try:
                    _release_file_lock(fd)
                except OSError:
                    pass
            try:
                os.close(fd)
            except OSError:
                pass
        _THREAD_LOCK.release()
