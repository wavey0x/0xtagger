# Set up 0xtagger

The [extension](#browser-only) works on its own. Add a [private server](#private-server) for sync, web access or the CLI. If you’re hosting on a [private VPS](#private-vps), open the SSH tunnel first.

## Clone the project

```sh
git clone https://github.com/wavey0x/0xtagger.git
cd 0xtagger
```

## Browser only

1. Open `chrome://extensions` or `brave://extensions` in a desktop browser based on Chrome 125 or newer.
2. Turn on **Developer mode**. Choose [**Load unpacked**](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) and select the **`extension`** folder containing `manifest.json`. Pin 0xtagger.
3. On a trusted site, open 0xtagger and enable the switch beside the hostname. Click a purple tag, type a name and press Enter. You can also paste a full `0x` address into the popup.

**My tags** stays in this browser profile. Enabled sites can read displayed tags. Use **Open book → Export** before removing the extension.

Keep the checkout in place. To update, run `git pull --ff-only` in the project folder, click **Reload** on the extensions page and refresh your tabs.

[Using tags, importing and searching](docs/guide.md)

## Private server

Install [uv](https://docs.astral.sh/uv/getting-started/installation/) on your laptop or VPS. From the project folder, create a private link for the extension, then start the server. For [web or CLI access](#other-clients) alone, skip the first command.

```sh
uv run 0xtagger keys create laptop --role writer --link
uv run 0xtagger serve
```

[Connect the extension](#connect-the-extension) with the printed link. Create a link only once per browser profile. If the server is already running, use a second terminal for the first command.

The server listens on `127.0.0.1:8712`. Leave the terminal open. Stop with Ctrl+C and restart with `uv run 0xtagger serve`.

You can also run the server with [Python 3.10+ without uv](docs/server.md#python-without-uv) or [Docker Compose](#docker-compose).

## Private VPS

Keep port 8712 private. On your laptop, open an [SSH tunnel](https://man.openbsd.org/ssh.1#L). Replace `user@your-vps` with your SSH destination.

```sh
ssh -o ExitOnForwardFailure=yes -L 127.0.0.1:8712:127.0.0.1:8712 user@your-vps
```

In that SSH session, [clone the project](#clone-the-project) on the VPS and [start the server with uv](#private-server). Keep the session open while you use the book. To reconnect, reopen the tunnel and run `uv run 0xtagger serve` from the VPS checkout.

### Docker Compose

Compose is optional. It keeps the server running after you disconnect and stores the book in a [separate volume](docs/server.md#where-the-book-lives). On a Linux host with [Docker Engine 28+](https://docs.docker.com/engine/network/port-publishing/) and [Docker Compose](https://docs.docker.com/compose/install/linux/) v2.20.2 or newer, run these commands from the VPS checkout.

```sh
docker compose up -d --build --wait
docker compose exec book 0xtagger keys create laptop --role writer --link
```

[Connect the extension](#connect-the-extension) while SSH is open. Use the same SSH command to reconnect, or set up [private HTTPS](docs/server.md#private-https).

## Connect the extension

1. Choose **Connect to a server** in the popup or the book menu.
2. Paste the full private link, check the destination and click **Connect**. Approve access to your server when prompted.
3. The server opens as a separate book. If it’s empty, **Copy** brings over your existing addresses and keeps the original intact.

Treat the link like a password. Use it only in the connection prompt. Choose a unique key name per client. For private HTTPS, put the book URL after `--link`.

## Other clients

- **Web** — Open [the local book](http://127.0.0.1:8712/) with the server or tunnel running. **Need a key?** shows the command for a separate web key.
- **Phone** — Set up [private HTTPS](docs/server.md#private-https) and [open the book on your phone](docs/mobile.md).
- **CLI and agents** — [Connect once](docs/cli.md#connect-once) with a dedicated reader or writer link.

[Troubleshooting](docs/server.md#troubleshooting) · [Backups and restore](docs/server.md#backups) · [Updates](docs/server.md#updates)
