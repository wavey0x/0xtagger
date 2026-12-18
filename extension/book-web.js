import { startBook } from './book.js';
import { createStore } from './store.js';
import { $, dismissDialog } from './ui.js';
import { CLOSE_ICON, INSTALL_ICON, MORE_ICON, SHARE_ICON } from './icons.js';

// This page is a view of this server, never another place to keep a book.
const url = new URL('./', location.href).href.replace(/\/$/, '');
if (location.hash) history.replaceState(null, '', location.pathname + location.search);
const touch = matchMedia('(pointer: coarse)');
const install = $('#install-app');
const standalone = matchMedia('(display-mode: standalone)');
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const android = /Android/.test(navigator.userAgent);
let prompt;
let installed = false;
function offerInstall() {
  install.hidden = !window.isSecureContext || installed || standalone.matches || navigator.standalone ||
    !(ios || android || prompt && touch.matches);
}
install.insertAdjacentHTML('afterbegin', INSTALL_ICON);
standalone.addEventListener('change', offerInstall);
window.addEventListener('appinstalled', () => { installed = true; prompt = null; offerInstall(); });
window.addEventListener('beforeinstallprompt', event => {
  if (!android && !touch.matches) return;
  event.preventDefault();
  prompt = event;
  offerInstall();
});
offerInstall();
const instructions = $('#install-dialog');
const closeInstall = () => instructions.close();
dismissDialog(instructions, closeInstall);
instructions.querySelector('button').innerHTML = CLOSE_ICON;
instructions.querySelector('button').onclick = closeInstall;
install.onclick = async () => {
  $('#options-dialog').close();
  if (prompt) {
    const event = prompt;
    prompt = null;
    try {
      await event.prompt();
      if ((await event.userChoice).outcome === 'accepted') installed = true;
      offerInstall();
      return;
    } catch { /* The browser may have withdrawn its prompt. */ }
  }
  instructions.querySelector('ol').innerHTML = ios
    ? `<li>Open Safari’s page menu and tap ${SHARE_ICON} <strong>Share</strong>.</li>
       <li>Choose ${INSTALL_ICON} <strong>Add to Home Screen</strong>. Tap <strong>View More</strong> if needed.</li>
       <li>Keep <strong>Open as Web App</strong> on and tap <strong>Add</strong>.</li>`
    : `<li>In Chrome, tap ${MORE_ICON} <strong>More</strong>.</li>
       <li>Choose <strong>Install and create shortcut</strong> or <strong>Add to Home screen</strong>.</li>
       <li>Tap <strong>Install</strong>.</li>`;
  instructions.showModal();
};

const form = $('#unlock');
const field = form.elements.key;
const errorText = $('#unlock-error');
const count = $('#key-count');
// book_keys.issue encodes 32 bytes as unpadded base64url. Never truncate a
// longer paste to fit or send unrelated clipboard contents to the server.
const keyLength = 43;
function keyProblem(key) {
  if (/^https?:\/\//i.test(key)) return `That’s a link. Paste just the ${keyLength}-character book key.`;
  if (key.length !== keyLength) return `Expected ${keyLength} characters, got ${key.length}. Copy the full book key.`;
  if (!/^[A-Za-z0-9_-]+$/.test(key)) return 'Unexpected characters. Copy the book key again without spaces or quotes.';
  return '';
}
$('#book-host').textContent = location.host;
field.oninput = () => {
  const length = field.value.trim().length;
  count.textContent = length ? `${length} / ${keyLength}` : '';
  field.removeAttribute('aria-invalid');
  errorText.textContent = '';
};
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (form.elements.open.disabled) return;
  const key = field.value.trim();
  field.value = '';
  count.textContent = '';
  const problem = keyProblem(key);
  if (problem) {
    errorText.textContent = problem;
    field.setAttribute('aria-invalid', 'true');
    field.focus();
    return;
  }
  form.elements.open.disabled = true;
  form.elements.open.textContent = 'Opening…';
  errorText.textContent = '';
  try {
    await openBook(key);
    $('#book-options').append(install);
    $('#welcome').remove();
  } catch (error) {
    errorText.textContent = error.message;
    form.elements.open.disabled = false;
    form.elements.open.textContent = 'Open book';
    field.focus();
  }
});

if (window.isSecureContext) {
  // Older hosted tabs mirrored the book to this origin. Extension storage has its own origin.
  try {
    const cleanup = indexedDB.deleteDatabase('0xtagger');
    cleanup.onblocked = () => {
      errorText.textContent = 'Close older address-book tabs to clear their saved copy.';
    };
    await new Promise((resolve, reject) => {
      cleanup.onsuccess = resolve;
      cleanup.onerror = () => reject(cleanup.error);
    });
    errorText.textContent = '';
  } catch {
    errorText.textContent = 'Browser storage is unavailable. Clear this site’s saved data to remove any old copy.';
  }
  form.elements.open.disabled = false;
  if (!touch.matches) field.focus();
} else {
  field.disabled = true;
  form.elements.open.disabled = true;
  errorText.textContent = 'Open this book over HTTPS or on localhost.';
}

async function openBook(token) {
  let announce = () => {};
  const store = createStore({
    hostedBook: { url, token },
    notify: state => announce(state),
  });

  await store.init();
  await store.refresh();
  if (store.state().error) throw new Error(store.state().error);
  await startBook({
    async rpc(message) {
      if (message.type === 'State') return { state: store.state() };
      if (message.type === 'BookURL') return { url: store.bookURL(message.book) };
      if (message.type === 'Refresh') return store.refresh();
      if (message.type === 'Save') return store.save(message.draft);
      if (message.type === 'Import') return store.merge(message.records, message.book);
      throw new Error('This page opens the book kept by this server.');
    },
    watchBook: (_held, render) => { announce = render; },
  });

  // Reloading releases the in-memory session and returns to the key prompt.
  const lock = $('#lock');
  lock.hidden = false;
  lock.onclick = () => {
    $('.book').hidden = true;
    location.reload();
  };
  const sync = force => {
    if (!document.hidden) (force ? store.refresh() : store.sync()).catch(() => {});
  };
  document.addEventListener('visibilitychange', () => sync(false));
  window.addEventListener('online', () => sync(true));
  setInterval(() => sync(false), 60000);
}
