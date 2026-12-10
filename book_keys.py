"""Local administration of one book's API keys. The server stores only verifiers."""

import argparse
from contextlib import closing
from hashlib import sha256
import os
from pathlib import Path
import re
import secrets
import sqlite3


def data_directory():
    return Path(os.environ.get("OXTAGGER_DATA_DIR", Path.home() / ".local/share/0xtagger"))


def init_keys(connection):
    connection.execute("""
        CREATE TABLE IF NOT EXISTS api_keys (
            name TEXT PRIMARY KEY NOT NULL,
            digest BLOB UNIQUE NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('reader', 'writer'))
        )
    """)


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
    create.add_argument("name")
    create.add_argument("--role", choices=["reader", "writer"], required=True)
    create.add_argument("--connect-url", help="print a private extension connection link for this book URL")
    actions.add_parser("list", help="list names and roles")
    actions.add_parser("revoke", help="immediately revoke a named key").add_argument("name")
    args = parser.parse_args(argv)
    if hasattr(args, "name") and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", args.name):
        parser.error("Use a name of 1–64 letters, digits, dots, hyphens or underscores.")
    if args.action == "create" and args.connect_url:
        from oxtagger_cli import Unconfigured, validated_book_url
        try:
            args.connect_url = validated_book_url(args.connect_url)
        except Unconfigured as error:
            parser.error(str(error))
    args.data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    database = args.data_dir / "tags.sqlite3"
    with closing(sqlite3.connect(database)) as connection:
        database.chmod(0o600)
        with connection:
            init_keys(connection)
            if args.action == "create":
                try:
                    key = issue(connection, args.name, args.role)
                except sqlite3.IntegrityError:
                    parser.error("That key name is already in use.")
            elif args.action == "revoke":
                if not connection.execute("DELETE FROM api_keys WHERE name = ?", (args.name,)).rowcount:
                    parser.error("No key with that name.")
            else:
                for name, role in connection.execute("SELECT name, role FROM api_keys ORDER BY name"):
                    print(f"{name}\t{role}")
    if args.action == "create":
        print(f"{args.connect_url}#key={key}" if args.connect_url else key)
    return 0
