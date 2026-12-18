import { $, dismissDialog } from './ui.js';
import { isLoopback, normalizeAPI } from './shared.js';
import { scopeName } from './networks.js';
import { CLOSE_ICON, COPY_ICON, PHONE_ICON, SHARE_ICON, confirmCopied, networkMark, resetCopy, walletMark } from './icons.js';
import { encodeQR } from './vendor/qr.js';

// Both codes are generated locally. A wallet shares *only* the displayed
// checksum. A phone gets the ordinary HTTPS page, never a connection link.
export function bookSharing(rpc, tell) {
  const dialog = $('#code-dialog');
  const phone = $('#phone');
  const value = $('#code-value');
  const copy = $('#copy-value');
  const share = $('#share-address');
  const note = dialog.querySelector('.message');
  const close = dialog.querySelector('.view-heading button');
  const network = $('#code-network');
  const qr = $('#qr');
  let active;
  let source;
  close.innerHTML = CLOSE_ICON;
  close.onclick = () => dialog.close();
  dismissDialog(dialog, close.onclick);
  phone.insertAdjacentHTML('afterbegin', PHONE_ICON);
  share.insertAdjacentHTML('afterbegin', SHARE_ICON);

  function show(text, wallet) {
    resetCopy(copy);
    note.textContent = '';
    copy.innerHTML = COPY_ICON + (wallet ? 'Copy address' : 'Copy link');
    share.hidden = !wallet || !navigator.share;
    $('#phone-hint').hidden = wallet;
    network.hidden = !wallet;
    value.textContent = text;
    value.classList.toggle('checksum', wallet);
    try {
      qr.innerHTML = encodeQR(text, 'svg', { border: 4 });
    } catch {
      qr.replaceChildren();
      note.textContent = 'QR code unavailable. Copy the value below instead.';
    }
    dialog.showModal();
  }

  phone.onclick = async () => {
    const book = active;
    try {
      const { url } = await rpc({ type: 'BookURL', book });
      if (book !== active || document.querySelector('dialog[open]')) return;
      const link = normalizeAPI(url) + '/';
      if (!canOpenOnPhone(new URL(link).hostname)) return;
      $('#code-mark').innerHTML = PHONE_ICON;
      $('#code-title').textContent = 'Open on phone';
      network.replaceChildren();
      source = null;
      show(link, false);
    } catch (error) { if (book === active) tell(error); }
  };

  copy.onclick = async () => {
    const text = value.textContent;
    try {
      await navigator.clipboard.writeText(text);
      if (!dialog.open || text !== value.textContent) return;
      confirmCopied(copy);
      copy.append('Copied');
      note.textContent = '';
    } catch {
      if (!dialog.open || text !== value.textContent) return;
      getSelection().selectAllChildren(value);
      note.textContent = 'Selected. Use Copy on your device.';
    }
  };
  share.onclick = async () => {
    const text = value.textContent;
    try { await navigator.share({ text }); }
    catch (error) {
      if (error.name !== 'AbortError' && dialog.open && text === value.textContent) {
        note.textContent = 'Sharing is unavailable. Try Copy address.';
      }
    }
  };

  function canOpenOnPhone(host) {
    return host && !isLoopback(host) && !host.endsWith('.localhost') && !host.startsWith('127.');
  }
  return {
    update(state) {
      // A switch, removal or changed label invalidates a scan in progress.
      if (dialog.open && (active !== state.activeBook || source && !source.isConnected)) dialog.close();
      active = state.activeBook;
      const current = state.books.find(book => book.id === active);
      phone.hidden = state.bookKind !== 'server' || !canOpenOnPhone(current?.where);
    },
    wallet(row, record, { display, seed }) {
      source = row;
      $('#code-mark').innerHTML = walletMark(seed);
      $('#code-title').textContent = record.tags[0];
      network.innerHTML = networkMark(record.scope);
      network.append(scopeName(record.scope));
      show(display, true);
    },
  };
}
