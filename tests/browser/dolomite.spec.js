import { test, expect } from '@playwright/test';
import { address, other, record, start, reported, input, submit } from './controller.js';
import { dolomitePage, dolomiteRow, dolomiteHolder, dolomiteTransfer } from '../fixtures/dolomite.js';

const site = 'https://wlfi.wavey.info/positions';
const open = (page, html, records = [record]) => start(page, { site, html, records });
const owner = page => page.locator('#view button.account-link');
const heading = page => page.locator('#account a.drawer__title');

test('Dolomite Watch tags account owners and keeps opening, copying and Etherscan native', async ({ page }) => {
  await open(page, dolomitePage(dolomiteRow(address)));
  expect(await reported(page)).toMatchObject({ adapter: 'Dolomite Watch', status: 'ready', network: 'eip155:1' });
  await expect(owner(page)).toHaveAttribute('data-0xtagger-address', address);
  await expect(owner(page)).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  await expect(owner(page)).toHaveText('0xabab…abab');
  await expect(page.locator('.tools [data-0xtagger-address], .account-number[data-0xtagger-address]')).toHaveCount(0);
  // Our control sits beside the site's button, never inside it.
  await expect(owner(page).locator('[data-0xtagger-edit]')).toHaveCount(0);
  await page.locator('#view .copy-trigger').click();
  expect(await page.evaluate(() => window.nativeCopied)).toBe(address);
  await page.locator('#view .explorer-link').click();
  expect(await page.evaluate(() => window.nativeOpened)).toBe(`https://etherscan.io/address/${address}`);
  expect(await page.evaluate(() => window.opened)).toBeUndefined();
  await owner(page).click();
  expect(await page.evaluate(() => window.opened)).toBe(address);
  await expect(heading(page)).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  await expect(page.locator('#account .asset__symbol')).not.toHaveAttribute('data-0xtagger-address');
});

test('a recognized wallet button still respects hidden, inert and editable regions', async ({ page }) => {
  await open(page, dolomitePage(dolomiteRow(address).repeat(4)) + `<script>
    const owners = document.querySelectorAll('button.account-link');
    owners[0].closest('tr').inert = true;
    owners[1].closest('td').contentEditable = 'true';
    owners[2].setAttribute('aria-hidden', 'true');
  </script>`);
  await expect(owner(page).last()).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  await expect(page.locator('#view [data-0xtagger-address]')).toHaveCount(1);
  await page.locator('#view tbody tr').first().evaluate(row => { row.inert = false; });
  await expect(owner(page).first()).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  await owner(page).first().click();
  expect(await page.evaluate(() => window.opened)).toBe(address);
});

test('Dolomite Watch owner evidence must agree: label, row, Etherscan link and shown address', async ({ page }) => {
  await open(page, dolomitePage(
    dolomiteRow(address, { rowOwner: other }) +
    dolomiteRow(address, { rowOwner: '' }) +
    dolomiteRow(address, { label: other }) +
    dolomiteRow(address, { label: 'someone' }) +
    dolomiteRow(address, { href: `https://basescan.org/address/${address}` }) +
    dolomiteRow(address, { text: '0xcdcd…cdcd' }) +
    dolomiteRow(address)));
  await expect(page.locator('[data-0xtagger-address]')).toHaveCount(1);
  const sound = owner(page).last();
  await expect(sound).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  await page.locator('#view .explorer-link').last().evaluate((link, at) => { link.href = `https://etherscan.io/address/${at}`; }, other);
  await expect(sound).not.toHaveAttribute('data-0xtagger-address');
  await page.locator('#view .explorer-link').last().evaluate((link, at) => { link.href = `https://etherscan.io/address/${at}`; }, address);
  await expect(sound).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  expect(await reported(page)).toMatchObject({ status: 'ready' });
});

test('a drawer heading and its explorer control must agree on the network too', async ({ page }) => {
  await open(page, dolomitePage(dolomiteRow(address)) + `<script>
    window.openAccount('${address}', '1');
    document.querySelector('#account a.drawer__title').href = 'https://basescan.org/address/${address}';
  </script>`);
  await expect(owner(page)).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  await expect(heading(page)).not.toHaveAttribute('data-0xtagger-address');
});

test('Dolomite Watch tags market holders and both sides of an activity transfer', async ({ page }) => {
  await open(page, dolomitePage('', { market: dolomiteHolder(address) + `<ul>${dolomiteTransfer(other, address)}</ul>` }),
    [record, { ...record, address: other, tags: ['Market maker'] }]);
  const holder = page.locator('.who--ranked > button.who__name');
  await expect(holder).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  await expect(page.locator('.event .who > button.who__name')).toHaveAttribute('data-0xtagger-tag', 'Market maker');
  const counterparty = page.locator('.c-what--names > button.who__name');
  await expect(counterparty).toHaveAttribute('data-0xtagger-address', address);
  await expect(counterparty).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  await expect(counterparty).toHaveText(address.slice(0, 6));
  await expect(page.locator('.drawer__title--name')).not.toHaveAttribute('data-0xtagger-address');
  await expect(page.locator('.tx-link')).not.toHaveAttribute('data-0xtagger-address');
});

test('Dolomite Watch refuses a counterparty prefix that is not its owner', async ({ page }) => {
  await open(page, dolomitePage('', { market: `<ul>${dolomiteTransfer(other, address, { text: '0xcdcd' })}</ul>` }));
  await expect(page.locator('.c-what--names > button.who__name')).not.toHaveAttribute('data-0xtagger-address');
  await expect(page.locator('.event .who > button.who__name')).toHaveAttribute('data-0xtagger-address', other);
});

test('Dolomite Watch saves an owner tag from a row and shows it in the drawer heading', async ({ page }) => {
  await open(page, dolomitePage(dolomiteRow(other)), []);
  await page.locator('#view [data-0xtagger-edit]').getByRole('button').click();
  await input(page).fill('Looper');
  await submit(page);
  await expect(owner(page)).toHaveAttribute('data-0xtagger-tag', 'Looper');
  expect(await page.evaluate(() => window.saves.at(-1))).toMatchObject({ address: other, tags: ['Looper'] });
  expect(await page.evaluate(() => window.saves.at(-1).source)).toBeUndefined();
  await owner(page).click();
  await expect(heading(page)).toHaveAttribute('data-0xtagger-tag', 'Looper');
});

test('Dolomite Watch reports an unrecognized positions table as stale', async ({ page }) => {
  await open(page, dolomitePage(`<tr data-account="${address}/1"><td><span>${address}</span></td></tr>`));
  await expect.poll(() => reported(page)).toMatchObject({ status: 'stale' });
});
