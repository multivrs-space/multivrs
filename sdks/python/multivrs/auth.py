"""Check who is signed in, sign people in, and manage them."""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import threading
import time
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote, urlencode

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

from ._http import answer, given
from .errors import AuthError

KEYS_LAST = 5 * 60
#: After an unknown key, wait this long before asking for them again.
COOLDOWN = 10
LEEWAY = 5


class Claims(dict[str, Any]):
    """What a token says. Everything is in it; the common parts have names."""

    @property
    def user_id(self) -> str:
        return self["sub"]

    @property
    def session_id(self) -> str:
        return self["sid"]

    @property
    def organization(self) -> dict[str, Any] | None:
        """Where they're working now: `id`, `slug`, `role`, `permissions` and `teams`."""
        return self.get("org")

    @property
    def actor(self) -> str | None:
        """Which of your own people it really is, while they're signed in as this user."""
        return (self.get("act") or {}).get("sub")

    def allows(
        self, *, role: str | None = None, permission: str | None = None, team: str | None = None
    ) -> bool:
        """Whether they may, by the organization they're working in. Without one, never."""
        org = self.organization
        return bool(
            org
            and (role is None or org.get("role") == role)
            and (permission is None or permission in (org.get("permissions") or []))
            and (team is None or team in (org.get("teams") or []))
        )


def allows(claims: Claims | None, **needs: str | None) -> bool:
    return bool(claims) and claims.allows(**needs)


@dataclass(frozen=True)
class SignIn:
    #: Send the browser here.
    url: str
    #: Keep these two until the callback, in a cookie only your server reads.
    state: str
    code_verifier: str


@dataclass(frozen=True)
class Tokens:
    access_token: str
    #: Seconds.
    expires_in: int
    refresh_token: str | None = None
    id_token: str | None = None


def _decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class _Keys:
    """The app's public keys, kept for five minutes."""

    def __init__(self, http: httpx.Client, issuer: str) -> None:
        self._http = http
        self._url = f"{issuer}/.well-known/jwks.json"
        self._keys: dict[str, ec.EllipticCurvePublicKey] = {}
        self._at = float("-inf")
        self._lock = threading.Lock()

    def get(self, kid: str) -> ec.EllipticCurvePublicKey | None:
        found = self._keys.get(kid)
        if found and time.monotonic() - self._at < KEYS_LAST:
            return found
        with self._lock:
            age = time.monotonic() - self._at
            if age > KEYS_LAST or (kid not in self._keys and age > COOLDOWN):
                self._load()
            return self._keys.get(kid)

    def _load(self) -> None:
        body = answer(self._http.get(self._url), AuthError)
        self._keys = {
            key["kid"]: ec.EllipticCurvePublicNumbers(
                int.from_bytes(_decode(key["x"]), "big"),
                int.from_bytes(_decode(key["y"]), "big"),
                ec.SECP256R1(),
            ).public_key()
            for key in body.get("keys", [])
            if key.get("kid") and key.get("kty") == "EC" and key.get("crv") == "P-256"
        }
        self._at = time.monotonic()


