# Setup

0xtagger is a Python helper and an unpacked Chrome/Brave extension. The helper owns a SQLite book; the extension caches each connected API separately. Normal use requires no Node installation or application build.

## Run on your laptop

Use Python 3.10+ and [uv](https://docs.astral.sh/uv/getting-started/installation/):

```sh
git clone https://github.com/wavey0x/0xtagger.git
cd 0xtagger
uv run 0xtagger serve
```

The first run creates `~/.local/share/0xtagger/tags.sqlite3` with no keys. The helper listens on `http://127.0.0.1:8712`. Leave it running or start the same command through your operating system's login-service facility.

Without uv:

```sh
python3 -m venv .venv
.venv/bin/pip install .
.venv/bin/0xtagger serve
```

On Windows, use `.venv\Scripts\pip` and `.venv\Scripts\0xtagger serve`.

## Load the extension

Open `brave://extensions` or `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select this repository's **extension** folder. Do not load the repository root. Chrome 125 or newer is required. Pin 0xtagger to the toolbar.

0xtagger starts with one address book kept on this device. There is nothing to connect and nothing to configure.

Open 0xtagger on a website and turn on the switch beside its hostname. Approve Chrome or Brave's site access prompt if it appears. The switch remembers whether you want tags on that site. Turning it off restores the original page and leaves the browser permission in place.

The line below the hostname reports what 0xtagger found in the main page. It counts each address once per network, even when several rows show the same wallet. Embedded frames are excluded from the count. If the page has addresses but no matching tags, check the active book at the bottom of the popup. If tagging pauses, try **Retry** or follow the reload instructions.

Search by tag or paste a full `0x` address. Use **Results** or Escape to go back after choosing a match. In the popup editor, **Save** or Enter writes the changes. **Cancel**, × and Escape close the editor without saving. **Appearance** previews tag styling for all sites. **Open book** opens the full address book for browsing, bulk work, importing and exporting.

On a website, click the purple tag glyph beside an address to edit its tags. The first tag is the default. Use + to append another and Alt with the arrow keys to reorder. In this inline editor, Enter or clicking away saves the draft. Escape discards it. The eye switch temporarily reveals the website's original presentation for that wallet until you turn it back on, refresh, navigate or switch books.

The network beside each tag determines where it applies. New tags default to **All networks**, including names suggested by a website. Existing tags keep their saved scope. The popup and full-page book can choose a network for new tags. Removing a network override reveals global tags.

## Keep a book on a server

A book on a server can be reached from more than one device. Run the helper on your machine, or on a remote one behind an HTTPS reverse proxy:

```sh
uv run 0xtagger serve
```

For example, configure Caddy to forward to the helper's loopback listener:

```caddyfile
tags.example.com {
    reverse_proxy 127.0.0.1:8712
}
```

Use a reachable hostname and valid certificate. If serving under a path, strip the path prefix at the proxy. Requests reject redirects, so use the API's final URL.

### Issue and revoke keys

Run key administration locally as the account that owns the book. For a custom installation, pass `--data-dir DIRECTORY` immediately after `keys`.

```sh
0xtagger keys create my-extension --role writer --connect-url https://tags.example.com
0xtagger keys create investigator --role reader
0xtagger keys list
0xtagger keys revoke investigator
```

Creation prints the secret once, as a raw key or a private connection link. Deliver it directly to its client. Listing shows names and roles. Revocation takes effect on the next request. Each reader can download the entire book, including descriptions. Writers can also add, edit, import and delete records. Key administration requires local database access.

For the extension, open the address book menu, choose **Connect to a server**, and paste it. The book is named for where it is kept — **Local server** for one on this machine, the hostname otherwise — and can be renamed in its own row afterwards. A server that is already one of your books opens rather than being added twice. The key travels in the link's fragment, which your browser never sends to the server, and the field is cleared as soon as it has been used. Keep the line private.

Connecting and copying are separate: a book opens as it is. If it is empty and the previous book was not, its empty view offers to copy those addresses. The copy is the same single transaction a file import gets.

Books are separate and switching between them changes neither, so the book on your device stays exactly as it was while you use one kept on a server. A book is renamed in its own row in the list: hover it and click the pencil, or press F2 with the row focused. The trash button beside the book name removes the book that is open — removing one kept on a server only forgets it here, while removing one kept on this device deletes its addresses. **Import** in the full-page book carries addresses from an exported file into the book that is open.

For a book kept on a server, sync is a read-only snapshot pull, asked for where you are about to look at the book: opening the popup, switching to it, a page coming back to the front, opening an editor, and startup — at most once a minute however many of those arrive together, plus a five-minute backstop and the manual refresh. The pull is conditional, so a book that has not changed answers in a few hundred bytes and nothing downstream is told anything. A book kept on this device is never pulled, since nothing else writes it. Failed pulls keep the previous copy. An explicit save is the only operation that changes a book; saving to a server book needs that server. Conflicting or failed saves preserve the draft. A confirmed import travels in one atomic request, with a limit of 5,000 changes.

## Browse privately through Tailscale

Keep the helper on loopback and forward a private HTTPS path to it:

```sh
tailscale serve --bg --https=443 --set-path=/0xtagger/ http://127.0.0.1:8712
```

Open the ordinary book URL and enter a dedicated key saved in your password manager. The hosted page keeps the key and records in tab memory. Reloading clears both and asks for the key again. An open tab can search its last snapshot through an outage. Tailscale grants control network reachability. The API checks the book key on every request for records and requires a writer key on every mutation, through every route.

## Look an address up from the terminal

`0xtagger lookup` prints what your own book calls an address and writes nothing.
Reads require a reader or writer key.

```sh
0xtagger lookup 0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984
0xtagger lookup --file addresses.txt      # one or more per line, # comments skipped
0xtagger lookup --find gauge              # search the tags instead
0xtagger lookup 0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984 --chain 1   # prefer this chain's tag
0xtagger lookup 0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984 --json      # machine-readable
```

Install it so it runs from anywhere, then tell it where your book is:

```sh
uv tool install --editable .
mkdir -p ~/.config/0xtagger
echo '{"book_url": "https://machine.your-tailnet.ts.net/0xtagger"}' > ~/.config/0xtagger/config.json
```

There is no default book: a book is personal, and the URL belongs on the
machine rather than in the checkout. `OXTAGGER_BOOK_URL` overrides the file.
Remote books require HTTPS. Install the client's issued key in `~/.config/0xtagger/key` (mode 0600). For a systemd service use `LoadCredential=0xtagger-key:/path/to/private/key`. When systemd supplies a credentials directory the CLI reads the key there. It sends the key directly to the configured API over HTTPS and refuses redirects.

## Record a name from the terminal

`0xtagger add` records strong names the work established. It creates a record
when that address and scope are new, or appends distinct tags to an existing
record. The existing first tag stays the displayed name; nothing is replaced
or deleted.

```sh
0xtagger add '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984=UNI Token'
0xtagger add '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984=UNI Token' '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984=Uniswap Token'
0xtagger add --chain 1 --file identities.txt   # `ADDRESS Tag` per line, # comments skipped
0xtagger add --global '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045=vitalik.eth'
```

Names default to all networks; `--global` makes that choice explicit.
Use `--chain ID` to limit a name to one network. Existing scoped records keep
their scope; pass that chain when renaming one. One invocation carries one
scope; run it again for another. The whole batch is checked before anything
is sent and normally lands in one atomic
request. Repeated addresses collect tags in the order given. If only a global
record exists, a chain addition creates a more specific record that becomes the
displayed name on that chain. `Agent` is recorded as the source only
when a new record is created; an existing record keeps its original source.

The same client key is used for reads and writes. The API returns 403 if a reader requests a change.

Exit `0` means every requested tag is present, newly added or already held.
Exit `1` is bad input or local configuration. Exit `2` is a server, credential,
transport, or reply failure. In JSON, a rejected write reports an error and
`unconfirmed: false`. A lost or inconclusive reply reports `unconfirmed: true`
because the write may have landed. Exit `3` means the output names tags that could not be added
because a record is full. On a capacity refusal, the server writes none of the
batch; the command excludes the full records and tries the rest once. A
capacity omission is known and is never reported as an existing tag.

## Correct a name from the terminal

`0xtagger rename` replaces an existing record's first tag, removing the old
primary name and preserving other aliases and the original source. If the new
name is already an alias, it is promoted without duplication.

```sh
0xtagger rename --global '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045=Vitalik' --json
0xtagger rename --chain 1 --file corrections.txt   # one ADDRESS=Name per line
```

Use the same credentials and explicit scope as `add`. Each address must already
have a record in that exact scope; `rename` never falls back to another network
or creates a record. A global rename leaves network overrides intact. Other
addresses are untouched, and names already matching require no write.

Renames travel in one version-checked API batch. A concurrent edit rejects the
whole batch; look up and review the current names before trying again. Exit `0`
confirms the requested names, `1` means invalid input, missing targets, or local
configuration, and `2` means a read/write failure or conflict. An unconfirmed
write may have landed: do not retry blindly.

## Describe a researched wallet

In the full-page address book, open a record and expand **Add description**.
Descriptions are optional plain text, limited to 1,024 characters, and belong to
the network shown beside the field. Use them when context adds value beyond a
name; straightforward token labels usually need none.

```sh
0xtagger describe ADDRESS 'Funding wallet; attribution remains tentative.' --chain 1 --json
0xtagger describe ADDRESS '' --chain 1   # clear the description
```

The record must already exist in that exact scope. Scope flags and credentials
work as for names, and writes use the record's version. A conflict needs a fresh
lookup and review; an unconfirmed write must not be retried blindly. Saved
descriptions appear in `lookup --json`, exports, imports, and book copies.
Adding or renaming tags preserves them. Removing a record's final tag deletes
its description too. Imports continue to skip records already in the book.

Descriptions are available in 0xtagger's own views and API, and are never sent
to website tabs. They do not change website labels or tag search.

## Data and backups

Choose a different port or data directory:

```sh
uv run 0xtagger serve --port 8713 --data-dir /path/to/book
```

`OXTAGGER_DATA_DIR` sets the default directory for both `serve` and `keys`. Keep the book and client key files outside the checkout.

In the browser, records live in the extension's IndexedDB database, keyed by book, network scope and address; the books themselves — their names, where each is kept, and any access keys — live in extension storage restricted to trusted contexts. The `unlimitedStorage` permission is what keeps that database exempt from being evicted under storage pressure, so do not remove it as redundant.

**Export book** on the full-page view downloads the selected book's records without credentials. For a complete server backup, stop the helper and copy `tags.sqlite3`, which includes the key verifiers. Restoring an older snapshot also restores its key permissions: review the key list and revocations before reopening access. Restore the database to that installation's data directory before restarting. Switching APIs does not transfer or merge data.

## Updates and privacy

This is an unpacked development extension. After editing or pulling its code, reload 0xtagger on the extensions page and refresh enabled websites. The manifest pins a public `key`, so the extension keeps one id — `odmejkpnlpbgpbohiejgiappnlohlgbj` — and therefore its stored books, wherever the checkout sits. Moving the folder still needs a **Load unpacked** from the new location, but nothing is lost when you do. Restart the helper when its Python code changes. Address-book sync is independent of code reloads.

Displayed tags are part of the website's DOM and readable by that website. Credentials remain in trusted extension storage. A website's own stored address book is read only in response to **Import names from Safe** in the popup, through that site's adapter, and the names it returns are reviewed in the address-book tab before anything is written; nothing is read while you browse, and a website can neither start an import nor learn what your book already holds. Etherscan-family explorers and Safe have dedicated adapters; other enabled sites use full-address detection. Embedded views on the enabled website's own origin are included, such as Etherscan's token-transfer tabs; frames from other origins remain untouched. Inputs, signing controls, unresolved abbreviations, and ambiguous addresses are skipped. An inconsistent site integration pauses tagging and offers Retry in the popup.

## Development checks

```sh
uv sync --locked
npm ci
npm run browser:install
uv run pytest -q
npm test
npm run test:browser
```

On Linux, run `npx playwright install-deps chromium` before `npm run browser:install`. The browser installer pins a patched Chrome for Testing build in the ignored `node_modules` cache and checks its download hash. Browser launches fail if it is missing; they never fall back to Playwright's older bundled Chromium. Tests use disposable books and browser profiles and navigate only to loopback fixtures and extension pages. Use an updated browser in an isolated environment for agent visits to untrusted websites.

`npm run screenshots` reproduces the README examples using sample data and the actual extension. All extension colors live in `extension/colors.js`, including the light/dark palettes, accent tints, and toolbar states. After changing that palette or the mark in `extension/icons.js`, run `npm run assets` to regenerate the shared stylesheet, wordmark SVG, and toolbar PNGs, then reload the extension.

The app is in active development. Prefer hard cutovers over migrations and compatibility layers; see [AGENTS.md](AGENTS.md).
