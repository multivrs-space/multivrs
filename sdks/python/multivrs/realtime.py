"""Send to people's browsers as it happens."""

from __future__ import annotations

import re
import threading
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx

from ._http import answer, given


class Realtime:
    def __init__(self, http: httpx.Client, url: str, key: str) -> None:
        self._http = http
        self._url = url
        self._key = key
        self._own: dict[str, Any] | None = None
        self._lock = threading.Lock()

    def create_pass(
        self,
        *,
        user: str | None = None,
        listen: Sequence[str] = (),
        send: Sequence[str] = (),
        expires_in: int | None = None,
    ) -> dict[str, Any]:
        """A pass to some channels for one person. Check who they are first, then give it to
        the browser as it is. `room:*` is every channel starting `room:`."""
        body = given(user=user, listen=[*listen], send=[*send], expiresIn=expires_in)
        return answer(
            self._http.post(
                f"{self._url}/api/v1/realtime/token",
                json=body,
                headers={"authorization": f"Bearer {self._key}"},
            )
        )

    def send(self, channel: str, event: str, data: Any = None) -> int:
        """Send to a channel. Returns how many connections got it."""
        return self.send_many([{"channel": channel, "event": event, "data": data}])

    def send_many(self, messages: Sequence[dict[str, Any]]) -> int:
        """Up to 100 at once, each a `channel`, `event` and `data`."""
        own = self._own_pass()
        return answer(
            self._http.post(
                f"{re.sub('^ws', 'http', own['url'])}/publish",
                json={"messages": [*messages]},
                headers={"authorization": f"Bearer {own['token']}"},
            )
        )["delivered"]

    def _own_pass(self) -> dict[str, Any]:
        """This server's own pass, shared by everything it sends."""
        with self._lock:
            if self._own:
                ends = datetime.fromisoformat(self._own["expiresAt"].replace("Z", "+00:00"))
                if ends - datetime.now(UTC) > timedelta(minutes=1):
                    return self._own
            self._own = self.create_pass(send=["*"])
            return self._own
