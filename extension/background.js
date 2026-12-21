import { COLORS } from './colors.js';
import { createRecords } from './records.js';
import { createStore } from './store.js';
import { hostPermission, validateImport } from './shared.js';
import { normalizeLook } from './look.js';

let sites = {};
let look = normalizeLook();
let writingLook = Promise.resolve();
let editMenuVisible;
const health = new Map();
const store = createStore({ local: createRecords(), storage: chrome.storage.local, notify: broadcast });
const ready = initialize();

function siteOrigin(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Enable an ordinary web page.');
  return url.origin;
}
const tabOrigin = tab => /^https?:/.test(tab.url) ? siteOrigin(tab.url) : null;
const scriptId = origin => 'site-' + [...origin].map(char => char.charCodeAt(0).toString(16)).join('');

const siteScript = origin => ({
  id: scriptId(origin), matches: [hostPermission(origin)], js: ['content.js'], css: ['colors.css', 'page.css'],
  runAt: 'document_idle', allFrames: true, persistAcrossSessions: true,
});

// Registrations survive a sleeping worker. Check permissions in parallel and
// restore any missing registrations together, before more tabs finish loading.
async function restoreSites() {
  const origins = Object.keys(sites);
  await Promise.all(origins.map(async origin => {
    if (!sites[origin] || !await chrome.permissions.contains({ origins: [hostPermission(origin)] })) delete sites[origin];
  }));
  const enabled = Object.keys(sites);
  const missing = new Map(enabled.map(origin => [scriptId(origin), origin]));
  const obsolete = [];
  for (const { id } of await chrome.scripting.getRegisteredContentScripts()) {
    if (!missing.delete(id)) obsolete.push(id);
  }
  if (missing.size) await chrome.scripting.registerContentScripts([...missing.values()].map(siteScript));
  if (obsolete.length) await chrome.scripting.unregisterContentScripts({ ids: obsolete });
  if (origins.length !== enabled.length) await chrome.storage.local.set({ sites });
}

async function initialize() {
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  ({ sites = {}, look } = await chrome.storage.local.get(['sites', 'look']));
  look = normalizeLook(look);
  await Promise.all([store.init(), restoreSites()]);
  // A backstop, not a metronome: the pulls that matter are the ones a person
  // is about to look at, and those are asked for by name below.
  if (!await chrome.alarms.get('sync')) await chrome.alarms.create('sync', { periodInMinutes: 5 });
  await chrome.contextMenus.removeAll();
  editMenuVisible = !store.state().readOnly;
  chrome.contextMenus.create({ id: 'edit-tag', visible: editMenuVisible, title: 'Tag address with 0xtagger', contexts: ['page', 'link', 'selection'] });
  store.sync().catch(() => {});
}

