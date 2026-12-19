"""Set up disposable clients without touching the operator's book or key."""

from io import StringIO
import os
from pathlib import Path
import sys

from fastapi.testclient import TestClient
import pytest

from oxtagger import backup, cli, keys
from oxtagger.data import data_directory
from oxtagger.server import create_app
from fixture_book import READER, TOKEN, fixture_book


@pytest.fixture(autouse=True)
def private_home(tmp_path, monkeypatch):
    monkeypatch.setenv("OXTAGGER_DATA_DIR", str(tmp_path / "server"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "client"))
    monkeypatch.delenv("OXTAGGER_BOOK_URL", raising=False)
    monkeypatch.delenv("CREDENTIALS_DIRECTORY", raising=False)


def test_issue_connect_and_revoke_without_leaking_the_link(monkeypatch, capsys):
    client = TestClient(create_app(data_directory() / "tags.sqlite3"))
    keys.main(["create", "laptop", "--role", "reader", "--link"])
    link = capsys.readouterr().out.strip()
    url, key = link.split("#key=")
    assert url == "http://127.0.0.1:8712"
    assert key and key.encode() not in (data_directory() / "tags.sqlite3").read_bytes()

    def request(target, *, token):
        assert target == url + "/tags"
        response = client.get("/tags", headers={"Authorization": f"Bearer {token}"})
        return response.status_code, response.json()

    monkeypatch.setattr(cli, "request", request)
    monkeypatch.setattr(sys, "stdin", StringIO(link + "\n"))
    assert cli.connect([]) == 0
    assert cli.records_of(*cli.connection()) == {}
    root = cli.private_link().parent
    assert (root / "private-link").read_text().strip() == link
    if os.name != "nt":
        assert root.stat().st_mode & 0o077 == 0
        assert (root / "private-link").stat().st_mode & 0o777 == 0o600
    keys.main(["revoke", "laptop"])
    with pytest.raises(cli.Unavailable, match="401"):
        cli.records_of(*cli.connection())
    output = capsys.readouterr()
    assert key not in output.out + output.err


def test_key_first_install_can_be_backed_up_before_serve(tmp_path, capsys):
    keys.main(["create", "first", "--role", "reader"])
    key = capsys.readouterr().out.strip()
    snapshot = tmp_path / "snapshot"
    backup.main("backup", [str(snapshot)])
    backup.main("restore", ["--data-dir", str(tmp_path / "restored"), str(snapshot)])
    restored = TestClient(create_app(tmp_path / "restored/tags.sqlite3"))
    assert restored.get("/tags", headers={"Authorization": f"Bearer {key}"}).json() == {"records": []}
    assert key not in capsys.readouterr().out


def test_interactive_connect_can_retry_the_same_link_after_an_outage(monkeypatch, capsys):
    import getpass

    url = "https://book.example/labels"
    keys.main(["create", "agent", "--role", "reader", "--link", url + "/"])
    link = capsys.readouterr().out.strip()
    assert link.startswith(url + "#key=")
    monkeypatch.setattr(sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr(getpass, "getpass", lambda prompt: link)
    monkeypatch.setattr(cli, "request", lambda target, token: (503, {}))
    assert cli.connect([]) == 2
    assert not cli.private_link().exists()
    monkeypatch.setattr(cli, "request", lambda target, token: (200, {"records": []}))
    assert cli.connect([]) == 0
    key = link.split("#key=")[1]
    assert cli.connection() == (url, key)
    output = capsys.readouterr()
    assert key not in output.out + output.err


@pytest.mark.parametrize("link", [
    "http://book.example#key=secret", "https://book.example?key=secret",
    "https://user:secret@book.example#key=another",
    "https://book.example#key=secret&key=second",
    "https://book.example#key=secret\nhttps://another.example#key=second",
    "https://book.example:secret#key=another", "secret",
])
def test_invalid_links_never_leave_the_client(link, monkeypatch, capsys):
    monkeypatch.setattr(cli, "request", lambda *a, **kw: pytest.fail("unexpected network request"))
    monkeypatch.setattr(sys, "stdin", StringIO(link))
    for args in ([], [link], [f"--replace={link}"]):
        with pytest.raises(SystemExit):
            cli.connect(args)
    assert not cli.private_link().parent.exists()
    output = capsys.readouterr()
    assert "secret" not in output.out + output.err


def test_link_creation_checks_the_url_before_issuing_a_key(capsys):
    with pytest.raises(SystemExit):
        keys.main(["create", "laptop", "--role", "writer", "--link", "http://book.example"])
    assert not data_directory().exists()
    assert not capsys.readouterr().out


def test_a_failed_replacement_keeps_the_working_link(monkeypatch, capsys):
    cli.save_connection("https://first.example", TOKEN, replace=False)

    def change(status, args):
        monkeypatch.setattr(sys, "stdin", StringIO(f"https://second.example#key={READER}"))
        monkeypatch.setattr(cli, "request", lambda target, token: (status, {"records": []}))
        return cli.connect(args)

    monkeypatch.setattr(cli, "request", lambda *a, **kw: pytest.fail("unexpected network request"))
    with pytest.raises(SystemExit):
        cli.connect([])
    assert change(401, ["--replace"]) == 2
    assert cli.connection() == ("https://first.example", TOKEN)
    replace = Path.replace

    def fail_once(path, destination):
        if destination == cli.private_link():
            raise PermissionError("could not install new key")
        return replace(path, destination)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "replace", fail_once)
        with pytest.raises(SystemExit):
            change(200, ["--replace"])
    assert cli.connection() == ("https://first.example", TOKEN)
    assert change(200, ["--replace"]) == 0
    assert cli.connection() == ("https://second.example", READER)
    output = capsys.readouterr()
    assert READER not in output.out + output.err
    assert TOKEN not in output.out + output.err


