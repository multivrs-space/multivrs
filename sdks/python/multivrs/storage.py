"""Your project's files."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import mimetypes
import time
from collections.abc import Callable
from typing import Any

import httpx

from ._http import answer, given
from .errors import MultivrsError


class Storage:
    def __init__(self, http: httpx.Client, url: str, key: str) -> None:
        self._http = http
        self._url = f"{url}/api/v1/storage/files"
        self._key = key

    def _call(self, method: str, path: str = "", *, query: dict | None = None, body: Any = None):
        return answer(
            self._http.request(
                method,
                self._url + path,
                params=query or None,
                json=body,
                headers={"authorization": f"Bearer {self._key}"},
            )
        )

    def list(
        self, prefix: str | None = None, *, cursor: str | None = None, limit: int | None = None
    ) -> dict[str, Any]:
        """`{"files": [...], "cursor": …}`. The cursor is None at the end."""
        return self._call("GET", query=given(prefix=prefix, cursor=cursor, limit=limit))

    def put(
        self,
        pathname: str,
        body: bytes | str,
        *,
        content_type: str | None = None,
        visibility: str = "public",
        overwrite: bool = False,
    ) -> dict[str, Any]:
        """Save a file. Public ones open for anyone with the address."""
        content = body.encode() if isinstance(body, str) else body
        type_ = content_type or mimetypes.guess_type(pathname)[0]
        prepared = self._call(
            "POST",
            body=given(
                pathname=pathname,
                size=len(content),
                contentType=type_,
                visibility=visibility,
                overwrite=overwrite,
            ),
        )
        answer(self._http.put(prepared["uploadUrl"], content=content, headers=prepared["headers"]))
        return self._call("POST", "/complete", body={"pathname": pathname})

    def url(self, pathname: str, *, expires_in: int | None = None) -> str:
        """An address for a file. A private one's stops working after `expires_in` seconds."""
        body = given(pathname=pathname, expiresIn=expires_in)
        return self._call("POST", "/url", body=body)["url"]

    def delete(self, *pathnames: str) -> int:
        """Delete files. Returns how many there were."""
        if not pathnames:
            return 0
        return self._call("DELETE", body={"pathnames": [*pathnames]})["deleted"]

    def handle_upload(
        self, body: dict[str, Any], allow: Callable[[dict[str, Any]], dict[str, Any]]
    ) -> dict[str, Any]:
        """Answer uploads from the browser. Give it the JSON your route got, and send back
        what it returns, as JSON.

        `allow` gets `pathname`, `contentType` and `size`, and returns where it goes, such as
        `{"pathname": f"avatars/{user_id}.png", "overwrite": True}`. Raise to refuse. Never
        trust the path the browser asked for.
        """
        if isinstance(body.get("ticket"), str):
            pathname = _ticket_allows(body["ticket"], self._key)
            if pathname is None:
                raise MultivrsError("That upload ran out", status=403, code="forbidden")
            return self._call("POST", "/complete", body={"pathname": pathname})
        asked = {
            "pathname": str(body.get("pathname") or ""),
            "contentType": str(body.get("contentType") or "application/octet-stream"),
            "size": int(body.get("size") or 0),
        }
        allowed = allow(asked)
        prepared = self._call(
            "POST", body={**allowed, "contentType": asked["contentType"], "size": asked["size"]}
        )
        return {
            "headers": prepared["headers"],
            "ticket": _ticket(allowed["pathname"], prepared["expiresIn"] * 2, self._key),
            "uploadUrl": prepared["uploadUrl"],
        }


def _sign(body: str, key: str) -> str:
    made = hmac.new(f"upload-ticket:{key}".encode(), body.encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(made).rstrip(b"=").decode()


def _ticket(pathname: str, seconds: int, key: str) -> str:
    """Lets a browser finish the one upload it was allowed to start."""
    text = json.dumps({"expires": int((time.time() + seconds) * 1000), "pathname": pathname})
    body = base64.urlsafe_b64encode(text.encode()).rstrip(b"=").decode()
    return f"{body}.{_sign(body, key)}"


def _ticket_allows(ticket: str, key: str) -> str | None:
    body, _, signature = ticket.partition(".")
    if not hmac.compare_digest(_sign(body, key).encode(), signature.encode()):
        return None
    says = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    return says["pathname"] if says["expires"] > time.time() * 1000 else None
