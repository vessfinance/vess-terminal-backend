const isStable = sym => /^USD/.test(sym);
const usdOf = (sym, amt) => isStable(sym) ? amt : /ETH$/.test(sym) ? amt * (data.ethUsd || 0) : 0;
const emptyHome = owner => ({ owner, chains: {}, index: [], exchanges: [], fixed: [], issues: new Set(), tab: 'all', ids: [], loading: false });
let home = emptyHome(null);
function homeDirty() { home.dirty = true; }
const portfolioMoney = n => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

async function scanChain(id, owner, catalog) {
  const urls = FORK ? ['wallet'] : RPCS[id] || [];
  const c = { loans: [], deposits: [], tokens: [], pt: [] };
  const sources = {
    loans: p => scanLoans(p, id, owner),
    deposits: p => scanDeposits(p, id, owner),
    pt: async p => (await scanPT(p, id, owner)).pos,
    tokens: async p => Portfolio.wallet(p, id, owner, (await catalog)[id] || []),
  };
  // Retry only failed sources. A failed market call must not erase this chain's wallet.
  for (const url of urls) {
    const p = url === 'wallet' ? new ethers.BrowserProvider(walletProvider())
      : rpcProvider(url,id);
    try {
      await Promise.all(Object.entries(sources).map(async ([key, read]) => {
        try {
          if(key==='tokens') await catalog;
          const result = await Portfolio.timeout(read(p), 11000);
          c[key] = key === 'tokens' ? result.list : result;
          if (!result.partial) delete sources[key];
        } catch { /* retry on the next endpoint */ }
      }));
    } finally { p.destroy?.(); }
    if (!Object.keys(sources).length) break;
  }
  c.missing = Object.keys(sources);
  return c;
}

async function loadHome() {
  const owner = account;
  if (!owner) return;
  const started=performance.now();
  const run = emptyHome(owner);
  run.tab = home.tab;
  run.scope = home.scope;
  run.loading = true;
  run.ids = FORK ? [1] : Object.keys(RPCS).map(Number);
  home = run;
  // Ignore late responses from previous refreshes and wallets.
  const paint = () => {
    if (run !== home || account !== owner || run.frame) return;
    if (!run.firstPosition && (run.exchanges.length || run.fixed.length || Object.values(run.chains).some(c=>c.loans.length || c.deposits.length || c.pt.length))) {
      run.firstPosition=true;
      measure('vess.first-position',started);
    }
    run.frame = requestAnimationFrame(() => { run.frame = null; if (run === home && account === owner) renderHome(); });
  };
  const warn = name => run.issues.add(name);
  const add = row => { run.exchanges.push(row); paint(); };
  // The first rates response can trigger a rescan for loans and deposits.
  const tasks = [initialRates];
  if (!FORK) {
    // Reward pricing is separate from net worth and must not hold up the balance scan.
    merklRewards(owner).catch(() => null).then(rows => { run.rewards = rows; paint(); });
    const markets = loadAgg();
    run.discovery = Portfolio.discover(owner, t => { run.index.push(t); paint(); }, warn);
    tasks.push(Portfolio.earlyBalances(owner, t => {
      if (!run.index.some(v => v.chainId === t.chainId && same(v.address, t.address))) run.index.push(t);
      paint();
    }).catch(() => warn('Initial token balances')), Portfolio.derive(owner, add, warn).catch(() => warn('Derive')),
      Portfolio.hyper(owner, add, warn, markets).catch(() => warn('Hyperliquid')),
      Portfolio.pools(owner, add, warn, markets).catch(() => warn('GMX and gTrade')),
      run.discovery.then(()=>Portfolio.priceMissing(run.index)).then(paint).catch(() => warn('Token index')),
      Portfolio.timeout(fxFetchPositions(owner, name => warn('Fixed rates on ' + name)), 95000)
        .then(rows => { run.fixed = rows; paint(); }).catch(() => warn('Fixed rates')));
  }
  const catalog = FORK ? {} : marketJson('/api/portfolio/tokens').catch(() => { warn('Token prices and discovery'); return {}; });
  if (run !== home || account !== owner) return;
  for (const id of run.ids) tasks.push(scanChain(id, owner, catalog).then(async c => {
    run.chains[id] = c;
    if (c.missing.length) warn(chainLabel(id) + ' (' + c.missing.join(', ') + ')');
    paint();
    if(!FORK && run===home && account===owner && c.tokens.length) {
      await Portfolio.priceMissing(c.tokens);
      paint();
    }
  }).catch(() => warn(chainLabel(id))));
  await Promise.all(tasks);
  run.catalog = await catalog;
  if(run===home) measure('vess.home-scan',started);
  run.loading = false;
  run.at = new Date();
  paint();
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
    for (const d of c.deposits) items.push({ kind: 'deposit', e: d, r: d.r, supplied: +ethers.formatUnits(d.assets, d.r.asset.decimals), debt: 0, type: ['Deposit', 'dep'] });
  }
  for (const p of home.fixed.filter(p => !want || String(p.chain_id) === want)) { // fixed-rate positions: values in the loan token
    const t = fxTok(p.token, p.chain_id), now = fxAmtOf(p.balance?.current_value, t), lend = p.side === 'lend';
    const collateral = (p.collateral || []).map(c => {
      const token = fxTok(c.token, p.chain_id);
      return { ...token, amt: fxAmtOf(c.amount, token), usd: usdOf(t.symbol, fxAmtOf(c.value_in_loan, t)) };
    });
    const supplied = lend ? usdOf(t.symbol, now) : collateral.reduce((a, c) => a + c.usd, 0);
    items.push({ kind: 'fixed', p, t, lend, now, collateral, supplied, debt: lend ? 0 : usdOf(t.symbol, now), type: [lend ? 'Fixed lend' : 'Fixed borrow', lend ? 'dep' : 'loan'] });
  }
  return items;
}

