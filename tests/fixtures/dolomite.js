// Dolomite Watch owner displays as served by wlfi.wavey.info, observed 2026-12-04;
// the table puts the account number between the owner and its tools.
// An account is an owner and a number; every owner is a button that opens the
// account, followed by its own copy control and Etherscan link.
const short = wallet => `${wallet.slice(0, 6)}…${wallet.slice(-4)}`;
const tools = (wallet, href = `https://etherscan.io/address/${wallet}`) => `<span class="tools">
  <button type="button" class="copy-trigger" aria-label="Copy address ${wallet}" onclick="event.stopPropagation();window.nativeCopied='${wallet}'">⧉</button>
  <a class="explorer-link" href="${href}" target="_blank" aria-label="View ${wallet} on Etherscan" onclick="event.preventDefault();event.stopPropagation();window.nativeOpened=this.href">↗</a></span>`;

export const dolomiteRow = (wallet, { number = '9411', label = wallet, rowOwner = wallet, text = short(wallet), href } = {}) => `
  <tr data-open="" data-account="${rowOwner}/${number}"><td class="c-account"><span class="account-line">
    <button type="button" class="account-link" aria-label="View details for ${label}, account ${number}"
      onclick="window.openAccount('${wallet}', '${number}')">${text}</button>
    <span class="account-number">#${number}</span>${tools(wallet, href)}</span></td>
  <td class="num c-health"><b class="fig">1.01</b></td>
  <td class="c-borrowed"><span class="cell-asset"><img alt="" src="/tokens/0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.png"><span class="cell-asset__name">USDC</span></span></td></tr>`;

// A ranked borrower or supplier in a market's drawer.
export const dolomiteHolder = (wallet, { number = '0', label = wallet, href } = {}) => `<div class="row row--opens">
  <span class="who who--ranked"><span class="rank">1</span><button type="button" class="who__name"
    aria-label="View details for ${label}, account ${number}">${short(wallet)}</button>${tools(wallet, href)}</span>
  <span class="c-what who__number">#${number}</span><span class="c-figure">$45.4M</span></div>`;

// An activity row moving value between two accounts: the other owner is named
// inside the sentence by its bare prefix.
export const dolomiteTransfer = (actor, counterparty, { text = counterparty.slice(0, 6) } = {}) => `<li><div class="row row--opens event">
  <a class="tx-link c-label" href="https://etherscan.io/tx/0x${'ef'.repeat(32)}">7h ago</a>
  <span class="who"><button type="button" class="who__name" aria-label="View details for ${actor}, account 0">${short(actor)}</button>${tools(actor)}</span>
  <span class="c-what c-what--wide c-what--names"><span class="c-what__words">Debt to</span><button type="button" class="who__name"
    aria-label="View details for ${counterparty}, account 7">${text}</button>${tools(counterparty)}</span>
  <span class="c-figure">370</span></div></li>`;

export const dolomitePage = (rows, { market = '' } = {}) => `<header><a href="/"><h1>Dolomite Watch</h1></a>
  <nav aria-label="Screens"><a href="/">Markets</a><a href="/positions">Positions</a></nav></header>
  <main><div id="view"><table class="positions"><thead><tr><th class="c-account">Account</th><th>Health factor</th><th>Borrowed</th></tr></thead>
  <tbody aria-busy="false">${rows}</tbody></table></div></main>
  <aside class="drawer" aria-label="Market details" aria-hidden="${market ? 'false' : 'true'}" tabindex="-1">${market ? `<div class="drawer__head">
    <div class="drawer__owner"><a class="drawer__title drawer__title--name" href="https://etherscan.io/token/0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d">USD1</a></div></div>
    <div id="market-panel" role="tabpanel">${market}</div>` : ''}</aside>
  <aside class="drawer" id="account" aria-label="Account details" aria-hidden="true" inert="" tabindex="-1"></aside>
  <style>.account-line,.who,.c-what--names,.drawer__owner{display:flex;align-items:center;gap:4px}.drawer[aria-hidden="true"]{display:none}</style>
  <script>window.openAccount = (wallet, number) => {
    const drawer = document.querySelector('#account');
    drawer.removeAttribute('inert'); drawer.setAttribute('aria-hidden', 'false');
    drawer.innerHTML = '<div class="drawer__head"><div class="drawer__who"><div class="drawer__owner">' +
      '<a class="drawer__title" href="https://etherscan.io/address/' + wallet + '" target="_blank">' + wallet.slice(0, 6) + '…' + wallet.slice(-4) + '</a>' +
      '<span class="tools"><button type="button" class="copy-trigger" aria-label="Copy address ' + wallet + '">⧉</button>' +
      '<a class="explorer-link" href="https://etherscan.io/address/' + wallet + '" aria-label="View ' + wallet + ' on Etherscan">↗</a></span></div>' +
      '<div class="drawer__account"><span>Account #' + number + '</span></div></div></div>' +
      '<section aria-label="Position"><a class="asset__symbol" href="https://etherscan.io/token/0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48">USDC</a></section>';
    window.opened = wallet;
  };</script>`;
