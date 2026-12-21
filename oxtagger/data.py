"""The record format shared by the CLI, SQLite and the HTTP API."""

from contextlib import closing
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3

ADDRESS = re.compile(r"0x[0-9a-f]{40}", re.IGNORECASE)
CHAIN = re.compile(r"[1-9][0-9]{0,19}")
SCOPE = re.compile(rf"global|eip155:{CHAIN.pattern}")
SOURCE = re.compile(r"[a-z0-9]+(?:[:-][a-z0-9]+)*")
TAG_CONTROL = re.compile(r"[\x00-\x1f\x7f\ud800-\udfff]")
DESCRIPTION_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]")
MAX_TAGS = 32
MAX_TAG_LENGTH = 80
MAX_DESCRIPTION_LENGTH = 1024
MAX_CHANGES = 5000
RECORD_FIELDS = {"address", "scope", "tags", "version", "source", "description"}


def clean_tag(tag: str) -> str:
    tag = tag.strip()
    if not tag or len(tag) > MAX_TAG_LENGTH or TAG_CONTROL.search(tag):
        raise ValueError(f"Tags must contain 1–{MAX_TAG_LENGTH} characters and no control characters.")
    return tag


def distinct(tags: list[str]) -> list[str]:
    if len(tags) > 1 and len(set(map(str.casefold, tags))) != len(tags):
        raise ValueError("Each tag in a list must be distinct.")
    return tags


def clean_description(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if len(text) > MAX_DESCRIPTION_LENGTH or DESCRIPTION_CONTROL.search(text):
        raise ValueError(f"Use at most {MAX_DESCRIPTION_LENGTH} characters and no control characters except tabs and line breaks.")
    return text


def readable(record) -> bool:
    """Stored records must already be canonical. Never silently repair a snapshot."""
    if not isinstance(record, dict) or not RECORD_FIELDS.issuperset(record):
        return False
    address, scope = record.get("address"), record.get("scope")
    version, tags = record.get("version"), record.get("tags")
    source, description = record.get("source"), record.get("description", "")
    if not isinstance(address, str) or not ADDRESS.fullmatch(address) or address != address.lower():
        return False
    if not isinstance(scope, str) or not SCOPE.fullmatch(scope):
        return False
    if not isinstance(version, str) or not 0 < len(version) <= 128:
        return False
    if source is not None and (not isinstance(source, str) or len(source) > 40 or not SOURCE.fullmatch(source)):
        return False
    if not isinstance(tags, list) or not 0 < len(tags) <= MAX_TAGS:
        return False
    try:
        for tag in tags:
            if not isinstance(tag, str) or clean_tag(tag) != tag:
                return False
        distinct(tags)
        return description == "" or (isinstance(description, str) and clean_description(description) == description)
    except ValueError:
        return False


class InvalidBook(ValueError):
    """A book cannot be safely read or written."""


def record(row: sqlite3.Row) -> dict:
    item = dict(row)
    try:
        item["tags"] = json.loads(item.pop("tags_json"))
    except (ValueError, TypeError, RecursionError) as error:
        raise InvalidBook("Unreadable tags in the book.") from error
    for key in ("source", "description"):
        if item[key] is None:
            del item[key]
    if not readable(item):
        raise InvalidBook("Invalid record in the book.")
    return item


def data_directory():
    directory = os.environ.get("OXTAGGER_DATA_DIR")
    return Path(directory) if directory else Path.home() / ".local/share/0xtagger"


def check_book(db):
    rows = db.execute("SELECT id FROM book LIMIT 2").fetchall()
    if len(rows) != 1 or not isinstance(rows[0][0], str) or not re.fullmatch("[0-9a-f]{32}", rows[0][0]):
        raise InvalidBook("Expected one 0xtagger book identity.")
    db.execute("SELECT address, scope, tags_json, version, source, description FROM tags LIMIT 0")
    db.execute("SELECT name, digest, role FROM api_keys LIMIT 0")


def initialize(path: Path):
    """Both keys create and serve can be the first command on a new host."""
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' LIMIT 1").fetchone():
            check_book(db)
        else:
            db.execute("""CREATE TABLE api_keys (
                name TEXT PRIMARY KEY NOT NULL,
                digest BLOB UNIQUE NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('reader', 'writer'))
            )""")
            db.execute("""CREATE TABLE tags (
                address TEXT NOT NULL,
                scope TEXT NOT NULL,
                tags_json TEXT NOT NULL,
                version TEXT NOT NULL,
                source TEXT,
                description TEXT,
                PRIMARY KEY (address, scope)
            )""")
            db.execute("CREATE TABLE book (id TEXT NOT NULL)")
            db.execute("INSERT INTO book VALUES (?)", (secrets.token_hex(16),))
        if os.name != "nt":
            path.chmod(0o600)
