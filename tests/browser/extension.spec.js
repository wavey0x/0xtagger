import { test, expect, chromium, request } from '@playwright/test';
import { cp, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { headers, put, reader, writer } from './book.js';
import { checksumAddress } from '../../extension/checksum.js';
import { testBrowserLaunchOptions } from '../../scripts/test-browser.mjs';

const address = '0x' + 'ab'.repeat(20);
const local = 'http://127.0.0.1:8721';
const remote = 'https://127.0.0.1:8722';
const declined = 'declined-test-key'.padEnd(43, 'A');

test('a declined connection clears the private link after the popup closes', async () => {
  const profile = await mkdtemp(path.join(tmpdir(), '0xtagger-connect-'));
  const extension = path.join(profile, 'extension');
  await cp(path.resolve('extension'), extension, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    ...testBrowserLaunchOptions(), channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const popup = context.pages()[0];
    await popup.goto(new URL('popup.html', worker.url()).href);
    const [book] = await Promise.all([context.waitForEvent('page'), popup.locator('#connect-empty').click()]);
    await popup.close();
    const attempts = [];
    context.on('request', request => {
      if (request.url().startsWith(remote)) attempts.push(request.url());
    });
    await book.locator('#connect-link').fill(`${remote}/private#key=${declined}`);
    // Stand in for Chrome's native prompt, outside the headless page.
    await book.evaluate(() => {
      chrome.permissions.request = async options => { window.asked = options; return false; };
    });
    await book.locator('#connect').click();
    await expect(book.locator('#server-error')).toContainText('declined');
    expect(await book.evaluate(() => window.asked)).toEqual({ origins: ['https://127.0.0.1/*'] });
    await expect(book.locator('#connect-link')).toHaveValue('');
    expect(attempts).toEqual([]);
    expect(book.url()).not.toContain(declined);
    const saved = await book.evaluate(() => chrome.storage.local.get(null));
    expect(saved.books).toHaveLength(1);
    expect(JSON.stringify(saved)).not.toContain(declined);
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('installed extension: a book that works with no setup, moving it to a server, alarm pulls, editor and native copy', async () => {
  test.setTimeout(90000);
  const api = await request.newContext({ ignoreHTTPSErrors: true, extraHTTPHeaders: headers });
  const localRecord = await put(api, local, address, 'global', ['Local treasury']);
  const profile = await mkdtemp(path.join(tmpdir(), '0xtagger-chrome-test-'));
  const extension = path.join(profile, 'extension');
  await cp(path.resolve('extension'), extension, { recursive: true });
  // Native permission dialogs are outside Playwright's headless DOM. Grant only
  // the loopback fixture origins at installation; all shipped JS stays unchanged.
  const manifest = JSON.parse(await readFile(path.join(extension,'manifest.json'),'utf8'));
  manifest.host_permissions = ['http://127.0.0.1/*','https://127.0.0.1/*'];
  await writeFile(path.join(extension,'manifest.json'),JSON.stringify(manifest));
  const context = await chromium.launchPersistentContext(profile, {
    ...testBrowserLaunchOptions(),
    channel: 'chromium', headless: true, ignoreHTTPSErrors: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--ignore-certificate-errors'],
  });
  const errors = [];
  context.on('weberror', error => errors.push(error.error().message));
  try {
    await context.grantPermissions(['clipboard-read','clipboard-write'], {origin:'http://127.0.0.1:8719'});
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id = worker.url().split('/')[2];
    // The toolbar is the only at-a-glance signal of whether a website is being
    // tagged, so record which icon the worker actually asks Chrome to show.
    await worker.evaluate(() => {
      const setIcon = chrome.action.setIcon.bind(chrome.action);
      chrome.action.setIcon = details => { globalThis.shownIcon = details.path?.[16]; return setIcon(details); };
    });
    const toolbar = () => worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1:8719/*' });
      return { icon: globalThis.shownIcon, title: await chrome.action.getTitle({ tabId: tab.id }) };
    });
    const website = context.pages()[0]; await website.goto('http://127.0.0.1:8719/tests/fixtures/generic.html');
    await website.evaluate(() => {
      for (const [id, src] of [['embedded', '/tests/fixtures/frame.html'], ['external', 'http://localhost:8719/tests/fixtures/frame.html']]) {
        const frame = document.createElement('iframe'); frame.id = id; frame.src = src; document.body.prepend(frame);
      }
    });
    const embedded = website.frameLocator('#embedded');
    const external = website.frameLocator('#external');
    await expect(embedded.locator('#wallet')).toHaveText(address);
    await expect(external.locator('#wallet')).toHaveText(address);
    const popup = await context.newPage(); await website.bringToFront();
    await popup.setViewportSize({width:380,height:600});
    await popup.goto(`chrome-extension://${id}/popup.html`);
    // Nothing has been set up, so there is a book and it is on this device.
    await expect(popup.locator('#site-name')).toHaveText('127.0.0.1');
    await expect(popup.locator('#location')).toHaveText('My tags');
    const siteSwitch = popup.getByRole('switch', { name: 'Show my tags on this website' });
    await expect(siteSwitch).not.toBeChecked();
    await popup.locator('#site-toggle').click();
    await expect(siteSwitch).toBeChecked();
    await expect.poll(toolbar).toEqual({ icon: 'icons/mark-16.png', title: '0xtagger · Active on this page' });
    // Tag an address with no server anywhere in the picture. One name changing
    // is announced as that name: the book is not sent to every tab again.
    await popup.evaluate(() => {
      window.heard = [];
      chrome.runtime.onMessage.addListener(message => {
        if (message?.type === 'Updated') window.heard.push(message.state ? 'book' : 'record');
      });
    });
    await website.getByRole('button', { name: 'Edit wallet tags', exact: true }).first().click();
    await website.getByRole('textbox', { name: 'Tag 1' }).fill('Kept on this device');
    await website.getByRole('textbox', { name: 'Tag 1' }).press('Enter');
    await expect(website.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Kept on this device');
    expect(await popup.evaluate(() => window.heard)).toEqual(['record']);

    // Connecting a server takes one pasted line and nothing else: no name to
    // invent before seeing what is there, and no decision about copying.
    let setupTab;
    const addBook = async (url, key) => {
      const opening = setupTab || context.waitForEvent('page');
      await popup.locator('#location').click();
      await popup.getByRole('menuitem', { name: 'Connect to a server' }).click();
      setupTab = await opening;
      await expect(setupTab.locator('#connect-link')).toBeFocused();
      await setupTab.locator('#connect-link').fill(`${url}#key=${key}`);
      await expect(setupTab.locator('#destination')).toHaveText(url);
      expect(setupTab.url()).toBe(`chrome-extension://${id}/book.html`);
      await setupTab.locator('#connect').click();
      await expect(setupTab.locator('#connect-link')).toHaveValue('');
    };
    // A book is named in its own row, wherever it is kept.
    const renameBook = async name => {
      await popup.locator('#location').click();
      await popup.locator('.book-option:has([aria-checked="true"]) .rename').click();
      await popup.locator('.name-edit').fill(name);
      await popup.locator('.name-edit').press('Enter');
      // The list stays open after a rename, so it is put away deliberately.
      await expect(popup.locator('.name-edit')).toHaveCount(0);
      await popup.keyboard.press('Escape');
      await expect(popup.locator('#location-menu')).toBeHidden();
    };
    const switchTo = async name => {
      await popup.locator('#location').click();
      await popup.getByRole('menuitemradio', { name: new RegExp(name) }).click();
    };
    await addBook(local, writer);
    // The server already holds a book, so nothing is offered and it just opens,
    // named for being on this machine until it is called something else.
    await expect(setupTab.locator('#server')).toBeHidden({ timeout: 10000 });
    await website.bringToFront();
    await expect(popup.locator('#location')).toHaveText('Local server');
    await renameBook('Local');
    await expect(popup.locator('#location')).toHaveText('Local');
    // The new book holds what its server holds, and nothing was copied into it.
    expect((await (await api.get(local+'/tags')).json()).records).toEqual([localRecord]);
    await expect(website.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Local treasury');
    await expect(embedded.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Local treasury');
    await expect(external.locator('[data-0xtagger-address],[data-0xtagger-ui]')).toHaveCount(0);
    await expect(website.locator('[data-0xtagger-address]')).toHaveCount(500);
    const websiteTabId = (await popup.evaluate(() => chrome.tabs.query({url:'http://127.0.0.1:8719/*'})))[0].id;
    const contents = await worker.evaluate(async tabId => chrome.scripting.executeScript({ target:{tabId, allFrames: true}, func:async () => {
      const state = await chrome.runtime.sendMessage({type:'State'});
      let storage;
      try { await chrome.storage.local.get(null); storage='accessible'; } catch { storage='restricted'; }
      const config = await chrome.runtime.sendMessage({type:'Select',url:'https://arbitrary.example'});
      return { state, storage, config };
    } }), websiteTabId);
    expect(contents).toHaveLength(2);
    for (const content of contents) {
      expect(content.result.state.result.enabled).toBe(true);
      expect(JSON.stringify(content.result.state)).not.toContain(writer);
      expect(content.result.storage).toBe('restricted');
      expect(content.result.config.ok).toBe(false);
    }
    // An enabled origin embedded by a different, disabled origin cannot read
    // the book or start an editor, even when both hosts have API permissions.
    const foreign = await context.newPage();
    await foreign.goto(local + '/frame-parent');
    await foreign.setContent('<iframe src="http://127.0.0.1:8719/tests/fixtures/frame.html"></iframe>');
    await expect(foreign.frameLocator('iframe').locator('#wallet')).toHaveText(address);
    const foreignTabId = (await popup.evaluate(url => chrome.tabs.query({ url }), local + '/frame-parent'))[0].id;
    const rejected = await worker.evaluate(tabId => chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: async () => {
      return { state: await chrome.runtime.sendMessage({ type: 'State' }), save: await chrome.runtime.sendMessage({ type: 'Save', draft: {} }) };
    } }), foreignTabId);
    expect(rejected).toHaveLength(2);
    for (const frame of rejected) {
      expect(frame.result.state.result).toEqual({ enabled: false });
      expect(frame.result.save.ok).toBe(false);
    }
    await expect(foreign.frameLocator('iframe').locator('[data-0xtagger-address],[data-0xtagger-ui]')).toHaveCount(0);
    await foreign.close(); await website.bringToFront();

    // A key the server refuses never becomes a book.
    await addBook(remote, 'wrong-token'.padEnd(43, 'A'));
    await expect(setupTab.locator('#server-error')).toContainText('rejected');
    await setupTab.locator('#connect-link').press('Escape');
    await expect(setupTab.locator('#server')).toBeHidden();
    await expect(popup.locator('#location')).toHaveText('Local');
    // Books are separate: a second one shows what its own server holds.
    await addBook(remote, writer);
    // This one is empty and the last one was not, which is the only moment
    // carrying names over is worth asking about. Asked once, here, and never
    // raised again by itself.
    // Connecting asks nothing about copying: the book opens as it is.
    await expect(setupTab.locator('#server')).toBeHidden({ timeout: 10000 });
    await setupTab.close();
    await website.bringToFront();
    expect((await (await api.get(remote+'/tags')).json()).records).toEqual([]);
    await renameBook('Remote');
    await expect(popup.locator('#location')).toHaveText('Remote');
    // A browser popup is only as tall as its document, so an open menu has to
    // fit inside it: every book stays reachable rather than clipped by the frame.
    await popup.setViewportSize({ width: 380, height: 240 });
    await popup.locator('#location').click();
    await expect.poll(() => popup.evaluate(() => {
      const menu = document.querySelector('#location-menu');
      return menu.getBoundingClientRect().bottom + 20 <= document.body.getBoundingClientRect().height;
    })).toBe(true);
    await popup.keyboard.press('Escape');
    await popup.setViewportSize({ width: 380, height: 600 });
    await expect(website.locator('#wallet')).not.toHaveAttribute('data-0xtagger-tag');
    await expect(embedded.locator('#wallet')).not.toHaveAttribute('data-0xtagger-tag');
    expect((await (await api.get(local+'/tags')).json()).records).toEqual([localRecord]);

    const remoteRecord = await put(api, remote, address, 'global', ['Remote vault']);
    // Exercise the real alarm listener with an accelerated one-shot test alarm.
    await worker.evaluate(() => chrome.alarms.create('sync', { when:Date.now()+100 }));
    await expect(website.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Remote vault', { timeout:10000 });
    await expect(embedded.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Remote vault');
    await put(api, remote, address, 'global', [], { version: remoteRecord.version });
    await worker.evaluate(() => chrome.alarms.create('sync', { when:Date.now()+100 }));
    await expect(website.locator('#wallet')).not.toHaveAttribute('data-0xtagger-tag', /./, { timeout:10000 });
    // A pull that learns nothing changes nothing: no new revision, so no view
    // is told anything and no page repaints.
    const revisionNow = async () => (await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'State' }))).result.state.stateRevision;
    const settled = await revisionNow();
    await worker.evaluate(() => chrome.alarms.create('sync', { when:Date.now()+100 }));
    await popup.waitForTimeout(1000);
    expect(await revisionNow()).toBe(settled);
    await switchTo('Local');
    await expect(website.locator('#wallet')).toHaveAttribute('data-0xtagger-tag','Local treasury');
    await website.getByRole('button',{name:'Edit wallet tags',exact:true}).first().click();
    await website.getByRole('textbox',{name:'Tag 1'}).fill('Local edited');
    await website.getByRole('textbox',{name:'Tag 1'}).press('Enter');
    await expect(website.locator('#wallet')).toHaveAttribute('data-0xtagger-tag','Local edited');
    await expect(embedded.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Local edited');
    await embedded.getByRole('button', { name: 'Edit wallet tags', exact: true }).click();
    await embedded.getByRole('textbox', { name: 'Tag 1' }).fill('Edited in embedded view');
    await embedded.getByRole('textbox', { name: 'Tag 1' }).press('Enter');
    await expect(website.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Edited in embedded view');
    // The saved tick shows briefly before the editor closes.
    await expect(embedded.getByRole('dialog')).toHaveCount(0);
    await embedded.getByRole('button', { name: 'Edit wallet tags', exact: true }).click();
    await embedded.getByRole('textbox', { name: 'Tag 1' }).fill('Local edited');
    await embedded.getByRole('textbox', { name: 'Tag 1' }).press('Enter');
    await expect(website.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Local edited');
    await embedded.locator('#copy').click();
    await expect(embedded.locator('#copy')).toHaveAttribute('data-copied', address);
    expect(await website.evaluate(() => navigator.clipboard.readText())).toBe(address);
    expect((await (await api.get(remote+'/tags')).json()).records).toEqual([]);
    await website.locator('#copy').click();
    await expect(website.locator('#copy')).toHaveAttribute('data-copied', address);
    expect(await website.evaluate(async address=>(await navigator.clipboard.readText())===address,address)).toBe(true);

    const another = await context.newPage();
    await another.goto('http://127.0.0.1:8719/tests/fixtures/generic.html');
    await expect(another.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Local edited');
    await another.evaluate(() => {
      const frame = document.createElement('iframe'); frame.id = 'late-frame'; frame.src = '/tests/fixtures/frame.html'; document.body.append(frame);
    });
    await expect(another.frameLocator('#late-frame').locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Local edited');
    const savedBeforeReveal = (await (await api.get(local + '/tags')).json()).records;
    await website.getByRole('button', { name: 'Edit wallet tags', exact: true }).first().click();
    const addressSwitch = website.getByRole('switch', { name: 'Show my tags for this address', exact: true });
    await expect(addressSwitch).toBeChecked();
    await addressSwitch.click();
    await expect(addressSwitch).not.toBeChecked();
    await expect(website.locator('[data-0xtagger-tag]')).toHaveCount(0);
    await expect(website.locator('[data-0xtagger-edit]')).toHaveCount(500);
    await expect(another.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Local edited');
    expect((await (await api.get(local + '/tags')).json()).records).toEqual(savedBeforeReveal);
    await website.reload();
    await expect(website.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Local edited');
    await website.evaluate(() => {
      const frame = document.createElement('iframe'); frame.id = 'embedded'; frame.src = '/tests/fixtures/frame.html'; document.body.prepend(frame);
    });
    await expect(embedded.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Local edited');
    await popup.locator('#site-toggle').click();
    await expect(siteSwitch).not.toBeChecked();
    await expect.poll(toolbar).toEqual({ icon: 'icons/mark-idle-16.png', title: '0xtagger' });
    await expect(website.locator('[data-0xtagger-address],[data-0xtagger-tag],[data-0xtagger-ui]')).toHaveCount(0);
    await expect(another.locator('[data-0xtagger-address],[data-0xtagger-tag],[data-0xtagger-ui]')).toHaveCount(0);
    await expect(embedded.locator('[data-0xtagger-address],[data-0xtagger-tag],[data-0xtagger-ui]')).toHaveCount(0);
    await expect(another.frameLocator('#late-frame').locator('[data-0xtagger-address],[data-0xtagger-tag],[data-0xtagger-ui]')).toHaveCount(0);
    await expect(website.locator('#wallet')).toHaveText(address);
    await website.reload();
    await expect(website.locator('[data-0xtagger-address]')).toHaveCount(0);
    await popup.locator('#site-toggle').click();
    await expect(siteSwitch).toBeChecked();
    await expect.poll(toolbar).toEqual({ icon: 'icons/mark-16.png', title: '0xtagger · Active on this page' });
    await expect(website.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Local edited');
    await expect(another.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Local edited');
    await popup.locator('#site-toggle').click();
    await expect(website.locator('[data-0xtagger-address],[data-0xtagger-tag],[data-0xtagger-ui]')).toHaveCount(0);
    // Chrome's question can outlive the popup that asked it, and Brave closes
    // that popup outright. The note the switch leaves behind is enough: the
    // worker turns the website on, with no Site message from anywhere.
    await worker.evaluate(origin => chrome.storage.session.set({ pendingSite: { origin, at: Date.now() } }), 'http://127.0.0.1:8719');
    await popup.reload();
    await expect(siteSwitch).toBeChecked();
    await expect.poll(toolbar).toEqual({ icon: 'icons/mark-16.png', title: '0xtagger · Active on this page' });
    await expect(website.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Local edited');
    await popup.locator('#site-toggle').click();
    await expect(website.locator('[data-0xtagger-address],[data-0xtagger-tag],[data-0xtagger-ui]')).toHaveCount(0);
    await another.close();
    const bookPromise = context.waitForEvent('page');
    await popup.getByRole('button', { name: 'Open address book', exact: false }).click();
    const book = await bookPromise;
    await book.waitForURL(`chrome-extension://${id}/book.html`);
    await book.setViewportSize({ width: 1200, height: 800 });
    await expect(book.locator('.record')).toHaveCount(1);
    await book.getByRole('button', { name: '+ Add address', exact: true }).click();
    await book.locator('#manual-address').fill('0x123');
    await book.getByRole('button', { name: 'Add tags', exact: true }).click();
    await expect(book.locator('#address-error')).toContainText('full hexadecimal');
    await book.getByRole('button', { name: 'Cancel', exact: true }).click();
    const added='0x'+'ef'.repeat(20);
    await book.getByRole('button', { name: '+ Add address', exact: true }).click();
    await book.locator('#manual-address').fill(added); await book.getByRole('combobox', { name: 'Network', exact: true }).selectOption('eip155:8453');
    // Even before the first tag, the destination is the book the entry began in.
    await switchTo('Remote');
    await expect(book.getByRole('button',{name:'Add tags',exact:true})).toBeDisabled();
    await switchTo('Local');
    await expect(book.locator('#manual-address')).toHaveValue(checksumAddress(added));
    await book.getByRole('button',{name:'Add tags',exact:true}).click();
    await book.getByRole('textbox',{name:'Tag 1'}).fill('New Base wallet');
    // Switching books under an open draft must not let it save into the new one.
    await switchTo('Remote');
    await expect(book.locator('.notice')).toContainText('You switched to');
    await expect(book.getByRole('textbox', { name: 'Tag 1' })).toHaveValue('New Base wallet');
    await switchTo('Local');
    await expect(book.locator('.notice')).toHaveText('');
    // "+" adds a line under a typed tag, and Enter saves both together.
    await book.getByRole('button',{name:'Add tag',exact:true}).click();
    await book.getByRole('textbox',{name:'Tag 2'}).fill('Second alias');
    await book.getByRole('textbox',{name:'Tag 2'}).press('Enter');
    // Enter after "+" opens the next blank, and Enter on that blank closes.
    await expect(book.getByRole('textbox',{name:'Tag 3'})).toBeFocused();
    await book.getByRole('textbox',{name:'Tag 3'}).press('Enter');
    await expect(book.getByRole('dialog')).toHaveCount(0);
    const addedRecord=(await (await api.get(local+'/tags')).json()).records.find(record=>record.address===added);
    expect(addedRecord).toMatchObject({address:added,scope:'eip155:8453',tags:['New Base wallet','Second alias']});
    await book.locator('#search').fill('Second alias');
    await expect(book.locator('.record')).toHaveCount(1);
    await expect(book.locator('.record')).toContainText('New Base wallet');
    await expect(book.locator('.record')).toHaveAttribute('data-tip', checksumAddress(added));
    await book.locator('#search').fill(added.toUpperCase());
    await expect(book.locator('.record')).toHaveCount(1);
    await book.setViewportSize({ width: 375, height: 800 });
    await expect(book.locator('#results .address-short')).toBeVisible();
    await expect(book.locator('#results .address-full')).toBeHidden();
    await book.locator('#results .address-short').click();
    await expect(book.locator('#results .address-full')).toHaveText(checksumAddress(added));
    await expect(book.locator('#results .address-value .copy')).toHaveCount(1);
    await book.bringToFront();
    await book.locator('#results .copy').click();
    // Keep the book focused until the clipboard write completes.
    await expect(book.getByRole('button', { name: `Copied ${checksumAddress(added)}`, exact: true })).toBeVisible();
    await website.bringToFront();
    expect(await website.evaluate(() => navigator.clipboard.readText())).toBe(checksumAddress(added));

    await book.bringToFront();
    await book.setViewportSize({ width: 1280, height: 800 });
    const downloadPromise=book.waitForEvent('download');
    await book.locator('#export').click(); const download=await downloadPromise;
    const exported=JSON.parse(await readFile(await download.path(),'utf8'));
    const { version: savedVersion, ...portable } = addedRecord;
    expect(savedVersion).toBeTruthy();
    expect(exported.records).toContainEqual(portable);
    expect(JSON.stringify(exported)).not.toContain('token');
    await book.locator('.record').click();
    const removeAll = book.getByRole('button', { name: 'Remove all tags', exact: true });
    await removeAll.click();
    await book.getByRole('button', { name: 'Undo removal of tag 1' }).press('Enter');
    await expect(book.getByRole('textbox', { name: 'Tag 1' })).toHaveValue('New Base wallet');
    await removeAll.click();
    await book.getByRole('button', { name: 'Close editor' }).click();
    expect((await (await api.get(local+'/tags')).json()).records).toContainEqual(addedRecord);
    await book.locator('.record').click();
    await removeAll.click();
    // Only confirming the destructive button may remove the entire address.
    await expect(book.getByRole('button', { name: 'Remove', exact: true })).toBeFocused();
    await book.keyboard.press('Enter');
    await expect(book.getByRole('dialog')).toHaveCount(0);
    expect((await (await api.get(local+'/tags')).json()).records.some(record=>record.address===added)).toBe(false);
    await popup.getByRole('button', { name: 'Open address book', exact: false }).click();
    expect(context.pages().filter(page=>page.url()===`chrome-extension://${id}/book.html`)).toHaveLength(1);
    // Reopening the book preserves a user's search and unsaved draft.
    await book.locator('#search').fill('Local');
    await book.locator('.record').click();
    await book.getByRole('textbox', { name: 'Tag 1' }).fill('Unsaved book edit');
    await popup.getByRole('button', { name: 'Open address book', exact: false }).click();
    await expect(book.locator('#search')).toHaveValue('Local');
    await expect(book.getByRole('textbox', { name: 'Tag 1' })).toHaveValue('Unsaved book edit');
    expect(context.pages().filter(page=>page.url()===`chrome-extension://${id}/book.html`)).toHaveLength(1);
    await book.close();
    const reopenedPromise = context.waitForEvent('page');
    await popup.getByRole('button', { name: 'Open address book', exact: false }).click();
    const reopened = await reopenedPromise;
    await reopened.waitForURL(`chrome-extension://${id}/book.html`);
    await expect(reopened.locator('.record')).toHaveCount(1);
    await expect(reopened.locator('.record')).toContainText('Local edited');
    // A book is renamed in its own row in the menu, and a name another book
    // already holds is refused in that row rather than anywhere else.
    await reopened.bringToFront();
    await reopened.locator('#location').click();
    await reopened.getByRole('menuitem', { name: 'Rename Local', exact: true }).click();
    const nameField = reopened.getByRole('textbox', { name: 'Rename Local', exact: true });
    await nameField.fill('My tags');
    await nameField.press('Enter');
    await expect(reopened.locator('#location-menu .message')).toContainText('already have an address book');
    await expect(reopened.locator('#location')).toHaveText('Local');
    await nameField.fill('Local notebook');
    await nameField.press('Enter');
    await expect(reopened.locator('#location')).toHaveText('Local notebook');
    await reopened.keyboard.press('Escape');
    // The two removals: forgetting a server book leaves the server holding it,
    // while removing one kept here is the only way addresses are lost.
    await reopened.locator('#location').click();
    await reopened.getByRole('menuitem', { name: 'Remove this book' }).click();
    await expect(reopened.locator('#remove-copy')).toContainText('keeps its 1 address');
    await expect(reopened.locator('#confirm-remove')).toHaveText('Remove');
    // Forgetting a book the server still holds costs nothing, so nothing is asked.
    await expect(reopened.locator('#remove-name')).toBeHidden();
    // A confirmation for the server must never become permission to delete a
    // local book when another window changes the active one.
    await switchTo('My tags');
    await expect(reopened.locator('#remove-dialog')).toBeHidden();
    await switchTo('Local notebook');
    await expect(reopened.locator('#location')).toHaveText('Local notebook');
    await reopened.locator('#location').click();
    await reopened.getByRole('menuitem', { name: 'Remove this book' }).click();
    await reopened.locator('#confirm-remove').click();
    await expect(reopened.locator('#remove-dialog')).toBeHidden();
    // The server still has every record the forgotten book was showing.
    expect((await (await api.get(local+'/tags')).json()).records.length).toBeGreaterThan(0);
    await expect(reopened.locator('#location')).not.toHaveText('Local notebook');
    await reopened.locator('#location').click();
    await reopened.getByRole('menuitem', { name: 'Remove this book' }).click();
    await expect(reopened.locator('#remove-copy')).toContainText('cannot be undone');
    await expect(reopened.locator('#confirm-remove')).toHaveText('Delete');
    // Addresses are only ever lost on purpose: the book's own name unlocks it.
    await expect(reopened.locator('#confirm-remove')).toBeDisabled();
    await reopened.locator('#remove-name').fill('my tags');
    await expect(reopened.locator('#confirm-remove')).toBeDisabled();
    await reopened.locator('#remove-name').fill(' My tags ');
    await expect(reopened.locator('#confirm-remove')).toBeEnabled();
    await reopened.locator('#keep-book').click();
    await expect(reopened.locator('#remove-dialog')).toBeHidden();
    // A book large enough to be worth searching shows a screenful, not all of
    // it, and carrying one in is a single pass over its pages.
    const carried = Array.from({ length: 300 }, (_, index) => ({
      address: '0x' + index.toString(16).padStart(40, '0'), scope: 'global',
      tags: ['Carried in ' + index],
    }));
    const imported = await reopened.evaluate(async records => {
      const { rpc } = await import('./shared.js');
      const { state } = await rpc({ type: 'State' });
      return rpc({ type: 'Import', book: state.activeBook, records });
    }, carried);
    expect(imported.added).toBe(300);
    await expect(reopened.locator('#results tr')).toHaveCount(250);
    await expect(reopened.locator('#shown')).toContainText('Showing 250 of 301');
    // The complete book remains browsable when a name is not known in advance.
    await reopened.getByRole('button', { name: 'Show more' }).click();
    await expect(reopened.locator('#results tr')).toHaveCount(301);
    const last = reopened.locator('.record').last();
    await last.click();
    await reopened.getByRole('textbox', { name: 'Tag 1' }).press('Escape');
    await expect(last).toBeFocused();
    await reopened.locator('#search').fill('Carried');
    await reopened.locator('#search').fill('Carried in 199');
    await reopened.locator('#search').press('Enter');
    await expect(reopened.getByRole('dialog').locator('code')).toHaveText(checksumAddress(carried[199].address));
    await reopened.keyboard.press('Escape');
    await expect(reopened.locator('#results tr')).toHaveCount(1);
    await expect(reopened.locator('#shown')).toBeHidden();

    // Connecting and copying stay separate, and the copy waits where the
    // emptiness is rather than demanding an answer on the way in. The remote
    // server was emptied above, so forgetting that book and connecting again
    // is a book opening empty beside one holding three hundred names.
    const pick = async name => {
      await reopened.locator('#location').click();
      await reopened.getByRole('menuitemradio', { name: new RegExp(name) }).click();
    };
    await pick('Remote');
    await reopened.locator('#location').click();
    await reopened.getByRole('menuitem', { name: 'Remove this book' }).click();
    // Forgetting a server book loses nothing, so it asks for nothing typed.
    await expect(reopened.locator('#remove-name')).toBeHidden();
    await reopened.locator('#confirm-remove').click();
    await expect(reopened.locator('#remove-dialog')).toBeHidden();
    await expect(reopened.locator('#shown')).toContainText('Showing 250 of 301');

    await reopened.locator('#location').click();
    await reopened.getByRole('menuitem', { name: 'Connect to a server' }).click();
    await reopened.locator('#connect-link').fill(`${remote}#key=${writer}`);
    await reopened.locator('#connect').click();
    await expect(reopened.locator('#server')).toBeHidden({ timeout: 10000 });
    await expect(reopened.locator('#copy-in')).toHaveText('Copy 301 addresses from My tags');
    await reopened.locator('#copy-in').click();
    // Carried over into the book it was offered for, and the one it came from
    // still holds every name it had.
    await expect(reopened.locator('#shown')).toContainText('Showing 250 of 301', { timeout: 15000 });
    await expect(reopened.locator('#copy-in')).toBeHidden();
    expect((await (await api.get(remote+'/tags')).json()).records).toHaveLength(301);
    await pick('My tags');
    await expect(reopened.locator('#shown')).toContainText('Showing 250 of 301');

    // Reconnect the same remote with a reader key; cached labels remain available in every view.
    await reopened.locator('#location').click();
    await reopened.getByRole('menuitem', { name: 'Connect to a server' }).click();
    await reopened.locator('#connect-link').fill(`${remote}#key=${reader}`);
    await reopened.locator('#connect').click();
    await expect(reopened.locator('#server')).toBeHidden();
    await expect(reopened.locator('#add-address')).toBeHidden();
    await expect(reopened.locator('#import')).toBeHidden();
    const readerPopup = await context.newPage();
    await readerPopup.goto(`chrome-extension://${id}/popup.html`);
    await readerPopup.locator('#lookup').fill('0x' + 'fe'.repeat(20));
    await expect(readerPopup.locator('#lookup-status')).toContainText('No saved names');
    await expect(readerPopup.locator('#lookup-result')).toContainText('This book is read only');
    await expect(readerPopup.locator('#sync')).toContainText('Read only');
    await expect(readerPopup.getByRole('button', { name: 'Add tags' })).toHaveCount(0);
    await expect(website.getByRole('button', { name: 'Edit wallet tags' })).toHaveCount(0);

    expect(errors).toEqual([]);
  } finally {
    await context.close(); await api.dispose(); await rm(profile,{recursive:true,force:true});
  }
});

test('popup finder searches, copies and adds an address in a chosen scope', async () => {
  test.setTimeout(60000);
  const profile = await mkdtemp(path.join(tmpdir(), '0xtagger-finder-test-'));
  const extension = path.join(profile, 'extension');
  await cp(path.resolve('extension'), extension, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    ...testBrowserLaunchOptions(),
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id = worker.url().split('/')[2];
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:8719' });
    const site = context.pages()[0];
    await site.goto('http://127.0.0.1:8719/tests/fixtures/generic.html');
    const popup = await context.newPage();
    await popup.bringToFront();
    await popup.goto(`chrome-extension://${id}/popup.html`);
    const lookup = popup.locator('#lookup');
    await expect(lookup).toBeFocused();
    await expect(popup.locator('#sync')).toHaveText('On this device');

    const address = '0x' + 'ef'.repeat(20);
    await lookup.fill(address.slice(0, 12));
    await expect(popup.getByRole('button', { name: 'Add tags' })).toHaveCount(0);
    await lookup.fill(address);
    await expect(popup.locator('#lookup-copy')).toBeVisible();
    await expect(popup.locator('#lookup-result .lookup-item')).toHaveCount(0);
    await popup.getByRole('combobox', { name: 'Where new tags apply' }).selectOption('eip155:8453');
    await popup.getByRole('button', { name: 'Add tags' }).click();
    await expect(popup.locator('#home')).toBeHidden();
    await expect(popup.locator('#editor-host .save-scope').first()).toHaveText('Base');
    await popup.getByRole('textbox', { name: 'Tag 1' }).fill('Base payroll');
    await popup.getByRole('textbox', { name: 'Tag 1' }).press('Enter');
    await expect(popup.locator('#home')).toBeVisible();
    await expect(popup.locator('#lookup-result .lookup-item')).toContainText('Base payroll');

    const display = checksumAddress(address);
    await popup.locator('#lookup-copy').click();
    await expect(popup.getByRole('button', { name: 'Address copied' })).toBeVisible();
    await site.bringToFront();
    expect(await site.evaluate(() => navigator.clipboard.readText())).toBe(display);
    await popup.bringToFront();

    // A paste while the worker wakes must find the saved record, never
    // offering to create it in the meantime or dropping the user's input.
    await popup.addInitScript(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      const ready = new Promise(resolve => { window.releaseBook = resolve; });
      chrome.runtime.sendMessage = async message => {
        if (message.type === 'State') await ready;
        return send(message);
      };
    });
    await popup.reload();
    await expect(lookup).toBeFocused();
    await popup.keyboard.insertText(display);
    await expect(popup.getByRole('button', { name: 'Add tags' })).toHaveCount(0);
    await popup.evaluate(() => window.releaseBook());
    await expect(popup.locator('.lookup-item')).toContainText('Base payroll');
    await expect(lookup).toHaveValue(display);

    // A refused copy may answer after the user has moved on. Its fallback
    // selection must never replace the new search with the old address.
    await popup.evaluate(() => {
      navigator.clipboard.writeText = () => new Promise((_, reject) => {
        window.refuseCopy = () => { delete navigator.clipboard.writeText; reject(new Error('Unavailable')); };
      });
    });
    await popup.locator('#lookup-copy').click();
    await lookup.fill('payroll');
    await popup.evaluate(() => window.refuseCopy());
    await expect(lookup).toHaveValue('payroll');
    await expect(popup.locator('.lookup-item')).toHaveCount(1);
    await expect(popup.locator('.lookup-item'))
      .toHaveAccessibleName(/^Base payroll, Base, 0x.+, Show address details$/);
    // A blocked clipboard still offers the entire checksum, never the
    // shortened string printed beside the matching name.
    await popup.evaluate(() => {
      navigator.clipboard.writeText = async () => { throw new Error('Unavailable'); };
    });
    await popup.locator('.lookup-copy').click();
    await expect(lookup).toHaveValue(display);
    expect(await lookup.evaluate(field => field.value.slice(field.selectionStart, field.selectionEnd))).toBe(display);
    await popup.evaluate(() => { delete navigator.clipboard.writeText; });
    await lookup.press('Escape');
    await expect(lookup).toHaveValue('payroll');
    await popup.locator('.lookup-copy').click();
    await expect(popup.getByRole('button', { name: `Copied ${display}` })).toBeVisible();
    await lookup.press('ArrowDown');
    await expect(popup.locator('.lookup-item')).toBeFocused();
    await popup.locator('.lookup-item').press('Enter');
    await expect(lookup).toHaveValue(display);
    await expect(popup.locator('#lookup-result .lookup-item')).toContainText('Base');
    await expect(popup.locator('#lookup-result .lookup-item'))
      .toHaveAccessibleName('Base payroll, Base, Edit tags');
    await lookup.press('Escape');
    await expect(lookup).toHaveValue('payroll');
    await lookup.press('Enter');
    await expect(lookup).toHaveValue(display);
    // Dismissal must never write this draft, even if the user closes with
    // the header button. An explicit Save goes to the same address and chain.
    const currentTags = () => popup.evaluate(async () => {
      const { result } = await chrome.runtime.sendMessage({ type: 'State' });
      return result.state.records.map(({ address, scope, tags }) => ({ address, scope, tags }));
    });
    for (const action of ['Close editor', 'Cancel', 'Escape', 'Save']) {
      await popup.locator('.lookup-item').click();
      const tag = popup.getByRole('textbox', { name: 'Tag 1' });
      await tag.fill('Revised payroll');
      if (action === 'Escape') await tag.press('Escape');
      else await popup.getByRole('button', { name: action, exact: true }).click();
      await expect(popup.locator('#home')).toBeVisible();
      expect(await currentTags()).toEqual([{ address, scope: 'eip155:8453', tags: [action === 'Save' ? 'Revised payroll' : 'Base payroll'] }]);
    }

    const addGlobal = await popup.evaluate(async at => {
      const state = (await chrome.runtime.sendMessage({ type: 'State' })).result.state;
      return chrome.runtime.sendMessage({ type: 'Save', draft: {
        book: state.activeBook, address: at, changes: [{ scope: 'global', tags: ['Everywhere', 'Universal'], version: null }],
      } });
    }, address);
    expect(addGlobal.ok, addGlobal.error).toBe(true);
    // One address is one search hit. Exact lookup shows each network-specific
    // name in the same group and opens the editor for that scope.
    await expect(popup.locator('#lookup-result .lookup-item')).toHaveCount(2);
    await expect(popup.locator('#lookup-result .lookup-item').first()).toContainText('Everywhere');
    await expect(popup.locator('#lookup-result .lookup-item').first()).toContainText('Other networks');
    await expect(popup.locator('#lookup-result .lookup-item').nth(1)).toContainText('Revised payroll');
    await expect(popup.locator('#lookup-result .lookup-item').nth(1).locator('small')).toHaveText('Base');
    await expect(popup.locator('#lookup-result .more-count')).toHaveText('+1');
    await popup.locator('#lookup-result .lookup-item').first().click();
    await expect(popup.locator('#editor-host .save-scope').first()).toHaveText('All networks');
    await popup.getByRole('button', { name: 'Close editor' }).click();
    await popup.locator('#lookup-result .lookup-item').nth(1).click();
    await expect(popup.locator('#editor-host .save-scope').first()).toHaveText('Base');
    await popup.getByRole('button', { name: 'Close editor' }).click();
    // A scoped result stays the keyboard target even with a global tag.
    await lookup.fill('payroll');
    await lookup.selectText();
    await lookup.press('ControlOrMeta+c');
    await site.bringToFront();
    expect(await site.evaluate(() => navigator.clipboard.readText())).toBe('payroll');
    await popup.bringToFront();
    await lookup.press('End');
    await lookup.press('ControlOrMeta+c');
    await expect(popup.getByRole('button', { name: `Copied ${display}` })).toBeVisible();
    await site.bringToFront();
    expect(await site.evaluate(() => navigator.clipboard.readText())).toBe(display);
    await popup.bringToFront();
    await lookup.press('Enter');
    await lookup.press('Enter');
    await expect(popup.getByRole('textbox', { name: 'Tag 1' })).toHaveValue('Revised payroll');
    await expect(popup.locator('#editor-host .save-scope').first()).toHaveText('Base');
    await popup.keyboard.press('Escape');
    await lookup.fill('Universal');
    await expect(popup.locator('#lookup-result .lookup-item')).toHaveCount(1);
    await expect(popup.locator('#lookup-result .lookup-name strong')).toHaveText('Universal');
    await expect(popup.locator('#lookup-result .lookup-item small')).toContainText('Everywhere');
    await expect(popup.locator('#lookup-result .lookup-item')).not.toContainText('Alias:');
    await lookup.press('Enter');
    await lookup.press('Enter');
    await expect(popup.getByRole('textbox', { name: 'Tag 2' })).toBeFocused();
    await expect(popup.getByRole('textbox', { name: 'Tag 2' })).toHaveValue('Universal');
    await popup.keyboard.press('Escape');
    await lookup.fill(address.slice(0, 12));
    await expect(popup.locator('#lookup-result .lookup-item')).toHaveCount(1);

    const custom = '0x' + '12'.repeat(20);
    await lookup.fill(custom);
    await popup.getByRole('combobox', { name: 'Where new tags apply' }).selectOption('custom');
    await popup.getByRole('textbox', { name: 'Chain ID' }).fill('0');
    await popup.getByRole('button', { name: 'Add tags' }).click();
    await expect(popup.locator('.lookup-error')).toContainText('known network');
    const chainField = popup.getByRole('textbox', { name: 'Chain ID' });
    await chainField.fill('421');
    const unrelated = await popup.evaluate(async () => {
      const state = (await chrome.runtime.sendMessage({ type: 'State' })).result.state;
      return chrome.runtime.sendMessage({ type: 'Save', draft: {
        book: state.activeBook, address: '0x' + 'ab'.repeat(20),
        changes: [{ scope: 'global', tags: ['Ops expenses', 'Ops'], version: null }] } });
    });
    expect(unrelated.ok, unrelated.error).toBe(true);
    await expect(chainField).toBeFocused();
    await popup.keyboard.type('70');
    await popup.keyboard.press('Enter');
    await expect(popup.locator('#editor-host .save-scope').first()).toHaveText('Chain 42170');
    await popup.getByRole('textbox', { name: 'Tag 1' }).fill('Custom chain');
    await popup.getByRole('textbox', { name: 'Tag 1' }).press('Enter');
    await expect(popup.locator('#lookup-result .lookup-item')).toContainText('Chain 42170');
    await lookup.fill('ops');
    await expect(popup.locator('.lookup-name strong')).toHaveText('Ops');
    await expect(popup.locator('.lookup-alias')).toHaveText('Ops expenses');

    // "N more" is a way to the rest of these matches, not to the whole book.
    const seeded = await popup.evaluate(async () => {
      const state = (await chrome.runtime.sendMessage({ type: 'State' })).result.state;
      for (let index = 0; index < 6; index += 1) {
        const at = '0x' + String(index).repeat(40);
        const done = await chrome.runtime.sendMessage({ type: 'Save', draft: {
          book: state.activeBook, address: at, changes: [{ scope: 'global', tags: [`Vault ${index}`], version: null }] } });
        if (!done.ok) return done;
      }
      return { ok: true };
    });
    expect(seeded.ok, seeded.error).toBe(true);
    await lookup.fill('vault');
    const more = popup.locator('.lookup-more');
    await expect(more).toHaveText('1 more');
    await more.click();
    await expect.poll(async () => {
      const opened = context.pages().find(page => page.url().startsWith(`chrome-extension://${id}/book.html`));
      return opened ? opened.locator('#search').inputValue() : null;
    }).toBe('vault');
    const bookTab = context.pages().find(page => page.url().startsWith(`chrome-extension://${id}/book.html`));
    await expect(bookTab.locator('.record')).toHaveCount(6);
    await bookTab.locator('.record').first().click();
    await bookTab.getByRole('textbox', { name: 'Tag 1' }).fill('Unsaved book edit');
    await popup.bringToFront();
    await lookup.fill('0x');
    await popup.locator('.lookup-more').click();
    await expect(bookTab.locator('#search')).toHaveValue('0x');
    await expect(bookTab.getByRole('textbox', { name: 'Tag 1' })).toHaveValue('Unsaved book edit');
    expect(context.pages().filter(page => page.url().startsWith(`chrome-extension://${id}/book.html`))).toHaveLength(1);
    await bookTab.close();
    await popup.bringToFront();
    // Leave the field as the custom-chain address the next step reads.
    await lookup.fill(custom);

    const switched = await popup.evaluate(async () => {
      const added = await chrome.runtime.sendMessage({ type: 'AddBook', name: 'Other', storage: { kind: 'device' } });
      if (!added.ok) return added;
      return chrome.runtime.sendMessage({ type: 'Use', book: added.result.book });
    });
    expect(switched.ok, switched.error).toBe(true);
    await expect(lookup).toHaveValue(checksumAddress(custom));
    await expect(popup.getByRole('button', { name: 'Add tags' })).toBeVisible();
  } finally {
    await context.close(); await rm(profile, { recursive: true, force: true });
  }
});

// Importing is one screen you read: what is going where, what is already
// yours, and one button. The write that follows comes from the book page,
// never from the website the names were read on.
test('installed extension: a file is reviewed before it lands, and a page cannot import', async () => {
  test.setTimeout(90000);
  const other = '0x' + 'cd'.repeat(20);
  const profile = await mkdtemp(path.join(tmpdir(), '0xtagger-chrome-import-'));
  const extension = path.join(profile, 'extension');
  await cp(path.resolve('extension'), extension, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['http://127.0.0.1/*', 'https://127.0.0.1/*'];
  await writeFile(path.join(extension, 'manifest.json'), JSON.stringify(manifest));
  const context = await chromium.launchPersistentContext(profile, {
    ...testBrowserLaunchOptions(),
    channel: 'chromium', headless: true, ignoreHTTPSErrors: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--ignore-certificate-errors'],
  });
  const errors = [];
  context.on('weberror', error => errors.push(error.error().message));
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id = worker.url().split('/')[2];
    const book = await context.newPage();
    await book.goto(`chrome-extension://${id}/book.html`);
    await expect(book.locator('.book')).toBeVisible();

    // Something already in the book, so the review has a name to keep.
    await book.evaluate(async at => {
      await chrome.runtime.sendMessage({ type: 'Save',
        draft: { book: (await chrome.runtime.sendMessage({ type: 'State' })).result.state.activeBook,
          address: at, changes: [{ scope: 'global', tags: ['Treasury'], version: null }] } });
    }, address);
    await expect(book.locator('#results tr')).toHaveCount(1);

    // A file carried onto the page is the same file as one picked from a
    // dialog, and the page itself is the target: no small area to find, and
    // nothing on screen until something is actually being carried over it.
    await expect(book.locator('#drop')).toBeHidden();
    const carried = await book.evaluateHandle(text => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([text], 'carried.json', { type: 'application/json' }));
      return transfer;
    }, JSON.stringify({ records: [{ address: '0x' + '34'.repeat(20), scope: 'global', tags: ['Dropped in'] }] }));
    await book.dispatchEvent('body', 'dragenter', { dataTransfer: carried });
    await expect(book.locator('#drop')).toBeVisible();
    await book.dispatchEvent('body', 'drop', { dataTransfer: carried });
    await expect(book.locator('#drop')).toBeHidden();
    await expect(book.locator('#review')).toBeVisible();
    await expect(book.locator('#review-into')).toContainText('carried.json');
    await expect(book.locator('#review-rows')).toContainText('Dropped in');
    await book.locator('#cancel-import').click();

    // One book is one decision, so a handful at once is refused rather than
    // guessed at — and the reason stays up, instead of being wiped by the
    // review that would otherwise have opened over it.
    const several = await book.evaluateHandle(text => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([text], 'one.json', { type: 'application/json' }));
      transfer.items.add(new File([text], 'two.json', { type: 'application/json' }));
      return transfer;
    }, JSON.stringify({ records: [{ address: '0x' + '56'.repeat(20), scope: 'global', tags: ['Not read'] }] }));
    await book.dispatchEvent('body', 'drop', { dataTransfer: several });
    await expect(book.locator('#message')).toHaveText('2 files. Drop one book at a time.');
    await expect(book.locator('#review')).toBeHidden();
    await expect(book.locator('#message')).toHaveText('2 files. Drop one book at a time.');

    await book.locator('#import-file').setInputFiles({ name: 'invalid.csv', mimeType: 'text/csv',
      buffer: Buffer.concat([Buffer.from(`${other},Caf`), Buffer.from([0xe9])]) });
    await expect(book.locator('#message')).toContainText('UTF-8');
    await expect(book.locator('#review')).toBeHidden();

    // Safe's signer export: no header, no network, and a signer nobody named.
    const file = [`${address},Safe calls it this`, `${other},dudesahn`, `${'0x' + 'ef'.repeat(20)},`].join('\n');
    await book.locator('#import-file').setInputFiles({ name: '1-signers.csv', mimeType: 'text/csv', buffer: Buffer.from(file) });

    await expect(book.locator('#review')).toBeVisible();
    await expect(book.locator('.book-panel')).toBeHidden();
    await expect(book.locator('#review-rows tr')).toHaveCount(1);
    await expect(book.locator('#review-rows')).toContainText('dudesahn');
    await expect(book.locator('#review-summary')).toContainText('1 name you already have was kept');
    await expect(book.locator('#review-summary')).toContainText('1 unnamed row skipped');
    // The file named no network, so the choice is shown rather than asked.
    await expect(book.locator('#review-scope')).toBeVisible();
    await expect(book.locator('#review-rows')).toContainText('All networks');
    await expect(book.locator('#confirm-import')).toHaveText('Import 1 name');

    // Changing the one network choice reworks the screen before anything lands.
    await book.getByRole('combobox', { name: 'Import network' }).selectOption('eip155:8453');
    await expect(book.locator('#review-rows')).toContainText('Base');
    const include = book.getByRole('checkbox', { name: /^Import dudesahn on / });
    await include.uncheck();
    await expect(book.locator('#confirm-import')).toBeDisabled();
    await book.getByRole('combobox', { name: 'Import network' }).selectOption('global');
    await expect(include).not.toBeChecked();
    await include.check();
    await expect(include).toBeFocused();
    await expect(book.locator('#confirm-import')).toHaveText('Import 1 name');

    await book.locator('#confirm-import').click();
    await expect(book.locator('#review')).toBeHidden();
    await expect(book.locator('#message')).toContainText('1 name imported');
    await expect(book.locator('#results tr')).toHaveCount(2);
    // Network and source have separate fields, and both remain searchable.
    await expect(book.locator('#results tr', { hasText: 'dudesahn' }).locator('.network-cell'))
      .toHaveText('All networks');
    await expect(book.locator('#results tr', { hasText: 'dudesahn' }).locator('.source-cell'))
      .toHaveText("Safe's address book");
    await expect(book.locator('#results tr', { hasText: 'Treasury' }).locator('.source-cell'))
      .toHaveText('—');
    await book.locator('#search').fill('safe');
    await expect(book.locator('#results tr')).toHaveCount(1);
    await expect(book.locator('#results tr')).toContainText('dudesahn');
    await book.locator('#search').fill('');
    await book.setViewportSize({ width: 375, height: 800 });
    await book.locator('#results tr', { hasText: 'dudesahn' }).locator('.record').click();
    await expect(book.getByRole('dialog', { name: 'Edit wallet tags' })).toContainText("Source: Safe's address book");
    await book.getByRole('button', { name: 'Close editor' }).click();
    await book.setViewportSize({ width: 1280, height: 800 });
    // The name already held was never touched, and the new one kept its origin.
    const held = await book.evaluate(async () =>
      (await chrome.runtime.sendMessage({ type: 'State' })).result.state.records);
    expect(held.find(item => item.address === address).tags).toEqual(['Treasury']);
    expect(held.find(item => item.address === other)).toMatchObject({ tags: ['dudesahn'], scope: 'global' });

    // A website can be asked what it keeps; it never decides what is done with
    // the answer. The extension declares no externally_connectable, so a page
    // has nothing to send with, and the worker refuses these verbs from
    // anything that is not one of its own views regardless.
    // Making a book on this device is one click and a name typed where the
    // name lives. No dialog stands between the two.
    await book.locator('#location').click();
    await book.getByRole('menuitem', { name: 'New on this device' }).click();
    await expect(book.locator('.name-edit')).toBeFocused();
    await book.locator('.name-edit').fill('Scratch');
    await book.locator('.name-edit').press('Enter');
    await expect(book.locator('#location')).toHaveText('Scratch');
    await expect(book.locator('#results tr')).toHaveCount(0);
    await book.keyboard.press('Escape');

    // A link is read as it is typed and never reached for: a bad one is named
    // before Connect, and Connect is the only thing that goes anywhere.
    await book.locator('#location').click();
    await book.getByRole('menuitem', { name: 'Connect to a server' }).click();
    await expect(book.locator('#connect-link')).toBeFocused();
    await book.locator('#connect-link').fill('http://127.0.0.1:8712');
    await expect(book.locator('#server-error')).toContainText('no access key');
    await expect(book.locator('#location')).toHaveText('Scratch');
    // The key goes with the dialog rather than lingering in the field.
    await book.getByRole('button', { name: 'Cancel' }).click();
    await book.locator('#location').click();
    await book.getByRole('menuitem', { name: 'Connect to a server' }).click();
    await expect(book.locator('#connect-link')).toHaveValue('');
    await book.keyboard.press('Escape');

    const site = await context.newPage();
    await site.goto('http://127.0.0.1:8719/tests/fixtures/generic.html');
    expect(await site.evaluate(() => typeof chrome === 'undefined' || !chrome.runtime?.sendMessage)).toBe(true);

    // The whole asking round trip, through the real worker: a trusted view asks
    // a tab what it keeps, the answer is held for the book page, and reading it
    // takes it away so the same names cannot arrive twice.
    const tabId = await worker.evaluate(async () =>
      (await chrome.tabs.query({ url: 'http://127.0.0.1:8719/*' }))[0].id);
    const origin = new URL(site.url()).origin;
    const action = message => book.evaluate(value => chrome.runtime.sendMessage(value), { tabId, origin, ...message });
    const refused = await action({ type: 'Harvest' });
    expect(refused.ok).toBe(false);
    expect(refused.error).toMatch(/Enable this website/);
    expect((await action({ type: 'Retry' })).ok).toBe(false);

    // A popup opened on a different origin cannot grant access to this tab.
    for (const stale of [null, 'https://other.example']) {
      expect((await action({ type: 'Site', origin: stale, enabled: true })).ok).toBe(false);
    }
    const turnedOn = await action({ type: 'Site', enabled: true });
    expect(turnedOn.ok, turnedOn.error).toBe(true);
    await site.reload();
    await expect(site.locator('#wallet')).toHaveAttribute('data-0xtagger-address', address);
    expect((await action({ type: 'Retry', origin: 'https://other.example' })).ok).toBe(false);
    expect(await action({ type: 'Retry' })).toMatchObject({ ok: true, result: { health: { origin, status: 'ready' } } });
    expect((await action({ type: 'Harvest', origin: 'https://other.example' })).ok).toBe(false);
    const asked = await action({ type: 'Harvest' });
    expect(asked.ok).toBe(true);
    // This page's adapter keeps no book of its own, so there is nothing to bring.
    expect(asked.result.count).toBe(0);
    expect((await worker.evaluate(() => chrome.storage.session.get('pendingImport'))).pendingImport).toBeUndefined();

    // A book page that was already open hears about names a website was asked
    // for, rather than only looking once while it was starting up. Opening the
    // tab the popup focuses must not be the difference between a review and a
    // book that sits there saying nothing.
    const third = '0x' + 'ef'.repeat(20);
    await worker.evaluate(async records =>
      chrome.storage.session.set({ pendingImport: { records, origin: 'https://app.safe.global' } }),
      [{ address: third, scope: 'global', tags: ['dudesahn'], source: 'safe:address-book' }]);
    // Waking the worker and opening the book can take a moment; the point is
    // that it arrives without the tab being reopened, not that it is instant.
    await expect(book.locator('#review')).toBeVisible({ timeout: 15000 });
    await expect(book.locator('#review-rows')).toContainText('dudesahn');
    await expect(book.locator('#review-into')).toContainText("Safe's address book");
    // Read once and taken away, so the same names cannot arrive twice.
    expect((await book.evaluate(async () =>
      await chrome.runtime.sendMessage({ type: 'PendingImport' }))).result).toBe(null);

    // A second import arriving while this one is being read waits its turn
    // rather than interrupting, and is not stranded there by waiting: closing
    // the open review is the moment to look again.
    const fourth = '0x' + '12'.repeat(20);
    await worker.evaluate(async records =>
      chrome.storage.session.set({ pendingImport: { records, origin: 'https://app.safe.global' } }),
      [{ address: fourth, scope: 'global', tags: ['wavey'], source: 'safe:address-book' }]);
    await expect(book.locator('#review-rows')).toContainText('dudesahn');
    await expect(book.locator('#review-rows')).not.toContainText('wavey');
    await book.locator('#cancel-import').click();
    await expect(book.locator('#review')).toBeVisible({ timeout: 15000 });
    await expect(book.locator('#review-rows')).toContainText('wavey');
    await book.locator('#cancel-import').click();
    await expect(book.locator('#review')).toBeHidden();

    // Reviewing a page at a time must not limit the write to the visible
    // page. The two exclusions belong to the original rows on either side.
    const many = Array.from({ length: 101 }, (_, i) => ({
      address: '0x' + (i + 1).toString(16).padStart(40, '0'), scope: 'global', tags: [`Wallet ${i}`],
    }));
    await book.locator('#import-file').setInputFiles({
      name: 'many.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ records: many })),
    });
    const all = book.getByRole('checkbox', { name: /Select all/ });
    await all.uncheck();
    await book.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(book.getByRole('checkbox', { name: /^Import Wallet 100 on / })).not.toBeChecked();
    await all.check();
    await book.getByRole('button', { name: 'Previous', exact: true }).click();
    await expect(book.getByRole('checkbox', { name: /^Import Wallet 0 on / })).toBeChecked();
    await book.getByRole('checkbox', { name: /^Import Wallet 0 on / }).uncheck();
    await book.getByRole('button', { name: 'Next', exact: true }).click();
    await book.getByRole('checkbox', { name: /^Import Wallet 100 on / }).uncheck();
    await book.getByRole('combobox', { name: 'Import network' }).selectOption('eip155:8453');
    await book.getByRole('button', { name: 'Import 99 names' }).click();
    await expect(book.locator('#message')).toContainText('99 names imported');
    const imported = await book.evaluate(async () =>
      (await chrome.runtime.sendMessage({ type: 'State' })).result.state.records);
    expect(imported.map(item => item.address).sort()).toEqual(many.slice(1, -1).map(item => item.address));
    expect(imported.every(item => item.scope === 'eip155:8453')).toBe(true);

    // Both extension views load and run clean; a typo in either is a trial
    // that fails on its first morning.
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await expect(popup.locator('#location')).toBeVisible();
    // No website keeping names of its own, so the row is not there at all.
    await expect(popup.locator('#import-site')).toBeHidden();
    await popup.close();

    expect(errors).toEqual([]);
  } finally {
    await context.close(); await rm(profile, { recursive: true, force: true });
  }
});

async function localExtension(profile) {
  const extension = path.join(profile, 'extension');
  await cp(path.resolve('extension'), extension, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(path.join(extension, 'manifest.json'), JSON.stringify(manifest));
  return chromium.launchPersistentContext(profile, { ...testBrowserLaunchOptions(), channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
}

test('site access stays separate from live wallet matches and the active book', async () => {
  const profile = await mkdtemp(path.join(tmpdir(), '0xtagger-site-'));
  const context = await localExtension(profile);
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const site = context.pages()[0];
    await site.goto('http://127.0.0.1:8719/tests/fixtures/frame.html');
    const popup = await context.newPage();
    await site.bringToFront();
    await popup.goto(new URL('popup.html', worker.url()).href);
    const toggle = popup.getByRole('switch', { name: 'Show my tags on this website' });
    const status = popup.locator('#site-status');
    await expect(toggle).not.toBeChecked();
    // The native permission prompt is outside Playwright. Decline once,
    // then let the actual loopback grant and registration take effect.
    await popup.evaluate(() => {
      const request = chrome.permissions.request.bind(chrome.permissions);
      chrome.permissions.request = async args => {
        window.asked = args;
        chrome.permissions.request = request;
        return false;
      };
    });
    await toggle.click();
    await expect(status).toContainText('Access declined');
    expect(await popup.evaluate(() => window.asked)).toEqual({ origins: ['http://127.0.0.1/*'] });
    expect(await worker.evaluate(() => chrome.storage.session.get('pendingSite'))).toEqual({});
    await expect(toggle).not.toBeChecked();
    await expect(site.locator('[data-0xtagger-address]')).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(status).toHaveText('1 wallet found · No matching tags');
    // A second display of a wallet does not double its count.
    await site.evaluate(at => {
      for (const text of [at, '0x' + 'cd'.repeat(20)]) {
        const link = document.createElement('a');
        link.href = '#duplicate'; link.textContent = text;
        document.querySelector('main').append(link);
      }
    }, address);
    await expect(site.locator('[data-0xtagger-address]')).toHaveCount(3);
    await expect(status).toHaveText('2 wallets found · No matching tags');
    await popup.evaluate(async address => {
      const { result } = await chrome.runtime.sendMessage({ type: 'State' });
      await chrome.runtime.sendMessage({ type: 'Save', draft: {
        address, book: result.state.activeBook, changes: [{ scope: 'global', tags: ['Treasury'], version: null }],
      } });
    }, address);
    await expect(status).toHaveText('1 of 2 wallets tagged');
    await expect(site.locator('[data-0xtagger-tag="Treasury"]')).toHaveCount(2);
    await site.getByRole('button', { name: 'Edit wallet tags' }).first().click();
    await site.getByRole('switch', { name: 'Show my tags for this address' }).click();
    await expect(status).toHaveText('0 of 2 wallets tagged · 1 hidden');
    await site.keyboard.press('Escape');
    await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'AddBook', name: 'Other', storage: { kind: 'device' } }));
    await expect(status).toHaveText('2 wallets found · No matching tags');
    await site.evaluate(() => document.querySelector('main').replaceChildren());
    await expect(status).toHaveText('No wallet addresses found');
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(status).toHaveText('Tags off on this site');
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('an enabled tab that missed registration recovers without blocking popup search', async () => {
  const profile = await mkdtemp(path.join(tmpdir(), '0xtagger-startup-'));
  const context = await localExtension(profile);
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const site = context.pages()[0];
    await site.goto('http://127.0.0.1:8719/tests/fixtures/frame.html');
    const popup = await context.newPage();
    await site.bringToFront();
    await popup.goto(new URL('popup.html', worker.url()).href);
    await expect(popup.locator('#location')).toHaveText('My tags');
    await popup.evaluate(async address => {
      const { result } = await chrome.runtime.sendMessage({ type: 'State' });
      await chrome.runtime.sendMessage({ type: 'Save', draft: {
        address, book: result.state.activeBook, changes: [{ scope: 'global', tags: ['Saved wallet'], version: null }],
      } });
    }, address);
    await popup.locator('#site-toggle').click();
    const wallet = site.locator('#wallet');
    await expect(wallet).toHaveAttribute('data-0xtagger-tag', 'Saved wallet');

    // Load the next document before Chrome has the registration. Hold its
    // status reply until after the popup has answered a real lookup.
    await worker.evaluate(async () => {
      const scripts = await chrome.scripting.getRegisteredContentScripts();
      await chrome.scripting.unregisterContentScripts();
      const send = chrome.tabs.sendMessage.bind(chrome.tabs);
      const gate = new Promise(resolve => { globalThis.release = resolve; });
      chrome.tabs.sendMessage = async (tabId, message, options) => {
        if (message.type === 'Status') await gate;
        return send(tabId, message, options);
      };
      globalThis.restore = () => chrome.scripting.registerContentScripts(scripts);
    });
    await site.reload();
    await worker.evaluate(() => globalThis.restore());
    await popup.reload();
    await expect(popup.locator('#site-toggle')).toBeChecked();
    await popup.locator('#lookup').fill(address);
    await expect(popup.locator('.lookup-item')).toContainText('Saved wallet');
    await expect(wallet).not.toHaveAttribute('data-0xtagger-address');
    await worker.evaluate(() => globalThis.release());
    await expect(wallet).toHaveAttribute('data-0xtagger-tag', 'Saved wallet');
    await expect(site.getByRole('button', { name: 'Edit wallet tags' })).toHaveCount(1);
    await expect(wallet).toHaveText(address);
    await expect(popup.locator('#lookup')).toHaveValue(address);
    await popup.locator('#lookup').press('Escape');
    await expect(popup.locator('#site-status')).toHaveText('1 of 1 wallet tagged');
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('appearance changes persist in order without disturbing a component editor or its native wallet', async () => {
  const profile = await mkdtemp(path.join(tmpdir(), '0xtagger-appearance-'));
  const context = await localExtension(profile);
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const site = context.pages()[0];
    await site.goto('http://127.0.0.1:8719/tests/fixtures/page.html');
    await site.evaluate(address => {
      const host = document.createElement('wallet-card');
      host.attachShadow({ mode: 'open' }).innerHTML = '<span>' + address + '</span>';
      document.body.append(host);
    }, address);
    const popup = await context.newPage();
    await site.bringToFront();
    await popup.goto(new URL('popup.html', worker.url()).href);
    await popup.locator('#site-toggle').click();
    await site.getByRole('button', { name: 'Edit wallet tags' }).click();
    const tag = site.getByRole('textbox', { name: 'Tag 1', exact: true });
    await tag.fill('Operations');
    const settings = () => worker.evaluate(async () => (await chrome.storage.local.get('look')).look);
    const open = () => popup.getByRole('button', { name: 'Appearance' }).click();
    const radio = name => popup.getByRole('radio', { name, exact: true });
    await open();
    // Another choice arrives while storage is still handling the first.
    await worker.evaluate(() => {
      const set = chrome.storage.local.set.bind(chrome.storage.local);
      chrome.storage.local.set = async data => {
        if (data.look?.style === 'marker') throw new Error('Settings could not be saved');
        if (data.look?.style === 'mono') await new Promise(resolve => { globalThis.releaseLook = resolve; });
        return set(data);
      };
    });
    await radio('Mono').check();
    await expect.poll(() => worker.evaluate(() => Boolean(globalThis.releaseLook))).toBe(true);
    await radio('Tint').check();
    await radio('Bold').check();
    await radio('Teal').check();
    await worker.evaluate(() => globalThis.releaseLook());
    await expect.poll(settings).toEqual({ style: 'tint', weight: 'l', color: '#007f7b' });

    await popup.locator('#custom-color summary').click();
    const hex = popup.getByLabel('Hex color');
    await hex.fill('not a color');
    await hex.press('Enter');
    await expect(hex).toHaveAttribute('aria-invalid', 'true');
    expect((await settings()).color).toBe('#007f7b');
    await hex.fill('#0Ac');
    await hex.press('Enter');
    await expect.poll(settings).toEqual({ style: 'tint', weight: 'l', color: '#00aacc' });
    await popup.reload();
    await open();
    await expect(radio('Tint')).toBeChecked();
    await expect(radio('Bold')).toBeChecked();
    await expect(hex).toHaveValue('#00aacc');
    await radio('Marker').click();
    await expect(popup.locator('#message')).toContainText('Settings could not be saved');
    await expect(radio('Tint')).toBeChecked();
    expect((await settings()).style).toBe('tint');
    await popup.getByRole('button', { name: 'Reset', exact: true }).click();
    const { DEFAULT_LOOK } = await import('../../extension/look.js');
    await expect.poll(settings).toEqual(DEFAULT_LOOK);
    await expect(tag).toHaveValue('Operations');
    await tag.press('Enter');
    const wallet = site.locator('wallet-card [data-0xtagger-address]');
    await expect(wallet).toHaveText(address);
    await expect(wallet).toHaveAttribute('data-0xtagger-tag', 'Operations');
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('installed extension: descriptions stay in trusted views through reads, updates, saves and conflicts', async () => {
  const profile = await mkdtemp(path.join(tmpdir(), '0xtagger-descriptions-'));
  const context = await localExtension(profile);
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const id = worker.url().split('/')[2];
    const book = await context.newPage();
    await book.goto(`chrome-extension://${id}/book.html`);
    await expect(book.locator('.book')).toBeVisible();
    const rpc = message => book.evaluate(message => chrome.runtime.sendMessage(message), message);
    const state = async () => (await rpc({ type: 'State' })).result.state;
    const active = (await state()).activeBook;
    const save = (...changes) => ({ type: 'Save', draft: { book: active, address, changes } });
    const draft = { scope: 'global', tags: ['Investigated wallet'], version: null,
      description: 'Private research context' };
    expect((await rpc(save(draft))).ok).toBe(true);
    const first = (await state()).records[0];
    const website = await context.newPage();
    await website.goto('http://127.0.0.1:8719/tests/fixtures/generic.html');
    const [tab] = await book.evaluate(() => chrome.tabs.query({ url: 'http://127.0.0.1:8719/*' }));
    expect((await rpc({ type: 'Site', tabId: tab.id, origin: new URL(website.url()).origin, enabled: true })).ok).toBe(true);
    await expect(website.locator('#wallet')).toHaveAttribute('data-0xtagger-tag', 'Investigated wallet');
    const fromPage = async message => {
      const result = await worker.evaluate(({ tabId, message }) => chrome.scripting.executeScript({
        target: { tabId }, args: [message], func: message => chrome.runtime.sendMessage(message),
      }), { tabId: tab.id, message });
      return result[0].result;
    };
    const read = await fromPage({ type: 'State' });
    expect(read.result.state).not.toHaveProperty('books');
    expect(read.result.state).not.toHaveProperty('cameFrom');
    expect(read.result.state.records[0]).not.toHaveProperty('description');
    const rejected = await fromPage(save({ scope: 'eip155:1', tags: ['New name'], version: null },
      { ...draft, version: first.version, description: 'Replace private context' }));
    expect(rejected.ok).toBe(false);
    expect((await state()).records).toHaveLength(1);
    expect((await state()).records[0].description).toBe('Private research context');
    await worker.evaluate(tabId => chrome.scripting.executeScript({ target: { tabId }, func: () => {
      globalThis.descriptionMessages = [];
      chrome.runtime.onMessage.addListener(message => { if (message.type === 'Updated') globalThis.descriptionMessages.push(message); });
    } }), tab.id);
    const { description, ...tagOnly } = draft;
    expect((await fromPage(save({ ...tagOnly, version: first.version, tags: ['Renamed wallet'] }))).ok).toBe(true);
    const renamed = (await state()).records[0];
    expect(renamed.description).toBe('Private research context');
    expect((await rpc(save({ ...draft, tags: renamed.tags, version: renamed.version,
      description: 'Revised private context' }, { scope: 'eip155:1', version: null,
      tags: ['Ethereum name'], description: 'More private context' }))).ok).toBe(true);
    expect((await rpc({ type: 'RenameBook', book: active, name: 'Research' })).ok).toBe(true);
    const conflict = await fromPage(save({ ...tagOnly, version: first.version, tags: ['Stale name'] }));
    expect(conflict.status).toBe(409);
    expect(conflict.current.tags).toEqual(['Renamed wallet']);
    expect(conflict.current).not.toHaveProperty('description');
    const messages = async () => (await worker.evaluate(tabId => chrome.scripting.executeScript({
      target: { tabId }, func: () => globalThis.descriptionMessages,
    }), tab.id))[0].result;
    await expect.poll(async () => (await messages()).some(message => message.state)).toBe(true);
    const announced = await messages();
    expect(announced.some(message => message.changes?.length === 2)).toBe(true);
    expect(JSON.stringify(announced)).not.toContain('description');
    expect(JSON.stringify(announced)).not.toContain('private context');
    await website.getByRole('button', { name: 'Edit wallet tags', exact: true }).first().click();
    await expect(website.getByRole('dialog')).toBeVisible();
    await expect(website.getByRole('textbox', { name: /Description/ })).toHaveCount(0);
    expect(await website.locator('body').textContent()).not.toContain('private context');
    await book.locator('.record', { hasText: 'Renamed wallet' }).click();
    await expect(book.getByRole('textbox', { name: 'Description for All networks', exact: true })).toHaveValue('Revised private context');
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
