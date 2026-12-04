import { test, expect } from '@playwright/test';
import { address, other, record, start, reported, input, submit } from './controller.js';
import { yriskPage, yriskContract, yriskBorrower, yriskLoanRow, yriskLoanHead, yriskTx } from '../fixtures/yrisk.js';

const site = 'https://curve.yrisklabs.com/loans';
const open = (page, html, records = [record]) => start(page, { site, html, records });
const editFor = (page, selector) => page.locator(`${selector} + [data-0xtagger-edit], ${selector} [data-0xtagger-edit]`).getByRole('button');

test('yRisk tags borrowers, loans, contracts and a loan heading while keeping native links and copy', async ({ page }) => {
  await open(page, yriskPage(yriskBorrower(address), {
    drawer: yriskLoanHead(address) + yriskContract(other, { text: 'sreUSD controller' }) + yriskLoanRow(address) }),
  [record, { ...record, address: other, tags: ['Controller'] }]);
  expect(await reported(page)).toMatchObject({ adapter: 'yRisk', status: 'ready' });
  const borrower = page.locator('.who > a.address-link');
  await expect(borrower).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  await expect(borrower).toHaveText('0xabab…abab');
  await expect(page.locator('.drawer-head > a.drawer-title')).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  await expect(page.locator('a.lrow-who')).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  await expect(page.locator('.kv a.address-link')).toHaveAttribute('data-0xtagger-tag', 'Controller');
  await expect(page.locator('.copy-trigger[data-0xtagger-address], .explorer-link[data-0xtagger-address]')).toHaveCount(0);
  await expect(page.locator('.head-acts [data-0xtagger-address]')).toHaveCount(0);
  await borrower.click();
  expect(await page.evaluate(() => window.followed)).toBe(`/loans?q=${address}&min=0`);
  await page.locator('.who .copy-trigger').click();
  expect(await page.evaluate(() => window.nativeCopied)).toBe(address);
  await page.locator('.who .explorer-link').click();
  expect(await page.evaluate(() => window.nativeOpened)).toBe(`https://etherscan.io/address/${address}`);
});

test('yRisk scopes each address to the chain its explorer link names', async ({ page }) => {
  const chain = (scope, tags) => ({ ...record, scope, tags });
  await open(page, yriskPage('', { drawer:
    yriskContract(address, { label: 'Ethereum' }) +
    yriskContract(address, { label: 'Arbitrum', explorer: 'https://arbiscan.io' }) +
    yriskContract(address, { label: 'Fantom', explorer: 'https://ftmscan.com' }) +
    yriskContract(address, { label: 'X Layer', explorer: 'https://www.oklink.com/xlayer' }) }),
  [chain('eip155:42161', ['Arbitrum agent']), chain('eip155:250', ['Fantom agent']), chain('eip155:196', ['X Layer agent'])]);
  const at = label => page.locator('.kv', { hasText: label }).locator('a.address-link');
  await expect(at('Arbitrum')).toHaveAttribute('data-0xtagger-tag', 'Arbitrum agent');
  await expect(at('Fantom')).toHaveAttribute('data-0xtagger-tag', 'Fantom agent');
  await expect(at('X Layer')).toHaveAttribute('data-0xtagger-tag', 'X Layer agent');
  await expect(at('Ethereum')).toHaveAttribute('data-0xtagger-address', address);
  await expect(at('Ethereum')).not.toHaveAttribute('data-0xtagger-tag');
  await editFor(page, '.kv:nth-child(2) a.address-link').click();
  await input(page).fill('Arbitrum gov agent');
  await submit(page);
  expect(await page.evaluate(() => window.saves.at(-1))).toMatchObject({ address, scope: 'eip155:42161', tags: ['Arbitrum gov agent'] });
});

test('yRisk requires display, copy and explorer to name one wallet, and ignores transactions', async ({ page }) => {
  await open(page, yriskPage(
    yriskBorrower(address, { q: other }) +
    yriskBorrower(address, { text: '0xcdcd…cdcd' }) +
    `<tr><td>${yriskTx('0x' + 'ab'.repeat(32))}</td></tr>`, { drawer:
    yriskContract(address, { copy: other }) +
    yriskContract(address, { explorer: 'https://arbiscan.io', own: 'https://etherscan.io' }) +
    yriskContract(address, { explorer: 'https://example.com' }) +
    yriskContract(address, { label: 'Sound' }) }));
  await expect(page.locator('[data-0xtagger-address]')).toHaveCount(2);
  await expect(page.locator('.kv', { hasText: 'Sound' }).locator('a.address-link')).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  // An explorer this adapter cannot place still identifies the wallet; it
  // simply carries no chain, so only global tags show there.
  await expect(page.locator('.kv').nth(2).locator('a.address-link')).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  const sound = page.locator('.kv', { hasText: 'Sound' }).locator('.copy-trigger');
  await sound.evaluate((button, at) => { button.dataset.copy = at; }, other);
  await expect(page.locator('.kv', { hasText: 'Sound' }).locator('a.address-link')).not.toHaveAttribute('data-0xtagger-address');
  await sound.evaluate((button, at) => { button.dataset.copy = at; }, address);
  await expect(page.locator('.kv', { hasText: 'Sound' }).locator('a.address-link')).toHaveAttribute('data-0xtagger-tag', 'Treasury');
  expect(await reported(page)).toMatchObject({ status: 'ready' });
});

test('yRisk offers the site name for an address, never a short address, until the user saves', async ({ page }) => {
  await open(page, yriskPage(yriskBorrower(address, { text: 'habby.eth' }) + yriskBorrower(other)), []);
  await editFor(page, 'tr:first-child .who > a.address-link').click();
  await expect(input(page)).toHaveValue('habby.eth');
  await expect(page.getByRole('dialog').locator('.from')).toHaveText('(from yRisk)');
  await submit(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => window.saves.at(-1))).toMatchObject({ address, tags: ['habby.eth'], source: 'yrisk:page' });
  await editFor(page, 'tr:last-child .who > a.address-link').click();
  await expect(input(page)).toHaveValue('');
});

test('yRisk without its landmarks is reported stale', async ({ page }) => {
  await open(page, `<main><table><tbody>${yriskBorrower(address)}</tbody></table></main>`);
  await expect.poll(() => reported(page)).toMatchObject({ status: 'stale' });
  await expect(page.locator('[data-0xtagger-address]')).toHaveCount(0);
});
