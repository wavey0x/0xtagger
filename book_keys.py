"""Local administration of one book's API keys. The server stores only verifiers."""

import argparse
from contextlib import closing
from hashlib import sha256
import os
from pathlib import Path
import re
import secrets
import sqlite3
from urllib.parse import urlsplit

from book_data import initialize

DEFAULT_PORT = 8712
LOCAL_URL = f"http://127.0.0.1:{DEFAULT_PORT}"
LOOPBACK = {"127.0.0.1", "localhost", "::1"}
KEY = re.compile(r"[A-Za-z0-9_-]{43}")  # token_urlsafe(32)


class Unconfigured(Exception):
    """An incomplete or invalid connection. Never include the credential in the error."""


def validated_book_url(raw: str) -> str:
    raw = str(raw).strip().rstrip("/")
    if re.search(r"[\x00-\x20\x7f\\]", raw) or not raw.isascii():
        raise Unconfigured("Use a book URL without spaces or special characters.")
    try:
        parts = urlsplit(raw)
        parts.port  # Raises on a port that is not a number, or out of range.
    except ValueError as error:
        raise Unconfigured("Check the book URL's host and port.") from error
    if "#" in raw or "?" in raw or parts.username is not None:
        raise Unconfigured("Use the book URL without credentials, query or key.")
    if not parts.hostname:
        raise Unconfigured("that book URL names no host")
    if parts.scheme == "https" or (parts.scheme == "http" and parts.hostname in LOOPBACK):
        return raw
    raise Unconfigured("That book URL is not https. HTTP is allowed only on localhost.")


def parse_link(line: str) -> tuple[str, str]:
    url, _, key = line.strip().partition("#key=")
    if len(line) > 8192 or not KEY.fullmatch(key) or url != url.strip():
        raise Unconfigured("Paste one complete private link from '0xtagger keys create cli --role reader --link'.")
    return validated_book_url(url), key


def data_directory():
    directory = os.environ.get("OXTAGGER_DATA_DIR")
    return Path(directory) if directory else Path.home() / ".local/share/0xtagger"


def digest(key):
    return sha256(key.encode("utf-8")).digest()


def issue(connection, name, role):
    key = secrets.token_urlsafe(32)
    connection.execute("INSERT INTO api_keys (name, digest, role) VALUES (?, ?, ?)",
                       (name, digest(key), role))
    return key


def main(argv):
    parser = argparse.ArgumentParser(prog="0xtagger keys", description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=data_directory())
    actions = parser.add_subparsers(dest="action", required=True)
    create = actions.add_parser("create", help="issue a key and print it once")
    create.add_argument("name", help="unique device or client name, e.g. laptop")
    create.add_argument("--role", choices=["reader", "writer"], required=True)
    create.add_argument("--link", nargs="?", const=LOCAL_URL, metavar="URL",
                        help=f"print a private link for the extension or CLI (default {LOCAL_URL}). "
                             "Omit --link for a plain web key.")
    actions.add_parser("list", help="list names and roles")
    actions.add_parser("revoke", help="immediately revoke a named key").add_argument("name")
    args = parser.parse_args(argv)
    if hasattr(args, "name") and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", args.name):
        parser.error("Use a name of 1–64 letters, digits, dots, hyphens or underscores.")
    if args.action == "create" and args.link is not None:
        try:
            args.link = validated_book_url(args.link)
        except Unconfigured as error:
            parser.error(str(error))
    database = args.data_dir / "tags.sqlite3"
    if args.action == "create":
        initialize(database)
    elif not database.is_file():
        parser.error(f"No book found at {database}.")
    with closing(sqlite3.connect(database)) as connection, connection:
        if args.action == "create":
            try:
                key = issue(connection, args.name, args.role)
            except sqlite3.IntegrityError:
                parser.error("That key name is already in use. Choose a new name or revoke the old key first.")
        elif args.action == "revoke":
            if not connection.execute("DELETE FROM api_keys WHERE name = ?", (args.name,)).rowcount:
                parser.error("No key with that name.")
        else:
            for name, role in connection.execute("SELECT name, role FROM api_keys ORDER BY name"):
                print(f"{name}\t{role}")
    if args.action == "create":
        print(f"{args.link}#key={key}" if args.link else key)
    return 0
