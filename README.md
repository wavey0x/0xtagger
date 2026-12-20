<h1 align="center">0xtagger</h1>
<p align="center">Your own address labels on Etherscan, Safe and other Ethereum sites.</p>
<p align="center"><a href="INSTALL.md">Setup</a> · <a href="docs/guide.md">User guide</a> · <a href="docs/development.md">Development</a> · <a href="LICENSE">MIT</a></p>

![On Etherscan, saving “Swap bot” once labels the same address in three outgoing transfers and one incoming transfer.](docs/images/demo.gif)

## Get started

```sh
git clone https://github.com/wavey0x/0xtagger.git
cd 0xtagger
```

1. Open `chrome://extensions` or `brave://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the `extension` folder. Keep the clone in place.
3. Pin 0xtagger and enable it on a site you trust. Click a purple tag beside an address, type a name and press Enter.

Your browser stores **My tags** locally. No account, build or server required. Enabled sites can read the tags you show on their pages.

## Your address book

Search by name, alias or address in the popup. Choose **Open book** to add notes, set names by network, [import labels from Safe](docs/guide.md#import-and-export) or export your records.

<picture>
  <source media="(max-width: 600px)" srcset="docs/images/search-and-edit-narrow.png">
  <img src="docs/images/search-and-edit.png" alt="Searching for “operations” finds Operations Safe. Its Ethereum entry shows two aliases, Payroll and Contributors, and a note about monthly payments.">
</picture>

## Optional private server

Share a book across devices, [use it on your phone](docs/mobile.md) or [connect the CLI](docs/cli.md). The server stores your book in SQLite and runs without Docker.

On your laptop or [private VPS](INSTALL.md#private-vps), start the server from the project folder with [uv](https://docs.astral.sh/uv/getting-started/installation/).

```sh
uv run 0xtagger serve
```

The server listens on `127.0.0.1:8712`. [Create a private link](INSTALL.md#private-server) to connect the extension or [open the web book](docs/server.md#phones-and-the-web-book).