function renderBalanceTabs() {
  const exchangesOnly = $('hChain').value === 'exchanges';
  const scope = exchangesOnly ? 'all' : home.scope || 'wallet';
  $('hBalanceTabs').hidden = exchangesOnly;
  for (const button of $('hBalanceTabs').querySelectorAll('button')) {
    const active = button.dataset.scope === scope;
    button.classList.toggle('on', active);
    button.setAttribute('aria-pressed', String(active));
  }
  return scope;
}

function renderBreakdown(rows, scope) {
  const query = $('hSearch').value.trim().toLowerCase();
  const matches = rows.filter(t => (scope === 'all' || t.kind === 'w') &&
    (!query || [t.symbol, t.source, t.address].some(s => s?.toLowerCase().includes(query))));
  const shown = $('hHideSmall').checked
    ? matches.filter(t => t.kind === 'd' || t.usd == null || t.usd < 0 || t.usd >= 1)
    : matches;
  const subtotal = shown.reduce((sum, t) => sum + (t.usd ?? 0), 0);
  $('hTokTotal').textContent = !shown.length ? '' : shown.length + (shown.length === 1 ? ' balance' : ' balances') + ' · ' + portfolioMoney(subtotal);
  const empty = $('hBalanceState');
  empty.hidden = !!shown.length;
  empty.textContent = !account ? 'Connect a wallet to view your tokens.' :
    !shown.length && matches.length ? 'All matching balances are under $1. Turn off the filter to see them.' :
    query ? 'No matches. Try another symbol or network.' :
    scope === 'wallet' && rows.length ? 'No wallet tokens found. Select All holdings to see your other balances.' :
    home.issues.size ? 'No balances returned. Some sources were unavailable. Refresh to retry.' : 'No balances found for this selection.';
  const labels = { w: '', x: '', s: 'Supplied · ', d: 'Borrowed · ' };
  $('hBalances').innerHTML = shown.map(t => {
    const amount = t.amt == null ? '—' : Math.abs(t.amt) >= 1e12 || (t.amt && Math.abs(t.amt) < 1e-8)
      ? t.amt.toExponential(4) : t.amt.toLocaleString('en-US', { maximumSignificantDigits: 10 });
    const value = t.usd == null ? 'Unpriced' : t.usd && Math.abs(t.usd) < 0.01
      ? (t.usd < 0 ? '−' : '') + '&lt;$0.01' : portfolioMoney(t.usd);
    const icon = Portfolio.icon(t, home.catalog);
    const badge = icon ? `<img src="${esc(icon)}" referrerpolicy="no-referrer" loading="lazy" data-token-logo width="34" height="34" alt="">` : '';
    const contract = t.address && t.address !== ethers.ZeroAddress && t.usd == null
      ? ' · ' + t.address.slice(0, 6) + '…' + t.address.slice(-4) : '';
    return `<li class="pf-line ${t.kind}">
      <span class="pf-asset" title="${esc(t.address || t.symbol)}"><span class="coin" aria-hidden="true" data-symbol="${esc(t.symbol.slice(0, 2).toUpperCase())}">${badge}</span><bdi>${esc(t.symbol)}</bdi><small>${esc(labels[t.kind] + t.source + contract)}</small></span>
      <span class="num pf-qty">${amount}</span><span class="num pf-value${t.usd < 0 ? ' neg' : ''}">${value}</span>
    </li>`;
  }).join('');
}

