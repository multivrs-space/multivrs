"""Multivrs for Python.

from multivrs import Multivrs

multivrs = Multivrs()
orders = multivrs.data.table("orders").where("status", "eq", "paid").rows()
"""

from __future__ import annotations

import os
from functools import cached_property

import httpx

from .auth import Auth, Claims, SignIn, Tokens, allows
from .data import Changes, Collection, Data, Page, Query, Table
from .errors import AuthError, DataError, MultivrsError
from .mail import Mail
from .realtime import Realtime
from .storage import Storage
from .webhooks import verify_hook, verify_logs, verify_webhook

__all__ = [
    "Auth",
    "AuthError",
    "Changes",
    "Claims",
    "Collection",
    "Data",
    "DataError",
    "Mail",
    "Multivrs",
    "MultivrsError",
    "Page",
    "Query",
    "Realtime",
    "SignIn",
    "Storage",
    "Table",
    "Tokens",
    "allows",
    "verify_hook",
    "verify_logs",
    "verify_webhook",
]


def _setting(given: str | None, name: str) -> str:
    value = given or os.environ.get(name)
    if not value:
        raise MultivrsError(f"Set {name}, or pass it to Multivrs()", code="config")
    return value


class Multivrs:
    """Every Multivrs product. Each reads its own settings, when it's first used.

    Make one and keep it: it holds connections open, and can be shared by threads.
    """

    def __init__(
        self,
        *,
        auth_issuer: str | None = None,
        auth_client_id: str | None = None,
        auth_secret_key: str | None = None,
        database_url: str | None = None,
        database_key: str | None = None,
        project_key: str | None = None,
        api_key: str | None = None,
        api_url: str | None = None,
        timeout: float = 30,
    ) -> None:
        self._given = {
            "MULTIVRS_AUTH_ISSUER": auth_issuer,
            "MULTIVRS_AUTH_CLIENT_ID": auth_client_id,
            "MULTIVRS_DATABASE_API_URL": database_url,
            "MULTIVRS_DATABASE_SECRET_KEY": database_key,
            "MULTIVRS_PROJECT_KEY": project_key,
            "MULTIVRS_API_KEY": api_key,
        }
        self._auth_secret_key = auth_secret_key
        self._api_url = (
            api_url or os.environ.get("MULTIVRS_API_URL") or "https://multivrs.space"
        ).rstrip("/")
        self._http = httpx.Client(timeout=timeout)

    def _need(self, name: str) -> str:
        return _setting(self._given[name], name)

    @cached_property
    def auth(self) -> Auth:
        return Auth(
            self._http,
            issuer=self._need("MULTIVRS_AUTH_ISSUER"),
            client_id=self._need("MULTIVRS_AUTH_CLIENT_ID"),
            secret_key=self._auth_secret_key or os.environ.get("MULTIVRS_AUTH_SECRET_KEY"),
        )

    @cached_property
    def data(self) -> Data:
        return Data(
            self._http,
            url=self._need("MULTIVRS_DATABASE_API_URL"),
            key=self._need("MULTIVRS_DATABASE_SECRET_KEY"),
        )

    @cached_property
    def storage(self) -> Storage:
        return Storage(self._http, self._api_url, self._need("MULTIVRS_PROJECT_KEY"))

    @cached_property
    def realtime(self) -> Realtime:
        return Realtime(self._http, self._api_url, self._need("MULTIVRS_PROJECT_KEY"))

    @cached_property
    def mail(self) -> Mail:
        return Mail(self._http, self._api_url, self._need("MULTIVRS_API_KEY"))

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> Multivrs:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()
