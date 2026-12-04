import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { address, record, start, tagFor } from '../../tests/browser/controller.js';

test.use({ locale: 'en-US', timezoneId: 'UTC' });

// Sample data, rendered by the same book used in the extension and on a server.
// These are review images, kept separate from the behavioral test suite.
test('capture the compact address book on light, dark and narrow surfaces', async ({ page }) => {
  await mkdir('docs/images', { recursive: true });
  await page.route('**/extension/book-extension.js', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  for (const [theme, width] of [['dark', 1200], ['light', 1200], ['dark', 390]]) {
    await page.setViewportSize({ width, height: 740 });
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/extension/book.html');
    await page.evaluate(async () => {
      const { startBook } = await import('/extension/book.js');
      const names = ['Treasury', 'Operations Safe', 'Frax Finance: sfrxUSD Token', 'Curve: CRV Token',
        'Revenue Splitter', 'Protocol Multisig', 'USDC Strategy', 'Governance Timelock',
        'Core Contributors', 'Fee Receiver', 'Liquidity Operations', 'Reserve Vault'];
      const state = { activeBook: 'demo', bookName: 'Personal', bookKind: 'server', stateRevision: 1,
        books: [{ id: 'demo', name: 'Personal', kind: 'server', where: 'book.example' }],
        syncedAt: '2026-10-27T16:00:00Z',
        records: names.map((name, index) => ({ address: '0x' + (index + 10).toString(16).padStart(2, '0').repeat(20),
          scope: index === 4 ? 'eip155:8453' : 'global', tags: [name], version: 'demo',
          source: ['etherscan:page', 'arkham:api', 'agent'][index % 3] })),
      };
      await startBook({ rpc: async message => message.type === 'State' ? { state } : {}, watchBook: () => {} });
      document.querySelector('#search').blur();
      await document.fonts.ready;
    });
    await page.screenshot({ path: `docs/images/address-book-${width < 600 ? 'mobile' : theme}.png`, fullPage: true, animations: 'disabled' });
  }
});

// The one still image the README shows. The moving demo beside it is recorded
// by hand; everything here is drawn by the shipped controller over sample data,
// so the picture cannot drift from what the extension actually does.
test('render the README example with the shipped extension and sample data', async ({ page }) => {
  await mkdir('docs/images', { recursive: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/docs/demo/transfers.html');
  await expect(page.locator('tbody tr')).toHaveCount(6);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.addStyleTag({ url: '/extension/colors.css' });
  await page.addStyleTag({ url: '/extension/page.css' });
  await page.evaluate(async () => {
    const { createPageController } = await import('/extension/page.js');
    window.controller = await createPageController({
      url: () => new URL('https://etherscan.io/tokentxns'),
      state: { books: [{ id: 'book-1', name: 'Local', where: 'http://127.0.0.1:8712' }],
        activeBook: 'book-1', bookName: 'Local', bookKind: 'server', stateRevision: 1, records: window.demoRecords },
      save: () => { throw new Error('Screenshots never save tags.'); },
    });
  });
  await expect(page.locator('[data-0xtagger-edit]')).toHaveCount(12);
  await expect(page.locator('[data-0xtagger-tag]')).toHaveCount(11);
  await page.getByRole('button', { name: 'Edit wallet tags', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Tag 1' }).fill('Treasury vault');
  await expect(page.getByRole('switch', { name: 'Show my tags for this address', exact: true })).toBeEnabled();
  await expect(page.getByRole('dialog')).toBeVisible();
  const from = await page.locator('th').nth(2).boundingBox();
  const to = await page.locator('th').nth(3).boundingBox();
  const fourthRow = await page.locator('tbody tr').nth(3).boundingBox();
  // Settled, or the shot catches the dialog on its way in: the toggle half
  // thrown and Save still fading up. Two runs disagreed before this.
  await page.screenshot({ path: 'docs/images/editor.png', animations: 'disabled',
    clip: { x: from.x, y: from.y, width: to.x + to.width - from.x, height: fourthRow.y + fourthRow.height - from.y } });
  expect(errors).toEqual([]);
});

test('capture a long website name with its source hint on light and dark surfaces', async ({ page }) => {
  await mkdir('docs/images', { recursive: true });
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    await start(page, { records: [], html: `<style>
      body { margin: 0; background: ${theme === 'dark' ? '#101113' : '#f6f7fa'}; color: ${theme === 'dark' ? '#fafafa' : '#111'}; font: 14px/1.5 system-ui, sans-serif; color-scheme: ${theme}; }
      header, main { padding: 20px; } a { color: #367a9e; }
      </style><header>Explorer</header><main><a id="offered" href="/address/${address}"><span class="hash-tag">Binance Hot Wallet Exploiter 2</span></a></main>` });
    await tagFor(page, 'offered').click();
    const editor = page.getByRole('dialog');
    await expect(editor.locator('.from')).toHaveText('(from Etherscan)');
    await page.evaluate(() => document.fonts.ready);
    await editor.screenshot({ path: `docs/images/editor-source-${theme}.png`, animations: 'disabled' });
  }
});

test('capture the address heading, creator row, and narrow To cell for visual review', async ({ page }) => {
  await mkdir('docs/images', { recursive: true });
  const icon = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 14 14"><path fill="#087ac8" d="M7 0 14 7 7 14 0 7Z"/></svg>');
  const style = `<style>body{margin:0;background:#f6f7fa;color:#20232b;font:14px/1.5 system-ui,sans-serif}
    main{padding:28px}.frame{width:540px;padding:22px;background:#fff;border:1px solid #e9ecf2;border-radius:8px}
    a{color:#367a9e;text-decoration:none}</style>`;
  const frames = [
    // Modelled on etherscan.io/address/0x425d16B0e08a28A3Ff9e4404AE99D78C0a076C5A
    // (2026-10-16).
    { name: 'address-heading', tag: 'Convex Governance Multisig', html: `<div class="frame">
      <div style="color:#858b96;font-size:12px">Contract</div><h1 style="font-size:28px;line-height:1.5;margin:4px 0">
      <span id="mainaddress" data-highlight-target="${address}">${address}</span></h1></div>` },
    // Modelled on etherscan.io/address/0xa3C5A1e09150B75ff251c1a7815A07182c3de2FB,
    // where the contract creator link holds an ENS icon (2026-10-16).
    { name: 'creator-row', tag: 'C2tP', html: `<div class="frame" style="display:flex;align-items:center;gap:4px">
      <span style="color:#858b96;margin-right:12px">Creator</span><a id="creator" class="hash-tag"
      href="/address/${address}"><img src="${icon}" width="14" height="14"
      style="margin-right:4px">c2tp.eth</a><span>|</span><a href="#">5 hrs 173 min</a></div>` },
    // Modelled on the inner-span To cell at
    // etherscan.io/address/0x425d16B0e08a28A3Ff9e4404AE99D78C0a076C5A
    // (2026-10-16); a plain link does not reproduce the trimming behavior.
    { name: 'narrow-to-cell', tag: 'Convex Governance Multisig', html: `<div class="frame">
      <span style="display:inline-block;width:70px;color:#858b96">To</span><a id="cell" class="hash-tag"
      href="/address/${address}" style="display:inline-block;max-width:160px;overflow:hidden;
      text-overflow:ellipsis;white-space:nowrap;vertical-align:middle"><img src="${icon}"
      width="14" height="14" style="margin-right:4px"><span id="name" class="hash-tag"
      >Curve: CRV Token</span></a></div>` },
  ];
  for (const frame of frames) {
    await start(page, { records: [{ ...record, tags: [frame.tag] }], html: `${style}<header>Explorer</header><main>${frame.html}</main>` });
    await expect(page.locator('[data-0xtagger-tag]')).toHaveCount(1);
    await page.evaluate(() => document.fonts.ready);
    await page.locator('.frame').screenshot({ path: `docs/images/${frame.name}.png`, animations: 'disabled' });
  }
});
