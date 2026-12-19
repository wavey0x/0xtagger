<h1 align="center">0xtagger</h1>
<p align="center">Your own address labels on Etherscan, Safe and other Ethereum sites.</p>
<p align="center"><a href="https://github.com/wavey0x/0xtagger/archive/refs/heads/main.zip">Download ZIP</a> · <a href="INSTALL.md">Setup</a> · <a href="docs/guide.md">User guide</a> · <a href="LICENSE">MIT</a></p>

![On Etherscan, saving “Swap bot” once labels the same address in three outgoing transfers and one incoming transfer.](docs/images/demo.gif)

## Get started

1. [Download the ZIP](https://github.com/wavey0x/0xtagger/archive/refs/heads/main.zip) and extract it somewhere permanent, or clone this repository.
2. Open `chrome://extensions` or `brave://extensions`. Turn on **Developer mode** → **Load unpacked** → choose the **`extension`** folder.
3. Pin 0xtagger. Open it on a site you trust, turn on the site switch and click the purple tag beside an address.

**My tags** lives in this browser profile. No account, build or server required. Enabled sites can read the tags you show on their pages.

Search by name or address, keep different names per network and import existing labels from Safe. **Open book** lets you edit descriptions, review imports and export your records.

[Popup](docs/images/popup-search.png) · [Editor](docs/images/editor.png) · [Address book](docs/images/address-book-light.png) · [Dark mode](docs/images/address-book-dark.png) · [Mobile](docs/mobile.md) · [Appearance](docs/images/popup-appearance.png)

## Optional private server

Share a book across your own devices, use the web app or give a CLI client its own key.

| Where | Start from the project folder |
| --- | --- |
| [Laptop with uv](INSTALL.md#laptop-server) | `uv run 0xtagger serve` |
| [Private VPS with Docker Compose](INSTALL.md#private-vps) | `docker compose up -d --build --wait` |

Both listen on the host's loopback interface. [Connect with a private link](INSTALL.md#connect-the-extension) and choose whether to copy your browser book.

[Web and phone](docs/server.md#phones-and-the-web-book) · [CLI and agents](docs/cli.md) · [Backups](docs/server.md#backups) · [Development](docs/development.md)
