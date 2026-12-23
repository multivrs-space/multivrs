from __future__ import annotations

from typing import Any


class MultivrsError(Exception):
    """Something Multivrs refused, or couldn't do."""

    def __init__(self, message: str, *, status: int = 0, code: str = "unknown", data: Any = None):
        super().__init__(message)
        self.status = status
        #: Such as "forbidden", "conflict" or "not_found".
        self.code = code
        #: What your function's own error came with.
        self.data = data


class AuthError(MultivrsError):
    """A token that isn't valid, or a request Auth refused."""


class DataError(MultivrsError):
    """A request your database refused, or an error from one of your functions."""