def test_concurrent_connects_publish_one_complete_link():
    from concurrent.futures import ThreadPoolExecutor

    links = [("https://first.example", TOKEN), ("https://second.example", READER)]

    def save(link):
        try:
            cli.save_connection(*link, replace=False)
            return link
        except FileExistsError:
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(save, links))
    assert results.count(None) == 1
    assert cli.connection() in results
    assert [p.name for p in cli.private_link().parent.iterdir()] == ["private-link"]


@pytest.mark.parametrize("setting", ["CREDENTIALS_DIRECTORY", "OXTAGGER_BOOK_URL"])
def test_connect_does_not_replace_managed_credentials(setting, monkeypatch):
    monkeypatch.setenv(setting, "managed")
    monkeypatch.setattr(cli, "read_link", lambda: pytest.fail("unexpected credential prompt"))
    with pytest.raises(SystemExit):
        cli.connect(["--replace"])
    assert not cli.private_link().parent.exists()


def test_backup_and_restore_keep_the_snapshot_and_roles_without_overwriting(tmp_path, capsys):

    writer = {"Authorization": f"Bearer {TOKEN}"}
    reader = {"Authorization": f"Bearer {READER}"}
    api = TestClient(fixture_book(data_directory() / "tags.sqlite3"), base_url="https://book.example")
    target = {"address": "0x" + "12" * 20, "scope": "eip155:1"}
    handle = api.post("/tags/session", headers={**reader, "X-0xtagger-Session": "create"}).json()["handle"]
    session = {"X-0xtagger-Session": handle}
    assert api.get("/tags", headers=session).status_code == 200
    draft = dict(target, tags=["Treasury", "Safe"], version=None, description="Test only")
    record = api.put("/tags", headers=writer, json={"changes": [draft]}).json()["records"][0]
    snapshot = tmp_path / "snapshot.sqlite3"
    assert backup.main("backup", [str(snapshot)]) == 0
    if os.name != "nt":
        assert snapshot.stat().st_mode & 0o777 == 0o600
    assert api.put("/tags", headers=writer, json={"changes": [dict(target, tags=[], version=record["version"])]}).is_success
    with pytest.raises(SystemExit):
        backup.main("backup", [str(snapshot)])
    with pytest.raises(SystemExit):
        backup.main("restore", [str(snapshot)])
    assert api.get("/tags", headers=reader).json()["records"] == []

    directory = tmp_path / "restored"
    assert backup.main("restore", ["--data-dir", str(directory), str(snapshot)]) == 0
    restored = TestClient(create_app(directory / "tags.sqlite3"), base_url="https://book.example")
    restored.cookies.update(api.cookies)
    assert restored.get("/tags", headers=session).status_code == 401
    assert restored.get("/tags", headers=reader).json()["records"] == [record]
    assert restored.put("/tags", headers=reader, json={"changes": [draft]}).status_code == 403
    assert restored.put("/tags", headers=writer, json={"changes": [dict(draft, version=record["version"])]}).is_success
    output = capsys.readouterr()
    assert TOKEN not in output.out + output.err


def test_restore_refuses_a_damaged_record_without_publishing_the_database(tmp_path):
    from contextlib import closing
    import sqlite3

    snapshot = tmp_path / "broken.sqlite3"
    create_app(snapshot)
    with closing(sqlite3.connect(snapshot)) as db, db:
        db.execute("INSERT INTO tags (address, scope, tags_json, version) VALUES (?, ?, ?, ?)",
                   ("0x" + "ab" * 20, "global", "[]", "v1"))
    with pytest.raises(SystemExit):
        backup.main("restore", [str(snapshot)])
    assert not (data_directory() / "tags.sqlite3").exists()


@pytest.mark.parametrize("data", [b"", b"wrong file", b"SQLite format 3\0partial"])
def test_a_failed_restore_leaves_room_for_a_valid_book(tmp_path, data):
    source = tmp_path / "source"
    source.write_bytes(data)
    with pytest.raises(SystemExit):
        backup.main("restore", [str(source)])
    assert not (data_directory() / "tags.sqlite3").exists()