function renderComparisons(items) {
  const ideas = Portfolio.comparisons(items, data, fits);
  $('hIdeas').hidden = !ideas.length;
  $('hMatches').innerHTML = ideas.map(({ loan, amount, current: a, target: b, saving }, i) =>
    `<div class="comparison">
      <div><small>${esc(a.chain)} · ${esc(fmtAmt(amount))} ${esc(a.asset.symbol)} ${loan ? 'borrowed' : 'supplied'}</small>
        <b>${esc(a.protocol)} ${pct(a.apy)} → ${esc(b.protocol)} ${pct(b.apy)} APY</b>
        <small>${esc(b.market)} · Liquidity ${fmtUsd(a.liquidityUsd)} → ${fmtUsd(b.liquidityUsd)}</small>
        ${loan ? `<small>Liquidation threshold ${pct(a.lt)} → ${pct(b.lt)} · Collateral yield ${pct(a.colApy)} → ${pct(b.colApy)}</small>` : ''}
      </div>
      <div><small>${loan ? 'Estimated savings' : 'Additional yield'}</small><b class="saving num">${portfolioMoney(saving)}/yr</b></div>
      <button type="button" class="btn btn-sm" data-review="${i}">Review ${esc(b.protocol)}</button>
    </div>`).join('');
  $('hMatches').querySelectorAll('[data-review]').forEach(button => button.onclick = () => {
    const { loan, target, amount, col } = ideas[+button.dataset.review];
    mapGo(loan ? 'borrow' : 'lend', target, { amt: loan ? col : amount, bAmt: amount });
    // Point to this exact market, even if another row tops the unfiltered APY list.
    requestAnimationFrame(() => {
      const index = (loan ? candidates() : lendList()).indexOf(target);
      const row = $(loan ? 'rows' : 'lendRows').children[index];
      if (!row) return;
      row.scrollIntoView({ block: 'center' });
      row.animate([{ backgroundColor: 'rgba(135,203,170,.34)' }, { backgroundColor: 'transparent' }], 3500);
    });
  });
}

