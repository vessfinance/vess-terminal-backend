// Home: the connected wallet's portfolio on every chain Vess covers, read through public RPCs (no network switching),
// plus live "getting started" picks. Loaded after index.html's script and lend.js; uses their scanners and helpers.
// Keyless endpoints per chain, all CORS-enabled (checked 2026-11), first = primary, second = fallback.
// Batch limits differ: drpc's free tier takes 3 calls per batch, X Layer ~10, Base 25 calls/s, so batches stay small.
const RPCS = {
  1: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'], 10: ['https://mainnet.optimism.io', 'https://optimism.drpc.org'],
  56: ['https://bsc-rpc.publicnode.com', 'https://bsc.drpc.org'], 137: ['https://polygon-bor-rpc.publicnode.com', 'https://polygon.drpc.org'],
  143: ['https://rpc.monad.xyz', 'https://monad.drpc.org'], 196: ['https://rpc.xlayer.tech', 'https://xlayer.drpc.org'],
  999: ['https://rpc.hyperliquid.xyz/evm', 'https://hyperliquid.drpc.org'], 5000: ['https://rpc.mantle.xyz', 'https://mantle.drpc.org'],
  5042: ['https://arc.drpc.org'], 8453: ['https://mainnet.base.org', 'https://base.drpc.org'], 9745: ['https://rpc.plasma.to'],
  42161: ['https://arb1.arbitrum.io/rpc', 'https://arbitrum.drpc.org'], 42220: ['https://forno.celo.org', 'https://celo.drpc.org'],
  43114: ['https://api.avax.network/ext/bc/C/rpc', 'https://avalanche.drpc.org'], 57073: ['https://rpc-gel.inkonchain.com', 'https://ink.drpc.org'],
  59144: ['https://rpc.linea.build', 'https://linea.drpc.org'],
};
const batchFor = url => url.includes('drpc.org') ? 3 : 10;
let home = { for: null, loading: false, at: null, chains: {}, tab: 'all' }; // chains[id] = { loans, deposits, tokens } | { err }
const isStable = sym => /^USD/.test(sym);
const usdOf = (sym, amt) => isStable(sym) ? amt : /ETH$/.test(sym) ? amt * (data.ethUsd || 0) : 0;
function homeDirty() { home.for = null; } // positions changed (a borrow, repay, deposit…): rescan on next render

// Wallet balances: native ETH where it's the gas token, plus every stablecoin / WETH a listed market uses on that chain.
async function scanTokens(p, chainId, me) {
  const toks = new Map();
  for (const r of [...data.rates, ...(data.lend || [])].filter(r => r.chainId === chainId))
    for (const t of r.collateral ? [r.asset, r.collateral] : [r.asset]) if (!same(t.address, NATIVE)) toks.set(t.address.toLowerCase(), t); // 0xEeee… = native ETH, read below
  // one odd token (paused, upgraded, not on this fork) reads as 0 instead of failing the whole chain
  const out = await Promise.all([...toks.values()].map(async t => ({ ...t, amt: +ethers.formatUnits(await new ethers.Contract(t.address, ERC20, p).balanceOf(me).catch(() => 0n), t.decimals) })));
  if (ETH_GAS.has(chainId)) out.push({ symbol: 'ETH', amt: +ethers.formatEther(await p.getBalance(me)) });
  return out.filter(t => t.amt > 1e-6).map(t => ({ ...t, chainId, usd: usdOf(t.symbol, t.amt) }));
}

async function scanChain(id) {
  // fork mode: "Ethereum" is the local anvil fork, which the wallet is already on (connect() switches to it)
  const urls = FORK ? ['wallet'] : RPCS[id] || [];
  let err = 'no public RPC';
  for (const url of urls) {
    try {
      const p = url === 'wallet' ? new ethers.BrowserProvider(window.ethereum) : new ethers.JsonRpcProvider(url, id, { staticNetwork: true, batchMaxCount: batchFor(url) });
      // 15 s cap per endpoint: a struggling RPC moves on to the fallback instead of holding the page
      const [loans, deps, tokens, pt] = await Promise.race([Promise.all([scanLoans(p, id, account), scanDeposits(p, id, account), scanTokens(p, id, account), scanPT(p, id, account)]),
        new Promise((_, no) => setTimeout(() => no(new Error('timed out')), 15000))]);
      p.destroy?.();
      return { loans, deposits: deps, tokens, pt: pt.pos };
    } catch (e) { err = e.shortMessage || e.message; }
  }
  return { err };
}

