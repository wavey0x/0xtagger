# Set up 0xtagger

Use just the [extension](#browser-only), or add a server on a [laptop](#laptop-server) or [private VPS](#private-vps). For web-only use, start a server, skip the extension key and [open the web book](#other-clients).

## Browser only

1. [Download and extract the ZIP](https://github.com/wavey0x/0xtagger/archive/refs/heads/main.zip) or clone the project. Keep the folder in place.
2. Open `chrome://extensions` or `brave://extensions` in a desktop browser based on Chrome 125 or newer.
3. Turn on **Developer mode**. Choose [**Load unpacked**](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) and select the **`extension`** folder containing `manifest.json`. Pin 0xtagger.
4. On a trusted site, open 0xtagger and enable the switch beside the hostname. Click a purple tag, type a name and press Enter. You can also paste a full `0x` address into the popup.

**My tags** stays in this browser profile. Enabled sites can read displayed tags. Use **Open book → Export** before removing the extension. To update, replace the files in place, click **Reload** on the extensions page and refresh your tabs.

[Using tags, importing and searching](docs/guide.md)

## Laptop server

Install [uv](https://docs.astral.sh/uv/getting-started/installation/). In the [extracted project](https://github.com/wavey0x/0xtagger/archive/refs/heads/main.zip) or Git checkout, run once.

```sh
uv run 0xtagger keys create laptop --role writer --link
uv run 0xtagger serve
```

[Connect the extension](#connect-the-extension) with the first command’s output. Leave the terminal open. Stop with Ctrl+C. To restart, run only `uv run 0xtagger serve`.

## Private VPS

Use a Linux host with Git, [Docker Engine 28+](https://docs.docker.com/engine/network/port-publishing/) and [Docker Compose](https://docs.docker.com/compose/install/linux/) v2.20.2 or newer. Keep port 8712 private.

On your laptop, open an [SSH tunnel](https://man.openbsd.org/ssh.1#L). Replace `user@your-vps` with your SSH destination.

```sh
ssh -o ExitOnForwardFailure=yes -L 127.0.0.1:8712:127.0.0.1:8712 user@your-vps
```

In that SSH session, set up the VPS.

```sh
git clone https://github.com/wavey0x/0xtagger.git
cd 0xtagger
docker compose up -d --build --wait
docker compose exec book 0xtagger keys create laptop --role writer --link
```

[Connect the extension](#connect-the-extension) while SSH is open. The server keeps running after you disconnect. Use the same SSH command to reconnect, or set up [private HTTPS](docs/server.md#private-https).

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
