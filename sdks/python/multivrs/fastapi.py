"""For FastAPI.

from multivrs.fastapi import SignedIn, needs

@app.get("/orders")
def orders(user: SignedIn):
    return multivrs.data.table("orders").where("user_id", "eq", user.user_id).rows()

@app.post("/invoices", dependencies=[needs(permission="invoices:write")])
def create(): ...
"""

from __future__ import annotations

from functools import lru_cache
from typing import Annotated, Any

from fastapi import Depends, HTTPException, Request

from . import Claims, Multivrs


@lru_cache
def client() -> Multivrs:
    """The one these use. Give your app another with `app.dependency_overrides[client]`."""
    return Multivrs()


def _maybe(request: Request, multivrs: Annotated[Multivrs, Depends(client)]) -> Claims | None:
    return multivrs.auth.from_header(request.headers.get("authorization"))


def _signed_in(claims: Annotated[Any, Depends(_maybe)]) -> Claims:
    if claims is None:
        raise HTTPException(401, "Sign in first", {"www-authenticate": "Bearer"})
    return claims


#: Whoever is signed in; anyone else gets a 401.
SignedIn = Annotated[Any, Depends(_signed_in)]
#: Whoever is signed in, or None.
MaybeSignedIn = Annotated[Any, Depends(_maybe)]


def needs(*, role: str | None = None, permission: str | None = None, team: str | None = None):
    """A 403 for anyone whose organization doesn't let them."""

    def check(claims: SignedIn) -> Claims:
        if not claims.allows(role=role, permission=permission, team=team):
            raise HTTPException(403, "You can't do that")
        return claims

    return Depends(check)