async function loadHome() {
  if (!account || home.loading) return;
  home.loading = true; home.for = account; renderHome();
  const ids = [...new Set([...data.rates, ...(data.lend || []), ...(data.pt || [])].map(r => r.chainId))];
  home.chains = {};
  await Promise.all(ids.map(async id => { const c = await scanChain(id); if (home.for === account) { home.chains[id] = c; renderHome(); } }));
  home.fixed = await fxFetchPositions(account).catch(() => []); // fixed-rate lends/borrows (Tenor's index)
  home.at = new Date(); home.loading = false;
  renderHome();
}

function homeItems() {
  const want = $('hChain').value, P = data.ethUsd || 0, items = [];
  for (const [id, c] of Object.entries(home.chains)) {
    if (c.err || (want && want !== id)) continue;
    for (const e of c.loans) {
      const r = e.r, col = +ethers.formatUnits(e.col, r.collateral.decimals), debt = +ethers.formatUnits(e.debt, r.asset.decimals);
      const st = levStats({ col, debt, P, lt: r.lt || r.ltv, colApy: r.colApy || 0, apy: r.apy });
      items.push({ kind: 'loan', e, r, col, debt, st, supplied: col * P, colKey: r.tx.kind === 'aave' ? id + r.tx.pool : null,
        type: debt ? ['Loan', 'loan'] : ['Supply', 'dep'] }); // a plain borrow and a looped one look the same on-chain
    }
    for (const e of c.pt || []) { // PT loops: PT collateral valued by Morpho's oracle
      const r = e.r, s0 = ptState(r, e), st = ptStats(r, s0);
      items.push({ kind: 'pt', e, r, col: s0.col, debt: s0.debt, st, supplied: s0.col * r.oraclePx, type: ['PT loop', 'lev'] });
    }
    for (const p of (home.fixed || []).filter(p => String(p.chain_id) === id)) { // fixed-rate positions: values in the loan token
      const t = fxTok(p.token), now = fxAmtOf(p.balance?.current_value, t), lend = p.side === 'lend';
      const colLoan = (p.collateral || []).reduce((a, c) => a + fxAmtOf(c.value_in_loan, t), 0);
      items.push({ kind: 'fixed', p, t, lend, now, supplied: usdOf(t.symbol, lend ? now : colLoan), debt: lend ? 0 : usdOf(t.symbol, now), type: [lend ? 'Fixed lend' : 'Fixed borrow', lend ? 'dep' : 'loan'] });
    }
    for (const d of c.deposits) items.push({ kind: 'deposit', e: d, r: d.r, supplied: +ethers.formatUnits(d.assets, d.r.asset.decimals), debt: 0, type: ['Deposit', 'dep'] });
  }
  return items;
}

