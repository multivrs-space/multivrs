"""For Flask.

from multivrs.flask import signed_in, user

@app.get("/orders")
@signed_in
def orders():
    return multivrs.data.table("orders").where("user_id", "eq", user.user_id).rows()
"""

from __future__ import annotations

from collections.abc import Callable
from functools import lru_cache, wraps
from typing import Any

from flask import abort, g, request
from werkzeug.local import LocalProxy

from . import Claims, Multivrs


@lru_cache
def client() -> Multivrs:
    return Multivrs()


def current_user() -> Claims | None:
    if "multivrs_user" not in g:
        g.multivrs_user = client().auth.from_header(request.headers.get("authorization"))
    return g.multivrs_user


#: Whoever is signed in on this request. Falsy when nobody is.
user: Any = LocalProxy(current_user)


def signed_in(
    view: Callable | None = None,
    *,
    role: str | None = None,
    permission: str | None = None,
    team: str | None = None,
):
    """A 401 for whoever isn't signed in, and a 403 for whoever may not."""

    def wrap(view: Callable) -> Callable:
        @wraps(view)
        def checked(*args: Any, **named: Any):
            claims = current_user()
            if claims is None:
                abort(401)
            if (role or permission or team) and not claims.allows(
                role=role, permission=permission, team=team
            ):
                abort(403)
            return view(*args, **named)

        return checked

    return wrap(view) if view else wrap
