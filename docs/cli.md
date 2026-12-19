# CLI and agents

The CLI uses a server book. For tags saved in the browser, [start a server](../INSTALL.md) and [copy the book](../INSTALL.md#connect-the-extension) first.

## Connect once

Install the CLI from the project folder with [uv](https://docs.astral.sh/uv/getting-started/installation/).

```sh
uv tool install .
```

Get a private link from the book owner or [create one](#create-a-cli-link) on your server. Run this command and paste the link at the hidden prompt.

```sh
0xtagger connect
```

The CLI checks the link before saving it and shows the record count. If the server is offline, start it or reopen the [SSH tunnel](../INSTALL.md#private-vps), then retry `0xtagger connect` with the same link.

To switch books or replace a key, use `0xtagger connect --replace`. Revoke an old key once its replacement works.

If your shell can’t find `0xtagger`, run `uv tool update-shell` and reopen the terminal.

### Create a CLI link

On the computer hosting the book, run one command from the project folder. Use a unique client name in place of `cli` if that name is taken.

| Server setup | Command |
| --- | --- |
| This laptop with the CLI installed | `0xtagger keys create cli --role reader --link` |
| Another host with uv | `uv run 0xtagger keys create cli --role reader --link` |
| Docker Compose | `docker compose exec book 0xtagger keys create cli --role reader --link` |

Readers can search and download the book. Use `--role writer` to allow edits. For [private HTTPS](server.md#private-https), put your book URL after `--link`.

## Agent access

For Codex, copy the [0xtagger skill folder](../skills/0xtagger) into `~/.codex/skills/` and start a new session. The skill uses the configured CLI. Keep keys out of prompts, instructions and the repository.

An agent running as your OS user uses your CLI connection. For independent read-only access, give it a separate account with its own reader key and no access to the server database, Docker daemon or writer credentials. A reader can see every record, including descriptions.

## Lookup

```sh
0xtagger lookup 0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984
0xtagger lookup --find gauge
0xtagger lookup --file addresses.txt
0xtagger lookup 0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984 --chain 1 --json
```

Lookup accepts multiple addresses, including several per line in a file. Blank lines and comments beginning with `#` are skipped. Use `--file -` for standard input. A chain lookup prefers the network-specific tag and falls back to the all-networks name. A book outage returns exit 2 without reporting any address as untagged.

## Add names

```sh
0xtagger add '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984=UNI Token'
0xtagger add '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984=Uniswap Token'
0xtagger add --chain 1 --file identities.txt
```

`add` appends distinct aliases in order and preserves existing primary names, descriptions and sources. New records have the source **Agent**. Each address and network holds up to 32 tags of 80 characters each.

For both `add` and `rename`, pass multiple `ADDRESS=Name` arguments or use a file with one `ADDRESS=Name` or `ADDRESS Name` per line. Blank lines and lines starting with `#` are skipped. One invocation covers one scope. The default is all networks (`--global`). Use `--chain ID` for a single network. A batch can change up to 5,000 records.

## Correct a name

```sh
0xtagger rename --global '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045=Vitalik' --json
0xtagger rename --chain 1 --file corrections.txt
```

`rename` replaces the primary name on an existing record in the exact scope. It promotes an existing alias without duplication, preserves other aliases and leaves other networks alone. Give one name per address. A concurrent edit rejects the whole batch. Look up the current records before trying again.

## Add context

```sh
0xtagger describe ADDRESS 'Funding wallet. Attribution remains tentative.' --chain 1 --json
0xtagger describe ADDRESS '' --chain 1
```

The second command clears the description. The record must exist in that exact scope. Descriptions are optional plain text up to 1,024 characters and appear in `lookup --json`. A conflicting save requires a fresh lookup.

## Exit codes

| Exit | Meaning |
| --- | --- |
| 0 | Success, including a lookup with no match |
| 1 | Invalid input, missing target or local configuration error |
| 2 | Server, connection, authentication, permission or conflict error |
| 3 | `add` lists tags omitted because a record is full |

The API refuses writes by readers. Use `--json` for structured lookup and write results. A rejected write reports `unconfirmed: false`. When `unconfirmed: true`, the write might have landed. Check the book before trying again. If a batch exceeds tag capacity, the server rejects it atomically. The CLI tries the unaffected records once and reports any omissions.

## Managed clients

`connect` saves one private link in `~/.config/0xtagger/private-link` (mode 0600 on Unix). `XDG_CONFIG_HOME` changes the parent directory. The CLI requires HTTPS outside loopback and refuses redirects.

For a systemd service, supply the URL with `OXTAGGER_BOOK_URL` and use `LoadCredential=0xtagger-key:/path/to/private/key` with a dedicated plain key. The URL and service credential are required together. The CLI never sends your interactive key to an override URL.
