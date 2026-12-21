import { startBook } from './book.js';
import { KEY_LENGTH, validKey } from './shared.js';
import { createStore } from './store.js';
import { $, dismissDialog, keyHelp, syncText } from './ui.js';
import { CLOSE_ICON, INSTALL_ICON, MORE_ICON, SHARE_ICON } from './icons.js';

// This page is a view of this server, never another place to keep a book.
const url = new URL('./', location.href).href.replace(/\/$/, '');
if (location.hash) history.replaceState(null, '', location.pathname + location.search);
const touch = matchMedia('(pointer: coarse)');
const install = $('#install-app');
const standalone = matchMedia('(display-mode: standalone)');
const homeScreen = () => standalone.matches || Boolean(navigator.standalone);
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const android = /Android/.test(navigator.userAgent);
let prompt;
let installed = false;
function offerInstall() {
  install.hidden = !window.isSecureContext || installed || homeScreen() ||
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
const remember = form.elements.remember;
const errorText = $('#unlock-error');
const count = $('#key-count');
const resume = $('#resume');
const retry = $('#retry-open');
const savedAt = '0xtagger:session:' + url;
let locking = false;

// A cold launch already gets fresh files. A suspended app can instead
// resume the very same document, including any unfinished work in it.
let canUpdate = () => !form.hidden && !field.disabled && !field.value && remember.checked;
function watchUpdates() {
  const current = $('meta[name="0xtagger-ui"]')?.content;
  if (!current) return;
  let checking = false;
  let lastUse = 0;
  const active = () => { lastUse = Date.now(); };
  for (const event of ['pointerdown', 'keydown', 'input', 'scroll']) {
    document.addEventListener(event, active, { capture: true, passive: true });
  }
  const idle = () => !locking && !document.hidden && Date.now() - lastUse >= 10000 &&
    !(touch.matches && document.activeElement?.matches('input, textarea, select')) &&
    !$('dialog[open], :popover-open, details[open]') && canUpdate();
  async function check() {
    if (checking || !idle()) return;
    checking = true;
    try {
      const response = await fetch(url + '/', {
        method: 'HEAD', cache: 'no-store', credentials: 'omit', mode: 'same-origin',
        redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      const tag = response.headers.get('ETag');
      // Someone might have opened the editor while the check was in flight.
      if (response.ok && /^"[0-9a-f]{64}"$/.test(tag) && tag !== `"${current}"` && idle()) {
        location.replace(url + '/');
      }
    } catch { /* Keep the open book usable through an outage. */ }
    finally { checking = false; }
  }
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', event => { if (event.persisted) check(); });
  window.addEventListener('online', check);
  setInterval(check, 60000);
}

// This handle is useless without the matching HttpOnly cookie. Keep it
// separate per book so Lock also works offline and across open tabs.
function remembered() {
  try {
    const handle = localStorage.getItem(savedAt);
    if (/^[0-9a-f]{32}$/.test(handle)) return handle;
  } catch { /* Storage may be disabled. A one-time sign-in still works. */ }
}
function sessionRequest(method, headers) {
  return fetch(url + '/tags/session', {
    method, headers, mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
    cache: 'no-store', signal: AbortSignal.timeout(5000), keepalive: method === 'DELETE',
  });
}
function forget(session) {
  if (!session) return;
  try {
    if (remembered() === session) localStorage.removeItem(savedAt);
  } catch { /* Still invalidate the server session if storage became unavailable. */ }
  sessionRequest('DELETE', { 'X-0xtagger-Session': session }).catch(() => {});
}
function lock(session) {
  if (locking) return;
  locking = true;
  document.body.hidden = true;
  forget(session);
  location.replace(url + '/');
}
function keyProblem(key) {
  if (!key) return 'Enter your book key.';
  if (/^https?:\/\//i.test(key)) return `That’s a link. Paste the ${KEY_LENGTH}-character book key created without --link.`;
  if (key.length !== KEY_LENGTH) return `Expected ${KEY_LENGTH} characters, got ${key.length}. Copy the full book key.`;
  if (!validKey(key)) return 'Unexpected characters. Copy the book key again without spaces or quotes.';
  return '';
}
keyHelp($('#web-help'), 'web');
$('#book-host').textContent = location.host;
field.oninput = () => {
  const length = field.value.trim().length;
  count.textContent = length ? `${length} / ${KEY_LENGTH}` : '';
  field.removeAttribute('aria-invalid');
  errorText.textContent = '';
};
function promptForKey(message = '') {
  resume.hidden = true;
  form.hidden = false;
  field.disabled = remember.disabled = form.elements.open.disabled = false;
  form.elements.open.textContent = 'Open book';
  errorText.textContent = message;
  if (!touch.matches) field.focus();
}

async function rememberKey(key) {
  let response;
  try {
    response = await sessionRequest('POST', {
      Authorization: `Bearer ${key}`, 'X-0xtagger-Session': 'create',
    });
  } catch { throw new Error('That server could not be reached.'); }
  if (response.status === 401) throw new Error('This book rejected the access key. Check that it belongs to this server.');
  const handle = response.ok && (await response.json()).handle;
  if (!/^[0-9a-f]{32}$/.test(handle)) throw new Error('Couldn’t save this sign-in. Try opening without staying signed in.');

  // Verify the cookie before remembering anything. Browsers that block
  // cookies or site storage can still open the book for this visit.
  let book;
  try { book = await connect({ session: handle }); }
  catch (error) {
    forget(handle);
    if (error.status === 401) return;
    throw error;
  }
  try { localStorage.setItem(savedAt, handle); }
  catch { forget(handle); return; }
  return { ...book, session: handle };
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (form.hidden || form.elements.open.disabled) return;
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
  field.disabled = remember.disabled = form.elements.open.disabled = true;
  form.elements.open.textContent = 'Opening…';
  errorText.textContent = '';
  try {
    const saved = remember.checked && await rememberKey(key);
    await showBook(saved || await connect({ token: key }));
    if (remember.checked && !saved) $('#message').textContent = 'Signed in for this visit only. This device could not remember your sign-in.';
  } catch (error) {
    promptForKey(error.message);
  }
});

async function reopen(session) {
  form.hidden = true;
  resume.hidden = false;
  retry.hidden = true;
  resume.querySelector('p').textContent = 'Opening book…';
  errorText.textContent = '';
  try {
    const book = await connect({ session });
    if (remembered() !== session) return lock(session);
    if (!locking) await showBook({ ...book, session });
  } catch (error) {
    if (error.status === 401) {
      forget(session);
      promptForKey(error.message);
    } else {
      // Keep the saved login through an outage. No offline record cache.
      resume.querySelector('p').textContent = 'Couldn’t open the book.';
      errorText.textContent = error.message;
      retry.hidden = false;
    }
  }
}

if (window.isSecureContext) {
  $('#remember-choice').hidden = false;
  remember.checked = homeScreen();
  if (homeScreen()) watchUpdates();
  const session = remembered();
  if (session) {
    $('#forget').hidden = false;
    $('#forget').onclick = () => lock(session);
    retry.onclick = () => reopen(session);
    window.addEventListener('online', () => {
      if (resume.isConnected && !resume.hidden && !retry.hidden && !locking) reopen(session);
    });
    reopen(session);
  } else promptForKey();
} else {
  resume.hidden = true;
  form.hidden = false;
  field.disabled = true;
  form.elements.open.disabled = true;
  errorText.textContent = 'Open this book over HTTPS or on localhost.';
}

async function connect(access) {
  let announce = () => {};
  const store = createStore({
    hostedBook: { url, ...access },
    notify: (state, changes) => announce(state, changes),
  });

  await store.init();
  await store.refresh();
  if (store.state().error) throw new Error(store.state().error);
  return { store, watchBook: (_held, render) => { announce = render; } };
}

async function showBook({ store, watchBook, session }) {
  function refused(error) {
    if (error.status === 401) lock(session);
  }
  const bookIdle = await startBook({
    async rpc(message) {
      if (message.type === 'State') return { state: store.state() };
      if (message.type === 'BookURL') return { url: store.bookURL(message.book) };
      try {
        if (message.type === 'Refresh') return await store.refresh();
        if (message.type === 'Save') return await store.save(message.draft);
        if (message.type === 'Import') return await store.merge(message.records, message.book);
        throw new Error('This page opens the book kept by this server.');
      } catch (error) { refused(error); throw error; }
    },
    watchBook,
  });

  // A one-time key lives only in this document. Let that visit end
  // normally instead of signing the user out to apply an update.
  canUpdate = () => session && remembered() === session && bookIdle();
  $('#book-options').append(install);
  $('#welcome').remove();
  $('#lock').hidden = false;
  // Another tab may have asked to stay signed in during a single visit.
  // An explicit Lock must never reload straight into that book.
  $('#lock').onclick = () => lock(remembered() || session);
  const sync = force => {
    if (locking || document.hidden) return;
    if (session && remembered() !== session) return lock(session);
    // Unchanged snapshots don't fire a book update, but they are a
    // successful sync. Keep the time current without rebuilding the list.
    (force ? store.refresh() : store.sync()).then(() => {
      const label = syncText(store.state());
      if ($('#sync').textContent !== label) $('#sync').textContent = label;
    }).catch(refused);
  };
  if (session) window.addEventListener('storage', event => {
    if ((!event.key || event.key === savedAt) && remembered() !== session) lock(session);
  });
  window.addEventListener('pageshow', event => { if (event.persisted) sync(true); });
  document.addEventListener('visibilitychange', () => sync(Boolean(session)));
  window.addEventListener('online', () => sync(true));
  setInterval(() => sync(false), 60000);
}
