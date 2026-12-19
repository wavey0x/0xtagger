"""Disposable HTTP fixtures with known keys for client tests."""
from contextlib import closing
import sqlite3

from oxtagger.keys import digest
from oxtagger.server import create_app

TOKEN = 'test-only_writer'.ljust(43, 'A')
READER = 'test-only_reader'.ljust(43, 'A')
ADDRESS = '0x' + 'ab' * 20


def put(book, tags, version=None, scope='global', address=ADDRESS, **fields):
    change = dict(address=address, scope=scope, tags=tags, version=version, **fields)
    return book.put('/tags', json={'changes': [change]}, headers={'Authorization': f'Bearer {TOKEN}'})


def fixture_book(path):
    app = create_app(path)
    with closing(sqlite3.connect(path)) as connection, connection:
        for role, key in [('writer', TOKEN), ('reader', READER)]:
            connection.execute("INSERT OR IGNORE INTO api_keys VALUES (?, ?, ?)", (role, digest(key), role))
    return app
