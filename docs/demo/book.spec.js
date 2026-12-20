import { test, expect, chromium } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { testBrowserLaunchOptions } from '../../scripts/test-browser.mjs';

// Keep small SVG edges reproducible across GPU rasterization passes.
const launchOptions = { ...testBrowserLaunchOptions(), args: ['--disable-gpu'] };
test.use({ locale: 'en-US', timezoneId: 'UTC', launchOptions });

// Shared sample wallets make the address cues consistent across all views.
const wallets = [
  ['Core Contributors', 'eip155:1', 'arkham:api'],
  ['Curve · CRV Token', 'eip155:42161', 'etherscan:page'],
  ['Fee Receiver', 'global', 'agent'],
  ['Frax Finance · sfrxUSD Token', 'global', 'agent'],
  ['Governance Timelock', 'global', 'etherscan:page'],
  ['Liquidity Operations', 'eip155:42161', 'arkham:api'],
  ['Operations Safe', 'eip155:1', 'safe:address-book', ['Payroll', 'Contributors']],
  ['Protocol Multisig', 'eip155:10', 'etherscan:page', ['Operations reserve']],
  ['Reserve Vault', 'eip155:8453', 'safe:address-book'],
  ['Revenue Splitter', 'eip155:8453', 'agent'],
  ['Treasury', 'global', 'safe:address-book'],
  ['USDC Strategy', 'eip155:1', 'etherscan:page'],
].map(([name, scope, source, aliases = []]) => ({
  address: '0x' + createHash('sha256').update(name).digest('hex').slice(0, 40),
  tags: [name, ...aliases], scope, source,
  ...(name === 'Operations Safe' ? { description: 'Monthly contributor payments.' } : {}),
}));

// Review images stay separate from the behavioral suite.
async function captureBook(page, mobile) {
  await mkdir('docs/images', { recursive: true });
  await page.route('**/extension/book-extension.js', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1200, height: 740 });
  for (const theme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/extension/book.html');
    await page.evaluate(async ({ records, mobile }) => {
      const { startBook } = await import('/extension/book.js');
      const state = { activeBook: 'demo', bookName: 'Personal', bookKind: 'server', stateRevision: 1,
        books: [{ id: 'demo', name: 'Personal', kind: 'server', where: 'book.example' }],
        syncedAt: '2026-10-27T16:00:00Z', records,
      };
      await startBook({ rpc: async message => message.type === 'State' ? { state } : {}, watchBook: () => {}, manageBooks: !mobile });
      if (mobile) document.querySelector('#lock').hidden = false;
      document.querySelector('#search').blur();
      await document.fonts.ready;
    }, { records: wallets, mobile });
    if (mobile && theme === 'light') await page.getByRole('button', { name: /Show QR code for Core Contributors/ }).click();
    const name = mobile ? (theme === 'dark' ? 'mobile' : 'qr') : theme;
    await page.screenshot({ path: `docs/images/address-book-${name}.png`, fullPage: !mobile, animations: 'disabled' });
  }
}

test('capture the address book on desktop', async ({ page }) => captureBook(page, false));

test.describe('hosted book', () => {
  test.use({ isMobile: true, hasTouch: true });
  test('capture the address book on a phone', async ({ page }) => captureBook(page, true));
});

// Pair the popup search with the selected wallet in the full book.
async function capturePreview(popup, results) {
  const [book] = await Promise.all([popup.context().waitForEvent('page'), popup.locator('#open-book').click()]);
  await book.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await book.getByRole('button', { name: /Edit tags for Operations Safe/ }).click();
  const editor = book.getByRole('dialog');
  await editor.getByRole('textbox', { name: /Description/ }).fill('Monthly payments to core contributors.');
  await book.mouse.move(0, 0);

  const preview = await popup.context().newPage();
  for (const [width, suffix] of [[848, ''], [380, '-narrow']]) {
    await book.setViewportSize({ width, height: 700 });
    const detail = await editor.screenshot({ animations: 'disabled' });
    await preview.setViewportSize({ width, height: 700 });
    await preview.setContent(`<main class="page preview">
      <img class="card" src="data:image/png;base64,${results.toString('base64')}">
      <img class="card" src="data:image/png;base64,${detail.toString('base64')}">
    </main>`);
    await preview.addStyleTag({ path: 'docs/demo/frame.css' });
    await preview.locator('main').screenshot({ path: `docs/images/search-and-edit${suffix}.png` });
  }
  await preview.close();
  await book.close();
  await popup.bringToFront();
}

test('capture lookup, editing and appearance in a disposable extension profile', async () => {
  await mkdir('docs/images', { recursive: true });
  const extension = resolve('extension');
  const context = await chromium.launchPersistentContext('', {
    ...launchOptions, headless: true, channel: 'chromium',
    locale: 'en-US', timezoneId: 'UTC', deviceScaleFactor: 2, viewport: { width: 380, height: 600 },
    args: [...launchOptions.args, `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const popup = context.pages()[0];
    await popup.goto(new URL('popup.html', worker.url()).href);
    await popup.evaluate(async records => {
      const { rpc } = await import('./shared.js');
      const { book } = await rpc({ type: 'AddBook', name: 'Personal', storage: { kind: 'device' } });
      await rpc({ type: 'Import', book, records });
    }, wallets);
    const capture = async name => {
      await popup.mouse.move(1, 1);
      return popup.locator('body').screenshot({ path: `docs/images/popup-${name}.png`, animations: 'disabled' });
    };
    await popup.emulateMedia({ colorScheme: 'light' });
    const search = popup.locator('#lookup');
    await search.fill('operations');
    await expect(popup.locator('.lookup-row')).toHaveCount(3);
    const results = await capture('search');
    await capturePreview(popup, results);
    await search.press('Enter');
    await search.press('Enter');
    await popup.getByRole('textbox', { name: 'Tag 1', exact: true }).waitFor();
    await capture('editor');
    await popup.keyboard.press('Escape');
    await popup.emulateMedia({ colorScheme: 'dark' });
    await popup.locator('#appearance').click();
    await capture('appearance');
  } finally { await context.close(); }
});
