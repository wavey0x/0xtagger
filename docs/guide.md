# Using 0xtagger

Your active book appears at the bottom of the popup and beside the logo in the full book. **My tags** starts in this browser profile. Open the book menu to rename it, add another device book or [connect a server](../INSTALL.md#connect-the-extension).

## Tag a website

On a website you trust, open 0xtagger and turn on the switch beside its hostname. Approve site access when asked. Turning the switch off restores the page. To revoke the browser permission too, use the extension's site access settings.

Click the purple tag beside an address. The eye switch shows the site's original address until you turn it back on, refresh, navigate or switch books. **Appearance** previews tag styles on both light and dark sites.

The popup counts each address once per network on the main page. It excludes frames. If wallets appear without matching tags, check the active book and network. If tagging pauses, try **Retry** or follow the reload instructions.

Etherscan and Safe have dedicated adapters. Other enabled sites can show tags next to full addresses. 0xtagger skips inputs, signing controls, unresolved abbreviations and ambiguous addresses. It can tag embedded pages from the same origin, such as Etherscan's token-transfer tabs.

## Find a wallet

Search for a tag or alias, or paste a full `0x` address. The popup groups matches by wallet. Select one to see its names by network. **Open book** carries your search into the full book, where you can also filter by network and source.

| Action | Shortcut |
| --- | --- |
| Focus search in the full book | `/` |
| Move through matches | ↑ and ↓ |
| Open the highlighted result or start tagging a pasted address | Enter |
| Copy the full checksummed address with no text selected | ⌘ C or Ctrl C |
| Return to search from a result, or clear a query | Escape |

On a small screen, tap a shortened address to see every digit. The copy button copies the full address.

## Edit tags

The first tag is the name shown on websites. Use **Add tag** or Shift + Enter to add another. Drag the handles or use Alt + ↑ or ↓ to reorder names on the same network. New tags apply to **All networks** by default. A network-specific name takes precedence on that network. Removing it reveals the all-networks name.

**Save** or Enter writes your changes. When adding several names, Enter on each new line saves and opens another line. Use ⌘ Enter or Ctrl Enter to save and finish. In the popup, × discards a draft. In the book and on websites, clicking away or using the checkmark saves an edited draft. **Cancel** and Escape discard it.

Moving a tag between networks saves both lists together. If someone edited either list, the move pauses for review and your draft stays open.

In the full book, expand **Add description** to save up to 1,024 characters of plain text for that address and network. Descriptions travel with exports, copies and imports. Renaming a tag preserves the description. Website tabs never receive it.

**Remove all tags** in the book marks the address for removal across networks, including its descriptions. In any editor, removing the last name changes **Save** to **Remove**. Use **Undo** to restore a line, **Cancel** to keep everything or **Remove** to confirm. Clicking away keeps the address.

## Import and export

Use **Import** or drop a 0xtagger JSON file or a Safe CSV onto the book. On small screens, look under **More options**.

Save CSV files as UTF-8. Safe address books use the header `address,name,chainId`. Leave the third column blank for all networks. Signer exports have two columns, address and name, with no header. Quote names containing commas.

If every row applies to all networks, you can pick a specific network. Uncheck names to leave them out. **Select all** covers every review page. Imports keep existing records.

On an enabled Safe page, choose **Import names from Safe** in the popup to request its saved names. Review them in the book before saving. The extension reads Safe's saved book only on request.

**Export** downloads all records in the selected book, including descriptions and records hidden by a filter. The file contains no keys. Keep it private. For a backup with key permissions, see [server backups](server.md#backups).

## Switch and remove books

Connecting opens a separate book. If a writable book opens empty, it offers to copy the previous book's records. Copying is explicit and leaves the original intact. To move selected names into a populated book, export the source, switch books and import the file.

The pencil next to a book or F2 on its name renames it. With more than one book, **Remove this book** appears in the full book's menu. Removing a server book forgets its connection and cached records in this profile. Deleting a device book requires typing its name and permanently deletes its addresses.

## What stays private

- **Device book.** Records stay in this profile's IndexedDB. Extension storage holds names, settings and server keys, restricted to trusted extension views. The unlimited storage permission protects the book from automatic eviction under storage pressure.
- **Server book.** The extension keeps a local copy for lookups during outages. Changes require the server. Failed saves keep your draft. The separate hosted page holds records in memory. On a private device, you can [stay signed in for 30 days](mobile.md#open-your-book). **Lock address book** forgets that sign-in.
- **Enabled sites.** A site can read tags displayed on its pages. Disable tagging on sensitive sites. Never put secrets in tags or descriptions. Labels are personal notes and do not prove ownership of an address.