function renderHome() {
  if (document.body.dataset.view !== 'home') return;
  if (!account && home.at) home = { ...home, for: null, at: null, chains: {} }; // disconnected: forget the last wallet
  if (account && home.for !== account && !home.loading && data.rates.length) loadHome();
  const items = homeItems(), want = $('hChain').value;
  const toks = Object.values(home.chains).flatMap(c => c.tokens || []).filter(t => !want || String(t.chainId) === want).sort((a, b) => b.usd - a.usd);
  // Aave loans on one pool share their collateral: count it once
  const seen = new Set(), supplied = items.reduce((a, x) => x.colKey && seen.has(x.colKey) ? a : (x.colKey && seen.add(x.colKey), a + x.supplied), 0);
  const borrowed = items.reduce((a, x) => a + x.debt, 0), wallet = toks.reduce((a, t) => a + t.usd, 0), net = wallet + supplied - borrowed;

  $('hWallet').className = 'chip' + (account ? ' on' : '');
  $('hWallet').innerHTML = `<i></i>${account ? esc(account.slice(0, 6) + '…' + account.slice(-4)) : 'No wallet'}`;
  const scanned = Object.keys(home.chains), failed = scanned.filter(id => home.chains[id].err);
  const total = new Set([...data.rates, ...(data.lend || [])].map(r => r.chainId)).size;
  $('hState').textContent = home.loading ? `Reading networks… ${Object.keys(home.chains).length}/${total}` : home.at ? `Updated ${home.at.toLocaleTimeString()}` : '';
  $('hNets').textContent = scanned.length ? `${scanned.length - failed.length} networks` : '';
  $('hNote').hidden = !failed.length;
  $('hNote').textContent = failed.length ? `Couldn't read ${failed.map(id => chainLabel(+id)).join(', ')} right now. Refresh to retry.` : '';
  // chain filter: networks where something was found first
  const sel = $('hChain'), cur = sel.value, worth = id => { const c = home.chains[id]; return c && !c.err ? c.loans.length + c.deposits.length + (c.tokens || []).length : 0; };
  sel.innerHTML = '<option value="">All chains</option>' + scanned.filter(id => !home.chains[id].err).sort((a, b) => worth(b) - worth(a) || chainLabel(+a).localeCompare(chainLabel(+b)))
    .map(id => `<option value="${id}">${esc(chainLabel(+id))}${worth(id) ? '' : ' · empty'}</option>`).join('');
  sel.value = cur;

  // portfolio
  const tot = wallet + supplied + borrowed || 1;
  $('hPortfolio').innerHTML = !account
    ? `<p class="empty" style="margin:0">Connect your wallet to see your loans, deposits and tokens on every network Vess covers, without switching networks. <button class="link" onclick="connect()">Connect wallet</button></p>`
    : `<div class="muted" style="font-size:13px">Net worth</div><div class="pf-net num">${home.loading && !Object.keys(home.chains).length ? '…' : money(net)}</div>
       <div class="pf-split"><span class="w">Wallet<b>${money(wallet)}</b></span><span class="s">Supplied<b>${money(supplied)}</b></span><span class="d">Borrowed<b>${money(borrowed)}</b></span>
         <span>Positions<b>${items.length}</b></span></div>
       <div class="stack" aria-hidden="true"><i class="w" style="width:${wallet / tot * 100}%"></i><i class="s" style="width:${supplied / tot * 100}%"></i><i class="d" style="width:${borrowed / tot * 100}%"></i></div>`;

  // positions
  const tabs = [['all', 'All', items], ['loan', 'Loans', items.filter(x => x.kind !== 'deposit')], ['deposit', 'Deposits', items.filter(x => x.kind === 'deposit')]];
  $('hTabs').innerHTML = tabs.map(([k, t, l]) => `<button type="button" data-t="${k}" class="${home.tab === k ? 'on' : ''}">${t}<em>${l.length}</em></button>`).join('');
  const shown = tabs.find(t => t[0] === home.tab)[2];
  $('hRows').innerHTML = !account ? `<tr><td colspan="7" class="empty">Your positions show up here once your wallet is connected.</td></tr>`
    : home.loading && !Object.keys(home.chains).length ? `<tr><td colspan="7" class="empty">Reading every network…</td></tr>`
    : !shown.length ? `<tr><td colspan="7" class="empty">No ${home.tab === 'all' ? 'positions' : home.tab === 'loan' ? 'loans' : 'deposits'} yet${want ? ' on this network' : ''}. <a class="link" href="#lend">Earn on stablecoins</a> or <a class="link" href="#borrow">borrow against ETH</a>.</td></tr>`
    : shown.map((x, i) => { const r = x.r, lv = x.st && x.debt ? levelOf(x.st.used) : null;
        if (x.kind === 'fixed') return `<tr>
          <td class="proto">${mktLogo('Morpho Midnight', x.p.chain_id)}<div><b>Morpho Midnight</b><span>${esc(TENOR_NAME[x.p.chain_id] || x.p.chain_id)} · matures ${x.p.matures_at ? fxDate(x.p.matures_at) : '—'}</span></div></td>
          <td class="hide-sm"><span class="type ${x.type[1]}">${x.type[0].toUpperCase()}</span></td>
          <td class="r num">${money(x.supplied)}<br><small class="muted">${x.lend ? esc(x.t.symbol) : 'collateral'}</small></td>
          <td class="r num hide-sm">${x.debt ? money(x.debt) + `<br><small class="muted">${esc(x.t.symbol)}</small>` : '—'}</td>
          <td class="hide-sm hide-md used">${x.p.health ? `<span class="num lv-${x.p.health.is_healthy ? 'safe' : 'over'}">${x.p.health.is_healthy ? 'healthy' : 'at risk'}</span>` : '—'}</td>
          <td class="r num hide-sm">fixed</td>
          <td class="r"><span class="acts"><button class="btn btn-sm" data-h="${i}" data-go="fixed">Manage</button></span></td></tr>`;
        return `<tr>
          <td class="proto">${mktLogo(r.protocol, r.chainId)}<div><b>${esc(r.protocol)}</b><span>${esc(chainLabel(r.chainId))} · ${esc(r.market)}</span></div></td>
          <td class="hide-sm"><span class="type ${x.type[1]}">${x.type[0].toUpperCase()}</span></td>
          <td class="r num">${x.kind !== 'deposit' ? `${x.kind === 'pt' ? fmtAmt(x.col) : eth(x.col)} ${esc(r.collateral.symbol)}<br><small class="muted">${money(x.supplied)}</small>` : `${money(x.supplied)}<br><small class="muted">${esc(r.asset.symbol)}</small>`}</td>
          <td class="r num hide-sm">${x.debt ? money(x.debt) + `<br><small class="muted">${esc(r.asset.symbol)}</small>` : '—'}</td>
          <td class="hide-sm hide-md used">${lv ? `<span class="mini" aria-hidden="true">${gauge(x.st.used, 5)}</span><span class="num lv-${lv}">${Math.round(x.st.used * 100)}%</span>` : '—'}</td>
          <td class="r num hide-sm ${x.kind !== 'deposit' && x.debt && x.st.netApy < 0 ? 'neg' : 'pos'}">${x.kind !== 'deposit' ? (x.debt ? (x.st.netApy >= 0 ? '+' : '') + pct(x.st.netApy) : '+' + pct(r.colApy || 0)) : '+' + pct(r.apy)}</td>
          <td class="r"><span class="acts">${x.kind === 'pt' ? `<button class="btn btn-sm" data-h="${i}" data-go="pt">${x.r.expired ? 'Redeem' : 'Manage'}</button>` : x.kind === 'deposit' ? `<button class="btn btn-sm" data-h="${i}" data-go="lend">Withdraw</button>`
            : `<button class="btn btn-sm" data-h="${i}" data-go="borrow">${x.debt ? 'Repay' : 'Withdraw'}</button>${levOk(r) ? `<button class="btn btn-sm" data-h="${i}" data-go="lev">Leverage</button>` : ''}`}</span></td></tr>`; }).join('');
  document.querySelectorAll('#hTabs button').forEach(b => b.onclick = () => { home.tab = b.dataset.t; renderHome(); });
  document.querySelectorAll('button[data-h]').forEach(b => b.onclick = () => homeManage(shown[+b.dataset.h], b.dataset.go));

  renderMap();

  // wallet tokens
  $('hTokTotal').textContent = toks.length ? money(wallet) : '';
  $('hToks').innerHTML = !account ? '<li class="muted">Connect a wallet to see balances.</li>'
    : home.loading && !Object.keys(home.chains).length ? '<li class="muted">Reading balances…</li>'
    : !toks.length ? '<li class="muted">No ETH or stablecoins found on these networks.</li>'
    : toks.filter(t => t.usd >= 1).slice(0, 12).map(t => `<li><span class="mlogo">${coinLogo(t.symbol)}${chainLogo(t.chainId, 'ch')}</span><span class="tk"><b>${esc(t.symbol)}</b><small>${esc(chainLabel(t.chainId))}</small></span><span class="num">${t.amt.toLocaleString(undefined, { maximumFractionDigits: t.amt < 10 ? 4 : 2 })}<small>${t.usd ? money(t.usd) : '—'}</small></span></li>`).join('')
      + (toks.length > 12 || toks.some(t => t.usd < 1) ? `<li class="muted" style="font-size:12.5px">${toks.filter(t => t.usd >= 1).length > 12 ? `and ${toks.filter(t => t.usd >= 1).length - 12} more · ` : ''}balances under $1 hidden</li>` : '');
}

