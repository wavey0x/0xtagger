"""Private SQLite snapshots, including the book's named key verifiers."""

import argparse
from contextlib import closing
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile

from book_data import check_book, record
from book_keys import data_directory


def read_only(path):
    return closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True))


def check_snapshot(path):
    with read_only(path) as db:
        if db.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
            raise ValueError("The SQLite integrity check failed.")
        check_book(db)
        db.row_factory = sqlite3.Row
        for row in db.execute("SELECT * FROM tags"):
            record(row)


def main(command, argv):
    restoring = command == "restore"
    parser = argparse.ArgumentParser(prog=f"0xtagger {command}", description=(
        "Restore a trusted snapshot into an empty data directory before starting the server."
        if restoring else "Take a consistent snapshot of a running book. Keep the file private."))
    parser.add_argument("--data-dir", type=Path, default=data_directory())
    parser.add_argument("file", help="SQLite snapshot path, or - for " + ("stdin" if restoring else "stdout"))
    args = parser.parse_args(argv)
    stream = args.file == "-"
    if stream and (sys.stdin if restoring else sys.stdout).isatty():
        parser.error("Use a file or pipe for binary SQLite data.")
    database = args.data_dir / "tags.sqlite3"
    destination = database if restoring else Path(args.file)
    directory = args.data_dir if stream else destination.parent
    if restoring and any(args.data_dir.glob("tags.sqlite3-*")):
        parser.error("Found SQLite working files. Restore into a fresh data directory.")
    if (restoring or not stream) and destination.exists():
        parser.error(f"Refusing to overwrite {destination}. Choose a fresh destination.")
    try:
        if restoring:
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        elif not database.is_file():
            parser.error(f"No book found at {database}.")
        # Stage beside the destination so even two restorations racing to
        # publish cannot overwrite one another or expose a partial database.
        with tempfile.TemporaryDirectory(dir=directory) as temporary:
            snapshot = Path(temporary) / "snapshot"
            if restoring:
                if stream:
                    with snapshot.open("wb") as output:
                        shutil.copyfileobj(sys.stdin.buffer, output)
                else:
                    shutil.copyfile(args.file, snapshot)
            else:
                with read_only(database) as source, closing(sqlite3.connect(snapshot)) as target:
                    source.backup(target)
                    # Restoring a backup must not bring back a signed-out browser.
                    target.execute("DROP TABLE IF EXISTS web_sessions")
            check_snapshot(snapshot)
            if stream and not restoring:
                with snapshot.open("rb") as source:
                    shutil.copyfileobj(source, sys.stdout.buffer)
                return 0
            snapshot.chmod(0o600)
            os.link(snapshot, destination)
    except (OSError, ValueError, sqlite3.Error) as error:
        parser.error(f"Cannot {command} this book: {error}")
    if restoring:
        print(f"Restored {database}. Review '0xtagger keys list' before reopening access.")
    else:
        print(f"Saved {destination}. Keep this snapshot private.")
    return 0
