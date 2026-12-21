import { test, expect, request } from '@playwright/test';
import { headers as key, put, reader, writer } from './book.js';
import { readFile } from 'node:fs/promises';
import { checksumAddress } from '../../extension/checksum.js';

const base = 'http://127.0.0.1:8723/0xtagger';
const address = '0x' + '12'.repeat(20);
const imported = '0x' + '34'.repeat(20);
const added = '0x' + '56'.repeat(20);
const globalAdded = '0x' + '57'.repeat(20);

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
  try {
    await put(api, base, address, 'eip155:1', ['Ethereum treasury'], { source: 'safe:address-book' });
    await put(api, base, address, 'eip155:8453', ['Base treasury']);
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
    await put(api, base, address, 'eip155:1', ['Saved by the extension'], { version: ethereum.version });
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
    await expect(page.locator('#results .record strong')).toHaveText([
      'An all-networks tag', 'Base treasury', 'New Optimism tag', 'Saved by the extension',
    ]);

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
    const exported = JSON.parse(await readFile(await download.path(), 'utf8'));
    expect(exported.records).toEqual(records.map(({ version, ...entry }) => entry));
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
        await fetch(base + '/tags', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ changes: [{ address, scope: 'global', tags: ['Cross-site'], version: null }] }) });
        return 'accepted';
      } catch { return 'refused'; }
    }, { base, address: '0x' + '78'.repeat(20) });
    expect(result).toBe('refused');
    expect((await (await api.get(base + '/tags')).json()).records).toEqual(before);
    const denied = await request.newContext({ extraHTTPHeaders: { 'X-Forwarded-User': 'other@example.com' } });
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

test('the hosted book never opens or deletes browser databases', async ({ page }) => {
  await page.addInitScript(() => {
    window.databaseAccess = [];
    for (const method of ['open', 'deleteDatabase']) {
      const original = indexedDB[method].bind(indexedDB);
      indexedDB[method] = (...args) => {
        window.databaseAccess.push(method);
        return original(...args);
      };
    }
  });
  await unlock(page, reader);
  await expect(page.locator('main')).toBeVisible();
  expect(await page.evaluate(() => window.databaseAccess)).toEqual([]);
});

