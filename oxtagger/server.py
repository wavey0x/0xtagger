"""An API-key-authenticated SQLite address book."""

import argparse
import json
import os
import re
import secrets
import sqlite3
import sys
from contextlib import closing, contextmanager
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from time import time
from typing import Annotated

import oxtagger_ui
import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import AfterValidator, BaseModel, Field

from .data import (
    ADDRESS,
    MAX_CHANGES,
    MAX_TAGS,
    SCOPE,
    SOURCE,
    InvalidBook,
    clean_description,
    clean_tag,
    data_directory,
    distinct,
    initialize,
    record,
)
from .keys import DEFAULT_PORT, KEY, LOCAL_URL, LOOPBACK, digest

# FileResponse needs the directory containing the assets, including in editable installs.
WEB_ROOT = next(Path(path) for path in oxtagger_ui.__path__ if Path(path).is_dir())
WEB_ASSETS = {
    'book.webmanifest', 'icons/app-192.png', 'icons/app-512.png', 'icons/app-maskable-512.png', 'icons/touch-180.png',
    'book-share.js', 'vendor/qr.js',
    'book-web.js', 'book.js', 'book.css', 'ui.js', 'ui.css', 'motion.css', 'colors.js', 'colors.css',
    'store.js', 'stores/server.js', 'shared.js', 'networks.js',
    'editor.js', 'reorder.js', 'editor.css', 'icons.js', 'icons/mark.svg', 'checksum.js', 'vendor/keccak.js', 'vendor/chain-logos.js',
}

SESSION_SECONDS = 30 * 24 * 60 * 60
SESSION_HEADER = "X-0xtagger-Session"
SESSION_COOKIE = "__Secure-0xtagger-"


def session_id(request: Request) -> str:
    # Only the hosted app sends this header. A navigation, form submission
    # or request carrying just a cookie must never unlock a book.
    handle = request.headers.get(SESSION_HEADER, "")
    if (request.headers.get("sec-fetch-site", "same-origin") != "same-origin"
            or not re.fullmatch(r"[0-9a-f]{32}", handle)):
        raise HTTPException(401, "Sign in again to open this book.")
    return handle


def session_digest(request: Request, handle: str) -> bytes:
    secret = request.cookies.get(SESSION_COOKIE + handle, "")
    if not KEY.fullmatch(secret):
        raise HTTPException(401, "Sign in again to open this book.")
    return digest(handle + ":" + secret)


def address_key(value: str) -> str:
    if not ADDRESS.fullmatch(value):
        raise ValueError("Use a full hexadecimal Ethereum address.")
    return value.lower()


class Target(BaseModel, extra="forbid"):
    address: Annotated[str, AfterValidator(address_key)]
    scope: str = Field(pattern=rf"^({SCOPE.pattern})$")
    source: Annotated[str, Field(max_length=40, pattern=rf"^{SOURCE.pattern}$")] | None = None


Tag = Annotated[str, AfterValidator(clean_tag)]


class TagChange(Target):
    tags: Annotated[list[Tag], Field(max_length=MAX_TAGS), AfterValidator(distinct)]
    version: str | None = Field(min_length=1, max_length=128)
    # Omitted preserves private notes in a tag-only edit. An empty string clears them.
    description: Annotated[str, AfterValidator(clean_description)] = ""
    only_if_unnamed: bool = False


class TagAddition(Target):
    tags: list[Tag] = Field(min_length=1, max_length=MAX_TAGS)


def unique_targets(items):
    if len({(item.address, item.scope) for item in items}) != len(items):
        raise ValueError("Each address and scope may appear once in a batch.")
    return items


class BookWrite(BaseModel, extra="forbid"):
    changes: Annotated[list[TagChange], Field(max_length=MAX_CHANGES), AfterValidator(unique_targets)]


class BookAdd(BaseModel, extra="forbid"):
    additions: Annotated[list[TagAddition], Field(max_length=MAX_CHANGES), AfterValidator(unique_targets)]


def held(db, address, scope):
    row = db.execute("SELECT * FROM tags WHERE address = ? AND scope = ?", (address, scope)).fetchone()
    return record(row) if row else None


