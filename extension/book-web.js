import { startBook } from './book.js';
import { createStore } from './store.js';

// This page is a view of this server, never another place to keep a book.
const url = new URL('./', location.href).href.replace(/\/$/, '');
if (location.hash) history.replaceState(null, '', location.pathname + location.search);
const form = document.querySelector('#unlock');
const field = form.elements.key;
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (form.elements.open.disabled) return;
  const key = field.value.trim();
  field.value = '';
  form.elements.open.disabled = true;
  form.elements.open.textContent = 'Opening…';
  document.querySelector('#unlock-error').textContent = '';
  try {
    await openBook(key);
    form.remove();
  } catch (error) {
    document.querySelector('#unlock-error').textContent = error.message;
    form.elements.open.disabled = false;
    form.elements.open.textContent = 'Open book';
    field.focus();
  }
});

form.elements.open.disabled = true;
form.hidden = false;
if (window.isSecureContext) {
  // Older hosted tabs mirrored the book to this origin. Extension storage has its own origin.
  try {
    const cleanup = indexedDB.deleteDatabase('0xtagger');
    cleanup.onblocked = () => {
      document.querySelector('#unlock-error').textContent = 'Close older address-book tabs to clear their saved copy.';
    };
    await new Promise((resolve, reject) => {
      cleanup.onsuccess = resolve;
      cleanup.onerror = () => reject(cleanup.error);
    });
    document.querySelector('#unlock-error').textContent = '';
  } catch {
    document.querySelector('#unlock-error').textContent = 'Browser storage is unavailable. Clear this site’s saved data to remove any old copy.';
  }
  form.elements.open.disabled = false;
  field.focus();
} else {
  field.disabled = true;
  form.elements.open.disabled = true;
  document.querySelector('#unlock-error').textContent = 'Open this book over HTTPS or on localhost.';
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
      if (message.type === 'Refresh') return store.refresh();
      if (message.type === 'Save') return store.save(message.draft);
      if (message.type === 'Import') return store.merge(message.records, message.book);
      throw new Error('This page opens the book kept by this server.');
    },
    watchBook: (_held, render) => { announce = render; },
  });

  // Reloading releases the in-memory session and returns to the key prompt.
  const lock = document.querySelector('#lock');
  lock.hidden = false;
  lock.onclick = () => location.reload();
  const sync = force => {
    if (!document.hidden) (force ? store.refresh() : store.sync()).catch(() => {});
  };
  document.addEventListener('visibilitychange', () => sync(false));
  window.addEventListener('online', () => sync(true));
  setInterval(() => sync(false), 60000);
}
