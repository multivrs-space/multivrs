"""Your database: tables, documents and your functions."""

from __future__ import annotations

import json
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any
from urllib.parse import quote, unquote, urlencode

import httpx

from ._http import answer
from .errors import DataError

Row = dict[str, Any]
Steps = tuple[tuple[str, str], ...]


def _text(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    return str(value)


class Data:
    def __init__(self, http: httpx.Client, *, url: str, key: str, token: str | None = None):
        self._http = http
        self._url = url.rstrip("/")
        self._key = key
        self._token = token

    def as_user(self, token: str) -> Data:
        """The same database as the person whose access token this is, under your rules."""
        return Data(self._http, url=self._url, key=self._key, token=token)

    def table(self, name: str) -> Table:
        return Table(self, quote(name, safe=""))

    def documents(self, collection: str) -> Collection:
        return Collection(self, f"documents/{quote(collection, safe='')}")

    def run(self, function: str, args: Row | None = None, /, **named: Any) -> Any:
        """Run one of your functions, such as `run("messages.send", room="1", body="Hi")`."""
        body = {**(args or {}), **named}
        return self._call("POST", f"functions/{quote(function, safe='')}", body=body)["data"]

    def batch(self, changes: Sequence[Row]) -> None:
        """Changes to documents that all happen, or none do. At most 100.

        batch([{"do": "create", "collection": "logs", "data": {"text": "Hi"}}])
        """
        if changes:
            self._call("POST", "documents/~batch", body=[*changes])

    def _call(self, method: str, path: str, steps: Steps = (), body: Any = None) -> Row:
        headers = {"x-api-key": self._key}
        if self._token:
            headers["authorization"] = f"Bearer {self._token}"
        return answer(
            self._http.request(
                method, f"{self._url}/v1/{path}", params=steps or None, json=body, headers=headers
            ),
            DataError,
        )


class _Asking:
    """A question. Each step gives a new one, so any can be kept."""

    def __init__(self, data: Data, path: str, filters: Steps = (), shape: Steps = ()) -> None:
        self._data, self._path, self._filters, self._shape = data, path, filters, shape

    def _filter(self, filter: str, name: str = "filter"):
        return self._next((*self._filters, (name, filter)), self._shape)

    def _set(self, name: str, value: str):
        rest = tuple(step for step in self._shape if step[0] != name)
        return self._next(self._filters, (*rest, (name, value)))

    def _next(self, filters: Steps, shape: Steps):
        raise NotImplementedError


class Query(_Asking):
    def _next(self, filters: Steps, shape: Steps) -> Query:
        return Query(self._data, self._path, filters, shape)

    def where(self, column: str, operator: str, value: Any) -> Query:
        """`eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `like` or `ilike`."""
        return self._filter(f"{column}.{operator}.{_text(value)}")

    def where_in(self, column: str, values: Sequence[Any]) -> Query:
        return self._filter(f"{column}.in.{json.dumps([_text(value) for value in values])}")

    def where_null(self, column: str) -> Query:
        return self._filter(f"{column}.is.null")

    def where_not_null(self, column: str) -> Query:
        return self._filter(f"{column}.is.not_null")

    def where_any(self, *tests: tuple[str, str, Any]) -> Query:
        """Rows for which at least one is so: `where_any(("id", "in", [1, 2]), ("paid", "is", None))`."""
        texts = [
            f"{column}.in.{json.dumps([_text(one) for one in value])}"
            if operator == "in"
            else f"{column}.{operator}.{'null' if value is None else _text(value)}"
            for column, operator, value in tests
        ]
        return self._filter(json.dumps(texts), "any")

    def search(self, words: str, columns: Sequence[str]) -> Query:
        """Rows with all these words in these columns, best first. The last may be half typed."""
        return self._filter(json.dumps([words, [*columns]]), "search")

    def near(self, column: str, vector: Sequence[float]) -> Query:
        """Closest first to this vector, by a column that holds vectors."""
        return self._set("near", json.dumps([column, [*vector]]))

    def include(
        self, other: str | Query, *, called: str | None = None, by: str | None = None, many: bool = False
    ) -> Query:
        """Each row with those of another table that a foreign key joins to it.

        Give a query to say which: `include(data.table("items").order("price"))`. `called` is
        its name in each row; `by` the key's column, where there are several; `many` is for a
        table that points at itself: the rows that point at this one.
        """
        inner = other if isinstance(other, Query) else Query(self._data, quote(other, safe=""))
        one = {"table": unquote(inner._path), "called": called, "by": by, "many": many}
        one["query"] = urlencode((*inner._filters, *inner._shape))
        before = json.loads(dict(self._shape).get("with", "[]"))
        return self._set("with", json.dumps([*before, one]))

    def totals(
        self,
        *,
        by: Sequence[str] = (),
        count: bool = False,
        sum: Sequence[str] = (),
        average: Sequence[str] = (),
        least: Sequence[str] = (),
        most: Sequence[str] = (),
    ) -> list[Row]:
        """Numbers about the rows, one answer for each different `by`.

        `totals(by=["status"], count=True, sum=["price"])` gives
        `[{"status": "paid", "count": 2, "sum": {"price": 30}}]`.
        """
        lists = {"by": by, "sum": sum, "average": average, "least": least, "most": most}
        what = {"count": count, **{name: [*columns] for name, columns in lists.items()}}
        steps = (*self._filters, ("totals", json.dumps(what)))
        return self._data._call("GET", self._path, steps)["data"]

    def order(self, column: str, direction: str = "asc") -> Query:
        """Again for a second column, for rows where the first is the same."""
        before = dict(self._shape).get("order")
        one = f"{column}.{direction}"
        return self._set("order", f"{before},{one}" if before else one)

    def limit(self, rows: int) -> Query:
        """At most 1,000, which is also what you get without it."""
        return self._set("limit", str(rows))

    def offset(self, rows: int) -> Query:
        return self._set("offset", str(rows))

    def rows(self, *columns: str) -> list[Row]:
        """The rows, with only some columns if you name them."""
        steps = (*self._filters, *self._shape)
        if columns:
            steps = (*steps, ("select", ",".join(columns)))
        return self._data._call("GET", self._path, steps)["data"]

    def first(self) -> Row | None:
        return next(iter(self.limit(1).rows()), None)

    def count(self) -> int:
        steps = (*self._filters, ("limit", "0"), ("count", "true"))
        return self._data._call("GET", self._path, steps)["count"]

    def update(self, changes: Row) -> int:
        """Change the rows. Needs a `where`. Returns how many changed."""
        return self._data._call("PATCH", self._path, self._filters, changes)["count"]

    def delete(self) -> int:
        """Delete the rows. Needs a `where`. Returns how many there were."""
        return self._data._call("DELETE", self._path, self._filters)["count"]


class Table(Query):
    def insert(self, rows: Row | Sequence[Row]) -> int:
        """Add rows. Returns how many."""
        return self._data._call("POST", self._path, body=rows)["count"]

    def create(self, row: Row) -> Row:
        """Add one row and get it back, with what the database filled in."""
        return self._data._call("POST", self._path, (("select", "*"),), row)["data"][0]

    def upsert(self, rows: Row | Sequence[Row], by: Sequence[str]) -> int:
        """Add rows, or change those already there by these columns."""
        steps = (("on_conflict", ",".join(by)),)
        return self._data._call("POST", self._path, steps, rows)["count"]


@dataclass(frozen=True)
class Page:
    documents: list[Row]
    #: Pass it to `after` for the next page. None at the end.
    next: str | None


@dataclass(frozen=True)
class Changes:
    """Changes made where the document is, so two people's don't undo each other."""

    set: Row = field(default_factory=dict)
    increment: dict[str, float] = field(default_factory=dict)
    #: Add to the end of a list.
    push: Row = field(default_factory=dict)
    remove: Sequence[str] = ()

    def _body(self) -> Row:
        parts = {
            "set": self.set,
            "increment": self.increment,
            "push": self.push,
            "remove": [*self.remove],
        }
        return {name: value for name, value in parts.items() if value}


class DocumentQuery(_Asking):
    def _next(self, filters: Steps, shape: Steps) -> DocumentQuery:
        return DocumentQuery(self._data, self._path, filters, shape)

    def where(self, field: str, operator: str, value: Any) -> DocumentQuery:
        """`eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in` or `contains`. A field inside
        another is `author.name`."""
        if isinstance(value, (datetime, date)):
            value = value.isoformat()
        return self._filter(json.dumps([field, operator, value]))

    def order(self, field: str, direction: str = "asc") -> DocumentQuery:
        return self._set("order", f"{field}.{direction}")

    def limit(self, documents: int) -> DocumentQuery:
        """At most 1,000; 100 without it."""
        return self._set("limit", str(documents))

    def after(self, next: str) -> DocumentQuery:
        return self._set("after", next)

    def search(self, words: str) -> DocumentQuery:
        """Documents with these words, best first, each with its `_score`."""
        return self._set("search", words)

    def near(self, field: str, vector: Sequence[float]) -> DocumentQuery:
        """Those whose vector is closest, closest first. With `search`, both count."""
        return self._set("near", json.dumps([field, [*vector]]))

    def page(self) -> Page:
        body = self._data._call("GET", self._path, (*self._filters, *self._shape))
        return Page(body["data"], body.get("next"))

    def list(self) -> list[Row]:
        return self.page().documents

    def first(self) -> Row | None:
        return next(iter(self.limit(1).list()), None)

    def __iter__(self) -> Iterator[Row]:
        """Every one, a page at a time, however many there are."""
        page = self.page()
        while True:
            yield from page.documents
            if page.next is None:
                return
            page = self.after(page.next).page()


class Collection(DocumentQuery):
    """`version` anywhere: only if the document is still at it, or a "conflict"."""

    def _one(self, method: str, id: str, body: Any = None, version: int | None = None) -> Any:
        steps = () if version is None else (("version", str(version)),)
        path = f"{self._path}/{quote(id, safe='')}"
        return self._data._call(method, path, steps, body)["data"]

    def get(self, id: str) -> Row:
        """DataError with the code "not_found" if it isn't there."""
        return self._one("GET", id)

    def create(self, body: Row) -> Row:
        """Add one, with an `_id` of your own if you like."""
        return self._data._call("POST", self._path, body=body)["data"]

    def set(self, id: str, body: Row, *, version: int | None = None) -> Row:
        """Replace the whole document, or make it if it isn't there."""
        return self._one("PUT", id, body, version)

    def update(self, id: str, changes: Changes, *, version: int | None = None) -> Row:
        return self._one("PATCH", id, changes._body(), version)

    def delete(self, id: str, *, version: int | None = None) -> None:
        self._one("DELETE", id, version=version)
