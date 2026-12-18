"""Disposable HTTP fixtures with known keys for client tests."""
from contextlib import closing
import sqlite3

from book_keys import digest
from server import create_app


def fixture_book(path, *, writer='test-only-token', reader='test-only-reader'):
    app = create_app(path)
    with closing(sqlite3.connect(path)) as connection, connection:
        for role, key in [('writer', writer), ('reader', reader)]:
            connection.execute("INSERT OR IGNORE INTO api_keys VALUES (?, ?, ?)", (role, digest(key), role))
    return app
