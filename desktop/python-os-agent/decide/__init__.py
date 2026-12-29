"""Offline decision, failure classification, addressed-speech, and command-splitting helpers.

Derived from Freefall decide/ (https://github.com/walidboulanouar/freefall), MIT License.
"""

from .addressed import is_addressed
from .base import Decision
from .failure import FailureKind, classify_failure
from .local import LocalDecider
from .split import split_compound_command

__all__ = [
    "Decision",
    "FailureKind",
    "LocalDecider",
    "classify_failure",
    "is_addressed",
    "split_compound_command",
]