// Manage from Home: put the wallet on the position's network, then open the screen that changes it.
async function homeManage(x, go) {
  if (go === 'fixed') { location.hash = '#fixed'; return; } // fixed-rate actions switch network themselves
  try { if (account && x.r.chainId !== walletChainId) { await switchChain(x.r.chainId); await loadPositions(); } }
  catch (e) { return log(e.message, 'bad'); }
  if (go === 'pt') { ptS.key = ptKey(x.r); ptS.tab = 'adjust'; location.hash = '#pt'; }
  else if (go === 'lev') { lev.key = mkey(x.r); lev.tab = 'adjust'; location.hash = '#leverage'; }
  else if (go === 'lend') { location.hash = '#lend'; setTimeout(() => $('tab-deposits').scrollIntoView({ behavior: 'smooth' }), 50); }
  else { location.hash = '#borrow'; setTimeout(() => $('tab-positions').scrollIntoView({ behavior: 'smooth' }), 50); }
}

// ---------- money map ----------
// You have [amount asset] → best move → Lend / Borrow / Leverage (/ Perps soon) → top 3 live markets each.
// Branches your asset can use flow (animated, faster for higher rates); the rest dim and switch the asset when clicked.
let mapAsset = 'USDC', mapEdges = [];
const PCOL = { Aave: '#9c5bd0', Morpho: '#2f6bff', Spark: '#f28b3c', Fluid: '#3a8dff' };
const MAP_ICONS = { lend: '<path d="M12 19V8m0 0l-4 4m4-4l4 4"/><path d="M5 5h14"/>', borrow: '<path d="M12 4v11m0 0l-4-4m4 4l4-4"/><path d="M5 19h14"/>',
  lev: '<path d="M4 17l5-5 4 4 7-8"/><path d="M15 8h5v5"/>', perps: '<path d="M4 19V5m0 14h16"/><path d="M8 15l3-4 3 2 4-6"/>' };