test('hosted book: reconnecting preserves an offline draft and protects a newer save', async ({ page }) => {
  const api = await request.newContext({ extraHTTPHeaders: key });
  const at = '0x' + '91'.repeat(20);
  try {
    await put(api, base, at, 'eip155:8453', ['Saved before disconnect']);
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
    const newer = await put(api, base, at, 'eip155:8453', ['Saved on another device'], { version: before.version });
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
  try {
    const held = await put(api, base, at, 'eip155:1', ['Last saved name']);
    await page.clock.install();
    await unlock(page);
    await expect(page.locator('.record', { hasText: 'Last saved name' })).toHaveCount(1);
    await page.route(base + '/tags', route => route.abort());
    await page.clock.fastForward(60000);
    await expect(page.locator('#sync')).toHaveText('Using your saved copy');
    await expect(page.locator('.record', { hasText: 'Last saved name' })).toHaveCount(1);

    await put(api, base, at, 'eip155:1', ['Changed while away'], { version: held.version });
    await page.unroute(base + '/tags');
    await page.clock.fastForward(60000);
    await expect(page.locator('.record', { hasText: 'Changed while away' })).toHaveCount(1);
    await expect(page.locator('#sync')).toContainText('Synced');
  } finally { await api.dispose(); }
});

test('hosted descriptions use the selected scope and existing save, conflict and discard flow', async ({ page }) => {
  const api = await request.newContext({ extraHTTPHeaders: key });
  const at = '0x' + '78'.repeat(20);
  const read = async () => (await (await api.get(base + '/tags')).json()).records.find(record => record.address === at && record.scope === 'global');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await put(api, base, at, 'global', ['Research wallet'], { description: 'Funding role\nAttribution tentative.' });
    await put(api, base, at, 'eip155:1', ['Ethereum research'], { description: 'Ethereum votes' });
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
    await put(api, base, at, 'global', held.tags, { version: held.version, description: 'Saved elsewhere' });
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
      await put(api, base, at, scope, ['Operations']);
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
    await expect(page.locator('#results .record')).toHaveCount(0);
    await search.fill('Team reserve');
    await expect(page.locator('#results .address-full')).toHaveText(checksumAddress(fresh));
    await page.locator('#filter').click();
    await page.locator('#by-network').selectOption('eip155:42170');
    await expect(page.locator('#results .record')).toHaveCount(1);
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

test('a conflicting network move leaves the source intact and can be retried as one edit', async ({ page, request }) => {
  const wallet = '0x' + 'b6'.repeat(20);
  const baseScope = 'eip155:8453';
  const read = async () => (await (await request.get(base + '/tags', { headers: key })).json()).records
    .filter(item => item.address === wallet);
  const original = await put(request, base, wallet, 'global', ['Move test', 'Operations'], { description: 'Global note' });
  const target = await put(request, base, wallet, baseScope, ['Base name']);
  await unlock(page);
  await page.locator('#results .record', { hasText: 'Move test' }).click();
  const dialog = page.getByRole('dialog');
  const move = async () => {
    await dialog.locator('.network').nth(1).click();
    await page.getByRole('option', { name: /Base/ }).click();
  };
  await move();
  const elsewhere = await put(request, base, wallet, baseScope, ['New base name'], { version: target.version });
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.locator('.conflict')).toContainText('New base name');
  expect(await read()).toEqual(expect.arrayContaining([original, elsewhere]));
  await dialog.getByRole('button', { name: 'Use these' }).click();
  await expect(dialog.locator('.save-scope')).toHaveText(['All networks', 'All networks', 'Base']);
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await move();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(await read()).toEqual(expect.arrayContaining([
    expect.objectContaining({ scope: 'global', tags: ['Move test'], description: 'Global note' }),
    expect.objectContaining({ scope: baseScope, tags: ['Operations', 'New base name'] }),
  ]));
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
    await page.addInitScript(() => {
      window.invalidFields = [];
      document.addEventListener('invalid', event => window.invalidFields.push(event.target.id), true);
    });
    page.on('request', request => {
      if (request.url().endsWith('/tags') || request.headers().authorization) sent.push(request);
    });
    await page.goto(base + '/');
    const field = page.getByLabel('Book key');
    const open = page.getByRole('button', { name: 'Open book' });
    const error = page.locator('#unlock-error');
    for (const [value, reason] of [
      ['', /Enter your book key/],
      ['reader', /6\b/],
      [writer.slice(1), /42\b/],
      [writer + 'a', /44\b/],
      [writer.slice(1) + '!', /characters/],
      [`https://other.example/book/#key=${writer}`, /link/],
    ]) {
      await field.fill(value);
      await open.click();
      await expect(error).toContainText(reason);
      if (value) await expect(error).not.toContainText(value);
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
    expect(await page.evaluate(() => window.invalidFields)).toEqual([]);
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
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('searchbox')).not.toBeFocused();
    const { records } = await (await request.get(base + '/tags', { headers: key })).json();
    expect(records.filter(item => item.address === address)).toEqual([
      expect.objectContaining({ scope: 'eip155:8453', tags: ['On the go'] }),
    ]);
  });

  test('a failed save stays on the chosen wallet and network through dismissal and retry', async ({ page, request }) => {
    const address = '0x' + '5e'.repeat(20);
    await unlock(page);
    await page.getByRole('button', { name: '+ Add address' }).tap();
    const add = page.locator('#manual-form');
    await add.getByRole('button', { name: 'Add tags' }).tap();
    await expect(add.getByRole('alert')).toContainText('full hexadecimal');
    await page.locator('#manual-address').fill(address);
    await expect(add.locator('#address-error')).toBeEmpty();
    await add.getByRole('combobox').selectOption('custom');
    await add.getByRole('button', { name: 'Add tags' }).tap();
    await expect(add.getByRole('alert')).toContainText('chain ID');
    await add.getByRole('textbox', { name: 'Chain ID' }).fill('42170');
    await expect(add.locator('#address-error')).toBeEmpty();
    await add.getByRole('button', { name: 'Add tags' }).tap();
    const dialog = page.getByRole('dialog');
    const field = dialog.getByRole('textbox', { name: 'Tag 1', exact: true });
    await field.fill('Keep my draft');
    const save = dialog.getByRole('button', { name: 'Save', exact: true });
    let release;
    const waiting = new Promise(resolve => { release = resolve; });
    await page.route(base + '/tags', async route => { await waiting; await route.abort(); });
    try {
      const sent = page.waitForRequest(req => req.url() === base + '/tags' && req.method() === 'PUT');
      await save.tap();
      await sent;
      await page.keyboard.press('Escape');
    } finally { release(); }
    await expect(dialog).toContainText('could not be reached');
    await expect(field).toHaveValue('Keep my draft');
    await expect(dialog.locator('code')).toHaveText(checksumAddress(address));
    await page.unroute(base + '/tags');
    await save.tap();
    await expect(dialog).toHaveCount(0);
    const { records } = await (await request.get(base + '/tags', { headers: key })).json();
    expect(records.filter(record => record.address === address)).toEqual([
      expect.objectContaining({ scope: 'eip155:42170', tags: ['Keep my draft'] }),
    ]);
  });

  test('a reader can paste, copy and share just the full checksum, without disclosing book metadata', async ({ page, request }) => {
    const at = '0x' + 'abcdef12'.repeat(5);
    const display = checksumAddress(at);
    await put(request, base, at, 'eip155:1', ['Private name'], { description: 'Private notes' });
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

test.describe('remembering a web book', () => {
  const book = 'https://127.0.0.1:8724/0xtagger/';
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, ignoreHTTPSErrors: true });

  async function remember(page, key) {
    await page.goto(book);
    await page.getByLabel('Book key').fill(key);
    await page.getByRole('checkbox', { name: /Keep me signed in/ }).check();
    await page.getByRole('button', { name: 'Open book' }).tap();
    await expect(page.locator('main')).toBeVisible();
  }

  // Start an installed app on the previous UI. The check and every
  // subsequent navigation go to the real fixture under its proxy prefix.
  async function previousApp(page) {
    await page.clock.install();
    await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    await page.route(book, async route => {
      const response = await route.fetch();
      const body = (await response.text()).replaceAll(response.headers().etag.slice(1, -1), 'a'.repeat(64));
      await route.fulfill({ response, body });
    }, { times: 1 });
  }

  test('an idle installed book picks up a new UI and keeps its sign-in without sending credentials to the update check', async ({ page, context }) => {
    await previousApp(page);
    const requests = new Set();
    page.on('request', req => requests.add(req.url()));
    await remember(page, reader);
    await context.addCookies([{ name: 'other', value: 'private', url: book }]);
    const check = page.waitForRequest(req => req.method() === 'HEAD' && req.url() === book);
    const updated = page.waitForEvent('framenavigated', frame => frame === page.mainFrame());
    await page.clock.fastForward(61000);
    const headers = await (await check).allHeaders();
    for (const name of ['cookie', 'authorization', 'x-0xtagger-session']) expect(headers[name]).toBeUndefined();
    await updated;
    await expect(page.locator('#read-only')).toBeVisible();
    await expect(page.locator('#add-address')).toBeHidden();
    await expect(page).toHaveURL(book);
    const current = await page.locator('meta[name="0xtagger-ui"]').getAttribute('content');
    expect(current).not.toBe('a'.repeat(64));
    // A reload can reuse old imports in WebKit if only the entry point changes URL.
    for (const tag of ['a'.repeat(64), current]) {
      for (const file of ['book-web.js', 'book.js', 'stores/server.js', 'book.css']) {
        expect(requests.has(book + 'ui/' + tag + '/' + file)).toBe(true);
      }
    }
    const same = page.waitForResponse(res => res.request().method() === 'HEAD');
    await page.clock.fastForward(61000);
    expect((await same).status()).toBe(200);
    await expect(page.locator('#read-only')).toBeVisible();
  });

  test('a check finishing during an edit leaves the wallet and draft intact until a safe resume', async ({ page }) => {
    await previousApp(page);
    await remember(page, writer);
    let release;
    const waiting = new Promise(resolve => { release = resolve; });
    await page.route(book, async route => {
      if (route.request().method() === 'HEAD') await waiting;
      await route.continue();
    });
    const checking = page.waitForRequest(req => req.method() === 'HEAD');
    await page.clock.fastForward(61000);
    await checking;
    const at = '0x' + '83'.repeat(20);
    await page.getByRole('button', { name: '+ Add address' }).tap();
    await page.locator('#manual-address').fill(at);
    await page.locator('#manual-form').getByRole('button', { name: 'Add tags' }).tap();
    const draft = page.getByRole('textbox', { name: 'Tag 1', exact: true });
    await draft.fill('Finish before updating');
    const checked = page.waitForResponse(res => res.request().method() === 'HEAD');
    release();
    await checked;
    await page.clock.fastForward(61000);
    await expect(draft).toHaveValue('Finish before updating');
    await expect(page.getByRole('dialog').locator('code')).toHaveText(checksumAddress(at));
    await page.getByRole('button', { name: 'Save', exact: true }).tap();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const updated = page.waitForEvent('framenavigated', frame => frame === page.mainFrame());
    await page.clock.fastForward(15000);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await updated;
    await expect(page.locator('#results')).toContainText('Finish before updating');
    await expect(page.locator('#add-address')).toBeVisible();
  });

  test('a pending update preserves the key prompt and never ends a one-time visit', async ({ page, context }) => {
    await previousApp(page);
    await page.goto(book);
    const field = page.getByLabel('Book key');
    await field.fill(writer.slice(0, 20));
    await field.blur();
    await page.clock.fastForward(61000);
    await expect(field).toHaveValue(writer.slice(0, 20));
    await page.getByRole('checkbox', { name: /Keep me signed in/ }).uncheck();
    await field.fill(writer);
    await field.press('Enter');
    await expect(page.locator('#add-address')).toBeVisible();
    await page.clock.fastForward(61000);
    await expect(page.locator('#add-address')).toBeVisible();
    expect(await context.cookies()).toEqual([]);
    expect((await context.storageState()).origins).toEqual([]);
    await page.getByRole('button', { name: 'Lock address book' }).tap();
    await expect(field).toBeVisible();
    await expect(field).toHaveValue('');
  });

  test('an installed app leaves searches and unconfirmed imports alone, then updates after reconnecting', async ({ page }) => {
    await previousApp(page);
    await remember(page, writer);
    const at = '0x' + '38'.repeat(20);
    const search = page.getByRole('searchbox');
    await search.fill(at);
    await search.blur();
    await page.clock.fastForward(61000);
    await expect(search).toHaveValue(at);
    await search.clear();
    await search.blur();
    await page.locator('#import-file').setInputFiles({ name: 'review.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ records: [{ address: at, scope: 'global', tags: ['Only in review'] }] })) });
    await expect(page.locator('#review-rows')).toContainText('Only in review');
    await page.clock.fastForward(61000);
    await expect(page.locator('#review-rows')).toContainText('Only in review');
    await page.locator('#cancel-import').tap();
    await page.route(book, route => route.abort(), { times: 1 });
    const failed = page.waitForEvent('requestfailed', req => req.method() === 'HEAD');
    await page.clock.fastForward(61000);
    await failed;
    await expect(page.locator('#add-address')).toBeVisible();
    const updated = page.waitForEvent('framenavigated', frame => frame === page.mainFrame());
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await updated;
    await expect(page.locator('#add-address')).toBeVisible();
    await expect(page.locator('#results')).not.toContainText('Only in review');
  });

  test('a Home Screen launch remembers a writer without persisting the key or records, and Lock forgets across tabs', async ({ page, context }) => {
    const at = '0x' + '95'.repeat(20);
    const logins = [];
    context.on('request', req => {
      if (req.headers().authorization) logins.push([req.method(), req.url()]);
    });
    await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    await page.goto(book);
    await expect(page.getByRole('checkbox', { name: /Keep me signed in/ })).toBeChecked();
    await page.getByLabel('Book key').fill(writer);
    await page.getByRole('button', { name: 'Open book' }).tap();
    await expect(page.locator('main')).toBeVisible();
    const cookies = await context.cookies(book + 'tags');
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatchObject({ secure: true, httpOnly: true, sameSite: 'Strict', path: '/0xtagger/tags' });
    expect(await context.cookies(book)).toEqual([]);
    expect(await context.cookies('https://127.0.0.1:8724/other/tags')).toEqual([]);

    const next = await context.newPage();
    await next.goto(book);
    await next.getByRole('searchbox').fill(at);
    await next.getByRole('button', { name: 'Add tags', exact: true }).tap();
    await next.getByRole('textbox', { name: 'Tag 1', exact: true }).fill('Remembered session edit');
    await next.getByRole('button', { name: 'Save', exact: true }).tap();
    await expect(next.getByRole('dialog')).toHaveCount(0);
    await next.reload();
    await expect(next.locator('#results')).toContainText('Remembered session edit');
    expect(logins).toEqual([['POST', book + 'tags/session']]);
    const saved = JSON.stringify(await context.storageState({ indexedDB: true }));
    for (const secret of [writer, at, 'Remembered session edit']) expect(saved).not.toContain(secret);
    await next.getByRole('button', { name: 'Lock address book' }).tap();
    for (const tab of [page, next]) {
      await expect(tab.getByLabel('Book key')).toBeVisible();
      await expect(tab.locator('main')).toBeHidden();
    }
    await expect.poll(() => context.cookies(book + 'tags')).toEqual([]);
    await next.reload();
    await expect(next.getByRole('button', { name: 'Open book' })).toBeEnabled();
    await expect(next.getByLabel('Book key')).toHaveValue('');
  });

  test('a saved reader survives an outage, stays read-only and returns to sign-in when the session expires', async ({ page, context }) => {
    await remember(page, reader);
    await page.route(book + 'tags', route => route.abort());
    await page.reload();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(page.locator('main')).toBeHidden();
    await page.unroute(book + 'tags');
    await page.getByRole('button', { name: 'Try again' }).tap();
    await expect(page.locator('#read-only')).toBeVisible();
    await expect(page.locator('#add-address')).toBeHidden();
    await context.clearCookies();
    await page.reload();
    await expect(page.locator('#unlock-error')).toContainText('sign-in expired');
    await expect(page.getByLabel('Book key')).toHaveValue('');
    await expect(page.locator('main')).toBeHidden();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Open book' })).toBeEnabled();
    await expect(page.locator('#unlock-error')).toBeEmpty();
  });

  test('Lock forgets locally even when the server cannot receive the sign-out', async ({ page, context }) => {
    await remember(page, writer);
    await page.route(book + 'tags/session', route => route.abort());
    await page.getByRole('button', { name: 'Lock address book' }).tap();
    await expect(page.getByLabel('Book key')).toBeVisible();
    // The cookie can still be present if the DELETE never reached the server.
    expect(await context.cookies(book + 'tags')).toHaveLength(1);
    await page.unroute(book + 'tags/session');
    await page.reload();
    await expect(page.getByLabel('Book key')).toBeVisible();
    await expect(page.locator('main')).toBeHidden();
    expect((await context.storageState()).origins).toEqual([]);
  });

  test('a refused sync locks an already open book and forgets the saved sign-in', async ({ page, context }) => {
    await remember(page, writer);
    await context.clearCookies();
    await page.getByRole('button', { name: 'Sync address book' }).tap();
    await expect(page.getByLabel('Book key')).toBeVisible();
    await expect(page.locator('main')).toBeHidden();
    expect((await context.storageState()).origins).toEqual([]);
  });

  test('Lock in a one-time visit cannot switch into a writer remembered in another tab', async ({ page, context }) => {
    await page.goto(book);
    await page.getByLabel('Book key').fill(reader);
    await page.getByRole('button', { name: 'Open book' }).tap();
    await expect(page.locator('#read-only')).toBeVisible();
    const other = await context.newPage();
    await remember(other, writer);
    await page.bringToFront();
    await page.getByRole('button', { name: 'Lock address book' }).tap();
    for (const tab of [page, other]) {
      await expect(tab.getByLabel('Book key')).toBeVisible();
      await expect(tab.locator('main')).toBeHidden();
    }
  });

  test('a missing cookie leaves a usable single visit without a broken saved login', async ({ page, context }) => {
    // Simulate a browser accepting the response but dropping its Set-Cookie.
    await page.route(book + 'tags/session', route => route.fulfill({ json: { handle: 'a'.repeat(32) } }));
    await remember(page, reader);
    await expect(page.locator('#read-only')).toBeVisible();
    await expect(page.locator('#message')).toContainText('this visit only');
    expect((await context.storageState()).origins).toEqual([]);
    await page.reload();
    await expect(page.getByLabel('Book key')).toBeVisible();
    await expect(page.locator('main')).toBeHidden();
  });

  test('a rejected key is never remembered and blocked storage falls back to a single visit', async ({ page, context }) => {
    await page.goto(book);
    const field = page.getByLabel('Book key');
    const choice = page.getByRole('checkbox', { name: /Keep me signed in/ });
    await expect(choice).not.toBeChecked();
    await choice.check();
    await field.fill('x'.repeat(43));
    await field.press('Enter');
    await expect(page.locator('#unlock-error')).toContainText('rejected');
    await expect(field).toHaveValue('');
    expect((await context.storageState()).origins).toEqual([]);
    expect(await context.cookies()).toEqual([]);
    await page.evaluate(() => {
      Storage.prototype.setItem = () => { throw new DOMException('Blocked', 'SecurityError'); };
    });
    await field.fill(reader);
    await field.press('Enter');
    await expect(page.locator('#read-only')).toBeVisible();
    await expect(page.locator('#message')).toContainText('this visit only');
    await expect.poll(() => context.cookies()).toEqual([]);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Open book' })).toBeEnabled();
    await expect(page.locator('main')).toBeHidden();
  });
});

test('import exclusions follow file rows across pages, network changes and Select all', async ({ page, request }) => {
  const records = Array.from({ length: 102 }, (_, index) => ({
    address: '0x77ba' + index.toString(16).padStart(36, '0'), scope: 'global', tags: ['Review ' + index],
  }));
  await put(request, base, records[0].address, 'eip155:8453', ['Already on Base']);
  await unlock(page);
  await expect(page.locator('#import')).toBeVisible();
  await page.locator('#import-file').setInputFiles({ name: 'many.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ records })) });
  const network = page.getByRole('combobox', { name: 'Import network' });
  const confirm = page.locator('#confirm-import');
  await page.getByRole('checkbox', { name: /^Import Review 0 on / }).uncheck();
  await network.selectOption('eip155:8453');
  await expect(confirm).toHaveText('Import 101 names');
  await page.locator('#next-page').click();
  const last = page.getByRole('checkbox', { name: /^Import Review 101 on / });
  await last.uncheck();
  await expect(confirm).toHaveText('Import 100 names');
  await page.locator('#select-all input').click();
  await expect(last).toBeChecked();
  await last.uncheck();
  await network.selectOption('global');
  await expect(confirm).toHaveText('Import 100 names');
  await confirm.click();
  await expect(page.locator('#review')).toBeHidden();
  const result = await (await request.get(base + '/tags', { headers: key })).json();
  const saved = result.records.filter(item => item.scope === 'global' && item.address.startsWith('0x77ba'));
  expect(saved.map(item => item.address).sort()).toEqual(records.slice(1, -1).map(item => item.address));
});
