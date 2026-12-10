import { startBook } from './book.js';
import { createStore } from './store.js';

// This page is a view of this server, never another place to keep a book.
const url = new URL('./', location.href).href.replace(/\/$/, '');
if (location.hash) history.replaceState(null, '', location.pathname + location.search);
const form = document.querySelector('#unlock');
const field = form.elements.key;
form.hidden = false;
if (window.isSecureContext) {
  field.focus();
} else {
  field.disabled = true;
  form.elements.open.disabled = true;
  document.querySelector('#unlock-error').textContent = 'Open this book over HTTPS or on localhost.';
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (form.elements.open.disabled) return;
  const key = field.value.trim();
  field.value = '';
  form.elements.open.disabled = true;
  try {
    await openBook(key);
    form.remove();
  } catch (error) {
    document.querySelector('#unlock-error').textContent = error.message;
    form.elements.open.disabled = false;
    field.focus();
  }
});

async function openBook(token) {
  const settings = { books: [{ id: url, name: 'Address book', storage: { kind: 'server', url, token } }], activeBook: url };
  let announce = () => {};
  const store = createStore({
    storage: {
      async get(keys) {
        return structuredClone(Object.fromEntries((typeof keys === 'string' ? [keys] : keys).map(key => [key, settings[key]])));
      },
      async set(values) { Object.assign(settings, structuredClone(values)); },
      async remove(keys) { for (const key of typeof keys === 'string' ? [keys] : keys) delete settings[key]; },
    },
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

  const sync = force => {
    if (!document.hidden) (force ? store.refresh() : store.sync()).catch(() => {});
  };
  document.addEventListener('visibilitychange', () => sync(false));
  window.addEventListener('online', () => sync(true));
  setInterval(() => sync(false), 60000);
}