const top3 = list => { const seen = new Set(); return list.filter(r => { const k = r.protocol + r.chainId; return !seen.has(k) && seen.add(k); }).slice(0, 3); };

function mapModel() {
  const P = data.ethUsd || 0, amt = +$('mAmt').value || 0, isEth = mapAsset === 'ETH', usd = isEth ? amt * P : amt;
  const stable = r => mapAsset === 'USDT' ? isUsdt(r.asset.symbol) : r.asset.symbol === 'USDC';
  const lendAll = (data.lend || []).filter(r => (isEth ? r.asset.symbol === 'USDC' : stable(r)) && fits(r, isEth ? 1000 : usd));
  const bAmt = usd * 0.4; // borrow 40% of the ETH's value: safe on every market listed
  const borrowAll = data.rates.filter(r => r.liquidityUsd == null || r.liquidityUsd >= Math.max(bAmt, 1e4));
  const levAll = levMarkets().filter(r => r.liquidityUsd == null || r.liquidityUsd >= 1e5).sort((a, b) => netAt(b, 2) - netAt(a, 2));
  return { P, amt, isEth, usd, bAmt, groups: [
    { s: 'lend', name: 'Lend', on: !isEth, list: top3(lendAll), n: lendAll.length, rate: r => r.apy, fmt: r => pct(r.apy),
      sub: isEth ? 'needs USDC or USDT' : lendAll[0] ? `+${money(usd * lendAll[0].apy)}/yr · ${lendAll.length} mkts` : 'no market fits' },
    { s: 'borrow', name: 'Borrow', on: isEth, list: top3(borrowAll), n: borrowAll.length, rate: r => r.apy, fmt: r => pct(r.apy),
      sub: isEth ? `up to ${money(bAmt)} · ${borrowAll.length} mkts` : 'needs ETH as collateral' },
    { s: 'lev', name: '2× long ETH', on: isEth, list: top3(levAll), n: levAll.length, rate: r => Math.max(0.002, netAt(r, 2) + 0.06), fmt: r => (netAt(r, 2) >= 0 ? '+' : '') + pct(netAt(r, 2)),
      sub: isEth ? `${eth(amt * 2)} ETH exposure` : 'needs ETH to deposit' },
    (() => { const mk = (typeof pp !== 'undefined' ? pp.markets.filter(m => !m.dex) : []).slice().sort((a, b) => +b.dayNtlVlm - +a.dayNtlVlm), chg = m => +m.markPx / +m.prevDayPx - 1;
      return { s: 'perps', name: 'Perps', on: !isEth, list: mk.slice(0, 3), n: mk.length, rate: m => Math.abs(chg(m)) + 0.02, fmt: m => (chg(m) >= 0 ? '+' : '') + pct(chg(m)),
        head: mk.length ? Math.max(...mk.map(m => m.maxLeverage)) + '×' : '…', sub: isEth ? 'margin is USDC' : mk.length ? `${mk.length} markets · Hyperliquid` : 'loading markets…',
        leaf: m => ({ logo: coinLogo(m.name), pb: m.name[0], pc: '#50e3c2', label: m.name + ' · $' + fmtPx(+m.markPx), title: `${m.name}-PERP on Hyperliquid: ${fmtUsd(+m.dayNtlVlm)} traded in 24h, up to ${m.maxLeverage}×` }) }; })(),
  ] };
}

