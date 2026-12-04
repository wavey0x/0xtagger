"""One authenticated address book, one SQLite table, one process."""

import argparse
import hmac
from importlib.resources import files
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
from typing import Annotated
from contextlib import closing
from urllib.parse import urlsplit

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
    'book-web.js', 'book.js', 'book.css', 'ui.js', 'ui.css', 'colors.js', 'colors.css',
    'store.js', 'records.js', 'stores/server.js', 'shared.js', 'networks.js',
    'editor.js', 'editor.css', 'icons.js', 'icons/mark.svg', 'checksum.js', 'vendor/keccak.js', 'vendor/chain-logos.js',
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


def create_app(database: str | Path, token: str, *, tailscale_login: str | None = None,
               public_url: str | None = None) -> FastAPI:
    if not token:
        raise ValueError("An access token is required.")
    public = urlsplit(public_url or '')
    if tailscale_login and (not public.hostname or public.username or public.password or public.query or public.fragment
            or not (public.scheme == 'https' or public.scheme == 'http' and public.hostname in {'127.0.0.1', 'localhost', '::1'})):
        raise ValueError('Tailscale identity requires the browser-facing public URL.')
    public_origin = f'{public.scheme}://{public.netloc}'
    database = Path(database)
    database.parent.mkdir(parents=True, exist_ok=True)

    def connect() -> sqlite3.Connection:
        connection = sqlite3.connect(database, timeout=5)
        connection.row_factory = sqlite3.Row
        return connection

    with closing(connect()) as connection, connection:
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
        # A book written by an earlier build is not upgraded in place; this is
        # a greenfield project and says so out loud rather than guessing.
        columns = {row["name"] for row in connection.execute("PRAGMA table_info(tags)")}
        if "source" not in columns:
            raise RuntimeError(f"{database} was written by an older 0xtagger. Delete it and start again.")
        # Descriptions are an optional column, so adding it loses nothing.
        if "description" not in columns:
            connection.execute("ALTER TABLE tags ADD COLUMN description TEXT")
        # One number that changes whenever the book does. Asking "has anything
        # changed?" then costs a row, rather than the whole book over the wire.
        connection.execute("CREATE TABLE IF NOT EXISTS book (revision INTEGER NOT NULL)")
        if connection.execute("SELECT COUNT(*) FROM book").fetchone()[0] == 0:
            connection.execute("INSERT INTO book (revision) VALUES (0)")
        # The count starts again in a book that is deleted and recreated, and
        # goes back in one restored from a backup. A name of its own keeps a
        # reader's mark for the old book from matching the new one.
        if "id" not in {row["name"] for row in connection.execute("PRAGMA table_info(book)")}:
            connection.execute("ALTER TABLE book ADD COLUMN id TEXT")
        connection.execute("UPDATE book SET id = ? WHERE id IS NULL", (secrets.token_hex(8),))
    if os.name != "nt":
        database.chmod(0o600)

    bearer = HTTPBearer(auto_error=False)

    def named_here(host: str) -> bool:
        """Whether a request was addressed to this book by one of its own names.

        A page on another site can point its own hostname at loopback and then
        send any header it likes, the identity one included. What it cannot do
        is make the browser name this book in `Host`.
        """
        if host.lower() == public.netloc.lower():
            return True
        try:
            return urlsplit(f'//{host}').hostname in {'127.0.0.1', 'localhost', '::1'}
        except ValueError:
            return False

    def authenticated(request: Request, credentials: HTTPAuthorizationCredentials | None = Depends(bearer)) -> None:
        supplied = credentials.credentials if credentials and credentials.scheme.lower() == "bearer" else ""
        if hmac.compare_digest(supplied.encode(), token.encode()):
            return
        # Explicit proxy authentication trusts this host's local processes. It
        # never becomes active just because a caller supplies a familiar header.
        if (tailscale_login and request.client and request.client.host in {'127.0.0.1', '::1'}
                and named_here(request.headers.get('Host', ''))
                and hmac.compare_digest(request.headers.get('Tailscale-User-Login', '').encode(), tailscale_login.encode())):
            if request.method not in {'GET', 'HEAD'} and request.headers.get('Origin') != public_origin:
                raise HTTPException(403, 'Open this address book to make changes.')
            return
        raise HTTPException(401, "Access to this address book was not allowed.", headers={"WWW-Authenticate": "Bearer"})

    app = FastAPI(title="0xtagger", docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def no_cache(request, call_next):
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    def mark_of(connection: sqlite3.Connection) -> str:
        row = connection.execute("SELECT id, revision FROM book").fetchone()
        return f'"{row["id"]}-{row["revision"]}"'

    def bump(connection: sqlite3.Connection) -> str:
        connection.execute("UPDATE book SET revision = revision + 1")
        return mark_of(connection)

    @app.get("/tags", dependencies=[Depends(authenticated)])
    def read_book(request: Request):
        with closing(connect()) as connection:
            mark = mark_of(connection)
            # A book that has not changed is not sent again. This is the usual
            # answer, so it is the one worth making cheap.
            if request.headers.get("if-none-match") == mark:
                return Response(status_code=304, headers={"ETag": mark})
            rows = connection.execute("SELECT * FROM tags ORDER BY scope, address").fetchall()
        return JSONResponse({"records": [record(row) for row in rows]}, headers={"ETag": mark})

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

    @app.put("/tags/{scope}/{address}", dependencies=[Depends(authenticated)])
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
    @app.put("/tags", dependencies=[Depends(authenticated)])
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

    @app.post("/tags", dependencies=[Depends(authenticated)])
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

    @app.get('/', dependencies=[Depends(authenticated)])
    def read_ui():
        html = assets.joinpath('book.html').read_text().replace('book-extension.js', 'book-web.js')
        return HTMLResponse(html)

    # The page above is refused without identity, so its own files are too.
    # Anything else would let a caller with no business here confirm what is
    # listening, which is the whole of what an unauthenticated reply tells them.
    @app.get('/{asset:path}', dependencies=[Depends(authenticated)])
    def read_asset(asset: str):
        if asset not in WEB_ASSETS:
            raise HTTPException(404)
        return FileResponse(str(assets.joinpath(asset)))

    return app


def load_token(directory: Path) -> str:
    configured = os.environ.get("OXTAGGER_TOKEN")
    if configured:
        return configured
    path = directory / "token.txt"
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        pass
    else:
        with os.fdopen(descriptor, "w") as handle:
            handle.write(secrets.token_urlsafe(32) + "\n")
    token = path.read_text().strip()
    if not token:
        raise ValueError("token.txt is empty; supply a valid access token.")
    return token


def connect_link(base: str, token: str) -> str:
    """The one line a person pastes into the extension."""
    return f"{base.rstrip('/')}#key={token}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8712)
    parser.add_argument("--data-dir", type=Path,
                        default=Path(os.environ.get("OXTAGGER_DATA_DIR", Path.home() / ".local/share/0xtagger")))
    parser.add_argument("--public-url", help="HTTPS base URL when hosted behind a reverse proxy")
    parser.add_argument("--tailscale-login", default=os.environ.get('OXTAGGER_TAILSCALE_LOGIN'),
                        help="Accept this Tailscale user from a local Serve proxy")
    args = parser.parse_args()
    if args.tailscale_login and args.host not in {'127.0.0.1', '::1'}:
        parser.error('Tailscale proxy authentication requires a loopback bind address.')
    args.data_dir.mkdir(parents=True, exist_ok=True)
    if os.name != "nt":
        args.data_dir.chmod(0o700)
    token = load_token(args.data_dir)
    app = create_app(args.data_dir / "tags.sqlite3", token,
                     tailscale_login=args.tailscale_login, public_url=args.public_url)
    base = args.public_url or f"http://127.0.0.1:{args.port}"
    # One line to paste. The key rides in the fragment, which a browser never
    # sends to a server, so the link cannot carry it back out over the wire.
    print("0xtagger is ready. Paste this link into the extension:", flush=True)
    print(connect_link(base, token), flush=True)
    print(f"Keep it private. Book: {args.data_dir / 'tags.sqlite3'}", flush=True)
    uvicorn.run(app, host=args.host, port=args.port, access_log=False, proxy_headers=False)


if __name__ == "__main__":
    main()