class Auth:
    def __init__(
        self, http: httpx.Client, *, issuer: str, client_id: str, secret_key: str | None
    ) -> None:
        self.issuer = issuer.rstrip("/")
        self.client_id = client_id
        self._http = http
        self._secret_key = secret_key
        self._keys = _Keys(http, self.issuer)
        self.users = Users(self)
        self.organizations = Organizations(self)
        self.sessions = Sessions(self)

    # ------------------------------------------------------------ who it is

    def verify(self, token: str) -> Claims:
        """Check an access token, with nothing sent anywhere. AuthError if it isn't valid."""

        def wrong(message: str, code: str = "invalid_token") -> AuthError:
            return AuthError(message, status=401, code=code)

        try:
            head, body, signature = token.split(".")
            header, claims = json.loads(_decode(head)), json.loads(_decode(body))
            raw = _decode(signature)
        except ValueError:
            raise wrong("Malformed token.") from None
        if not isinstance(header, dict) or not isinstance(claims, dict):
            raise wrong("Malformed token.")
        if header.get("alg") != "ES256" or not isinstance(header.get("kid"), str) or len(raw) != 64:
            raise wrong("Unexpected token type.")
        key = self._keys.get(header["kid"])
        if key is None:
            raise wrong("Token was signed with an unknown key.")
        try:
            key.verify(
                encode_dss_signature(
                    int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big")
                ),
                f"{head}.{body}".encode(),
                ec.ECDSA(hashes.SHA256()),
            )
        except InvalidSignature:
            raise wrong("Token signature does not match.") from None
        now = time.time()
        if claims.get("iss") != self.issuer:
            raise wrong("Token is from a different issuer.")
        if claims.get("aud") != self.client_id:
            raise wrong("Token is for a different app.")
        if not isinstance(claims.get("exp"), (int, float)) or claims["exp"] + LEEWAY <= now:
            raise wrong("Token has expired.", "token_expired")
        if isinstance(claims.get("nbf"), (int, float)) and claims["nbf"] - LEEWAY > now:
            raise wrong("Token is not valid yet.")
        if not isinstance(claims.get("sub"), str) or not isinstance(claims.get("sid"), str):
            raise wrong("Token has no subject.")
        return Claims(claims)

    def from_header(self, authorization: str | None) -> Claims | None:
        """Who sent `Authorization: Bearer …`, or None if nobody is signed in."""
        scheme, _, token = (authorization or "").partition(" ")
        if scheme.lower() != "bearer" or not token:
            return None
        try:
            return self.verify(token.strip())
        except AuthError as error:
            if error.status == 401:
                return None
            raise

    # ------------------------------------------------------------ signing in

    def sign_in(
        self,
        redirect_uri: str,
        *,
        sign_up: bool = False,
        provider: str | None = None,
        force_login: bool = False,
        silent: bool = False,
        language: str | None = None,
        scope: str = "openid email profile",
    ) -> SignIn:
        """Where to send someone to sign in. `provider` goes straight to that one."""
        state, verifier = secrets.token_urlsafe(24), secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
        query = given(
            response_type="code",
            client_id=self.client_id,
            redirect_uri=redirect_uri,
            scope=scope,
            state=state,
            code_challenge=challenge.rstrip(b"=").decode(),
            code_challenge_method="S256",
            screen_hint="sign_up" if sign_up else None,
            prompt="none" if silent else "login" if force_login else None,
            provider=provider,
            ui_locales=language,
        )
        return SignIn(f"{self.issuer}/oauth/authorize?{urlencode(query)}", state, verifier)

    def exchange_code(self, code: str, code_verifier: str, redirect_uri: str) -> Tokens:
        """Swap the code your callback got for tokens. Check `state` first."""
        return self._token(
            grant_type="authorization_code",
            code=code,
            code_verifier=code_verifier,
            redirect_uri=redirect_uri,
        )

    def refresh(self, refresh_token: str) -> Tokens:
        """New tokens for a session that's still live. The old refresh token stops working."""
        return self._token(grant_type="refresh_token", refresh_token=refresh_token)

    def sign_out(self, refresh_token: str) -> None:
        """End the session everywhere."""
        self._oauth("revoke", {"token": refresh_token})

    def profile(self, access_token: str) -> dict[str, Any]:
        """Their name, email and picture, read with their own token."""
        return answer(
            self._http.get(
                f"{self.issuer}/oauth/userinfo",
                headers={"authorization": f"Bearer {access_token}"},
            ),
            AuthError,
        )

    def _token(self, **form: str) -> Tokens:
        body = self._oauth("token", form)
        return Tokens(
            access_token=body["access_token"],
            expires_in=body["expires_in"],
            refresh_token=body.get("refresh_token"),
            id_token=body.get("id_token"),
        )

    def _oauth(self, path: str, form: dict[str, str]) -> Any:
        return answer(
            self._http.post(
                f"{self.issuer}/oauth/{path}",
                data={**form, "client_id": self.client_id},
                auth=(self.client_id, self._secret_key) if self._secret_key else None,
            ),
            AuthError,
        )

    # ------------------------------------------------------------ the server API

    def _call(self, method: str, *path: str, query: dict | None = None, body: Any = None) -> Any:
        if not self._secret_key:
            raise AuthError("Set MULTIVRS_AUTH_SECRET_KEY to manage users", code="config")
        return answer(
            self._http.request(
                method,
                f"{self.issuer}/v1/{'/'.join(quote(part, safe='') for part in path)}",
                params=query or None,
                json=body,
                headers={"authorization": f"Bearer {self._secret_key}"},
            ),
            AuthError,
        )


