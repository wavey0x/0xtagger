---
name: 0xtagger
description: Look up and maintain Ethereum address labels in a configured 0xtagger book, adding established names or applying user-requested corrections.
---

# 0xtagger

Use the configured CLI. It supplies its named book key internally. A reader may look up labels. Only a writer may change the book. Never use the browser, inspect/pass tokens, construct ad-hoc API requests, or start `serve` for lookups. Labels are personal notes, not identity proof. Disclose only needed addresses and labels.

## Look up

Pass full addresses; use `--chain ID` for one network, `--find TEXT` to search tags, and `--json` for structured output.

```sh
0xtagger lookup ADDRESS --chain 1 --json
0xtagger lookup --find TEXT
```

The first tag is preferred. Other tags are aliases. The source records where a tag came from and does not verify it.

Only exit `0` can establish that a tag is absent. Exit `1` means invalid input or a local setup error. If there is no saved CLI connection, the lookup never reached the server. Tell the user to run `0xtagger connect` in a private terminal and keep the link out of chat. Exit `2` means the book is unavailable. On an authentication failure, report it and stop.

## Write names

On a reader installation, suggest corrections in the response. A 403 means the key is read-only. Do not retry with a different key, host, tool, or route.

`add` creates records or appends aliases, keeping the preferred name. Add user-requested names or durable, useful names and aliases established by investigation. Skip guesses; write nothing if none qualify.

For user-requested corrections, `rename` replaces the primary name, preserving other aliases and source. Existing aliases promote without duplication. The record must exist in the exact scope.

```sh
0xtagger add 'ADDRESS=Established name'
0xtagger rename 'ADDRESS=Corrected name' 'OTHER_ADDRESS=Another name' --json
```

Both accept batches and `--file PATH` (`ADDRESS=Name` per line); rename takes one name/address. Concurrent edits reject the whole rename batch: look up and review before retrying.

Default to all networks: omit scope flags, or use `--global`. Use `--chain ID` when the user requests a network-specific label. For corrections, look up the existing record and pass its chain when it is scoped to one network. Writes affect exactly that scope; existing overrides remain.

Write exits: `1` means invalid input, missing rename targets, or configuration; `2` means failure or conflict; `3` from `add` names capacity omissions, not an outage. In JSON, `unconfirmed: false` on an error means the write was refused. With `unconfirmed: true`, it may have landed. Do not retry blindly. Report only confirmed results or known omissions.

## Descriptions

Add an optional description only when it provides material utility beyond the tags: an investigated wallet's role, a useful relationship, or an attribution caveat. Keep it brief and evidence-based. Omit it for simple token names, obvious contract labels, or restatements of the name. Keep full research and transaction lists outside the book. Preserve existing descriptions during unrelated name changes.

Use `0xtagger describe ADDRESS 'Useful context'` to set a description on an existing record; pass `''` to clear it. Scope flags work as for names. `lookup --json` includes saved descriptions. Description writes check the record version; on a conflict, look up and review before retrying. Do not squeeze context into aliases or bypass the CLI.
