# Address book on your phone

Open your server book in a mobile browser or add it to your Home Screen. Edits go straight to the book you use on desktop. The mobile app works on its own, without the browser extension.

<p><img src="images/address-book-mobile.png" width="320" alt="Search and copy controls in a sample address book"> <img src="images/address-book-qr.png" width="320" alt="A sample wallet with its network, full address and QR code"></p>

## Open your book

1. Choose **Open on phone** in the desktop address book and scan the code with your camera, or open the book’s HTTPS URL directly. The code contains only the URL.
2. At **Book key**, paste or autofill your [web key](#first-web-sign-in). On a private device, choose **Keep me signed in for 30 days** and tap **Open book**. Leave it off on a shared device.

Your phone needs [private HTTPS access](server.md#private-https) to the server. On a phone, `localhost` points to the phone itself. Books saved only in the extension stay in that browser.

## Add to Home Screen

Choose **Add to Home Screen** on the key screen or under **More options** (•••) in the book.

- **iPhone or iPad** — In Safari, tap **Share** in the page menu or toolbar. Choose **Add to Home Screen** under **View More** if necessary. Leave **Open as Web App** on if shown and tap **Add**.
- **Android** — Accept the install prompt, or use Chrome’s **More** menu and choose **Add to Home screen** or **Install**.

Open the new icon and sign in there once. **Keep me signed in** starts checked in the installed app. Anyone who can open the app on your unlocked device can use the book with your permissions. Tap **Lock address book** to forget that sign-in. The browser and Home Screen app may have separate sign-ins.

## Automatic updates

Keep your existing Home Screen icon. A fresh launch loads the current app from your server. A running app checks for changes when you return, when the network reconnects and once a minute while it’s visible and idle. A remembered sign-in carries over.

The app waits while you’re editing, searching or reviewing an import. A one-time visit gets the update when you lock or reopen the book. If the app was already running before automatic updates were introduced, fully close it and open the same icon once.

## Look up and share

Search by name or tap the clipboard to look up a copied address. Tap a shortened address to check all 42 characters and its source. Use the copy button for the full checksum, or tap the QR button to show a scannable code and the system share action where available. Both share just the address. Check the network separately.

Writers can tap a name to edit its tags or paste a new address and choose a network before adding tags.

The app needs the server to open and save. An open book stays searchable through an outage. If reopening fails, reconnect and tap **Try again**. The app keeps no offline copy of the records. Locking the book leaves your password manager and exported files alone.

## First web sign-in

Save the 43-character book key as the password for the book’s HTTPS address. If you paste it by hand, check for **43 / 43** before tapping **Open book**. A shorter count can mean you copied the account name. Only the server can confirm whether a complete key belongs to this book.

Already use the web book? You’re set. Otherwise, issue one web key on your server with the command for your installation.

| Installation | Command |
| --- | --- |
| uv | `uv run 0xtagger keys create web --role writer` |
| Docker | `docker compose exec book 0xtagger keys create web --role writer` |

Choose `--role reader` for lookup, sharing and export only. A key grants the same access in every browser that uses it. You can issue a separate key named `phone` if you want different permissions or independent revocation.