function renderHomeLoading() {
  const summary = $('hPortfolio');
  // Keep the same placeholders mounted as each source reports progress.
  if (summary.querySelector('.pf-shimmer')) return;
  const bar = '<span class="pf-shimmer" aria-hidden="true"></span>';
  summary.innerHTML = `<div class="muted" style="font-size:13px">Net worth · updating</div>
    <div class="pf-net">${bar}</div>
    <div class="pf-split">${[['w','Wallet'],['x','Exchanges'],['s','Supplied'],['d','Borrowed']].map(([key,label]) =>
      `<span class="${key}">${label}<b>${bar}</b></span>`).join('')}</div>
    <div class="stack">${bar}</div>`;
  $('hIdeas').hidden = $('hNote').hidden = $('hBalanceState').hidden = true;
  $('hTokTotal').innerHTML = $('hExchangeTotal').innerHTML = bar;
  $('hBalances').innerHTML = `<li class="pf-line" aria-hidden="true"><span class="pf-asset">${bar}${bar}</span><span class="pf-qty">${bar}</span><span class="pf-value">${bar}</span></li>`.repeat(3);
  $('hExchanges').innerHTML = `<li aria-hidden="true">${bar}${bar}</li>`.repeat(3);
  if (!FORK) $('hRewards').innerHTML = '<div class="merkl-note">' + bar + '</div>';
  $('hTabs').replaceChildren();
  $('hRows').innerHTML = `<tr aria-hidden="true"><td colspan="7">${bar}</td></tr>`;
}