function renderMap() {
  if (!data.rates.length) return;
  if (typeof pp !== 'undefined' && !pp.markets.length && !pp.homeLoad) pp.homeLoad = loadMarkets().then(renderHome).catch(() => {}); // Hyperliquid markets for the Perps branch
  const m = mapModel(), best = m.groups.find(g => g.on && g.list[0]);
  $('mInSub').textContent = m.isEth ? `≈ ${money(m.usd)} at ${money(m.P)} per ETH` : `≈ ${money(m.usd)}`;
  $('mLive').innerHTML = `<i></i>Live · ${data.rates.length + (data.lend || []).length} markets`;
  $('mHub').innerHTML = !best ? `<span class="mk">Best move</span><b>—</b><span class="msub">Enter an amount</span>`
    : m.isEth ? `<span class="mk">Your ${eth(m.amt)} ETH can borrow</span><b class="fire">${money(m.bAmt)}</b><span class="msub">at <b>${pct(best.list[0].apy)}</b> on ${esc(best.list[0].protocol)} · ${esc(chainLabel(best.list[0].chainId))}, or go 2× long</span>`
    : `<span class="mk">Your ${money(m.usd)} could earn</span><b class="fire">${money(m.usd * best.list[0].apy)}<small style="font-size:15px;color:var(--fg2)">/yr</small></b><span class="msub">at <b>${pct(best.list[0].apy)}</b> on ${esc(best.list[0].protocol)} · ${esc(chainLabel(best.list[0].chainId))}</span>`;
  mapEdges = [{ from: 'mIn', to: 'mHub', on: true, key: 'in', rate: best ? best.rate(best.list[0]) : 0.03 }];
  $('mGroups').innerHTML = m.groups.map(g => {
    mapEdges.push({ from: 'mHub', to: 'mSt-' + g.s, on: g.on, key: 's:' + g.s, rate: g.list[0] ? g.rate(g.list[0]) : 0 });
    g.list.forEach((r, i) => mapEdges.push({ from: 'mSt-' + g.s, to: `mL-${g.s}-${i}`, on: g.on, key: `l:${g.s}-${i} s:${g.s}`, rate: g.rate(r) }));
    return `<div class="m-group">
      <button type="button" class="mn m-st ${g.soon ? 'soon' : g.on ? '' : 'off'}" id="mSt-${g.s}" data-s="${g.s}" ${g.soon ? 'aria-disabled="true"' : ''}>
        <i class="ic"><svg viewBox="0 0 24 24" aria-hidden="true">${MAP_ICONS[g.s]}</svg></i>
        <span><b>${g.name}</b><small>${esc(g.sub)}</small></span><strong>${g.head || (g.list[0] ? g.fmt(g.list[0]) : g.soon ? 'soon' : '—')}</strong></button>
      <div class="leaves">${g.list.map((r, i) => { const L = g.leaf ? g.leaf(r) : { logo: mktLogo(r.protocol, r.chainId), pb: r.protocol[0], pc: PCOL[r.protocol] || '#666', label: r.protocol + ' · ' + chainLabel(r.chainId),
          title: `${r.protocol} · ${r.market} on ${chainLabel(r.chainId)}${r.tvlUsd ? ' · ' + fmtUsd(r.tvlUsd) + ' deposited' : ''}${r.liquidityUsd ? ' · ' + fmtUsd(r.liquidityUsd) + ' available' : ''}` };
          return `<button type="button" class="mn leaf ${g.on ? '' : 'off'}" id="mL-${g.s}-${i}" data-s="${g.s}" data-i="${i}" style="--pc:${L.pc}" title="${esc(L.title)}">
          ${L.logo || `<i class="pb">${esc(L.pb)}</i>`}<span>${esc(L.label)}</span><b>${g.fmt(r)}</b></button>`; }).join('')
        || (g.soon ? '' : '<span class="none">no market fits this amount</span>')}</div></div>`;
  }).join('');
  const lists = Object.fromEntries(m.groups.map(g => [g.s, g]));
  document.querySelectorAll('#mGroups [data-s]').forEach(el => {
    const g = lists[el.dataset.s], r = el.dataset.i != null ? g.list[+el.dataset.i] : null;
    el.onclick = () => g.soon ? null : !g.on ? switchAsset(g.s === 'lend' || g.s === 'perps' ? 'USDC' : 'ETH') : mapGo(g.s, r, m);
    el.onmouseenter = () => hot(el.dataset.i != null ? `l:${g.s}-${el.dataset.i}` : 's:' + g.s);
    el.onmouseleave = () => hot(null);
  });
  requestAnimationFrame(drawLines);
}

