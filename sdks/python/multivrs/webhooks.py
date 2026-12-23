"""Webhooks from Multivrs, checked before you trust them."""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import time
from collections.abc import Mapping
from typing import Any

from .errors import AuthError

#: An older request could be someone sending it again.
TOLERANCE = 5 * 60


def _check(headers: Mapping[str, str], body: bytes | str, secret: str) -> tuple[str, bytes]:
    def wrong(message: str) -> AuthError:
        return AuthError(message, status=400, code="invalid_webhook")

    lower = {name.lower(): value for name, value in headers.items()}
    id, sent_at, signatures = (
        lower.get(f"webhook-{name}", "") for name in ("id", "timestamp", "signature")
    )
    if not (id and sent_at and signatures):
        raise wrong("This request isn't a signed webhook")
    if not sent_at.isdigit() or abs(time.time() - int(sent_at)) > TOLERANCE:
        raise wrong("This webhook is too old, or this server's clock is wrong")
    try:
        key = base64.b64decode(secret.strip().removeprefix("whsec_"), validate=True)
    except binascii.Error:
        key = b""
    if not key:
        raise AuthError("The webhook's signing secret isn't valid", code="config")
    raw = body.encode() if isinstance(body, str) else body
    made = hmac.new(key, f"{id}.{sent_at}.".encode() + raw, hashlib.sha256).digest()
    ours = f"v1,{base64.b64encode(made).decode()}".encode()
    # Several while a secret is being replaced; any one will do.
    if not any(hmac.compare_digest(ours, one.encode()) for one in signatures.split(" ")):
        raise wrong("The webhook's signature doesn't match its secret")
    return id, raw


def verify_webhook(headers: Mapping[str, str], body: bytes | str, secret: str) -> dict[str, Any]:
    """The event: its `id`, `type`, `timestamp` and `data`.

    `body` is the request's own bytes, not JSON you've read and written again. The `id` is the
    same on every try, so you can skip one you already handled.
    """
    id, raw = _check(headers, body, secret)
    return {**json.loads(raw), "id": id}


#: What Auth asks before someone signs up or in. Answer `{"allow": True}`, or
#: `{"allow": False, "message": "…"}`, within 5 seconds.
verify_hook = verify_webhook


def verify_logs(headers: Mapping[str, str], body: bytes | str, secret: str) -> list[dict[str, Any]]:
    """Log entries that log export sent, oldest first."""
    return json.loads(_check(headers, body, secret)[1])