function renderHome() {
  if (home.owner !== account) {
    home = emptyHome(account);
    $('hChain').value = '';
    $('hChain').disabled = !account;
    $('hChain').textContent = 'All networks & exchanges';
    $('hSearch').value = '';
  }
  const view = document.body.dataset.view;
  if (view !== 'home') return;
  if (!account) return renderMap();
  const panel = $('homeView');
  if (!home.loading && (!home.at || home.dirty)) loadHome();
  const all = home.loading ? [] : Portfolio.merge(home.index, home.chains);
  const sel = $('hChain'), cur = sel.value;
  const nets = new Set([...home.ids.map(String), ...(home.rewards || []).map(r => String(r.chainId)), ...all.map(t => String(t.chainId)), ...home.fixed.map(p => String(p.chain_id))]);
  const active = new Set(all.map(t => String(t.chainId)));
  for (const [id, c] of Object.entries(home.chains)) if (c.loans.length || c.deposits.length || c.pt.length) active.add(id);
  for (const p of home.fixed) active.add(String(p.chain_id));
  const choices = [...nets]
    .sort((a, b) => Number(active.has(b)) - Number(active.has(a)) || chainLabel(+a).localeCompare(chainLabel(+b)))
    .map(id => ({ value: id, label: chainLabel(+id), hint: active.has(id) ? 'Holdings' : '' }));
  choices.unshift({ value: '', label: 'All networks & exchanges' });
  if (!FORK) choices.push({ value: 'exchanges', label: 'Exchanges only' });
  sel.disabled = false;
  setPicker(sel, choices, cur);
  const want = sel.value, scope = renderBalanceTabs();
  $('hExchangePanel').hidden = !!FORK || !!(want && want !== 'exchanges');
  $('hRows').closest('section').hidden = want === 'exchanges';
  panel.classList.toggle('no-exchanges', $('hExchangePanel').hidden);
  $('hRewards').hidden = !!FORK || want === 'exchanges';
  $('hRefresh').disabled = home.loading;
  $('hPortfolio').ariaBusy = String(home.loading);
  if (home.loading) {
    $('hState').textContent = 'Reading balances… ' + Object.keys(home.chains).length + '/' + home.ids.length;
    renderHomeLoading();
    return renderMap();
  }
  $('hState').textContent = 'Updated ' + home.at.toLocaleTimeString();
  const items = homeItems();
  const toks = all.filter(t => !want || String(t.chainId) === want);
  const venues = (!want || want === 'exchanges') ? home.exchanges.slice().sort((a, b) => (b.usd || 0) - (a.usd || 0)) : [];
  const balances = Portfolio.breakdown(toks, venues, items);
  if (!$('hRewards').hidden) renderMerkl(account, home.rewards, want);
  renderBreakdown(balances, scope);
  renderComparisons(items);
  const sum = rows => rows.reduce((a, t) => a + (t.usd ?? 0), 0);
  const supplied = sum(balances.filter(t => t.kind === 's'));
  const borrowed = items.reduce((a, x) => a + x.debt, 0), wallet = sum(toks), exchange = sum(venues);
  const net = wallet + exchange + supplied - borrowed;
  const missing = [...toks, ...venues].filter(t => t.usd == null).length;
  const notes = [];
  if (home.issues.size) notes.push('Incomplete data for ' + [...home.issues].join(', ') + '. Refresh to retry.');
  if (missing) notes.push(missing + ' unpriced balance' + (missing === 1 ? '' : 's') + ' excluded from net worth.');
  if (account && want !== 'exchanges' && !data.rates.length) notes.push('Credit markets pending.');
  $('hNote').hidden = !notes.length;
  $('hNote').textContent = notes.join(' ');
  const parts = [['w','Wallet',wallet], ['x','Exchanges',exchange], ['s','Supplied',supplied], ['d','Borrowed',borrowed]];
  const total = parts.reduce((a, p) => a + Math.abs(p[2]), 0) || 1;
  $('hPortfolio').innerHTML = `<div class="muted" style="font-size:13px">Net worth${notes.length ? ' · partial' : ' · estimated'}</div>
       <div class="pf-net num">${portfolioMoney(net)}</div>
       <div class="pf-split">${parts.map(([k,label,value]) => '<span class="' + k + '">' + label + '<b>' + portfolioMoney(value) + '</b></span>').join('')}</div>
       <div class="stack" aria-hidden="true">${parts.map(([k,,value]) => '<i class="' + k + '" style="width:' + Math.abs(value) / total * 100 + '%"></i>').join('')}</div>`;
  $('hExchangeTotal').textContent = portfolioMoney(exchange);
  $('hExchanges').innerHTML = venues.map(t => `<li><span><b>${esc(t.name)}</b><small>${esc(t.detail)}</small></span><span class="num">${t.usd == null ? 'Unpriced' : money(t.usd)}</span></li>`).join('')
    || '<li class="muted">No exchange balances found.</li>';

  // positions
  const tabs = [['all', 'All', items], ['loan', 'Loans', items.filter(x => x.type[1] !== 'dep')], ['deposit', 'Deposits', items.filter(x => x.type[1] === 'dep')]];
  $('hTabs').innerHTML = tabs.map(([k, t, l]) => `<button role="tab" aria-controls="homePositions" aria-selected="${home.tab===k}" tabindex="${home.tab===k?0:-1}" type="button" data-t="${k}" class="${home.tab === k ? 'on' : ''}">${t}<em>${l.length}</em></button>`).join('');
  const shown = tabs.find(t => t[0] === home.tab)[2];
  $('hRows').innerHTML = !shown.length ? `<tr><td colspan="7" class="empty">No ${home.tab === 'all' ? 'positions' : home.tab === 'loan' ? 'loans' : 'deposits'} yet${want ? ' on this network' : ''}. <a class="link" href="#lend">Earn on stablecoins</a> or <a class="link" href="#borrow">borrow against ETH</a>.</td></tr>`
    : shown.map((x, i) => { const r = x.r, lv = x.st && x.debt ? levelOf(x.st.used) : null;
        if (x.kind === 'fixed') return `<tr>
          <td class="proto"><b>Morpho Midnight</b><span>${esc(TENOR_NAME[x.p.chain_id] || x.p.chain_id)} · matures ${x.p.matures_at ? fxDate(x.p.matures_at) : '—'}</span></td>
          <td class="hide-sm"><span class="type ${x.type[1]}">${x.type[0].toUpperCase()}</span></td>
          <td class="r num">${money(x.supplied)}<br><small class="muted">${x.lend ? esc(x.t.symbol) : esc(x.collateral.map(t => t.symbol).join(' + ') || 'collateral')}</small></td>
          <td class="r num hide-sm">${x.debt ? money(x.debt) + `<br><small class="muted">${esc(x.t.symbol)}</small>` : '—'}</td>
          <td class="hide-sm hide-md used">${x.p.health ? `<span class="num lv-${x.p.health.is_healthy ? 'safe' : 'over'}">${x.p.health.is_healthy ? 'healthy' : 'at risk'}</span>` : '—'}</td>
          <td class="r num hide-sm">fixed</td>
          <td class="r"><span class="acts"><button class="btn btn-sm" data-h="${i}" data-go="fixed">Manage</button></span></td></tr>`;
        return `<tr>
          <td class="proto"><b>${esc(r.protocol)}</b><span>${esc(chainLabel(r.chainId))} · ${esc(r.market)}</span></td>
          <td class="hide-sm"><span class="type ${x.type[1]}">${x.type[0].toUpperCase()}</span></td>
          <td class="r num">${x.kind !== 'deposit' ? `${x.kind === 'pt' ? fmtAmt(x.col) : eth(x.col)} ${esc(r.collateral.symbol)}<br><small class="muted">${money(x.supplied)}</small>` : `${money(x.supplied)}<br><small class="muted">${esc(r.asset.symbol)}</small>`}</td>
          <td class="r num hide-sm">${x.debt ? money(x.debt) + `<br><small class="muted">${esc(r.asset.symbol)}</small>` : '—'}</td>
          <td class="hide-sm hide-md used">${lv ? `<span class="mini" aria-hidden="true">${gauge(x.st.used, 5)}</span><span class="num lv-${lv}">${Math.round(x.st.used * 100)}%</span>` : '—'}</td>
          <td class="r num hide-sm ${x.kind !== 'deposit' && x.debt && x.st.netApy < 0 ? 'neg' : 'pos'}">${x.kind !== 'deposit' ? (x.debt ? (x.st.netApy >= 0 ? '+' : '') + pct(x.st.netApy) : '+' + pct(r.colApy || 0)) : '+' + pct(r.apy)}</td>
          <td class="r"><span class="acts">${x.kind === 'pt' ? `<button class="btn btn-sm" data-h="${i}" data-go="pt">${x.r.expired ? 'Redeem' : 'Manage'}</button>` : x.kind === 'deposit' ? `<button class="btn btn-sm" data-h="${i}" data-go="lend">Withdraw</button>`
            : `<button class="btn btn-sm" data-h="${i}" data-go="borrow">${x.debt ? 'Repay' : 'Withdraw'}</button>${levOk(r) ? `<button class="btn btn-sm" data-h="${i}" data-go="lev">Leverage</button>` : ''}`}</span></td></tr>`; }).join('');
  document.querySelectorAll('#hTabs button').forEach(b => b.onclick = () => { home.tab = b.dataset.t; renderHome(); $('hTabs').querySelector('[aria-selected=true]').focus(); });
  document.querySelectorAll('button[data-h]').forEach(b => b.onclick = () => homeManage(shown[+b.dataset.h], b.dataset.go));

  renderMap();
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
  const bAmt = Math.round(usd * 0.4); // borrow 40% of the ETH's value: safe on every market listed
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
        leaf: m => ({ pb: m.name[0], pc: '#50e3c2', label: m.name + ' · $' + fmtPx(+m.markPx), title: `${m.name}-PERP on Hyperliquid: ${fmtUsd(+m.dayNtlVlm)} traded in 24h, up to ${m.maxLeverage}×` }) }; })(),
  ] };
}

