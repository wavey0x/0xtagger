# Running a private server

[Start the server with uv](../INSTALL.md#private-server) on a laptop or [private VPS](../INSTALL.md#private-vps). The web book and API listen on `127.0.0.1:8712`. Keep that port private. For other devices use an SSH tunnel or [private HTTPS](#private-https).

## Where the book lives

| Installation | Storage | Server commands |
| --- | --- | --- |
| uv | `~/.local/share/0xtagger/tags.sqlite3` | `uv run 0xtagger …` |
| [Python without uv](#python-without-uv) | `~/.local/share/0xtagger/tags.sqlite3` | `.venv/bin/0xtagger …` |
| [Docker Compose](../INSTALL.md#docker-compose) | Named volume `0xtagger_book`, mounted at `/data` | `docker compose exec book 0xtagger …` |

Run commands in the project folder on the host. With uv or plain Python, the same OS user opens the same book by default. `OXTAGGER_DATA_DIR` sets the default for `serve`, `keys`, `backup` and `restore`. Keep data outside the checkout.

Compose restarts the service with Docker unless you stop it. Use `docker compose stop` and `docker compose start` to pause and resume. [Removing containers](https://docs.docker.com/reference/cli/docker/compose/down/) with `docker compose down` preserves the named volume. **Adding `--volumes` deletes the book.** Keep the same Compose project name across updates.

### Python without uv

With Python 3.10+ installed, run these commands from the project folder.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install .
.venv/bin/0xtagger serve
```

To [connect the extension](../INSTALL.md#connect-the-extension), open a second terminal in the project folder and create a private link.

```sh
.venv/bin/0xtagger keys create laptop --role writer --link
```

Use `.venv/bin/0xtagger` in place of `uv run 0xtagger` throughout the guides. On Windows use `py` and the executables in `.venv\Scripts`.

## Private HTTPS

To reach the book from other devices without an SSH tunnel, set up a private HTTPS reverse proxy on the server. Limit access to your devices and use a certificate they trust.

For example, to serve `https://book.example/0xtagger/`, forward requests under `/0xtagger/` to `http://127.0.0.1:8712/`. Strip the prefix so `/0xtagger/tags` reaches `/tags`. Pass through authentication headers, cookies and ETags.

Use the final HTTPS URL, including any path prefix, when creating a connection link. Replace the example address with yours.

```sh
uv run 0xtagger keys create desktop --role writer --link https://book.example/0xtagger/
```

The extension and CLI refuse redirects and allow plain HTTP only on loopback. Each client still needs a book key.

## Phones and the web book

Open the book URL and choose **Need a key?** for the server command. Enter the plain key at **Book key**. By default a browser tab forgets the key on reload. The installed app preselects **Keep me signed in for 30 days**. Use this only on a private device.

Remembered sign-in requires site storage and secure cookies. The browser keeps a random handle for the book and an HttpOnly cookie scoped to its `/tags` path. The app stores neither the book key nor a copy of the records on disk. The server checks the original key’s permissions on every request. **Lock address book** clears the handle across tabs and ends the session on the server when reachable. Revoking the key ends access for all its sessions. Backups omit web sessions.

For a phone, use [private HTTPS](#private-https) and choose **Open on phone** in a connected book. The QR code contains the page URL only. The [mobile guide](mobile.md) covers dedicated keys, Home Screen installation and sharing.

## Manage access

Give each client a distinct name. A reader can download all records and descriptions. A writer can also add, edit, import and delete records. Key administration requires local database access.

```sh
uv run 0xtagger keys create laptop --role writer --link
uv run 0xtagger keys list
uv run 0xtagger keys revoke laptop
```

With Docker, replace `uv run` with `docker compose exec book`. Creation prints the secret once. Listing shows only names and roles. To rotate a key, create a new one with a different name, reconnect and revoke the old one. Revoke exposed keys immediately. This blocks the next request but leaves cached or exported data intact.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Server unreachable | Start `uv run 0xtagger serve` or reopen the SSH tunnel. Open [the book](http://127.0.0.1:8712/) from the client to confirm. |
| Compose won’t start | Run `docker compose ps` and `docker compose logs --tail 50 book` on the host. |
| Key name taken | Use a fresh name, such as `desktop`. A new link to the same URL updates the existing connection. |
| Web page rejects a link | Create a plain key by omitting `--link`. The extension and CLI use links. |
| Empty book | Check the active book, data directory and Compose project. Connecting alone leaves your browser data in place. |

If port 8712 is busy on your laptop, use `serve --port 8713` for a local server or change the SSH forward to `-L 127.0.0.1:8713:127.0.0.1:8712`. Create the link with `--link http://127.0.0.1:8713` and check that destination before connecting.

## Backups

**Export** in the book is the simplest way to save just the records. For a complete server snapshot, use `backup` while the server is running. This includes private notes and key verifiers. Store the file securely off the host.

**uv on a laptop or VPS**

```sh
uv run 0xtagger backup ~/0xtagger-backup.sqlite3
```

**Compose on a Linux host**

```sh
(umask 077; set -C; docker compose exec -T book 0xtagger backup - > ~/0xtagger-backup.sqlite3)
```

Choose a new filename each time. The shell options restrict access and prevent clobbering an existing backup. Check that the command succeeded before keeping a redirected file.

### Restore

Restore a trusted snapshot into a **fresh data directory or volume before the first start**. Restore checks the SQLite file and refuses to replace an existing book. The snapshot restores the key permissions it held at backup time, including keys revoked since then. Review and revoke old keys before starting the server.

With uv, use a fresh directory and keep it selected when you start the restored book.

```sh
export OXTAGGER_DATA_DIR="$HOME/.local/share/0xtagger-restored"
uv run 0xtagger restore ~/0xtagger-backup.sqlite3
uv run 0xtagger keys list
```

For a new Compose installation, run these commands on the new host.

```sh
docker compose build
docker compose run --rm -T book restore - < ~/0xtagger-backup.sqlite3
docker compose run --rm -T book keys list
```

Use `docker compose run --rm -T book keys revoke NAME` if needed before startup. Start with `docker compose up -d --wait`. The service user owns the restored file. Keep the previous host offline to avoid edits to two copies.

## Updates

1. Back up the book. Run `git pull --ff-only` in each checkout.
2. Restart with `uv run 0xtagger serve`. For plain Python, repeat the [pip install and serve commands](#python-without-uv). For Compose, run `docker compose up --build -d --wait`.
3. Reload any unpacked extensions and refresh browser tabs. Installed [Home Screen apps update automatically](mobile.md#automatic-updates) at the same URL.
4. For an installed CLI, run `uv tool install --reinstall .` in the updated project folder. If the CLI reports no saved connection, [connect once](cli.md#connect-once). Check a known label.

This project is in development. Keep the server and extension on the same revision. Save a JSON export before changing versions in case you need to import records into a fresh book.

## Sync behavior

The extension requests a snapshot at startup, when opening a popup or editor, when switching books and when an enabled page returns to the front. Automatic checks normally run at most once per minute, with a five-minute backstop. If a save loses its reply, the next check reads the book immediately. Use **Sync address book** to check manually. An unchanged book with a valid ETag needs no new download.

Failed pulls keep the previous copy. Only explicit saves, imports and copies change a book. A conflict preserves the draft. A confirmed import is one atomic request with a limit of 5,000 changes.
