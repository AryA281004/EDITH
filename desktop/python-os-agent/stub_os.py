from __future__ import annotations

import os
import platform
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from protocol import (
    BLOCKED_DIR_NAMES,
    is_safe_open_file_path,
    is_sensitive_path,
)


def _default_search_roots() -> list[Path]:
    home = Path.home()
    candidates = [
        home / "Desktop",
        home / "Documents",
        home / "Downloads",
        home / "Pictures",
        home / "Music",
        home / "Videos",
        home / "OneDrive",
    ]
    return [p for p in candidates if p.is_dir()]


def search_local_files(
    query: str,
    *,
    root: str | None = None,
    max_results: int = 40,
    max_depth: int = 5,
    extra_excluded: tuple[str, ...] = (),
) -> list[dict[str, Any]]:
    """Read-only metadata search across safe user folders (never reads file contents)."""
    needle = (query or "").strip().lower()
    if not needle:
        raise ValueError("Search query is required.")
    cap = max(1, min(100, int(max_results)))
    depth_cap = max(1, min(8, int(max_depth)))
    deadline = time.monotonic() + 3.5

    if root and root.strip():
        root_path = Path(root.strip()).expanduser()
        ok, err = is_safe_open_file_path(str(root_path), is_dir=True, extra_excluded=extra_excluded)
        if not ok:
            raise ValueError(err)
        if not root_path.is_dir():
            raise ValueError(f"Search root does not exist or is not a folder: {root}")
        roots = [root_path.resolve()]
    else:
        roots = _default_search_roots()

    results: list[dict[str, Any]] = []
    seen: set[str] = set()

    def walk(directory: Path, depth: int) -> None:
        if len(results) >= cap or depth > depth_cap or time.monotonic() > deadline:
            return
        try:
            with os.scandir(directory) as it:
                entries = list(it)
        except Exception:
            return
        for entry in entries:
            if len(results) >= cap or time.monotonic() > deadline:
                break
            try:
                entry_path = entry.path
                entry_name = entry.name
                entry_lower = entry_name.lower()
                is_dir = entry.is_dir(follow_symlinks=False)
                if is_dir and entry_lower in BLOCKED_DIR_NAMES:
                    continue
                if is_sensitive_path(entry_path, extra_excluded):
                    continue
                if needle in entry_lower:
                    norm_key = entry_path.lower()
                    if norm_key not in seen:
                        seen.add(norm_key)
                        st = entry.stat(follow_symlinks=False)
                        ext = "" if is_dir else Path(entry_name).suffix.lower()
                        results.append(
                            {
                                "name": entry_name,
                                "path": entry_path,
                                "isDir": is_dir,
                                "sizeBytes": 0 if is_dir else int(st.st_size),
                                "modifiedAt": datetime.fromtimestamp(
                                    st.st_mtime, tz=timezone.utc
                                ).isoformat(),
                                "ext": ext,
                            }
                        )
                if is_dir and depth < depth_cap:
                    walk(Path(entry_path), depth + 1)
            except Exception:
                continue

    for base in roots:
        if len(results) >= cap or time.monotonic() > deadline:
            break
        walk(base, 0)

    return results


class StubOsEngine:
    """Non-Windows fallback engine so protocol and stdio round-trips can be verified on Linux/macOS."""

    ENGINE_NAME = "python_stub_non_windows"

    def observe(self, payload: dict[str, Any]) -> dict[str, Any]:
        t0 = time.perf_counter_ns()
        return {
            "ok": True,
            "engine": self.ENGINE_NAME,
            "activeApp": {
                "hwnd": 0,
                "appName": platform.system() or "Desktop",
                "windowTitle": "Desktop (Non-Windows Host)",
                "pid": 0,
            },
            "excluded": False,
            "viewport": {"width": 1280, "height": 720},
            "monitors": [
                {
                    "id": "mon-1",
                    "name": "Primary Display",
                    "x": 0,
                    "y": 0,
                    "width": 1280,
                    "height": 720,
                    "primary": True,
                    "workArea": {"x": 0, "y": 0, "width": 1280, "height": 680},
                }
            ],
            "windows": [],
            "elements": [],
            "frameChanged": False,
            "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
        }

    def release_all(self) -> dict[str, Any]:
        return {
            "ok": True,
            "engine": self.ENGINE_NAME,
            "message": "Stub release_all completed (non-Windows host).",
            "durationUs": 10,
        }

    def sync_mode(self, payload: dict[str, Any]) -> dict[str, Any]:
        drive = payload.get("mode") == "drive" or bool(payload.get("driveActive"))
        return {
            "ok": True,
            "engine": self.ENGINE_NAME,
            "message": f"Stub sync_mode (drive={str(drive).lower()}).",
            "durationUs": 10,
        }

    def cancel_pending(self) -> dict[str, Any]:
        return {
            "ok": True,
            "engine": self.ENGINE_NAME,
            "message": "Stub cancel_pending completed.",
            "durationUs": 10,
        }

    def execute_action(self, payload: dict[str, Any]) -> dict[str, Any]:
        t0 = time.perf_counter_ns()
        act = str(payload.get("action") or "")
        if act == "search_files":
            try:
                query = str(payload.get("query") or "")
                root = payload.get("searchRoot") or payload.get("root")
                max_results = int(payload.get("maxResults") or 40)
                items = search_local_files(
                    query,
                    root=str(root) if root else None,
                    max_results=max_results,
                )
                return {
                    "ok": True,
                    "engine": self.ENGINE_NAME,
                    "message": f"Found {len(items)} matching files/folders for '{query}'.",
                    "data": {"query": query, "count": len(items), "items": items},
                    "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
                }
            except Exception as exc:
                return {
                    "ok": False,
                    "engine": self.ENGINE_NAME,
                    "message": str(exc),
                    "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
                }
        if act == "open_file":
            raw_path = str(payload.get("filePath") or payload.get("path") or "")
            p = Path(raw_path).expanduser() if raw_path.strip() else None
            is_dir = bool(p and p.is_dir())
            ok, err = is_safe_open_file_path(raw_path, is_dir=is_dir)
            if not ok:
                return {
                    "ok": False,
                    "engine": self.ENGINE_NAME,
                    "message": err,
                    "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
                }
        if act == "list_apps":
            return {
                "ok": True,
                "engine": self.ENGINE_NAME,
                "message": f"App discovery requires Windows (current host: {platform.system()}).",
                "data": {"count": 0, "sources": {}, "apps": []},
                "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
            }
        return {
            "ok": False,
            "engine": self.ENGINE_NAME,
            "message": f"Native OS action '{act}' requires Windows (current host: {platform.system()}).",
            "durationUs": max(1, (time.perf_counter_ns() - t0) // 1000),
        }
