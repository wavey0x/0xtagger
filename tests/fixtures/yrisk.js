// yRisk for Curve address lines as served by curve.yrisklabs.com, observed
// 2026-12-04: a display, a copy control holding the whole address, then a link
// to the chain's explorer. The display may itself link to that explorer, to
// the borrower's loans, or to one loan.
const short = value => `${value.slice(0, 6)}…${value.slice(-4)}`;
const acts = (value, explorer = 'https://etherscan.io', copy = value) =>
  `<button type="button" class="copy-trigger" data-copy="${copy}" aria-label="Copy ${copy}" onclick="window.nativeCopied=this.dataset.copy">⧉</button>` +
  `<a class="explorer-link" href="${explorer}/address/${value}" target="_blank" aria-label="View ${value} on the explorer"
    onclick="event.preventDefault();window.nativeOpened=this.href">↗</a>`;

// A contract in a market's panel: the display links to the explorer and reads
// a short address or the contract's name.
export const yriskContract = (value, { label = 'Controller', text = short(value), explorer, copy, own = explorer } = {}) =>
  `<div class="kv"><span class="k">${label}</span><span class="v mono"><span class="address-line">` +
  `<a class="address-link${text === short(value) ? '' : ' named'}" href="${own || 'https://etherscan.io'}/address/${value}" target="_blank">${text}</a>` +
  `${acts(value, explorer, copy)}</span></span></div>`;

// A borrower: the display opens their loans on this site.
export const yriskBorrower = (value, { text = short(value), explorer, q = value } = {}) =>
  `<tr data-href="/loans?loan=1:0x${'12'.repeat(20)}:${value}"><td><span class="address-line who">` +
  `<img class="cl" alt="" title="Ethereum"><a class="address-link${text === short(value) ? '' : ' named'}" href="/loans?q=${q}&amp;min=0"
    onclick="event.preventDefault();window.followed=this.getAttribute('href')">${text}</a>` +
  `${acts(value, explorer)}</span><span class="sub-line">CRV-long</span></td><td class="vnum">$128K</td></tr>`;

// A loan in a market's Loans list: the display opens that loan.
export const yriskLoanRow = (value, { text = short(value) } = {}) =>
  `<div class="lrow f4 link"><span class="address-line"><i class="sd"></i>` +
  `<a class="lrow-who lrow-link" href="/markets?loan=1:0x${'12'.repeat(20)}:${value}">${text}</a>${acts(value)}</span>` +
  `<span class="vnum">$45K</span></div>`;

// A transaction drawn like an address line, which names no wallet.
export const yriskTx = hash => `<span class="address-line"><a class="address-link" href="https://etherscan.io/tx/${hash}">${short(hash)}</a>` +
  `<button type="button" class="copy-trigger" data-copy="${hash}">⧉</button><a class="explorer-link" href="https://etherscan.io/tx/${hash}">↗</a></span>`;

export const yriskPage = (view, { drawer = '' } = {}) => `<header class="topbar"><a href="/">yRisk</a>
  <nav aria-label="Screens"><a href="/markets">Markets</a><a href="/loans">Loans</a></nav></header>
  <div class="shell"><main id="view"><table><tbody>${view}</tbody></table></main></div>
  <aside id="drawer" class="drawer">${drawer}</aside>
  <style>.address-line,.drawer-head{display:flex;align-items:center;gap:4px}</style>`;

export const yriskLoanHead = (value, { text = short(value) } = {}) => `<div class="drawer-head">` +
  `<a class="drawer-title mono" href="/loans?q=${value}&amp;min=0">${text}</a>${acts(value)}` +
  `<span class="head-acts"><button type="button" class="copy-trigger share" data-copy="https://curve.yrisklabs.com/loans">⧉</button></span></div>`;
