# Development

The extension runs directly from `extension/`. Node and the test browser are development tools. See [Setup](../INSTALL.md) for ordinary use.

## Checks

Use `--dev` for the Python test suite. Running the server with `uv run 0xtagger serve` skips test dependencies.

```sh
uv run --locked --dev pytest -q
npm ci
npm run browser:install
npm test
npm run test:browser
```

On Linux, run `npx playwright install-deps chromium` before installing the browser. The installer pins Chrome for Testing in the ignored `node_modules` cache and checks the download hash. Browser launches fail if that build is missing. Tests use disposable books and profiles, loopback fixtures and extension pages.

## Extension assets

`npm run screenshots` reproduces the README examples using sample data and the real extension. After changing colors in `extension/colors.js` or the mark in `extension/icons.js`, run `npm run assets` to regenerate the shared stylesheet and icons. Reload the extension, then refresh enabled websites.

## Book data

Keep one current format. Native JSON exports wrap the rows in `{"records": [...]}`. Each row names its `address`, `scope` (`global` or `eip155:<chain ID>`) and `tags`. Exports include optional source and description fields. Record versions stay in the original book.

Record operations use `/tags`. GET reads the book, PUT applies version-checked edits in one transaction, and POST appends names. Record versions guard concurrent edits. The book’s ETag supports conditional reads.

An editor saves all changed networks for one wallet together. An empty tag list deletes that network's record. The extension worker broadcasts the changed lists. A view applies them only if it holds the preceding revision of that book. Otherwise it reloads the book. Website messages omit descriptions.

IndexedDB stores each server book's ETag with its cached rows. The worker clears that ETag before a partial write. Only a complete server snapshot can establish a new one. The separate revision counter orders local changes across all books.

The hosted app can create and forget a remembered sign-in with POST and DELETE on `/tags/session`. A session requires both the book-specific `X-0xtagger-Session` header and its HttpOnly cookie. Keep these endpoints under the same proxy prefix. Extension and CLI requests use bearer keys.

The installed app checks the public shell with a credential-free `HEAD` request to the book root. Its ETag covers the rendered HTML and the contents of every file in `WEB_ASSETS`. Scripts and styles share a directory named after that digest so relative imports get fresh URLs together. Keep the list complete and preserve the root ETag through the proxy. The separate `/tags` ETag tracks changes to records.

## Packaging

`uv build` creates the source distribution and Python wheel under `dist/`. The wheel includes the web book. The Compose build installs the locked runtime dependencies and a non-editable copy of the package in a separate build stage.

For an extension-only archive from a committed tree, run the following from the repository root.

```sh
git archive --format=zip --output=0xtagger-extension.zip HEAD extension LICENSE \
  ':!extension/book-web.js' ':!extension/book.webmanifest' \
  ':!extension/icons/app-*.png' ':!extension/icons/touch-*.png'
```

Extract the ZIP and choose the `extension` folder in **Load unpacked**. The public manifest key keeps the extension ID stable. Keep the package and manifest versions at `1` during development.
