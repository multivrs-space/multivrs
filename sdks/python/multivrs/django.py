"""For Django. Add `multivrs.django.MultivrsMiddleware` to MIDDLEWARE, then:

from multivrs.django import signed_in

@signed_in
def orders(request):
    rows = multivrs.data.table("orders").where("user_id", "eq", request.multivrs.user_id)
    return JsonResponse({"orders": rows.rows()})
"""

from __future__ import annotations

from collections.abc import Callable
from functools import lru_cache, wraps
from typing import Any

from django.http import JsonResponse
from django.utils.functional import SimpleLazyObject

from . import Multivrs


@lru_cache
def client() -> Multivrs:
    return Multivrs()


class MultivrsMiddleware:
    """Puts whoever is signed in on `request.multivrs`. Falsy when nobody is."""

    def __init__(self, get_response: Callable) -> None:
        self.get_response = get_response

    def __call__(self, request: Any) -> Any:
        header = request.headers.get("authorization")
        request.multivrs = SimpleLazyObject(lambda: client().auth.from_header(header))
        return self.get_response(request)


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
        def checked(request: Any, *args: Any, **named: Any):
            if not request.multivrs:
                return JsonResponse({"error": "Sign in first"}, status=401)
            if (role or permission or team) and not request.multivrs.allows(
                role=role, permission=permission, team=team
            ):
                return JsonResponse({"error": "You can't do that"}, status=403)
            return view(request, *args, **named)

        return checked

    return wrap(view) if view else wrap
