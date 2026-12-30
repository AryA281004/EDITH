# Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
# Copyright (c) Walid Boulanouar. Adapted for E.D.I.T.H. Windows OS Agent.
"""Exclusive cross-process acting lock so only one OS input agent drives at a time."""

from __future__ import annotations

import errno
import json
import os
import tempfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator, Optional

DEFAULT_LOCK_PATH = Path(tempfile.gettempdir()) / "edith-os-agent.acting.lock"
_THREAD_LOCK = threading.Lock()


class ActingLockBusyError(RuntimeError):
    """Raised when another EDITH action or process holds the exclusive OS acting lock."""


def _owner_meta_path(lock_path: Path) -> Path:
    return lock_path.with_name(f"{lock_path.name}.owner")


def read_lock_owner(path: Optional[os.PathLike[str] | str] = None) -> Optional[dict[str, Any]]:
    """Read best-effort owner metadata ({pid, ts}) stored beside the acting lock file."""
    lock_path = Path(path) if path is not None else DEFAULT_LOCK_PATH
    try:
        raw = _owner_meta_path(lock_path).read_text(encoding="utf-8")
        data = json.loads(raw)
        if isinstance(data, dict):
            return data
    except (OSError, ValueError, TypeError):
        pass
    return None


def _write_lock_owner(lock_path: Path) -> None:
    meta_path = _owner_meta_path(lock_path)
    payload = json.dumps({"pid": os.getpid(), "ts": round(time.time(), 3)})
    try:
        meta_path.write_text(payload, encoding="utf-8")
    except OSError:
        pass


def _clear_lock_owner(lock_path: Path) -> None:
    meta_path = _owner_meta_path(lock_path)
    try:
        data = read_lock_owner(lock_path)
        if data is None or data.get("pid") == os.getpid():
            meta_path.unlink(missing_ok=True)
    except OSError:
        pass


def _is_lock_contention_error(exc: OSError) -> bool:
    winerror = getattr(exc, "winerror", None)
    if winerror in (32, 33):  # ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION
        return True
    return exc.errno in (errno.EACCES, errno.EAGAIN, errno.EDEADLK, errno.EPERM)


def _format_busy_message(lock_path: Path) -> str:
    owner = read_lock_owner(lock_path)
    pid = owner.get("pid") if owner else None
    if isinstance(pid, int) and pid > 0 and pid != os.getpid():
        return (
            f"OS input lock is held by another EDITH process (PID {pid}) at {lock_path}. "
            "Wait for it to finish or close any duplicate EDITH/Python agent process."
        )
    return (
        f"OS input lock is currently busy ({lock_path}). "
        "Wait a moment and retry, or check Task Manager for a lingering EDITH/Python agent process."
    )


def _ensure_windows_lock_byte(fd: int) -> None:
    if os.name != "nt":
        return
    try:
        if os.fstat(fd).st_size == 0:
            os.lseek(fd, 0, os.SEEK_SET)
            os.write(fd, b"\x00")
    except OSError:
        # Another handle may already hold byte 0 or have initialized it.
        pass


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
    wait_s: float = 0.0,
    poll_interval_s: float = 0.025,
) -> Iterator[Path]:
    """Acquire a cross-process + in-process exclusive lock around OS input execution.

    When ``non_blocking=True`` and ``wait_s > 0``, briefly retries until ``wait_s``
    elapses so back-to-back commands or transient file-sharing races resolve cleanly
    without reporting a spurious process conflict.
    """
    lock_path = Path(path) if path is not None else DEFAULT_LOCK_PATH
    lock_path.parent.mkdir(parents=True, exist_ok=True)

    timeout_s = max(0.0, float(wait_s))
    poll_s = max(0.005, float(poll_interval_s))
    deadline = time.monotonic() + timeout_s

    if not non_blocking:
        got_thread = _THREAD_LOCK.acquire(blocking=True)
    elif timeout_s > 0.0:
        got_thread = _THREAD_LOCK.acquire(blocking=True, timeout=timeout_s)
    else:
        got_thread = _THREAD_LOCK.acquire(blocking=False)

    if not got_thread:
        raise ActingLockBusyError("Another OS action is already executing in this process.")

    fd: Optional[int] = None
    locked = False
    try:
        while True:
            try:
                if fd is None:
                    fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o600)
                _ensure_windows_lock_byte(fd)
                _acquire_file_lock(fd, non_blocking=non_blocking)
                locked = True
                _write_lock_owner(lock_path)
                break
            except OSError as exc:
                is_contention = _is_lock_contention_error(exc)
                remaining = deadline - time.monotonic()
                if is_contention and non_blocking and remaining > 0.0:
                    time.sleep(min(poll_s, remaining))
                    continue
                if is_contention:
                    raise ActingLockBusyError(_format_busy_message(lock_path)) from exc
                raise ActingLockBusyError(
                    f"Could not acquire OS acting lock ({lock_path}): {exc}"
                ) from exc
        yield lock_path
    finally:
        if locked:
            _clear_lock_owner(lock_path)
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