function renderMap() {
  if (!data.rates.length) return;
  if (typeof pp !== 'undefined' && !pp.markets.length && !pp.homeLoad) pp.homeLoad = loadAgg().then(renderHome).catch(() => {});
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
      <div class="leaves">${g.list.map((r, i) => { const L = g.leaf ? g.leaf(r) : { pb: r.protocol[0], pc: PCOL[r.protocol] || '#666', label: r.protocol + ' · ' + chainLabel(r.chainId),
          title: `${r.protocol} · ${r.market} on ${chainLabel(r.chainId)}${r.tvlUsd ? ' · ' + fmtUsd(r.tvlUsd) + ' deposited' : ''}${r.liquidityUsd ? ' · ' + fmtUsd(r.liquidityUsd) + ' available' : ''}` };
          return `<button type="button" class="mn leaf ${g.on ? '' : 'off'}" id="mL-${g.s}-${i}" data-s="${g.s}" data-i="${i}" style="--pc:${L.pc}" title="${esc(L.title)}">
          <i class="pb">${esc(L.pb)}</i><span>${esc(L.label)}</span><b>${g.fmt(r)}</b></button>`; }).join('')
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
  mapAsset = a; document.querySelectorAll('#mSeg button').forEach(b => {const on=b.dataset.v===a; b.classList.toggle('on',on); b.setAttribute('aria-checked',String(on)); b.tabIndex=on?0:-1;}); renderHome();
}
// open the screen that acts on this branch, prefilled
function mapGo(s, r, m) {
  if (s === 'lend') { $('lendAmt').value = m.amt; lendWant = (r ? isUsdt(r.asset.symbol) : mapAsset === 'USDT') ? 'USDT' : 'USDC'; lendChain = r ? String(r.chainId) : ''; lendKey = r ? mkey(r) : null;
    document.querySelectorAll('#lendSeg button').forEach(x => { x.classList.toggle('on', x.dataset.v === lendWant); x.setAttribute('aria-checked', x.dataset.v === lendWant); }); location.hash = '#lend'; }
  else if (s === 'borrow') { const a = r && isUsdt(r.asset.symbol) ? 'USDT' : 'USDC';
    $('amount').value = m.bAmt; $('collateral').value = m.amt; colAuto = false; $('asset').value = a; $('chain').value = r ? String(r.chainId) : '';
    document.querySelectorAll('#borrow .seg button').forEach(x => { x.classList.toggle('on', x.dataset.v === a); x.setAttribute('aria-checked', x.dataset.v === a); }); location.hash = '#borrow'; render(); }
  else if (s === 'perps') { if (r) { pp.coin = r.name; pp.sel = { v: 'hl', id: r.name }; } $('ppSz').value = Math.max(10, Math.round(m.usd)); location.hash = '#perps'; }
  else if (s === 'lev') { if (r) lev.key = mkey(r); lev.L = 2; lev.tab = 'adjust'; $('levDep').value = m.amt; location.hash = '#leverage'; }
}

function drawLines() {
  const map = $('map'), svg = $('mapLines');
  if (!map.offsetParent || getComputedStyle(svg).display === 'none') return;
  const box = map.getBoundingClientRect(), at = id => { const b = $(id)?.getBoundingClientRect(); return b && { l: b.left - box.left, r: b.right - box.left, y: b.top - box.top + b.height / 2 }; };
  let out = `<defs><linearGradient id="mGrad" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${box.width}" y2="0"><stop offset="0" stop-color="#b3e8cd"/><stop offset=".55" stop-color="#92cfb1"/><stop offset="1" stop-color="#5e957d"/></linearGradient></defs>`;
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

$('hBalanceTabs').onclick = e => {
  const button = e.target.closest('button');
  if (!button) return;
  home.scope = button.dataset.scope;
  $('hBalances').scrollTop = 0;
  renderHome();
};
$('hSearch').oninput = () => { $('hBalances').scrollTop = 0; renderHome(); };
$('hHideSmall').onchange = $('hSearch').oninput;
$('hChain').onchange = () => { $('hBalances').scrollTop = 0; renderHome(); };
$('hRefresh').onclick = () => { if (account) { homeDirty(); renderHome(); } else connect(); };