async function send(tabId, message, options = { frameId: 0 }) {
  try { return await chrome.tabs.sendMessage(tabId, message, options); } catch { return null; }
}
async function updateAction(tabId, value) {
  if (value || health.has(tabId)) chrome.runtime.sendMessage({ type: 'TabHealth', tabId, health: value }).catch(() => {});
  if (value) health.set(tabId, value); else health.delete(tabId);
  const active = value?.status === 'ready';
  const paused = value?.status === 'stale' || value?.status === 'reload';
  const icon = active ? 'mark' : 'mark-idle';
  await Promise.all([
    chrome.action.setIcon({ tabId, path: Object.fromEntries([16, 24, 32, 48].map(size => [size, `icons/${icon}-${size}.png`])) }),
    chrome.action.setTitle({ tabId, title: active ? '0xtagger · Active on this page' : paused ? '0xtagger · Tagging paused' : '0xtagger' }),
    chrome.action.setBadgeBackgroundColor({ tabId, color: COLORS.warningBadge }),
    chrome.action.setBadgeText({ tabId, text: paused ? '!' : '' }),
  ]);
}
// A tab can finish loading before its site is registered. Install only in
// documents that still belong to that site and missed the normal startup.
async function attach(tabId, origin) {
  const frames = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: expected => location.origin === expected && !globalThis.__oxtaggerStarting,
    args: [origin],
  });
  const documentIds = frames.filter(frame => frame.result).map(frame => frame.documentId);
  if (!documentIds.length || !sites[origin]) return;
  const target = { tabId, documentIds };
  const { css, js } = siteScript(origin);
  await chrome.scripting.insertCSS({ target, files: css });
  await chrome.scripting.executeScript({ target, files: js });
}
async function refreshAction(tab) {
  const tabId = tab.id, origin = tabOrigin(tab);
  if (!origin || !sites[origin]) return updateAction(tabId, null);
  // Recover live status after a worker restart without scanning the page again.
  const result = await send(tabId, { type: 'Status' });
  const current = await chrome.tabs.get(tabId);
  if (current.url !== tab.url || !sites[origin] || health.has(tabId)) return;
  if (result?.health) {
    await updateAction(tabId, { ...result.health, origin });
  } else if (!result && current.status === 'complete' && !current.discarded) {
    await attach(tabId, origin);
  }
}
// Chrome announces a grant to the worker as well as to the popup that asked for
// it, so one flip can arrive here twice. The claim is made before the first
// await, which is what lets the second arrival leave quietly.
async function enableSite(origin) {
  if (sites[origin]) return;
  sites[origin] = true;
  await chrome.storage.session.remove('pendingSite');
  await chrome.storage.local.set({ sites });
  await chrome.scripting.registerContentScripts([siteScript(origin)]);
  for (const tab of await chrome.tabs.query({})) {
    if (!tab.discarded && tabOrigin(tab) === origin) {
      attach(tab.id, origin).catch(() => {});
    }
  }
}
async function disableSite(origin) {
  delete sites[origin];
  await chrome.storage.session.remove('pendingSite');
  await chrome.storage.local.set({ sites });
  await chrome.scripting.unregisterContentScripts({ ids: [scriptId(origin)] });
  for (const tab of await chrome.tabs.query({})) {
    if (tabOrigin(tab) === origin) {
      await send(tab.id, { type: 'Disable' }, {}); await updateAction(tab.id, null);
    }
  }
}
// A grant can land when the popup that asked for it is gone: Brave closes it
// over Chrome's own question, and a closed popup never got to send Site. The
// note the switch left behind is what finishes the job, so nothing has to be
// flipped a second time.
async function finishPendingSite() {
  const held = (await chrome.storage.session.get('pendingSite')).pendingSite || null;
  if (!held) return;
  // A note nobody came back for stops meaning anything.
  if (Date.now() - held.at > 300000) { await chrome.storage.session.remove('pendingSite'); return; }
  // Only the website the switch was flipped for, whatever else was granted: the
  // same question is asked for a server book, and granting that is not an
  // invitation to tag it.
  if (!await chrome.permissions.contains({ origins: [hostPermission(held.origin)] })) return;
  await enableSite(held.origin);
}
// Research stays in 0xtagger's own views. Websites need tags and versions to
// annotate and edit, but never descriptions, even in a conflict reply.
function pageRecord(record) {
  if (!record || !Object.hasOwn(record, 'description')) return record;
  const { description, ...visible } = record;
  return visible;
}
// The inline editor needs the active book, never a list of other books or servers.
const pageState = ({ activeBook, bookName, books, readOnly, stateRevision, records }) => ({
  activeBook, bookName, multipleBooks: books.length > 1, readOnly, stateRevision, records: records.map(pageRecord),
});

function broadcast(state, changes) {
  if (editMenuVisible !== !state.readOnly) {
    editMenuVisible = !state.readOnly;
    chrome.contextMenus.update('edit-tag', { visible: editMenuVisible }).catch(() => {});
  }
  const message = changes
    ? { type: 'Updated', changes, activeBook: state.activeBook, stateRevision: state.stateRevision, syncedAt: state.syncedAt }
    : { type: 'Updated', state };
  // The popup and the book page hear this on the runtime channel. A website
  // hears it only where it was enabled, because that is the only place a
  // content script of ours is listening.
  chrome.runtime.sendMessage(message).catch(() => {});
  if (!Object.keys(sites).length) return;
  chrome.tabs.query({}).then(tabs => {
    const enabled = tabs.filter(tab => sites[tabOrigin(tab)]);
    if (!enabled.length) return;
    const pageMessage = changes
      ? { ...message, changes: changes.map(pageRecord) }
      : { ...message, state: pageState(state) };
    for (const tab of enabled) send(tab.id, pageMessage, {});
  });
}
async function authorizedPage(sender) {
  if (sender.id !== chrome.runtime.id || !sender.tab || !/^https?:/.test(sender.url || '')) return false;
  const origin = new URL(sender.url).origin;
  if (!sites[origin] || sender.origin !== origin) return false;
  // A website's embedded views share its permission. An enabled website
  // embedded by another origin cannot receive the book or submit edits. The
  // tab can be gone by the time we ask, which is an answer of no.
  try { return siteOrigin((await chrome.tabs.get(sender.tab.id)).url) === origin; }
  catch { return false; }
}
function trustedView(sender) {
  if (sender.id !== chrome.runtime.id || !sender.url) return false;
  try {
    const url = new URL(sender.url);
    return ['popup.html', 'book.html'].some(page => {
      const expected = new URL(chrome.runtime.getURL(page));
      return url.origin === expected.origin && url.pathname === expected.pathname;
    });
  } catch { return false; }
}

