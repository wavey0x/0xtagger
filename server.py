"""An API-key-authenticated SQLite address book."""

import argparse
from importlib.resources import files
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
from typing import Annotated
from contextlib import closing
from book_keys import data_directory, digest, init_keys

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, Field, field_validator
import uvicorn

ADDRESS = re.compile(r"0x[0-9a-f]{40}", re.IGNORECASE)
NETWORK = re.compile(r"eip155:([1-9][0-9]*)")
MAX_TAGS = 32
MAX_TAG_LENGTH = 80
MAX_DESCRIPTION_LENGTH = 1024
# Any well-formed kind, as extension/shared.js accepts: a new adapter's source
# must not need this server redeployed before its names can be saved.
Source = Annotated[str, Field(max_length=40, pattern=r"^[a-z0-9]+(?:[:-][a-z0-9]+)*$")]
WEB_ASSETS = {
    'book.webmanifest', 'icons/app-192.png', 'icons/app-512.png', 'icons/app-maskable-512.png', 'icons/touch-180.png',
    'book-share.js', 'vendor/qr.js',
    'book-web.js', 'book.js', 'book.css', 'ui.js', 'ui.css', 'motion.css', 'colors.js', 'colors.css',
    'store.js', 'records.js', 'stores/server.js', 'shared.js', 'networks.js',
    'editor.js', 'reorder.js', 'editor.css', 'icons.js', 'icons/mark.svg', 'checksum.js', 'vendor/keccak.js', 'vendor/chain-logos.js',
}


def address_key(value: str) -> str:
    if not ADDRESS.fullmatch(value):
        raise HTTPException(422, "Use a full hexadecimal Ethereum address.")
    return value.lower()


def scope_key(value: str) -> str:
    if value == "global":
        return value
    match = NETWORK.fullmatch(value)
    if not match or len(match[1]) > 20:
        raise HTTPException(422, "Use global or eip155 followed by a positive chain ID.")
    return value


def clean_tag(tag: str) -> str:
    tag = tag.strip()
    if not tag or len(tag) > MAX_TAG_LENGTH:
        raise ValueError(f"Tags must contain 1–{MAX_TAG_LENGTH} characters.")
    if any(ord(character) < 32 or ord(character) == 127 for character in tag):
        raise ValueError("Tags cannot contain control characters.")
    return tag


