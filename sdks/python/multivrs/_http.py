from __future__ import annotations

from typing import Any

import httpx

from .errors import MultivrsError


def answer(response: httpx.Response, kind: type[MultivrsError] = MultivrsError) -> Any:
    """What it says, or what was wrong as an error."""
    try:
        body = response.json() if response.content else None
    except ValueError:
        body = None
    if response.is_success:
        return body
    body = body if isinstance(body, dict) else {}
    error = body.get("error")
    if isinstance(error, str):
        raise kind(body.get("error_description") or error, status=response.status_code, code=error)
    error = error or {}
    details = error.get("details") or [{}]
    first = details[0] if isinstance(details, list) and isinstance(details[0], dict) else {}
    raise kind(
        first.get("message") or error.get("message") or f"Multivrs answered {response.status_code}",
        status=response.status_code,
        code=error.get("code") or "unknown",
        data=error.get("data"),
    )


def given(**values: Any) -> dict[str, Any]:
    """Only what was given."""
    return {name: value for name, value in values.items() if value is not None}