class Users:
    def __init__(self, auth: Auth) -> None:
        self._auth = auth

    def list(
        self,
        *,
        limit: int | None = None,
        offset: int | None = None,
        email: str | None = None,
        external_id: str | None = None,
    ) -> dict[str, Any]:
        """`{"data": [...], "total": n}`"""
        query = given(limit=limit, offset=offset, email=email, external_id=external_id)
        return self._auth._call("GET", "users", query=query)

    def get(self, user_id: str) -> dict[str, Any]:
        return self._auth._call("GET", "users", user_id)

    def update(self, user_id: str, **changes: Any) -> dict[str, Any]:
        """`name`, `username`, `image_url`, `external_id`, or `public_`, `private_` or
        `unsafe_metadata`."""
        return self._auth._call("PATCH", "users", user_id, body=changes)

    def delete(self, user_id: str) -> None:
        self._auth._call("DELETE", "users", user_id)

    def organizations(self, user_id: str) -> list[dict[str, Any]]:
        return self._auth._call("GET", "users", user_id, "organizations")["data"]

    def sessions(self, user_id: str) -> list[dict[str, Any]]:
        return self._auth._call("GET", "users", user_id, "sessions")["data"]

    def create_sign_in_token(
        self,
        user_id: str,
        *,
        expires_in_minutes: int | None = None,
        return_to: str | None = None,
    ) -> dict[str, Any]:
        """A link that signs them in, once. Anyone who opens it is in."""
        body = given(expires_in_minutes=expires_in_minutes, return_to=return_to)
        return self._auth._call("POST", "users", user_id, "sign-in-tokens", body=body)

    def act_as(
        self,
        user_id: str,
        *,
        actor: str,
        session_minutes: int | None = None,
        return_to: str | None = None,
    ) -> dict[str, Any]:
        """A link that signs one of your own people in as this user. `actor` is who."""
        body = given(actor=actor, session_minutes=session_minutes, return_to=return_to)
        return self._auth._call("POST", "users", user_id, "act-as", body=body)

    def import_(self, people: Iterable[dict[str, Any]]) -> dict[str, Any]:
        """Bring people over from another service, with their passwords. Any number."""
        everyone = [*people]
        done: dict[str, Any] = {"created": [], "skipped": []}
        for start in range(0, len(everyone), 100):
            some = self._auth._call(
                "POST", "users", "import", body={"users": everyone[start : start + 100]}
            )
            for part in done:
                done[part] += [{**one, "index": one["index"] + start} for one in some[part]]
        return done