async function selectedSite({ tabId, origin }) {
  if (siteOrigin((await chrome.tabs.get(tabId)).url) !== origin) throw new Error('The tab changed. Reopen 0xtagger.');
  return origin;
}

async function handle(message, sender) {
  await ready;
  const view = trustedView(sender);
  const page = await authorizedPage(sender);
  if (message.type === 'State' && sender.id === chrome.runtime.id) {
    if (!view && !page) return { enabled: false };
    // A grant with no popup left to receive it is finished here, so the sites
    // this answer carries are the ones that are really on.
    if (view) await finishPendingSite().catch(() => {});
    const tabId = view ? message.tabId : sender.tab.id;
    // A busy tab must never hold up search or the site switch. Its status
    // reaches the open popup through TabHealth when the tab answers.
    if (view && tabId && !health.has(tabId)) chrome.tabs.get(tabId).then(refreshAction).catch(() => {});
    const state = store.state();
    return { state: view ? state : pageState(state), enabled: Boolean(page), look, ...(view ? { sites } : {}), health: health.get(tabId) || null };
  }
  if (!view && !page) throw new Error('This page is not enabled.');
  if (message.type === 'Save') {
    if (!view && message.draft?.changes?.some(item => Object.hasOwn(item, 'description'))) {
      throw new Error('Open 0xtagger to edit descriptions.');
    }
    return store.save(message.draft);
  }
  if (message.type === 'Resume') { store.sync().catch(() => {}); return {}; }
  if (message.type === 'Health' && page) {
    // The toolbar describes the outer page. Embedded views cannot replace its
    // adapter status (including unrelated contract and advertising frames).
    if (sender.frameId !== 0) return {};
    const value = { adapter: String(message.adapter).slice(0, 40), status: message.status,
      imports: Boolean(message.imports), origin: siteOrigin(sender.url) };
    const tab = await chrome.tabs.get(sender.tab.id);
    if (tabOrigin(tab) !== value.origin) return {};
    await updateAction(sender.tab.id, value);
    return {};
  }
  if (!view) throw new Error('Open 0xtagger to change settings.');
  if (message.type === 'BookURL') return { url: store.bookURL(message.book) };
  if (message.type === 'Sync') return store.sync();
  if (message.type === 'Use' || message.type === 'RemoveBook') {
    if (message.type === 'Use') await store.use(message.book);
    else await store.remove(message.book);
    // Removing the active book can also open a server that needs a role check.
    return store.sync();
  }
  if (message.type === 'AddBook') {
    const where = message.storage;
    if (where?.kind === 'server') {
      if (!await chrome.permissions.contains({ origins: [hostPermission(where.url)] })) {
        throw new Error('Allow access to that server first.');
      }
    }
    const result = await store.add({ name: message.name, storage: where });
    if (result.opened) await store.sync();
    return result;
  }
  if (message.type === 'Import') return store.merge(message.records, message.book);
  if (message.type === 'CopyBook') return store.copyBook(message.from, message.into);
  // A website is asked what names it keeps; it never says what to do with
  // them. The answer is held for the book page to review, and the write that
  // may follow is an ordinary Import from a trusted view.
  if (message.type === 'Harvest') {
    const origin = await selectedSite(message);
    if (!sites[origin]) throw new Error('Enable this website first.');
    const answer = await send(message.tabId, { type: 'Harvest' });
    if (!answer) throw new Error('Refresh this tab to import names.');
    const records = validateImport(answer.records);
    if (records.length) await chrome.storage.session.set({ pendingImport: { records, origin } });
    return { count: records.length, origin };
  }
  if (message.type === 'PendingImport') {
    const held = (await chrome.storage.session.get('pendingImport')).pendingImport || null;
    await chrome.storage.session.remove('pendingImport');
    return held;
  }
  // How tags look is one choice for every website, told to each enabled page
  // at once so an open tab repaints without a reload.
  if (message.type === 'Look') {
    const choice = normalizeLook(message.look);
    // Arrowing through a radio group can submit several changes before the
    // first one reaches storage. Keep both storage and broadcasts in order.
    writingLook = writingLook.catch(() => {}).then(async () => {
      await chrome.storage.local.set({ look: choice });
      look = choice;
      const tabs = await chrome.tabs.query({});
      for (const tab of tabs) {
        if (sites[tabOrigin(tab)]) send(tab.id, { type: 'Look', look }, {});
      }
    });
    return writingLook;
  }
  if (message.type === 'RenameBook') return store.rename(message.book, message.name);
  if (message.type === 'Refresh') return store.refresh();
  // Which website the switch was flipped for, said before Chrome is asked, so
  // the answer can be honoured whether or not this popup is still here for it.
  if (message.type === 'Enabling') {
    const origin = await selectedSite(message);
    await chrome.storage.session.set({ pendingSite: { origin, at: Date.now() } });
    return {};
  }
  if (message.type === 'CancelEnabling') {
    const { pendingSite } = await chrome.storage.session.get('pendingSite');
    if (pendingSite?.origin === message.origin) await chrome.storage.session.remove('pendingSite');
    return {};
  }
  if (message.type === 'Site') {
    const origin = await selectedSite(message);
    if (message.enabled) {
      if (!await chrome.permissions.contains({ origins: [hostPermission(origin)] })) throw new Error('Allow access to this website first.');
      await enableSite(origin);
    } else await disableSite(origin);
    return { sites };
  }
  if (message.type === 'Retry') {
    const origin = await selectedSite(message);
    if (!sites[origin]) throw new Error('Enable this website first.');
    const result = await send(message.tabId, { type: 'Retry' });
    if (!result) await attach(message.tabId, origin);
    return { health: result?.health && { ...result.health, origin } };
  }
  throw new Error('Unknown extension action.');
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type === 'Updated') return false;
  handle(message || {}, sender).then(result => reply({ ok: true, result }), error =>
    reply({ ok: false, error: error.message, status: error.status, scope: error.scope,
      current: trustedView(sender) ? error.current : pageRecord(error.current) }));
  return true;
});
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'sync') ready.then(() => store.heartbeat()).catch(() => {}); });
chrome.contextMenus.onClicked.addListener((info, tab) => {
  ready.then(() => {
    if (tab?.id && sites[tabOrigin(tab)]) {
      return send(tab.id, { type: 'OpenEditor', selection: info.selectionText, link: info.linkUrl }, { frameId: info.frameId || 0 });
    }
  }).catch(() => {});
});
chrome.tabs.onRemoved.addListener(tabId => health.delete(tabId));
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  // Chrome already uses our idle defaults on ordinary navigations. Only
  // clear status we set and only probe pages where tagging is enabled.
  if (health.has(tabId) && (change.url || change.status === 'loading')) updateAction(tabId, null).catch(() => {});
  if (change.status === 'complete' && tab.url) ready.then(() => {
    if (sites[tabOrigin(tab)] && !health.has(tabId)) return refreshAction(tab);
  }).catch(() => {});
});
chrome.permissions.onAdded.addListener(() => { ready.then(finishPendingSite).catch(() => {}); });
chrome.permissions.onRemoved.addListener(() => {
  ready.then(async () => {
    for (const origin of Object.keys(sites)) {
      if (await chrome.permissions.contains({ origins: [hostPermission(origin)] })) continue;
      delete sites[origin];
      await chrome.scripting.unregisterContentScripts({ ids: [scriptId(origin)] });
    }
    await chrome.storage.local.set({ sites });
    for (const tab of await chrome.tabs.query({})) {
      await send(tab.id, { type: 'Recheck' }, {});
      await refreshAction(tab);
    }
  }).catch(() => {});
});
