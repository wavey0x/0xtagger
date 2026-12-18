import { test, expect, request } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { checksumAddress } from '../../extension/checksum.js';

const base = 'http://127.0.0.1:8723/0xtagger';
const address = '0x' + '12'.repeat(20);
const imported = '0x' + '34'.repeat(20);
const added = '0x' + '56'.repeat(20);
const globalAdded = '0x' + '57'.repeat(20);
const writer = 'test-only_writer'.padEnd(43, 'A');
const reader = 'test-only_reader'.padEnd(43, 'A');
const key = { Authorization: `Bearer ${writer}` };

async function unlock(page, token = writer) {
  await page.goto(base + '/');
  await page.getByLabel('Book key').fill(token);
  await page.getByRole('button', { name: 'Open book' }).click();
}

test('hosted book: one server, scoped edits, stale writes and file round trip with a memory-only key', async ({ page }) => {
  const api = await request.newContext({ extraHTTPHeaders: key });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const requests = [];
  page.on('request', request => { if (request.url().startsWith(base)) requests.push(request); });
  const put = async (scope, at, tags, version = null, source) => {
    const response = await api.put(`${base}/tags/${scope}/${at}`, { data: { tags, version, ...(source ? { source } : {}) } });
    expect(response.ok()).toBeTruthy();
    return (await response.json()).record;
  };
  try {
    await put('eip155:1', address, ['Ethereum treasury'], null, 'safe:address-book');
    await put('eip155:8453', address, ['Base treasury']);
    await unlock(page);
    await expect(page.locator('#results tr')).toHaveCount(2);
    await expect(page.locator('#count')).toHaveText('1 address');
    expect(await page.evaluate(() => Boolean(globalThis.chrome?.runtime))).toBe(false);

    await page.locator('.record', { hasText: 'Ethereum treasury' }).click();
    await page.getByRole('textbox', { name: 'Tag 1', exact: true }).fill('Ethereum edited');
    await page.getByRole('textbox', { name: 'Tag 1', exact: true }).press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    let records = (await (await api.get(base + '/tags')).json()).records;
    const ethereum = records.find(item => item.scope === 'eip155:1');
    expect(ethereum).toMatchObject({ address, tags: ['Ethereum edited'], source: 'safe:address-book' });
    expect(records.find(item => item.scope === 'eip155:8453').tags).toEqual(['Base treasury']);

    await page.locator('.record', { hasText: 'Ethereum edited' }).click();
    await page.getByRole('textbox', { name: 'Tag 1', exact: true }).fill('An older draft');
    await put('eip155:1', address, ['Saved by the extension'], ethereum.version);
    await page.getByRole('textbox', { name: 'Tag 1', exact: true }).press('Enter');
    await expect(page.getByRole('button', { name: 'Use these', exact: true })).toBeVisible();
    expect((await (await api.get(base + '/tags')).json()).records.find(item => item.scope === 'eip155:1').tags).toEqual(['Saved by the extension']);
    await page.getByRole('button', { name: 'Use these', exact: true }).click();
    await page.getByRole('textbox', { name: 'Tag 1', exact: true }).press('Escape');
    await page.locator('#refresh').click();
    await expect(page.locator('.record', { hasText: 'Saved by the extension' })).toHaveCount(1);

    await page.getByRole('button', { name: '+ Add address', exact: true }).click();
    await page.locator('#manual-address').fill(globalAdded);
    await page.getByRole('button', { name: 'Add tags', exact: true }).click();
    await expect(page.getByRole('dialog').locator('.save-scope')).toHaveText('All networks');
    await page.getByRole('textbox', { name: 'Tag 1', exact: true }).fill('An all-networks tag');
    await page.getByRole('textbox', { name: 'Tag 1', exact: true }).press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.getByRole('button', { name: '+ Add address', exact: true }).click();
    await page.locator('#manual-address').fill(added);
    await page.getByRole('combobox', { name: 'Network', exact: true }).selectOption('eip155:10');
    await page.getByRole('button', { name: 'Add tags', exact: true }).click();
    await page.getByRole('textbox', { name: 'Tag 1', exact: true }).fill('New Optimism tag');
    await page.getByRole('textbox', { name: 'Tag 1', exact: true }).press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.locator('#import-file').setInputFiles({ name: 'safe.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ records: [{ address: imported, scope: 'eip155:8453', tags: ['Imported'], source: 'safe:address-book' }] })) });
    await expect(page.locator('#review-rows')).toContainText('Imported');
    await page.getByRole('button', { name: 'Import 1 name', exact: true }).click();
    await expect(page.locator('#review')).toBeHidden();
    await unlock(page);
    await expect(page.locator('#results tr')).toHaveCount(5);
    records = (await (await api.get(base + '/tags')).json()).records;
    expect(records.find(item => item.address === added)).toMatchObject({ scope: 'eip155:10', tags: ['New Optimism tag'] });
    expect(records.find(item => item.address === globalAdded)).toMatchObject({ scope: 'global', tags: ['An all-networks tag'] });
    expect(records.find(item => item.address === imported)).toMatchObject({ scope: 'eip155:8453', source: 'safe:address-book' });

    const downloaded = page.waitForEvent('download');
    await page.locator('#export').click();
    const download = await downloaded;
    expect(JSON.parse(await readFile(await download.path(), 'utf8')).records).toEqual(records);
    for (const req of requests) {
      expect(req.url()).not.toContain(writer);
      if (!req.url().startsWith(base + '/tags')) expect(req.headers().authorization).toBeUndefined();
    }
    expect(page.url()).toBe(base + '/');
    await page.getByRole('button', { name: 'Lock address book' }).click();
    await expect(page.getByLabel('Book key')).toHaveValue('');
    await expect(page.locator('main')).toBeHidden();
    expect(errors).toEqual([]);
  } finally { await api.dispose(); }
});

test('hosted book: cross-origin writes fail and a forged remote identity has no access', async ({ page }) => {
  const api = await request.newContext({ extraHTTPHeaders: key });
  try {
    const before = (await (await api.get(base + '/tags')).json()).records;
    await page.goto('/tests/fixtures/page.html');
    const result = await page.evaluate(async ({ base, address }) => {
      try {
        await fetch(`${base}/tags/global/${address}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tags: ['Cross-site'], version: null }) });
        return 'accepted';
      } catch { return 'refused'; }
    }, { base, address: '0x' + '78'.repeat(20) });
    expect(result).toBe('refused');
    expect((await (await api.get(base + '/tags')).json()).records).toEqual(before);
    const denied = await request.newContext({ extraHTTPHeaders: { 'Tailscale-User-Login': 'other@example.com' } });
    try {
      expect((await denied.get(base + '/')).status()).toBe(200);
      expect((await denied.get(base + '/tags')).status()).toBe(401);
    } finally { await denied.dispose(); }
  } finally { await api.dispose(); }
});

test('a reader opens the book, loses the session on reload and cannot unlock with an invalid key', async ({ page }) => {
  await unlock(page, reader);
  await expect(page.locator('main')).toBeVisible();
  await expect(page.locator('#import')).toBeHidden();
  await expect(page.locator('#add-address')).toBeHidden();
  await page.reload();
  await expect(page.getByLabel('Book key')).toHaveValue('');
  await expect(page.locator('main')).toBeHidden();
  await page.getByLabel('Book key').fill('invalid'.padEnd(43, 'A'));
  const refused = page.waitForResponse(base + '/tags');
  await page.getByRole('button', { name: 'Open book' }).click();
  expect((await refused).status()).toBe(401);
  await expect(page.locator('#unlock-error')).toContainText('rejected the access key');
  await expect(page.getByLabel('Book key')).toHaveValue('');
  await expect(page.locator('main')).toBeHidden();
  await page.route(base + '/tags', route => route.abort());
  await page.getByLabel('Book key').fill(writer);
  await page.getByRole('button', { name: 'Open book' }).click();
  await expect(page.locator('#unlock-error')).toContainText('could not be reached');
  await expect(page.locator('main')).toBeHidden();
  await page.unroute(base + '/tags');
  await page.getByLabel('Book key').fill(writer);
  await page.getByRole('button', { name: 'Open book' }).click();
  await expect(page.locator('#add-address')).toBeVisible();
});

test('hosted records live in the tab and the previous address-book cache is cleared', async ({ page }) => {
  await page.goto(base + '/');
  await page.evaluate(async () => {
    const { createRecords } = await import('./records.js');
    await createRecords().write(location.href.replace(/\/$/, ''), [{
      scope: 'global', address: '0x' + '12'.repeat(20), tags: ['Old label'], version: 'older',
    }]);
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('unrelated');
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    });
  });
  await unlock(page, reader);
  await expect(page.locator('main')).toBeVisible();
  const databases = () => page.evaluate(async () => (await indexedDB.databases()).map(db => db.name));
  await expect.poll(databases).toEqual(['unrelated']);
  await page.reload();
  await expect(page.getByLabel('Book key')).toBeVisible();
  expect(await databases()).toEqual(['unrelated']);
});

test('hosted book: reconnecting preserves an offline draft and protects a newer save', async ({ page }) => {
  const api = await request.newContext({ extraHTTPHeaders: key });
  const at = '0x' + '91'.repeat(20);
  const path = `${base}/tags/eip155:8453/${at}`;
  try {
    expect((await api.put(path, { data: { tags: ['Saved before disconnect'], version: null } })).ok()).toBe(true);
    await unlock(page);
    await page.locator('.record', { hasText: 'Saved before disconnect' }).click();
    const input = page.getByRole('textbox', { name: 'Tag 1', exact: true });
    await input.fill('My offline draft');
    await page.route(base + '/tags**', route => route.abort());
    await input.press('Enter');
    await expect(page.getByRole('dialog')).toContainText('could not be reached');
    await expect(input).toHaveValue('My offline draft');
    const before = (await (await api.get(base + '/tags')).json()).records.find(item => item.address === at);
    expect(before.tags).toEqual(['Saved before disconnect']);
    const changed = await api.put(path, { data: { tags: ['Saved on another device'], version: before.version } });
    expect(changed.ok()).toBe(true);
    const newer = (await changed.json()).record;

    await page.unroute(base + '/tags**');
    const resumed = page.waitForResponse(base + '/tags');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    expect((await resumed).ok()).toBe(true);
    await expect(input).toHaveValue('My offline draft');
    expect((await (await api.get(base + '/tags')).json()).records.find(item => item.address === at)).toEqual(newer);

    await input.press('Enter');
    await expect(page.getByRole('button', { name: 'Keep mine', exact: true })).toBeVisible();
    expect((await (await api.get(base + '/tags')).json()).records.find(item => item.address === at)).toEqual(newer);
    await page.getByRole('button', { name: 'Keep mine', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await (await api.get(base + '/tags')).json()).records.find(item => item.address === at))
      .toMatchObject({ scope: 'eip155:8453', tags: ['My offline draft'] });
  } finally { await api.dispose(); }
});

test('hosted book: a server returning without an online event refreshes the saved copy', async ({ page }) => {
  const api = await request.newContext({ extraHTTPHeaders: key });
  const at = '0x' + '92'.repeat(20);
  const path = `${base}/tags/eip155:1/${at}`;
  try {
    const first = await api.put(path, { data: { tags: ['Last saved name'], version: null } });
    expect(first.ok()).toBe(true);
    const held = (await first.json()).record;
    await page.clock.install();
    await unlock(page);
    await expect(page.locator('.record', { hasText: 'Last saved name' })).toHaveCount(1);
    await page.route(base + '/tags', route => route.abort());
    await page.clock.fastForward(60000);
    await expect(page.locator('#sync')).toHaveText('Using your saved copy');
    await expect(page.locator('.record', { hasText: 'Last saved name' })).toHaveCount(1);

    expect((await api.put(path, { data: { tags: ['Changed while away'], version: held.version } })).ok()).toBe(true);
    await page.unroute(base + '/tags');
    await page.clock.fastForward(60000);
    await expect(page.locator('.record', { hasText: 'Changed while away' })).toHaveCount(1);
    await expect(page.locator('#sync')).toContainText('Synced');
  } finally { await api.dispose(); }
});

test('hosted descriptions use the selected scope and existing save, conflict and discard flow', async ({ page }) => {
  const api = await request.newContext({ extraHTTPHeaders: key });
  const at = '0x' + '78'.repeat(20);
  const recordPath = `${base}/tags/global/${at}`;
  const read = async () => (await (await api.get(base + '/tags')).json()).records.find(record => record.address === at && record.scope === 'global');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    expect((await api.put(recordPath, { data: { tags: ['Research wallet'], version: null,
      description: 'Funding role\nAttribution tentative.' } })).ok()).toBe(true);
    expect((await api.put(`${base}/tags/eip155:1/${at}`, { data: { tags: ['Ethereum research'], version: null,
      description: 'Ethereum votes' } })).ok()).toBe(true);
    await unlock(page);
    const open = () => page.locator('.record', { hasText: 'Research wallet' }).click();
    const description = page.getByRole('textbox', { name: 'Description for All networks', exact: true });
    await open();
    await expect(description).toHaveValue('Funding role\nAttribution tentative.');
    await description.fill('Revised context');
    await description.press('End');
    await description.press('Enter');
    await description.pressSequentially('Evidence dated 2026.');
    expect((await read()).description).toBe('Funding role\nAttribution tentative.');
    await description.press('ControlOrMeta+Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await read()).description).toBe('Revised context\nEvidence dated 2026.');
    expect((await read()).tags).toEqual(['Research wallet']);

    await open();
    await description.fill('My draft');
    const held = await read();
    expect((await api.put(recordPath, { data: { tags: held.tags, version: held.version, description: 'Saved elsewhere' } })).ok()).toBe(true);
    await page.getByRole('button', { name: 'Save and close editor', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Keep mine', exact: true })).toBeVisible();
    expect((await read()).description).toBe('Saved elsewhere');
    await page.getByRole('button', { name: 'Keep mine', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await read()).description).toBe('My draft');

    await open();
    await description.fill('x'.repeat(1025));
    await expect(description).toHaveValue('x'.repeat(1024));
    await description.press('Escape');
    await open();
    await expect(description).toHaveValue('My draft');
    await description.fill('Discard this');
    await description.press('Escape');
    expect((await read()).description).toBe('My draft');

    await open();
    await description.fill('');
    await description.press('ControlOrMeta+Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await read()).not.toHaveProperty('description');
    await open();
    await expect(description).toBeHidden();
    await page.getByRole('textbox', { name: 'Tag 1', exact: true }).press('Escape');
    await page.locator('.record', { hasText: 'Ethereum research' }).click();
    await expect(page.getByRole('textbox', { name: 'Description for Ethereum', exact: true })).toHaveValue('Ethereum votes');
    await page.getByRole('textbox', { name: 'Tag 1', exact: true }).press('Escape');

    const created = '0x' + '79'.repeat(20);
    await page.getByRole('button', { name: '+ Add address', exact: true }).click();
    await page.locator('#manual-address').fill(created);
    await page.getByRole('combobox', { name: 'Network', exact: true }).selectOption('eip155:10');
    await page.getByRole('button', { name: 'Add tags', exact: true }).click();
    await page.getByRole('textbox', { name: 'Tag 1', exact: true }).fill('New investigated wallet');
    await page.getByText('Add description · Optimism', { exact: true }).click();
    await page.getByRole('textbox', { name: 'Description for Optimism', exact: true }).fill('Observed funding role');
    await page.getByRole('textbox', { name: 'Tag 1', exact: true }).press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const newRecord = (await (await api.get(base + '/tags')).json()).records.find(record => record.address === created);
    expect(newRecord).toMatchObject({ scope: 'eip155:10', tags: ['New investigated wallet'], description: 'Observed funding role' });
    expect(errors).toEqual([]);
  } finally { await api.dispose(); }
});

test('search and manual entry preserve the wallet, chosen chain and existing names', async ({ page }) => {
  const api = await request.newContext({ extraHTTPHeaders: key });
  const wallet = '0x' + 'c4'.repeat(20);
  const fresh = '0x' + 'c5'.repeat(20);
  try {
    for (const [scope, at] of [['eip155:1', wallet], ['eip155:8453', '0x' + 'c3'.repeat(20)]]) {
      const seeded = await api.put(`${base}/tags/${scope}/${at}`, { data: { tags: ['Operations'], version: null } });
      expect(seeded.ok()).toBeTruthy();
    }
    await unlock(page);
    const search = page.getByRole('searchbox');
    await page.locator('#filter').click();
    await page.locator('#by-network').selectOption('eip155:8453');
    await search.fill(wallet);
    await expect(page.locator('#quick-add')).toBeHidden();
    await page.locator('#add-address').click();
    await expect(page.locator('#manual-address')).toHaveValue(new RegExp(`^${wallet}$`, 'i'));
    await page.getByRole('combobox', { name: 'Network', exact: true }).selectOption('eip155:8453');
    await page.getByRole('button', { name: 'Add tags', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Tag 2' })).toBeFocused();
    await page.keyboard.type('Base operations');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('#results .record')).toHaveText('Base operations');

    await search.fill(fresh);
    await search.press('Enter');
    await page.getByRole('textbox', { name: 'Tag 1' }).press('Escape');
    await expect(page.locator('#by-network')).toHaveValue('eip155:8453');
    await page.locator('#quick-network select').selectOption('custom');
    await page.locator('#quick-network input').fill('42170');
    await page.locator('#quick-network input').press('Enter');
    await page.getByRole('textbox', { name: 'Tag 1' }).fill('Team');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('Team alias');
    await page.keyboard.press('Control+Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('#results .record')).toContainText('Team alias');
    await search.fill('Team alias');
    await search.press('Enter');
    await expect(page.getByRole('textbox', { name: 'Tag 2' })).toBeFocused();
    await page.keyboard.type('Team reserve');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const records = (await (await api.get(base + '/tags')).json()).records;
    expect(records.filter(item => item.address === wallet)).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'eip155:1', tags: ['Operations'] }),
      expect.objectContaining({ scope: 'eip155:8453', tags: ['Base operations'] }),
    ]));
    expect(records.filter(item => item.address === fresh)).toEqual([
      expect.objectContaining({ scope: 'eip155:42170', tags: ['Team', 'Team reserve'] }),
    ]);
  } finally { await api.dispose(); }
});

test('opening on a phone carries only the HTTPS book path, never a key or search', async ({ page, context }) => {
  const origin = 'https://book.example:8443';
  const link = origin + '/private/0xtagger/';
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await page.route(link + '**', async route => {
    const url = route.request().url().replace(link, base + '/');
    await route.fulfill({ response: await route.fetch({ url }) });
  });
  await page.goto(link + '?q=private-query#key=ignored');
  await expect(page.getByLabel('Book key')).toHaveValue('');
  await page.getByLabel('Book key').fill(reader);
  await page.getByRole('button', { name: 'Open book' }).click();
  await page.getByRole('button', { name: 'Open on phone' }).click();
  await expect(page.getByRole('dialog')).toContainText(link);
  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  await page.unrouteAll({ behavior: 'wait' });
});

test.describe('phone address book', () => {
  test.use({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true });
  test('only a complete book key leaves the unlock form', async ({ page }) => {
    const sent = [];
    page.on('request', request => {
      if (request.url().endsWith('/tags') || request.headers().authorization) sent.push(request);
    });
    await page.goto(base + '/');
    const field = page.getByLabel('Book key');
    const open = page.getByRole('button', { name: 'Open book' });
    const error = page.locator('#unlock-error');
    for (const [value, reason] of [
      ['reader', /6\b/],
      [writer.slice(1), /42\b/],
      [writer + 'a', /44\b/],
      [writer.slice(1) + '!', /characters/],
      [`https://other.example/book/#key=${writer}`, /link/],
    ]) {
      await field.fill(value);
      await open.click();
      await expect(error).toContainText(reason);
      await expect(error).not.toContainText(value);
      await expect(field).toHaveValue('');
      await expect(page.locator('main')).toBeHidden();
    }
    expect(sent).toHaveLength(0);
    await field.fill(`  ${reader}  `);
    await expect(error).toBeEmpty();
    await field.press('Enter');
    await expect(page.locator('main')).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(sent[0].url()).toBe(base + '/tags');
    expect(sent[0].headers().authorization).toBe(`Bearer ${reader}`);
  });

  test('pasting rejects unrelated clipboard data and saves a new wallet on the chosen network', async ({ page, request }) => {
    const address = '0x' + '5d'.repeat(20);
    await page.addInitScript(address => {
      const values = ['unrelated private text', ' ' + address + '\n'];
      Object.defineProperty(navigator, 'clipboard', { value: { readText: async () => values.shift() } });
    }, address);
    await unlock(page);
    const paste = page.getByRole('button', { name: 'Paste address' });
    await paste.tap();
    await expect(page.getByRole('searchbox')).toHaveValue('');
    await expect(page.locator('#paste-message')).toContainText('full 0x address');
    await expect(page.locator('main')).not.toContainText('unrelated private text');
    await paste.tap();
    await expect(page.getByRole('searchbox')).toHaveValue(checksumAddress(address));
    await expect(page.locator('#paste-message')).toBeEmpty();
    await page.locator('#quick-network select').selectOption('eip155:8453');
    await page.getByRole('button', { name: 'Add tags', exact: true }).tap();
    await page.getByRole('textbox', { name: 'Tag 1', exact: true }).fill('On the go');
    await page.getByRole('button', { name: 'Save', exact: true }).tap();
    await expect(page.locator('#results tr')).toContainText('On the go');
    const { records } = await (await request.get(base + '/tags', { headers: key })).json();
    expect(records.filter(item => item.address === address)).toEqual([
      expect.objectContaining({ scope: 'eip155:8453', tags: ['On the go'] }),
    ]);
  });

  test('a reader can paste, copy and share just the full checksum, without disclosing book metadata', async ({ page, request }) => {
    const at = '0x' + 'abcdef12'.repeat(5);
    const display = checksumAddress(at);
    const response = await request.put(`${base}/tags/eip155:1/${at}`, {
      headers: key, data: { tags: ['Private name'], description: 'Private notes', version: null },
    });
    expect(response.ok()).toBe(true);
    await page.addInitScript(address => {
      window.actions = [];
      Object.defineProperty(navigator, 'clipboard', { value: {
        readText: async () => { window.actions.push('paste'); return address; },
        writeText: async text => { window.actions.push({ copy: text }); },
      } });
      Object.defineProperty(navigator, 'share', { value: async data => { window.actions.push({ share: data }); } });
    }, at);
    await unlock(page, reader);
    await expect(page.locator('main')).toBeVisible();
    expect(await page.evaluate(() => window.actions)).toEqual([]);
    await page.getByRole('button', { name: 'Paste address' }).tap();
    await expect(page.getByRole('searchbox')).toHaveValue(display);
    const row = page.locator('#results tr', { hasText: 'Private name' });
    await row.getByRole('button', { name: 'Copy ' + display }).tap();
    await row.getByRole('button', { name: /Show QR code/ }).tap();
    await expect(page.getByRole('dialog')).toContainText(display);
    await page.getByRole('button', { name: 'Share', exact: true }).tap();
    expect(await page.evaluate(() => window.actions)).toEqual(['paste', { copy: display }, { share: { text: display } }]);
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).tap();
    await page.getByRole('button', { name: 'More options' }).tap();
    await expect(page.getByRole('button', { name: 'Import' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Export book' })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).tap();
    await page.getByRole('button', { name: 'Lock address book' }).tap();
    await expect(page.getByLabel('Book key')).toBeVisible();
    await expect(page.getByLabel('Book key')).toHaveValue('');
    await expect(page.locator('main')).toBeHidden();
  });
});
