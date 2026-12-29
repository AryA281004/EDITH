"""Obfuscated Windows & POSIX command-line risk detector.

Catches caret obfuscation (^), PowerShell -EncodedCommand / -ec, string-concat
calls &('i'+'ex'), %VAR% splitting, invisible Unicode marks, Defender tampering,
remote download-and-exec, recursive deletion, registry/BCD/diskpart tampering.

Derived from Freefall safety/gate.py (https://github.com/walidboulanouar/freefall), MIT License.
"""

from __future__ import annotations

import re

_INVISIBLE_MARKS = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]")
_CARET = re.compile(r"(?<![\"'/])\^")
_PS_CONCAT = re.compile(
    r"""['"]([A-Za-z0-9._/\-]+)['"]\s*\+\s*['"]([A-Za-z0-9._/\-]+)['"]"""
)
_WIN_VARS_SPLIT = re.compile(r"(?<=[A-Za-z])%[A-Za-z_][\w]*%|%[A-Za-z_][\w]*%(?=[A-Za-z])")

_DENY_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "ps_encoded_command",
        re.compile(
            r"\b(?:powershell|pwsh)(?:\.exe)?\b[^\r\n]{0,120}?[\s\-/](?:e|ec|en|enc|enco|encodedcommand)\s+['\"]?[A-Za-z0-9+/=]{12,}",
            re.IGNORECASE,
        ),
    ),
    (
        "ps_download_exec",
        re.compile(
            r"\b(?:irm|iwr|invoke-restmethod|invoke-webrequest|downloadstring|webclient)\b[^\r\n]{0,180}?(?:\|\s*(?:iex|invoke-expression)|\biex\b)",
            re.IGNORECASE,
        ),
    ),
    (
        "ps_iex_remote",
        re.compile(
            r"\b(?:iex|invoke-expression)\b[^\r\n]{0,120}?(?:irm|iwr|http://|https://|downloadstring)",
            re.IGNORECASE,
        ),
    ),
    (
        "defender_tamper",
        re.compile(
            r"\b(?:set-mppreference|add-mppreference)\b[^\r\n]{0,120}?(?:disablerealtimemonitoring|exclusionpath|disablebehaviormonitoring|disableioavprotection)",
            re.IGNORECASE,
        ),
    ),
    (
        "ps_exec_policy_bypass",
        re.compile(
            r"(?:\bset-executionpolicy\s+(?:bypass|unrestricted)|(?<!\w)-ep\s+bypass|(?<!\w)-executionpolicy\s+bypass)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "win_destructive_fs",
        re.compile(
            r"\b(?:rd|rmdir)\s+/[sq][^\r\n]{0,40}?(?:[a-z]:\\$|[a-z]:\\windows|[a-z]:\\users\b)|\bremove-item\b[^\r\n]{0,120}?-recurse[^\r\n]{0,60}?-force",
            re.IGNORECASE,
        ),
    ),
    (
        "win_disk_boot_tamper",
        re.compile(
            r"\b(?:diskpart|bcdedit|format\s+[a-z]:|vssadmin\s+delete\s+shadows|wbadmin\s+delete|cipher\s+/w)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "win_reg_tamper",
        re.compile(r"\breg(?:\.exe)?\s+(?:delete|add)\s+(?:hklm|hkey_local_machine|hkcu\\software\\microsoft\\windows\\currentversion\\run)", re.IGNORECASE),
    ),
    (
        "win_cred_dump",
        re.compile(r"\b(?:mimikatz|sekurlsa|lsass\.dmp|sam\s+save|reg\s+save\s+hklm\\sam|cmdkey\s+/list|vaultcmd)\b", re.IGNORECASE),
    ),
    (
        "curl_pipe_shell",
        re.compile(
            r"\b(?:curl|wget)\b[^\r\n|;]{0,200}?\|\s*(?:sudo\s+)?(?:ba|z|da|k|a)?sh\b",
            re.IGNORECASE,
        ),
    ),
    (
        "rm_rf_root",
        re.compile(r"\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+(?:/|/\*|~/?|\$home/?)(?:\s|$)|rm\s+-[a-z]*f[a-z]*r[a-z]*\s+(?:/|/\*|~/?|\$home/?)(?:\s|$)", re.IGNORECASE),
    ),
    (
        "dd_raw_device",
        re.compile(r"\bdd\b[^\r\n]{0,120}?\bof=/dev/(?!null|zero|stdout|stderr|stdin|tty)", re.IGNORECASE),
    ),
    (
        "base64_pipe_exec",
        re.compile(r"\bbase64\b[^\r\n]{0,80}?(?:-d|--decode)[^\r\n]{0,80}?\|\s*(?:ba|z|da|k|a)?sh\b", re.IGNORECASE),
    ),
)

_ASK_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("win_netsh", re.compile(r"\bnetsh\s+(?:advfirewall|firewall|interface)\b", re.IGNORECASE)),
    ("win_schtasks", re.compile(r"\bschtasks(?:\.exe)?\s+/(?:create|delete|change)\b", re.IGNORECASE)),
    ("win_sc_service", re.compile(r"\bsc(?:\.exe)?\s+(?:delete|config|stop)\b", re.IGNORECASE)),
    ("win_taskkill", re.compile(r"\btaskkill(?:\.exe)?\s+/f\b", re.IGNORECASE)),
    ("win_winget_uninstall", re.compile(r"\bwinget\s+uninstall\b", re.IGNORECASE)),
    ("win_shutdown", re.compile(r"\bshutdown(?:\.exe)?\s+/[sr]\b", re.IGNORECASE)),
    ("win_certutil", re.compile(r"\bcertutil(?:\.exe)?\s+-urlcache\b", re.IGNORECASE)),
    ("git_force_push", re.compile(r"\bgit\s+push\b[^\r\n]{0,80}?(?:--force|-f)\b", re.IGNORECASE)),
    ("git_hard_reset", re.compile(r"\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*f)\b", re.IGNORECASE)),
    ("npm_curl_script", re.compile(r"\b(?:powershell|pwsh|cmd(?:\.exe)?)\s+(?:/c|-c|-command)\b", re.IGNORECASE)),
)


def normalize_command_variants(text: str) -> tuple[str, ...]:
    """Generate de-obfuscated readings so caret/concat/invisible tricks cannot hide commands."""
    if not isinstance(text, str) or not text:
        return ()
    stripped = _INVISIBLE_MARKS.sub("", text)
    variants = [text, stripped]
    no_caret = _CARET.sub("", stripped)
    if no_caret != stripped:
        variants.append(no_caret)
    no_split_var = _WIN_VARS_SPLIT.sub("", no_caret)
    if no_split_var != no_caret:
        variants.append(no_split_var)
    collapsed = no_caret
    for _ in range(4):
        nxt = _PS_CONCAT.sub(r"\1\2", collapsed)
        if nxt == collapsed:
            break
        collapsed = nxt
    if collapsed != no_caret:
        variants.append(collapsed)
    # Deduplicate preserving order
    seen: set[str] = set()
    out: list[str] = []
    for v in variants:
        if v not in seen:
            seen.add(v)
            out.append(v)
    return tuple(out)


def classify_shell_command(text: str) -> tuple[str, str] | None:
    """Return ('block' | 'approve', code) for dangerous or obfuscated commands, else None."""
    for variant in normalize_command_variants(text):
        for code, rx in _DENY_PATTERNS:
            if rx.search(variant):
                return ("block", code)
    for variant in normalize_command_variants(text):
        for code, rx in _ASK_PATTERNS:
            if rx.search(variant):
                return ("approve", code)
    return None