def save(db, item, current, tags):
    if not tags:
        db.execute("DELETE FROM tags WHERE address = ? AND scope = ?", (item.address, item.scope))
        return None
    # Provenance belongs to the original creator, even if they supplied none.
    source = current.get("source") if current else item.source
    description = item.description if "description" in item.model_fields_set else (current or {}).get("description")
    version = secrets.token_hex(16)
    db.execute(
        "INSERT INTO tags (address, scope, tags_json, version, source, description) VALUES (?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(address, scope) DO UPDATE SET "
        "tags_json=excluded.tags_json, version=excluded.version, description=excluded.description",
        (item.address, item.scope, json.dumps(tags, ensure_ascii=False), version, source, description or None),
    )
    return {"address": item.address, "scope": item.scope, "tags": tags, "version": version,
            **({"source": source} if source else {}),
            **({"description": description} if description else {})}


def mark_of(db, changed=False):
    # A fresh identity for every changed snapshot, including after a restore.
    if changed:
        identity = secrets.token_hex(16)
        db.execute("UPDATE book SET id = ?", (identity,))
    else:
        identity = db.execute("SELECT id FROM book").fetchone()[0]
    return f'"{identity}"'


def create_app(database: str | Path) -> FastAPI:
    database = Path(database)
    initialize(database)

    @contextmanager
    def transaction(*, write=False):
        try:
            with closing(sqlite3.connect(database)) as db, db:
                db.row_factory = sqlite3.Row
                db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                yield db
        except sqlite3.OperationalError as error:
            if "locked" in str(error).lower():
                raise HTTPException(503, "The book is busy. Refresh and try again.") from error
            raise

    Credentials = Annotated[HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))]

    # Sessions are disposable. Look up the original key on *every* request
    # so revocation and role changes apply without restarting the server.
    with transaction(write=True) as db:
        db.execute("""CREATE TABLE IF NOT EXISTS web_sessions (
            digest BLOB PRIMARY KEY NOT NULL,
            key_digest BLOB NOT NULL,
            expires_at INTEGER NOT NULL
        )""")

    def key_role(request: Request, credentials: Credentials) -> str:
        if credentials and KEY.fullmatch(credentials.credentials):
            with transaction() as connection:
                row = connection.execute("SELECT role FROM api_keys WHERE digest = ?",
                                         (digest(credentials.credentials),)).fetchone()
            if row:
                return row["role"]
        elif "authorization" not in request.headers and SESSION_HEADER in request.headers:
            verifier = session_digest(request, session_id(request))
            with transaction() as connection:
                row = connection.execute(
                    "SELECT role FROM web_sessions JOIN api_keys ON key_digest = api_keys.digest "
                    "WHERE web_sessions.digest = ? AND expires_at > ?", (verifier, int(time()))).fetchone()
            if row:
                return row["role"]
        raise HTTPException(401, "A valid book key is required.", headers={"WWW-Authenticate": "Bearer"})

    BookRole = Annotated[str, Depends(key_role)]

    def require_writer(role: BookRole) -> None:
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

    @app.exception_handler(RequestValidationError)
    async def reject_input(_request, _error):
        # Invalid input may contain secrets or Unicode that cannot be serialized.
        return JSONResponse({"detail": "Check the address, network, tags and description."}, status_code=422)

    @app.exception_handler(InvalidBook)
    async def reject_book(_request, error):
        return JSONResponse({"detail": str(error)}, status_code=500)

    @app.post("/tags/session")
    def remember(request: Request, credentials: Credentials):
        if (not credentials or not KEY.fullmatch(credentials.credentials)
                or request.headers.get(SESSION_HEADER) != "create"
                or request.headers.get("sec-fetch-site", "same-origin") != "same-origin"):
            raise HTTPException(401, "A valid book key is required.")
        handle = secrets.token_hex(16)
        secret = secrets.token_urlsafe(32)
        now = int(time())
        with transaction(write=True) as db:
            db.execute("DELETE FROM web_sessions WHERE expires_at <= ? OR key_digest NOT IN (SELECT digest FROM api_keys)", (now,))
            created = db.execute(
                "INSERT INTO web_sessions SELECT ?, digest, ? FROM api_keys WHERE digest = ?",
                (digest(handle + ":" + secret), now + SESSION_SECONDS, digest(credentials.credentials)))
            if not created.rowcount:
                raise HTTPException(401, "A valid book key is required.")
        response = JSONResponse({"handle": handle})
        # Omit Path so the browser scopes this to <proxy prefix>/tags, even
        # when the proxy strips its prefix. Each device login gets its own cookie.
        response.set_cookie(SESSION_COOKIE + handle, secret, path=None, max_age=SESSION_SECONDS,
                            secure=True, httponly=True, samesite="strict")
        return response

    @app.delete("/tags/session")
    def forget(request: Request):
        handle = session_id(request)
        verifier = session_digest(request, handle)
        with transaction(write=True) as db:
            db.execute("DELETE FROM web_sessions WHERE digest = ?", (verifier,))
        response = Response(status_code=204)
        response.set_cookie(SESSION_COOKIE + handle, "", path=None, max_age=0,
                            secure=True, httponly=True, samesite="strict")
        return response

    @app.get("/tags")
    def read_book(request: Request, role: BookRole):
        with transaction() as db:
            headers = {"ETag": mark_of(db), "X-0xtagger-Role": role}
            if request.headers.get("if-none-match") == headers["ETag"]:
                return Response(status_code=304, headers=headers)
            # Take the rows and ETag from one snapshot. Release the read lock
            # before decoding and validating every tag in a large book.
            rows = db.execute("SELECT * FROM tags ORDER BY scope, address").fetchall()
        records = [record(row) for row in rows]
        del rows
        return JSONResponse({"records": records}, headers=headers)

    @app.put("/tags", dependencies=[Depends(require_writer)])
    def replace_many(write: BookWrite):
        # Check the whole batch against the same snapshot, including global
        # names that might have arrived while the user reviewed an import.
        with transaction(write=True) as db:
            conflicts, staged = [], []
            for item in write.changes:
                current = held(db, item.address, item.scope)
                if item.only_if_unnamed and current is None and item.scope != "global":
                    current = held(db, item.address, "global")
                if item.version != (current and current["version"]) or (item.only_if_unnamed and current):
                    conflicts.append({"address": item.address, "scope": item.scope, "current": current})
                staged.append((item, current))
            if conflicts:
                return JSONResponse({"detail": "Saved elsewhere while you were editing.",
                                     "conflicts": conflicts}, status_code=409)
            saved = [save(db, item, current, item.tags) for item, current in staged]
            mark = mark_of(db, changed=bool(saved))
        return JSONResponse({"records": saved}, headers={"ETag": mark})

    @app.post("/tags", dependencies=[Depends(require_writer)])
    def add_many(write: BookAdd):
        """Append new tags in order, preserving existing names and metadata."""
        with transaction(write=True) as db:
            staged, at_capacity = [], []
            for item in write.additions:
                current = held(db, item.address, item.scope)
                tags = current["tags"] if current else []
                seen = {tag.casefold() for tag in tags}
                added, present = [], []
                for tag in item.tags:
                    key = tag.casefold()
                    (present if key in seen else added).append(tag)
                    seen.add(key)
                if len(tags) + len(added) > MAX_TAGS:
                    at_capacity.append({"address": item.address, "scope": item.scope,
                                        "limit": MAX_TAGS, "available": MAX_TAGS - len(tags),
                                        "requested_new": len(added), "not_added_tags": added,
                                        "already_present_tags": present})
                staged.append((item, current, tags, added, present))
            if at_capacity:
                return JSONResponse({"code": "tag_limit", "detail": "Some records cannot hold every added tag.",
                                     "at_capacity": at_capacity}, status_code=409)
            results = []
            changed = False
            for item, current, tags, added, present in staged:
                saved = save(db, item, current, tags + added) if added else current
                changed = changed or bool(added)
                results.append({"address": item.address, "scope": item.scope,
                                "created": current is None, "added_tags": added,
                                "already_present_tags": present, "record": saved})
            mark = mark_of(db, changed=changed)
        return JSONResponse({"results": results}, headers={"ETag": mark})

    template = WEB_ROOT / 'book.html'
    assets = {name: WEB_ROOT / name for name in sorted(WEB_ASSETS)}
    ui_files = (template, *assets.values())

    # Installed clients poll with HEAD. Rehash the public files only when one
    # changes, and still use the contents alone to identify the deployed UI.
    @lru_cache(maxsize=1)
    def render_ui(_versions):
        html = template.read_text(encoding='utf-8').replace('book-extension.js', 'book-web.js')
        # Paint the locked shell before the modules arrive. Only the hosted
        # entry point can enable the form, after checking the secure context.
        html = html.replace('id="welcome" hidden', 'id="welcome"')
        # The server can be mounted below a private proxy prefix. Relative
        # links and the manifest's start_url keep that prefix on installation.
        html = html.replace('<!-- hosted app -->', '''
  <meta name="0xtagger-ui" content="__UI_DIGEST__">
  <link rel="manifest" href="book.webmanifest">
  <link rel="modulepreload" href="book.js">
  <link rel="modulepreload" href="store.js">
  <link rel="apple-touch-icon" href="icons/touch-180.png">
  <meta name="apple-mobile-web-app-title" content="0xtagger">
  <meta name="theme-color" content="#f6f6f9" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#111115" media="(prefers-color-scheme: dark)">''')
        # WebKit can reuse an imported module across an in-app reload.
        # A shared directory changes every relative import and CSS URL
        # together, while the install, manifest and API URLs stay put.
        html = re.sub(r'((?:src|href)=")([^"]+\.(?:js|css))"', r'\1ui/__UI_DIGEST__/\2"', html)
        # A running Home Screen app can check its UI with HEAD, without
        # reading the book. Include nested imports and CSS-only changes.
        fingerprint = sha256(html.encode())
        for name, path in assets.items():
            fingerprint.update(name.encode() + b'\0')
            fingerprint.update(sha256(path.read_bytes()).digest())
        tag = fingerprint.hexdigest()
        return html.replace('__UI_DIGEST__', tag).encode(), tag

    @app.head('/')
    @app.get('/')
    def read_ui():
        versions = tuple((s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns) for s in map(Path.stat, ui_files))
        html, tag = render_ui(versions)
        return HTMLResponse(html, headers={'ETag': f'"{tag}"'})

    # Only the sign-in shell and its explicit static dependencies are public.
    @app.get('/{asset:path}')
    def read_asset(asset: str):
        asset = re.sub(r'^ui/[0-9a-f]{64}/', '', asset)
        if asset not in assets:
            raise HTTPException(404)
        media = 'application/manifest+json' if asset == 'book.webmanifest' else None
        return FileResponse(assets[asset], media_type=media)

    return app


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(prog="0xtagger serve", description=__doc__,
                                     epilog="Run '0xtagger keys create --help' to connect a client.")
    parser.add_argument("--host", default="127.0.0.1", help="listen address (default: this computer only)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="listen port (default: %(default)s)")
    parser.add_argument("--data-dir", type=Path, default=data_directory(), help="directory containing tags.sqlite3")
    args = parser.parse_args(argv)
    database = args.data_dir / "tags.sqlite3"
    app = create_app(database)
    if sys.stderr.isatty() and args.host in LOOPBACK and args.port:
        host = "[::1]" if args.host == "::1" else args.host
        url = f"http://{host}:{args.port}"
        print(f"\n0xtagger  {url}/\nBook      {database}", file=sys.stderr)
        with closing(sqlite3.connect(database)) as connection:
            if not connection.execute("SELECT 1 FROM api_keys LIMIT 1").fetchone():
                import shlex
                command = "uv run 0xtagger" if os.environ.get("UV_RUN_RECURSION_DEPTH") else "0xtagger"
                custom = os.environ.get("OXTAGGER_DATA_DIR") or args.data_dir != data_directory()
                directory = f" --data-dir {shlex.quote(str(args.data_dir))}" if custom else ""
                target = "" if url == LOCAL_URL else f" {url}"
                print(f"\nIn another terminal, create a private key for your client.\n"
                      f"  Extension   {command} keys{directory} create laptop --role writer --link{target}\n"
                      f"  Web book    {command} keys{directory} create web --role writer\n", file=sys.stderr)
    uvicorn.run(app, host=args.host, port=args.port, access_log=False, proxy_headers=False)