// keep the value when switching asset: 1,000 USDC ⇄ 0.59 ETH
function switchAsset(a) {
  const P = data.ethUsd || 1, amt = +$('mAmt').value || 0, wasEth = mapAsset === 'ETH';
  if (wasEth !== (a === 'ETH')) $('mAmt').value = a === 'ETH' ? +(amt / P).toFixed(4) : Math.round(amt * P);
  mapAsset = a; document.querySelectorAll('#mSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === a)); renderHome();
}
// open the screen that acts on this branch, prefilled
function mapGo(s, r, m) {
  if (s === 'lend') { $('lendAmt').value = m.amt; lendWant = mapAsset === 'USDT' ? 'USDT' : 'USDC'; lendChain = r ? String(r.chainId) : '';
    document.querySelectorAll('#lendSeg button').forEach(x => x.classList.toggle('on', x.dataset.v === lendWant)); location.hash = '#lend'; }
  else if (s === 'borrow') { const a = r && isUsdt(r.asset.symbol) ? 'USDT' : 'USDC';
    $('amount').value = Math.round(m.bAmt); $('collateral').value = m.amt; colAuto = false; $('asset').value = a; $('chain').value = r ? String(r.chainId) : '';
    document.querySelectorAll('#borrow .seg button').forEach(x => x.classList.toggle('on', x.dataset.v === a)); location.hash = '#borrow'; render(); }
  else if (s === 'perps') { if (r) { pp.coin = r.name; pp.sel = { v: 'hl', id: r.name }; } $('ppSz').value = Math.max(10, Math.round(m.usd)); location.hash = '#perps'; }
  else if (s === 'lev') { if (r) lev.key = mkey(r); lev.L = 2; lev.tab = 'adjust'; $('levDep').value = m.amt; location.hash = '#leverage'; }
}

function drawLines() {
  const map = $('map'), svg = $('mapLines');
  if (!map.offsetParent || getComputedStyle(svg).display === 'none') return;
  const box = map.getBoundingClientRect(), at = id => { const b = $(id)?.getBoundingClientRect(); return b && { l: b.left - box.left, r: b.right - box.left, y: b.top - box.top + b.height / 2 }; };
  let out = `<defs><linearGradient id="mGrad" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${box.width}" y2="0"><stop offset="0" stop-color="#ffc045"/><stop offset=".55" stop-color="#ff7a1a"/><stop offset="1" stop-color="#e8361b"/></linearGradient></defs>`;
  for (const e of mapEdges) {
    const A = at(e.from), B = at(e.to); if (!A || !B) continue;
    const x1 = A.r, x2 = B.l, dx = Math.max(24, (x2 - x1) * 0.5), dur = (2.4 / (1 + e.rate * 25)).toFixed(2);
    out += `<path data-k="${e.key}" class="${e.on ? 'on' : 'dim'}" style="animation-duration:${dur}s" d="M${x1},${A.y} C${x1 + dx},${A.y} ${x2 - dx},${B.y} ${x2},${B.y}"/>`;
  }
  svg.innerHTML = out;
}
// light the path from your amount to whatever is hovered
function hot(k) {
  document.querySelectorAll('#mapLines path').forEach(p => { const keys = p.dataset.k.split(' ');
    p.classList.toggle('hot', !!k && (keys.includes(k) || p.dataset.k === 'in' || (k.startsWith('l:') && keys.includes('s:' + k.slice(2).split('-')[0]) && p.dataset.k.startsWith('s:')) || (k.startsWith('s:') && keys.includes(k)))); });
}
new ResizeObserver(() => requestAnimationFrame(drawLines)).observe($('map'));
$('mAmt').oninput = renderHome;
document.querySelectorAll('#mSeg button').forEach(b => b.onclick = () => switchAsset(b.dataset.v));

$('hChain').onchange = renderHome;
$('hRefresh').onclick = () => { home.for = null; renderHome(); if (!account) connect(); };
renderHome();
