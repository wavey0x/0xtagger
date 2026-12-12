// One controller per isolated world, including when a site is enabled mid-page.
if (!globalThis.__oxtaggerStarting) {
  globalThis.__oxtaggerStarting = true;
  // An unpacked extension reload can leave the previous editor in the page.
  // Never overlay a second editor or discard a draft in the first one.
  const start = async () => {
    if (document.querySelector('[data-0xtagger-ui]')) throw new Error('Refresh this tab after reloading 0xtagger.');
    const module = await import(chrome.runtime.getURL('page.js'));
    await module.startPage();
  };
  start().catch(error => {
    console.warn('0xtagger could not start:', error.message);
    globalThis.__oxtaggerStarting = false;
    if (chrome.runtime?.id) chrome.runtime.sendMessage({ type: 'Health', adapter: '0xtagger', status: 'reload' }).catch(() => {});
  });
}