class Organizations:
    """An `organization` is its id or its slug."""

    def __init__(self, auth: Auth) -> None:
        self._auth = auth

    def _call(self, method: str, *path: str, **more: Any) -> Any:
        return self._auth._call(method, "organizations", *path, **more)

    def list(self, *, limit: int | None = None, offset: int | None = None) -> dict[str, Any]:
        return self._call("GET", query=given(limit=limit, offset=offset))

    def get(self, organization: str) -> dict[str, Any]:
        return self._call("GET", organization)

    def create(self, name: str, *, created_by: str | None = None, **details: Any) -> dict[str, Any]:
        """`created_by` is the id of the user to make its first admin."""
        return self._call("POST", body={"name": name, **given(created_by=created_by), **details})

    def update(self, organization: str, **changes: Any) -> dict[str, Any]:
        return self._call("PATCH", organization, body=changes)

    def delete(self, organization: str) -> None:
        self._call("DELETE", organization)

    def members(
        self, organization: str, *, limit: int | None = None, offset: int | None = None
    ) -> dict[str, Any]:
        return self._call("GET", organization, "members", query=given(limit=limit, offset=offset))

    def add_member(self, organization: str, user_id: str, role: str | None = None) -> None:
        body = given(user_id=user_id, role=role)
        self._call("POST", organization, "members", body=body)

    def set_role(self, organization: str, user_id: str, role: str) -> None:
        self._call("PATCH", organization, "members", user_id, body={"role": role})

    def remove_member(self, organization: str, user_id: str) -> None:
        self._call("DELETE", organization, "members", user_id)

    def invitations(self, organization: str) -> list[dict[str, Any]]:
        return self._call("GET", organization, "invitations")["data"]

    def invite(
        self, organization: str, emails: Iterable[str], role: str | None = None
    ) -> dict[str, Any]:
        """Email people a link to join. `skipped` says who it left out, and why."""
        body = {"emails": [*emails], **given(role=role)}
        return self._call("POST", organization, "invitations", body=body)

    def revoke_invitation(self, organization: str, invitation_id: str) -> None:
        self._call("DELETE", organization, "invitations", invitation_id)

    def domains(self, organization: str) -> list[dict[str, Any]]:
        return self._call("GET", organization, "domains")["data"]

    def add_domain(
        self, organization: str, domain: str, *, mode: str | None = None, role: str | None = None
    ) -> dict[str, Any]:
        """Its `record` is what they add to their DNS before `verify_domain`."""
        body = given(domain=domain, mode=mode, role=role)
        return self._call("POST", organization, "domains", body=body)

    def update_domain(self, organization: str, domain_id: str, **changes: Any) -> dict[str, Any]:
        return self._call("PATCH", organization, "domains", domain_id, body=changes)

    def verify_domain(self, organization: str, domain_id: str) -> dict[str, Any]:
        """Look for its DNS record. AuthError until it's there."""
        return self._call("POST", organization, "domains", domain_id, "verify")

    def remove_domain(self, organization: str, domain_id: str) -> None:
        self._call("DELETE", organization, "domains", domain_id)

    def teams(self, organization: str) -> list[dict[str, Any]]:
        return self._call("GET", organization, "teams")["data"]

    def create_team(self, organization: str, name: str, slug: str | None = None) -> dict[str, Any]:
        """`slug` is what tokens call it, and never changes."""
        return self._call("POST", organization, "teams", body=given(name=name, slug=slug))

    def rename_team(self, organization: str, team_id: str, name: str) -> dict[str, Any]:
        return self._call("PATCH", organization, "teams", team_id, body={"name": name})

    def delete_team(self, organization: str, team_id: str) -> None:
        self._call("DELETE", organization, "teams", team_id)

    def add_to_team(self, organization: str, team_id: str, user_id: str) -> None:
        self._call("PUT", organization, "teams", team_id, "members", user_id)

    def remove_from_team(self, organization: str, team_id: str, user_id: str) -> None:
        self._call("DELETE", organization, "teams", team_id, "members", user_id)


class Sessions:
    def __init__(self, auth: Auth) -> None:
        self._auth = auth

    def get(self, session_id: str) -> dict[str, Any]:
        """Is it still live? For when a minute-old token isn't fresh enough."""
        return self._auth._call("GET", "sessions", session_id)

    def revoke(self, session_id: str) -> None:
        self._auth._call("POST", "sessions", session_id, "revoke")