def clean_description(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    # Do not echo a lone surrogate through the framework's UTF-8 error reply.
    if any(0xD800 <= ord(c) <= 0xDFFF for c in text):
        raise HTTPException(422, "Descriptions must contain valid Unicode text.")
    if len(text) > MAX_DESCRIPTION_LENGTH or any(
        ord(c) < 32 and c not in "\t\n" or ord(c) == 127
        for c in text
    ):
        raise ValueError(f"Descriptions must contain at most {MAX_DESCRIPTION_LENGTH} characters and no control characters except tabs and line breaks.")
    return text


class TagWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tags: list[str] = Field(max_length=MAX_TAGS)
    version: str | None = Field(max_length=128)
    # Omitted leaves the record's description as it is; "" clears it.
    description: str = ""
    # Where a record came from, as a kind rather than a host. Set when the
    # record is created and never rewritten: it describes history, not
    # permission, and it ranks no name above another.
    source: Source | None = None

    @field_validator("tags")
    @classmethod
    def clean_tags(cls, tags: list[str]) -> list[str]:
        cleaned = []
        seen = set()
        for tag in tags:
            tag = clean_tag(tag)
            if tag.casefold() in seen:
                raise ValueError("Each tag in a list must be distinct.")
            seen.add(tag.casefold())
            cleaned.append(tag)
        return cleaned

    @field_validator("description")
    @classmethod
    def clean_description(cls, text: str) -> str:
        return clean_description(text)


class TagChange(TagWrite):
    address: str
    scope: str
    # A name being added rather than replacing one. The version check above
    # already says nothing stands on this network; this says nothing stands on
    # every network either. Only the book can answer that without a race,
    # because only it holds both rows at the same moment.
    only_if_unnamed: bool = False


class BookWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    changes: list[TagChange] = Field(max_length=5000)


class TagAddition(BaseModel):
    model_config = ConfigDict(extra="forbid")
    address: str
    scope: str
    tags: list[str] = Field(min_length=1, max_length=MAX_TAGS)
    source: Source | None = None

    @field_validator("tags")
    @classmethod
    def clean_tags(cls, tags: list[str]) -> list[str]:
        # Addition is idempotent: duplicates within the request are no-ops,
        # just like duplicates already held by the book.
        return [clean_tag(tag) for tag in tags]


class BookAdd(BaseModel):
    model_config = ConfigDict(extra="forbid")
    additions: list[TagAddition] = Field(max_length=5000)


def record(row: sqlite3.Row | None) -> dict | None:
    if row is None:
        return None
    return {
        "address": row["address"],
        "scope": row["scope"],
        "tags": json.loads(row["tags_json"]),
        "version": row["version"],
        **({"source": row["source"]} if row["source"] else {}),
        **({"description": row["description"]} if row["description"] else {}),
    }


def create_app(database: str | Path) -> FastAPI:
    database = Path(database)
    database.parent.mkdir(parents=True, exist_ok=True)

    def connect() -> sqlite3.Connection:
        connection = sqlite3.connect(database, timeout=5)
        connection.row_factory = sqlite3.Row
        return connection

    with closing(connect()) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        init_keys(connection)
        connection.execute("""
            CREATE TABLE IF NOT EXISTS tags (
                address TEXT NOT NULL,
                scope TEXT NOT NULL,
                tags_json TEXT NOT NULL,
                version TEXT NOT NULL,
                source TEXT,
                description TEXT,
                PRIMARY KEY (address, scope)
            )
        """)
        connection.execute("CREATE TABLE IF NOT EXISTS book (revision INTEGER NOT NULL, id TEXT NOT NULL)")
        tag_columns = {row["name"] for row in connection.execute("PRAGMA table_info(tags)")}
        book_columns = {row["name"] for row in connection.execute("PRAGMA table_info(book)")}
        if not {"source", "description"} <= tag_columns or not {"id", "revision"} <= book_columns:
            raise RuntimeError(f"{database} was written by an older 0xtagger with an unsupported schema.")
        connection.execute("INSERT INTO book (revision, id) SELECT 0, ? WHERE NOT EXISTS (SELECT 1 FROM book)",
                           (secrets.token_hex(16),))
    if os.name != "nt":
        database.chmod(0o600)

    bearer = HTTPBearer(auto_error=False)

    def key_role(credentials: HTTPAuthorizationCredentials | None = Depends(bearer)) -> str:
        if credentials:
            with closing(connect()) as connection:
                row = connection.execute("SELECT role FROM api_keys WHERE digest = ?",
                                         (digest(credentials.credentials),)).fetchone()
            if row:
                return row["role"]
        raise HTTPException(401, "A valid book key is required.", headers={"WWW-Authenticate": "Bearer"})

    def require_writer(role: str = Depends(key_role)) -> None:
        if role != "writer":
            raise HTTPException(403, "This key has read-only access.")

    app = FastAPI(title="0xtagger", docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def no_cache(request, call_next):
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = "frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        return response

    def mark_of(connection: sqlite3.Connection) -> str:
        row = connection.execute("SELECT id, revision FROM book").fetchone()
        return f'"{row["id"]}-{row["revision"]}"'

    def bump(connection: sqlite3.Connection) -> str:
        # A restored book can reach the same revision with different contents.
        connection.execute("UPDATE book SET revision = revision + 1, id = ?", (secrets.token_hex(16),))
        return mark_of(connection)

    @app.get("/tags")
    def read_book(request: Request, role: str = Depends(key_role)):
        with closing(connect()) as connection:
            connection.execute("BEGIN")  # Read the mark and its records from the same snapshot.
            mark = mark_of(connection)
            # A book that has not changed is not sent again. This is the usual
            # answer, so it is the one worth making cheap.
            if request.headers.get("if-none-match") == mark:
                return Response(status_code=304, headers={"ETag": mark, "X-0xtagger-Role": role})
            rows = connection.execute("SELECT * FROM tags ORDER BY scope, address").fetchall()
        return JSONResponse({"records": [record(row) for row in rows]}, headers={"ETag": mark, "X-0xtagger-Role": role})

    def apply(connection: sqlite3.Connection, address: str, scope: str,
              tags: list[str], source_on_create: str | None, description: str | None = None) -> dict | None:
        """Write one record inside a transaction the caller owns.

        It takes the tags themselves rather than a request model, because an
        addition's list is partly the book's own: rebuilding a validated model
        from stored tags would re-judge them by today's rules, and a record
        written under older ones would raise here instead of being appended to.
        Safety on this path comes from the caller's BEGIN IMMEDIATE, not from
        a version carried in a model, so none is passed.
        """
        if not tags:
            connection.execute("DELETE FROM tags WHERE address = ? AND scope = ?", (address, scope))
            return None
        # A record's origin is settled when it is created. An existing record
        # without a source stays without one, including on later edits.
        current = held(connection, address, scope)
        source = current["source"] if current is not None else source_on_create
        # None means this write did not touch the description. An empty string
        # explicitly clears it, including when a tag-only editor never saw it.
        if description is None:
            description = current["description"] if current is not None else None
        saved = {
            "address": address, "scope": scope,
            "tags": tags, "version": secrets.token_hex(16),
            **({"source": source} if source else {}),
            **({"description": description} if description else {}),
        }
        connection.execute(
            "INSERT INTO tags (address, scope, tags_json, version, source, description) VALUES (?, ?, ?, ?, ?, ?) "
            # `source` above is the source from creation, even when it is NULL.
            "ON CONFLICT(address, scope) DO UPDATE SET "
            "tags_json=excluded.tags_json, version=excluded.version, source=excluded.source, description=excluded.description",
            (address, scope, json.dumps(tags, ensure_ascii=False), saved["version"], source, description or None),
        )
        return saved

    def held(connection: sqlite3.Connection, address: str, scope: str) -> sqlite3.Row | None:
        return connection.execute(
            "SELECT * FROM tags WHERE address = ? AND scope = ?", (address, scope)
        ).fetchone()

    def unlocked(work):
        try:
            return work()
        except sqlite3.OperationalError as error:
            if "locked" in str(error).lower():
                raise HTTPException(503, "The book is busy. Refresh and try again.") from error
            raise

    @app.put("/tags/{scope}/{address}", dependencies=[Depends(require_writer)])
    def replace_list(scope: str, address: str, change: TagWrite):
        address, scope = address_key(address), scope_key(scope)

        def work():
            with closing(connect()) as connection, connection:
                connection.execute("BEGIN IMMEDIATE")
                current = held(connection, address, scope)
                if change.version != (current["version"] if current else None):
                    return JSONResponse(status_code=409, content={
                        "detail": "Saved elsewhere while you were editing.",
                        "current": record(current),
                    })
                saved = apply(connection, address, scope, change.tags, change.source,
                              change.description if "description" in change.model_fields_set else None)
                mark = bump(connection)
            return JSONResponse({"record": saved}, headers={"ETag": mark})

        return unlocked(work)

    # A file carried in is one decision, so it is one transaction: either the
    # whole batch lands or none of it does, and either way it is one round trip.
    @app.put("/tags", dependencies=[Depends(require_writer)])
    def replace_many(write: BookWrite):
        changes = [(address_key(change.address), scope_key(change.scope), change) for change in write.changes]
        seen = set()
        for address, scope, _ in changes:
            if (address, scope) in seen:
                raise HTTPException(422, "Each address and scope may appear once in a batch.")
            seen.add((address, scope))

        def work():
            with closing(connect()) as connection, connection:
                connection.execute("BEGIN IMMEDIATE")
                conflicts = []
                for address, scope, change in changes:
                    current = held(connection, address, scope)
                    if change.version != (current["version"] if current else None):
                        conflicts.append({"address": address, "scope": scope, "current": record(current)})
                        continue
                    if change.only_if_unnamed and scope != "global":
                        covering = held(connection, address, "global")
                        if covering is not None:
                            conflicts.append({"address": address, "scope": scope, "current": record(covering)})
                if conflicts:
                    return JSONResponse(status_code=409, content={
                        "detail": "Saved elsewhere while this file was being added.",
                        "conflicts": conflicts,
                    })
                saved = [apply(connection, address, scope, change.tags, change.source,
                               change.description if "description" in change.model_fields_set else None)
                         for address, scope, change in changes]
                # A batch carrying nothing changes nothing, including the
                # number that tells every reader the book moved.
                mark = bump(connection) if changes else mark_of(connection)
            return JSONResponse({"records": saved}, headers={"ETag": mark})

        return unlocked(work)

    @app.post("/tags", dependencies=[Depends(require_writer)])
    def add_many(write: BookAdd):
        """Add labels without replacing any already held at the same scope."""
        additions = [(address_key(item.address), scope_key(item.scope), item)
                     for item in write.additions]
        keys = [(address, scope) for address, scope, _ in additions]
        if len(keys) != len(set(keys)):
            raise HTTPException(422, "Each address and scope may appear once in a batch.")

        def work():
            with closing(connect()) as connection, connection:
                connection.execute("BEGIN IMMEDIATE")
                staged = []
                at_capacity = []
                for address, scope, item in additions:
                    current = held(connection, address, scope)
                    tags = json.loads(current["tags_json"]) if current is not None else []
                    seen = {tag.casefold() for tag in tags}
                    added, already_present = [], []
                    for tag in item.tags:
                        if tag.casefold() in seen:
                            already_present.append(tag)
                        else:
                            added.append(tag)
                            seen.add(tag.casefold())
                    if len(tags) + len(added) > MAX_TAGS:
                        at_capacity.append({"address": address, "scope": scope,
                                            "limit": MAX_TAGS, "available": MAX_TAGS - len(tags),
                                            "requested_new": len(added),
                                            "not_added_tags": added,
                                            "already_present_tags": already_present})
                    staged.append((address, scope, item, current, tags, added, already_present))
                if at_capacity:
                    return JSONResponse(status_code=409, content={
                        "code": "tag_limit", "detail": "Some records cannot hold every added tag.",
                        "at_capacity": at_capacity,
                    })

                results = []
                changed = False
                for address, scope, item, current, tags, added, already_present in staged:
                    if added:
                        saved = apply(connection, address, scope, tags + added, item.source)
                        changed = True
                    else:
                        saved = record(current)
                    results.append({"address": address, "scope": scope,
                                    "created": current is None, "added_tags": added,
                                    "already_present_tags": already_present,
                                    "record": saved})
                mark = bump(connection) if changed else mark_of(connection)
            return JSONResponse({"results": results}, headers={"ETag": mark})

        return unlocked(work)

    assets = files('oxtagger_ui')

    @app.get('/')
    def read_ui():
        html = assets.joinpath('book.html').read_text().replace('book-extension.js', 'book-web.js')
        # Paint the locked shell before the modules arrive. Only the hosted
        # entry point can enable the form, after checking the secure context.
        html = html.replace('id="welcome" hidden', 'id="welcome"')
        # The server can be mounted below a private proxy prefix. Relative
        # links and the manifest's start_url keep that prefix on installation.
        return HTMLResponse(html.replace('<!-- hosted app -->', '''
  <link rel="manifest" href="book.webmanifest">
  <link rel="modulepreload" href="book.js">
  <link rel="modulepreload" href="store.js">
  <link rel="apple-touch-icon" href="icons/touch-180.png">
  <meta name="apple-mobile-web-app-title" content="0xtagger">
  <meta name="theme-color" content="#f6f6f9" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#111115" media="(prefers-color-scheme: dark)">'''))

    # Only the sign-in shell and its explicit static dependencies are public.
    @app.get('/{asset:path}')
    def read_asset(asset: str):
        if asset not in WEB_ASSETS:
            raise HTTPException(404)
        media = 'application/manifest+json' if asset == 'book.webmanifest' else None
        return FileResponse(str(assets.joinpath(asset)), media_type=media)

    return app


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8712)
    parser.add_argument("--data-dir", type=Path, default=data_directory())
    args = parser.parse_args()
    args.data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    app = create_app(args.data_dir / "tags.sqlite3")
    uvicorn.run(app, host=args.host, port=args.port, access_log=False, proxy_headers=False)


if __name__ == "__main__":
    main()
