"""Send email."""

from __future__ import annotations

import base64
from collections.abc import Sequence
from datetime import datetime
from typing import Any

import httpx

from ._http import answer, given

People = str | Sequence[str]


def _list(people: People | None) -> list[str] | None:
    return [people] if isinstance(people, str) else [*people] if people else None


class Mail:
    def __init__(self, http: httpx.Client, url: str, key: str) -> None:
        self._http = http
        self._url = url
        self._key = key

    def send(
        self,
        *,
        from_: str,
        to: People,
        subject: str,
        html: str | None = None,
        text: str | None = None,
        cc: People | None = None,
        bcc: People | None = None,
        reply_to: People | None = None,
        attachments: Sequence[dict[str, Any]] = (),
        scheduled_at: datetime | str | None = None,
    ) -> dict[str, Any]:
        """Send an email. Returns its `id` and `status`.

        An attachment is a `filename` with its `content` as bytes, and a `contentType`.
        """
        files = [
            {**one, "content": base64.b64encode(one["content"]).decode()}
            if isinstance(one.get("content"), bytes)
            else one
            for one in attachments
        ]
        when = scheduled_at.isoformat() if isinstance(scheduled_at, datetime) else scheduled_at
        body = given(
            to=_list(to),
            subject=subject,
            html=html,
            text=text,
            cc=_list(cc),
            bcc=_list(bcc),
            replyTo=_list(reply_to),
            attachments=files,
            scheduledAt=when,
        )
        sent = answer(
            self._http.post(
                f"{self._url}/api/v1/mail/send",
                json={"from": from_, **body},
                headers={"authorization": f"Bearer {self._key}"},
            )
        )
        return sent.get("data") or sent
