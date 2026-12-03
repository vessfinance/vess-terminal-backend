// Options: one chain across Derive, Aevo, Paradex, Hypercall and CallPut. Pick an underlying + expiry, click a bid/ask,
// compare every venue's live price for that exact contract, trade on the best one. Venue plumbing lives in optvenues.js.
const OPT_NAMES = { derive: 'Derive', aevo: 'Aevo', paradex: 'Paradex', hypercall: 'Hypercall', callput: 'CallPut' };
const OPT_TRADE = new Set(['derive', 'aevo', 'paradex', 'hypercall']); // in-app; CallPut is shown and linked
const OPT_LINKS = [ // venues on onchaingreeks.xyz without a third-party trading path (yet)
  ['CallPut', 'https://callput.app', 'Base pool options; trade on its app'], ['Rysk', 'https://app.rysk.finance', 'RFQ, buyers whitelisted'],
  ['Dream', 'https://dream.trade', 'mobile app only'], ['Enhanced', 'https://app.enhanced.finance/vault', 'options vault'],
];
const OPT_APP = { derive: 'https://www.derive.xyz/options', aevo: 'https://app.aevo.xyz', paradex: 'https://app.paradex.trade', hypercall: 'https://app.hypercall.xyz', callput: 'https://callput.app' };
let op = { idx: null, u: 'ETH', day: null, venue: 'all', dir: 'C', all: false, chain: null, chainFor: '', sel: null, side: 'buy', pick: null, quotes: {}, qFor: '', tab: 'pos', pos: [], posAt: 0, loading: false, timer: null };
const optDay = s => new Date(s * 1000).toISOString().slice(0, 10);
const optDayLabel = d => { const t = new Date(d + 'T00:00:00Z'), n = Math.max(0, Math.round((t - Date.now()) / 864e5)); return [t.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }), n ? n + 'd' : 'today']; };
const optPx = x => x == null ? '—' : x >= 100 ? x.toFixed(1) : x >= 1 ? x.toFixed(2) : x.toPrecision(3);
const optStore = (k, v) => { try { const key = `opt-${k}:${account.toLowerCase()}`; if (v === undefined) return JSON.parse(localStorage.getItem(key) || 'null'); localStorage.setItem(key, JSON.stringify(v)); } catch { return null; } };

// ---------- data ----------
async function optLoadIndex() { op.idx = await (await fetch('/api/options')).json(); if (!op.idx.underlyings?.some(x => x.u === op.u)) op.u = op.idx.underlyings?.[0]?.u || 'ETH'; }
async function optLoadChain(force) {
  if (!force && op.chainFor === op.u && Date.now() - op.chain.at < 30e3) return;
  const u = op.u, r = await fetch('/api/options?u=' + encodeURIComponent(u)), j = await r.json();
  if (u !== op.u) return; if (!r.ok) throw new Error(j.error?.message || 'Could not load the chain');
  op.chain = { ...j, at: Date.now() }; op.chainFor = u;
  const days = optDays(); if (!days.includes(op.day)) op.day = days.find(d => new Date(d) - Date.now() > -864e5) || days[0];
}
const optRows = () => (op.chain?.rows || []).filter(r => op.venue === 'all' || r.v === op.venue);
const optDays = () => [...new Set((op.chain?.rows || []).map(r => optDay(r.exp)))].sort();
const optIndexPx = () => { const rs = op.chain?.rows || []; return (rs.find(r => r.v === 'derive' && r.idx) || rs.find(r => r.v === 'paradex' && r.idx) || rs.find(r => r.idx))?.idx || null; };
const optKey = (k, t) => `${op.u}|${op.day}|${k}|${t}`;
const optContract = (k, t) => optRows().filter(r => optDay(r.exp) === op.day && r.k === k && r.t === t);

// Live top of book for one contract on one venue (bulk data is up to 30 s old, and Aevo/Hypercall have none)
async function optQuote(r) {
  const top = (bids, asks) => ({ bid: bids?.[0] ? +bids[0][0] : null, bidSz: bids?.[0] ? +bids[0][1] : null, ask: asks?.[0] ? +asks[0][0] : null, askSz: asks?.[0] ? +asks[0][1] : null });
  try {
    if (r.v === 'aevo') { const b = await (await fetch(`/api/aevo/orderbook?instrument_name=${encodeURIComponent(r.id)}`)).json(); return top(b.bids, b.asks); }
    if (r.v === 'hypercall') { const b = (await (await fetch(`https://api.hypercall.xyz/orderbook?instrument_id=${r.iid}&depth=5`)).json()).result || {};
      return { ...top(b.bids, b.asks), mark: b.mark_price || r.mark, delta: b.greeks?.delta ?? r.delta, iv: b.mark_iv || r.iv }; }
    if (r.v === 'derive') { const t = await OPTV.deriveCall('public/get_ticker', { instrument_name: r.id }); const n = x => +x > 0 ? +x : null;
      return { bid: n(t.b ?? t.best_bid_price), ask: n(t.a ?? t.best_ask_price), bidSz: n(t.B ?? t.best_bid_amount), askSz: n(t.A ?? t.best_ask_amount), mark: +(t.M ?? t.mark_price) || r.mark }; }
    if (r.v === 'paradex') { const b = await (await fetch(`${OPTV.PARADEX.api}/orderbook/${encodeURIComponent(r.id)}?depth=5`)).json(); if (b.bids || b.asks) return top(b.bids, b.asks); }
  } catch {}
  return { bid: r.bid, ask: r.ask, bidSz: r.bidSz, askSz: r.askSz };
}
async function optRefreshQuotes() {
  if (!op.sel) return; const key = op.sel.key, rows = optContract(op.sel.k, op.sel.t);
  const qs = await Promise.all(rows.map(async r => [r.v, { ...r, ...(await optQuote(r)) }]));
  if (op.sel?.key !== key) return;
  op.quotes = Object.fromEntries(qs); op.qFor = key; renderOptTicket();
}
// best venue for the side: lowest ask to buy, highest bid to sell, among venues tradable in Vess
function optBest() {
  const q = Object.values(op.quotes).filter(x => OPT_TRADE.has(x.v)), buy = op.side === 'buy';
  return q.filter(x => buy ? x.ask : x.bid).sort((a, b) => buy ? a.ask - b.ask : b.bid - a.bid)[0] || null;
}

// ---------- venue accounts ----------
const optAcct = {}; // per venue, this session: { ready, note, balance, ... }
let paradexSess = null; // { acct, cfg, jwt, at } — the Paradex key can withdraw, so it lives in memory only
async function walletTyped(td) { return (await signer()).signTypedData(td.domain, td.types, td.message); }

async function deriveSession() {
  const s = optStore('derive'); if (!s?.key || s.exp < Date.now() / 1000 + 3600) return null;
  return { ...s, w: new ethers.Wallet(s.key) };
}
async function deriveSubaccount(mgr) {
  const s = await deriveSession(), h = await OPTV.deriveHeaders(account, s.w);
  const { subaccount_ids: ids = [] } = await OPTV.deriveCall('private/get_subaccounts', { wallet: account }, h);
  for (const id of ids) { // pick the subaccount under this underlying's manager (each risk universe has its own)
    const sa = await OPTV.deriveCall('private/get_subaccount', { subaccount_id: id }, await OPTV.deriveHeaders(account, s.w)).catch(() => null);
    if (sa && (sa.manager_id === mgr || sa.margin_manager_id === mgr || JSON.stringify(sa).includes(`"manager_id":${mgr}`))) return { id, sa };
  }
  return ids.length ? { id: ids[ids.length - 1], sa: null, guess: true } : null;
}
const OPT_SETUP = {
  async derive() {
    await switchChain(1);
    const s = await signer(), sk = ethers.Wallet.createRandom(), expiry = Math.floor(Date.now() / 1000) + 600, keyExp = Math.floor(Date.now() / 1000) + 30 * 86400, nonce = OPTV.deriveNonce();
    const data = OPTV.deriveSessionData(sk.address, keyExp, [OPTV.DERIVE.SCOPE_TRADE_OPTION], []);
    log('Derive: sign in your wallet to approve a trading key (options only, can\'t withdraw)…');
    const signature = await OPTV.deriveSignAction(s, { subaccountId: 0, nonce, module: OPTV.DERIVE.SESSION, data, expiry, owner: account, signer: account });
    await OPTV.deriveCall('private/set_session_key', { wallet: account, public_session_key: sk.address, expiry_sec: keyExp, subaccount_ids: [], protocol_scopes: ['trade:orderbook:option'],
      offchain_scopes: ['account_info'], label: 'Vess', nonce, signer: account, signature, signature_expiry_sec: expiry, module: OPTV.DERIVE.SESSION }, await OPTV.deriveHeaders(account, s));
    optStore('derive', { key: sk.privateKey, exp: keyExp });
  },
  async aevo() {
    await switchChain(1);
    const sk = ethers.Wallet.createRandom(), expiry = Math.floor(Date.now() / 1000) + 30 * 86400;
    log('Aevo: sign in your wallet to register a trading key (it can trade, never withdraw)…');
    const r = await OPTV.aevoCall('POST', '/register', { body: await OPTV.aevoRegisterBody(await signer(), account, sk, expiry) });
    optStore('aevo', { signing: sk.privateKey, key: r.api_key, secret: r.api_secret, exp: expiry });
  },
  async paradex() {
    await switchChain(1);
    log('Paradex: sign twice in your wallet to open your Paradex account (the same key every time)…');
    const cfg = await OPTV.paradexConfig(), acct = await OPTV.paradexAccount(walletTyped, cfg);
    await OPTV.paradexOnboard(acct, account, cfg);
    paradexSess = { acct, cfg, jwt: await OPTV.paradexJwt(acct, cfg), at: Date.now(), for: account };
  },
  async hypercall() {
    await switchChain(OPTV.HYPERCALL.chainId);
    const agent = ethers.Wallet.createRandom();
    log('Hypercall: sign in your wallet to approve a trading key…');
    await OPTV.hcCall('POST', '/approve-agent', await OPTV.hcApproveBody(await signer(), agent.address));
    optStore('hypercall', { agent: agent.privateKey });
  },
};
const optReady = v => v === 'derive' ? !!optStore('derive')?.key && optStore('derive').exp > Date.now() / 1000 + 3600 : v === 'aevo' ? !!optStore('aevo')?.key
  : v === 'paradex' ? paradexSess?.for === account : v === 'hypercall' ? !!optStore('hypercall')?.agent : false;
async function paradexJwtFresh() { if (Date.now() - paradexSess.at > 150e3) { paradexSess.jwt = await OPTV.paradexJwt(paradexSess.acct, paradexSess.cfg); paradexSess.at = Date.now(); } return paradexSess.jwt; }
const paradexGet = async path => (await fetch(OPTV.PARADEX.api + path, { headers: { authorization: 'Bearer ' + await paradexJwtFresh() } })).json();

// ---------- orders ----------
async function optSend(r, { isBuy, size, price, ioc, reduce }) {
  if (r.v === 'derive') {
    const s = await deriveSession(), sub = await deriveSubaccount(r.x.mgr);
    if (!sub) throw new Error(`Derive: no ${r.x.cur} account yet. Deposit USDC first (below).`);
    const fee = Math.max(+r.x.takerFee * (r.idx || r.k) + (+r.x.baseFee) / size, price * 0.125) * 2; // max fee per contract; actual is lower
    const expiry = Math.floor(Date.now() / 1000) + 600, nonce = OPTV.deriveNonce(), tick = +r.x.tick, px = Math.round(price / tick) * tick;
    const data = OPTV.deriveOrderData(r.x, { price: px, amount: size, maxFee: fee, subaccountId: sub.id, isBid: isBuy });
    const signature = await OPTV.deriveSignAction(s.w, { subaccountId: sub.id, nonce, module: OPTV.DERIVE.TRADE, data, expiry, owner: account, signer: s.w.address });
    const res = await OPTV.deriveCall('private/order', { instrument_name: r.id, direction: isBuy ? 'buy' : 'sell', order_type: 'limit', time_in_force: ioc ? 'ioc' : 'gtc', reduce_only: !!reduce,
      limit_price: String(+px.toFixed(12)), amount: String(size), max_fee: String(+fee.toFixed(6)), nonce, signature, signature_expiry_sec: expiry, signer: s.w.address, subaccount_id: sub.id, label: 'vess' }, await OPTV.deriveHeaders(account, s.w));
    return `${res.order?.order_status || 'sent'}${res.trades?.length ? `, filled ${res.trades.reduce((a, t) => a + +t.trade_amount, 0)}` : ''}`;
  }
  if (r.v === 'aevo') {
    const a = optStore('aevo'), body = await OPTV.aevoOrderBody(new ethers.Wallet(a.signing), account, { instrument: r.iid, isBuy, price, amount: size, ioc });
    if (reduce) body.reduce_only = true;
    const res = await OPTV.aevoCall('POST', '/orders', { creds: { key: a.key, secret: a.secret }, body });
    return `${res.order_status || 'sent'}${+res.filled ? `, filled ${+res.filled / 1e6 || res.filled}` : ''}`;
  }
  if (r.v === 'paradex') {
    const tick = (await (await fetch(`${OPTV.PARADEX.api}/markets?market=${encodeURIComponent(r.id)}`)).json()).results?.[0]?.price_tick_size || 0.1;
    const body = await OPTV.paradexOrderBody(paradexSess.acct, paradexSess.cfg, { market: r.id, isBuy, size, price: +(Math.round(price / +tick) * +tick).toFixed(8), ioc });
    if (reduce) body.flags = ['REDUCE_ONLY'];
    const res = await fetch(`${OPTV.PARADEX.api}/orders`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + await paradexJwtFresh() }, body: JSON.stringify(body) });
    const j = await res.json(); if (!res.ok) throw new Error(`Paradex: ${j.message || j.error || res.status}`);
    return j.status || 'sent';
  }
  if (r.v === 'hypercall') {
    const res = await OPTV.hcCall('POST', '/order', await OPTV.hcOrderBody(new ethers.Wallet(optStore('hypercall').agent), account, { symbol: r.id, isBuy, size, price, ioc }));
    return `${res.status || 'sent'}${+res.filled_size ? `, filled ${res.filled_size}` : ''}`;
  }
  throw new Error(`${OPT_NAMES[r.v]} isn't tradable in Vess yet.`);
}

// ---------- deposits ----------
async function optDeposit(v, amt, r) {
  if (!(amt > 0)) throw new Error('Enter an amount.');
  if (v === 'derive') {
    if (amt < 10) throw new Error('Derive\'s minimum deposit is $10 (smaller deposits are lost).');
    await switchChain(1);
    const { address } = await OPTV.deriveCall('public/register_deposit_address', { wallet: account, manager_id: r.x.mgr });
    const t = new ethers.Contract('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', [...ERC20, 'function transfer(address,uint256) returns (bool)'], await signer());
    await send(`Deposit ${amt} USDC to Derive (${r.x.cur} options account)`, t, 'transfer', [address, ethers.parseUnits(String(amt), 6)]);
    return 'Sent. Derive credits it in about 2 minutes.';
  }
  if (v === 'aevo') {
    await switchChain(1);
    const s = await signer(), t = new ethers.Contract(OPTV.AEVO.L1_USDC, ERC20, s), a = ethers.parseUnits(String(amt), 6);
    const bridge = new ethers.Contract(OPTV.AEVO.L1_BRIDGE, ['function depositERC20(address _l1Token, address _l2Token, uint256 _amount, uint32 _minGasLimit, bytes _extraData)'], s);
    await openBatch(); await approve(t, OPTV.AEVO.L1_BRIDGE, a, 'USDC');
    await send(`Deposit ${amt} USDC to Aevo`, bridge, 'depositERC20', [OPTV.AEVO.L1_USDC, OPTV.AEVO.L2_USDC, a, 650000, '0x']); await flushBatch(`Deposit ${amt} USDC to Aevo`);
    return 'Sent. Aevo credits it in a few minutes.';
  }
  if (v === 'hypercall') {
    await switchChain(OPTV.HYPERCALL.chainId);
    const s = await signer(), H = OPTV.HYPERCALL;
    const f = new ethers.Contract(H.FACTORY, ['function predictAccount(address manager, uint96 salt) view returns (address account, bool exists)', 'function getCreationDeposit() view returns (uint256)', 'function createAccount(uint96 salt) payable returns (address)'], s);
    const [acct, exists] = await f.predictAccount(account, 0), t = new ethers.Contract(H.USDC, [...ERC20, 'function decimals() view returns (uint8)'], s), a = ethers.parseUnits(String(amt), await t.decimals());
    const router = new ethers.Contract(H.ROUTER, ['function deposit(address account, address token, uint256 amount, bool isPerp)'], s);
    await openBatch();
    if (!exists) await send('Create your Hypercall account', f, 'createAccount', [0], await f.getCreationDeposit());
    await approve(t, H.ROUTER, a, 'USDC'); await send(`Deposit ${amt} USDC to Hypercall`, router, 'deposit', [acct, H.USDC, a, true]);
    await flushBatch(`Deposit ${amt} USDC to Hypercall`);
    return 'Deposited.';
  }
  if (v === 'paradex') { window.open(OPT_APP.paradex, '_blank', 'noopener'); return 'Paradex deposits go through its bridge (Layerswap / Hyperlane): opened in a new tab.'; }
}

// ---------- positions (every venue that's set up) ----------
async function optLoadPositions() {
  if (!account) { op.pos = []; return; }
  const out = [], n = x => x == null ? null : +x;
  await Promise.all([...OPT_TRADE].filter(optReady).map(async v => { try {
    if (v === 'derive') { const s = await deriveSession(), h = await OPTV.deriveHeaders(account, s.w), { subaccount_ids: ids = [] } = await OPTV.deriveCall('private/get_subaccounts', { wallet: account }, h);
      for (const id of ids) for (const p of (await OPTV.deriveCall('private/get_positions', { subaccount_id: id }, await OPTV.deriveHeaders(account, s.w))).positions || [])
        if (p.instrument_type === 'option' && +p.amount) out.push({ v, id: p.instrument_name, amt: +p.amount, entry: n(p.average_price), mark: n(p.mark_price), pnl: n(p.unrealized_pnl) }); }
    if (v === 'aevo') { const a = optStore('aevo'), r = await OPTV.aevoCall('GET', '/positions', { creds: { key: a.key, secret: a.secret } });
      for (const p of r.positions || []) if (p.instrument_type === 'OPTION') out.push({ v, id: p.instrument_name, iid: p.instrument_id, amt: (p.side === 'sell' ? -1 : 1) * +p.amount, entry: n(p.avg_entry_price), mark: n(p.mark_price), pnl: n(p.unrealized_pnl) }); }
    if (v === 'paradex') { const r = await paradexGet('/positions');
      for (const p of r.results || []) if (p.status === 'OPEN' && /-[CP]$/.test(p.market)) out.push({ v, id: p.market, amt: +p.size, entry: n(p.average_entry_price), mark: null, pnl: n(p.unrealized_pnl) }); }
    if (v === 'hypercall') { const r = await OPTV.hcCall('GET', `/portfolio?wallet=${account.toLowerCase()}`);
      for (const p of r.positions || []) if (+p.amount) out.push({ v, id: p.symbol, amt: +p.amount, entry: n(p.entry_price), mark: null, pnl: n(p.unrealized_pnl) });
      optAcct.hypercall = { balance: n(r.available_balance) }; }
  } catch (e) { console.warn('[options]', v, e.message); } }));
  op.pos = out; op.posAt = Date.now();
}
async function optClose(p) {
  const r = (op.chain?.rows || []).find(x => x.v === p.v && x.id === p.id) || { v: p.v, id: p.id, iid: p.iid };
  const q = r.x || r.iid ? await optQuote(r) : {}, long = p.amt > 0, px = long ? q.bid : q.ask;
  if (!px) return log(`${OPT_NAMES[p.v]} has no ${long ? 'bid' : 'offer'} for ${p.id} right now. Try again or use a limit order.`, 'bad');
  if (!confirm(`${long ? 'Sell' : 'Buy back'} ${Math.abs(p.amt)} ${p.id} on ${OPT_NAMES[p.v]} at ${optPx(px)}?`)) return;
  busy = true; renderOptions();
  try { log(`Close ${p.id}: ${await optSend(r, { isBuy: !long, size: Math.abs(p.amt), price: px, ioc: true, reduce: true })}`, 'ok'); } catch (e) { log(e.message, 'bad'); }
  busy = false; await optLoadPositions().catch(() => {}); renderOptions();
}

// ---------- render ----------
async function renderOptions(fromTick) {
  if (document.body.dataset.view !== 'options') { clearInterval(op.timer); op.timer = null; return; }
  if (!op.timer) op.timer = setInterval(() => optTick(), 10000);
  if (!op.idx && !op.loading) { op.loading = true; try { await optLoadIndex(); await optLoadChain(); } catch (e) { log('Options: ' + e.message, 'bad'); } op.loading = false; }
  if (!op.idx) { $('opChain').innerHTML = '<p class="muted" style="padding:16px">Loading option chains from 5 venues…</p>'; return; }
  renderOptHead(); renderOptChain(); renderOptTicket(); if (!fromTick) renderOptPositions();
}
async function optTick() {
  if (document.body.dataset.view !== 'options' || document.visibilityState !== 'visible') return;
  try { await optLoadChain(); if (op.sel) await optRefreshQuotes(); if (account && Date.now() - op.posAt > 30e3) await optLoadPositions(); renderOptions(true); renderOptPositions(); } catch (e) { console.warn('[options]', e.message); }
}

// Black-Scholes estimate (r = 0) for contracts whose venue gives IV but no price in the bulk feed (Hypercall, some Aevo)
const optCdf = x => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2), p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
function optEst(r, S) {
  if (r.mark) return r.mark; const T = (r.exp - Date.now() / 1000) / 31536000, v = r.iv; if (!(S > 0 && T > 0 && v > 0)) return null;
  const d1 = (Math.log(S / r.k) + v * v * T / 2) / (v * Math.sqrt(T)), d2 = d1 - v * Math.sqrt(T);
  return r.t === 'C' ? S * optCdf(d1) - r.k * optCdf(d2) : r.k * optCdf(-d2) - S * optCdf(-d1);
}
const DIRS = { C: ['Calls', 'profit if it goes up'], P: ['Puts', 'profit if it goes down'], both: ['Both', 'full chain'] };

function renderOptHead() {
  const us = op.idx.underlyings || [], idx = optIndexPx();
  $('opUnders').innerHTML = us.map(x => `<button type="button" data-u="${esc(x.u)}" class="${x.u === op.u ? 'on' : ''}" title="On ${x.venues.map(v => OPT_NAMES[v]).join(', ')}">${esc(x.u)}</button>`).join('');
  $('opSpot').innerHTML = idx ? `<span class="muted">${esc(op.u)} now</span> <b class="num">$${optPx(idx)}</b>` : '';
  const dayRows = (op.chain?.rows || []).filter(r => optDay(r.exp) === op.day), cnt = v => dayRows.filter(r => r.v === v).length;
  if (op.venue !== 'all' && !cnt(op.venue)) op.venue = 'all';
  $('opVenue').innerHTML = `<button type="button" data-v="all" class="${op.venue === 'all' ? 'on' : ''}">All venues<small>${dayRows.length} contracts</small></button>`
    + Object.keys(OPT_NAMES).map(v => { const n = cnt(v); return `<button type="button" data-v="${v}" class="${op.venue === v ? 'on' : ''}" ${n ? '' : 'disabled'} title="${n ? `${n} ${esc(op.u)} contracts on ${OPT_NAMES[v]} for this expiry` : `${OPT_NAMES[v]} doesn't list ${esc(op.u)} options for this expiry`}">${OPT_NAMES[v]}<small>${n ? n + ' contracts' : 'not listed'}</small></button>`; }).join('');
  $('opDays').innerHTML = optDays().map(d => { const [a, b] = optDayLabel(d), n = new Set(optRows().filter(r => optDay(r.exp) === d).map(r => r.v)).size;
    return `<button type="button" data-d="${d}" class="${d === op.day ? 'on' : ''}" ${n ? '' : 'disabled'} title="${n} venue${n === 1 ? '' : 's'}">${a}<small>${b === 'today' ? 'expires today' : 'in ' + b}</small></button>`; }).join('');
  $('opDirs').innerHTML = Object.entries(DIRS).map(([k, [a, b]]) => `<button type="button" data-dir="${k}" class="${op.dir === k ? 'on' : ''}">${a}<small>${b}</small></button>`).join('');
  const notes = Object.entries(op.chain?.errors || {}).map(([v, e]) => /loading/i.test(e) ? `${OPT_NAMES[v]} prices still loading…` : `${OPT_NAMES[v]} unavailable right now`);
  $('opNote').textContent = notes.join(' · ');
  const [dl] = op.day ? optDayLabel(op.day) : [''], u = esc(op.u);
  $('opExplain').innerHTML = op.dir === 'P' ? `A <b>put</b> pays you if ${u} ends <b>below</b> the strike on ${dl}. <b>Buy at</b> is the cost of 1 contract (= 1 ${u}), and the most you can lose.`
    : op.dir === 'C' ? `A <b>call</b> pays you if ${u} ends <b>above</b> the strike on ${dl}. <b>Buy at</b> is the cost of 1 contract (= 1 ${u}), and the most you can lose.`
    : `Calls pay if ${u} ends above the strike on ${dl}; puts pay if it ends below. Red = price to buy, green = price you get if you sell.`;
}

function renderOptChain() {
  const rows = optRows().filter(r => optDay(r.exp) === op.day), idx = optIndexPx();
  let ks = [...new Set(rows.map(r => r.k))].sort((a, b) => a - b);
  if (!op.all && idx) { const near = ks.filter(k => Math.abs(k / idx - 1) <= 0.25); if (near.length >= 6) ks = near; }
  const best = (k, t) => { const c = rows.filter(r => r.k === k && r.t === t), bid = c.filter(r => r.bid).sort((a, b) => b.bid - a.bid)[0], ask = c.filter(r => r.ask).sort((a, b) => a.ask - b.ask)[0];
    return { c, bid, ask, iv: (ask || bid)?.iv ?? c.find(r => r.iv)?.iv, delta: c.find(r => r.delta != null)?.delta, est: c.map(r => optEst(r, idx)).find(x => x > 0) }; };
  const cell = (b, side, k, t) => {
    const r = side === 'buy' ? b.ask : b.bid, on = op.sel?.k === k && op.sel?.t === t && op.side === side, lbl = side === 'buy' ? 'Buy' : 'Sell';
    if (!b.c.length) return '<span class="oq none">—</span>';
    const more = b.c.length - 1, others = b.c.filter(x => x !== r).map(x => OPT_NAMES[x.v]).join(', ');
    if (r) return `<button type="button" class="oq ${side} ${on ? 'on' : ''}" data-k="${k}" data-t="${t}" data-s="${side}" title="Best ${lbl.toLowerCase()} price: ${OPT_NAMES[r.v]}${more ? `. Also listed on ${others}: click to compare` : ''}">$${optPx(side === 'buy' ? r.ask : r.bid)}<i>${OPT_NAMES[r.v]}${more ? ` +${more}` : ''}</i></button>`;
    if (side === 'sell') return `<button type="button" class="oq est ${on ? 'on' : ''}" data-k="${k}" data-t="${t}" data-s="sell" title="No live bid in the feed: click to check every venue">—<i>no bid yet</i></button>`;
    return `<button type="button" class="oq est ${on ? 'on' : ''}" data-k="${k}" data-t="${t}" data-s="buy" title="No live offer in the feed. Estimated fair price from implied volatility; click to check every venue's live book.">${b.est ? '≈$' + optPx(b.est) : 'check'}<i>est. fair price</i></button>`;
  };
  const chance = d => d == null ? '—' : Math.round(Math.abs(+d) * 100) + '%', ivf = v => v ? Math.round(v * 100) + '%' : '—';
  const spotRow = () => idx ? `<div class="och spot"><span>${esc(op.u)} is at $${optPx(idx)}</span></div>` : '';
  let out, spotDone = false;
  if (op.dir === 'both') {
    out = `<div class="och head both"><span>Buy call</span><span>Sell call</span><b>Strike</b><span>Buy put</span><span>Sell put</span></div>` + ks.map(k => {
      const c = best(k, 'C'), p = best(k, 'P'), sp = !spotDone && idx && k >= idx ? (spotDone = true, spotRow()) : '';
      return sp + `<div class="och both"><span class="${idx && k < idx ? 'itm' : ''}">${cell(c, 'buy', k, 'C')}</span><span class="${idx && k < idx ? 'itm' : ''}">${cell(c, 'sell', k, 'C')}</span><b class="num">$${k.toLocaleString()}</b><span class="${idx && k > idx ? 'itm' : ''}">${cell(p, 'buy', k, 'P')}</span><span class="${idx && k > idx ? 'itm' : ''}">${cell(p, 'sell', k, 'P')}</span></div>`;
    }).join('');
  } else {
    const t = op.dir;
    out = `<div class="och head one"><b>Strike</b><span>Buy at</span><span>Sell at</span><span title="Where ${esc(op.u)} must be at expiry for a bought option to make money">Breakeven</span><span class="hide-sm" title="Rough odds it ends in the money (from delta)">Chance</span><span class="hide-sm" title="Implied volatility">IV</span></div>` + ks.map(k => {
      const b = best(k, t), px = b.ask?.ask ?? b.est, be = px ? (t === 'C' ? k + px : k - px) : null, sp = !spotDone && idx && k >= idx ? (spotDone = true, spotRow()) : '';
      return sp + `<div class="och one"><b class="num">$${k.toLocaleString()}</b><span>${cell(b, 'buy', k, t)}</span><span>${cell(b, 'sell', k, t)}</span>
        <span class="num">${be ? '$' + optPx(be) : '—'}</span><span class="num hide-sm">${chance(b.delta)}</span><span class="num hide-sm muted">${ivf(b.iv)}</span></div>`;
    }).join('');
  }
  if (!spotDone && idx && ks.length) out += spotRow();
  $('opChain').innerHTML = !ks.length ? '<p class="muted" style="padding:16px">No contracts for this expiry on the selected venue.</p>' : out;
  $('opAllK').textContent = op.all ? 'Only strikes near the price' : 'Show all strikes';
  const sp = document.querySelector('#opChain .spot');
  if (!op.scrolled && sp) { sp.parentElement.scrollTop = sp.offsetTop - sp.parentElement.clientHeight / 2; op.scrolled = true; }
}

function renderOptTicket() {
  const t = $('opTicket');
  if (!op.sel) { t.innerHTML = `<div class="ticket-body"><h3 class="op-how">How it works</h3><ol class="op-steps">
      <li><b>Pick an asset and expiry</b> on the left.</li><li><b>Choose a direction:</b> calls if you think it goes up, puts if down.</li>
      <li><b>Click a price.</b> Vess checks that exact option on every venue and picks the cheapest to buy (or the best to sell).</li>
      <li><b>Confirm.</b> The first time on a venue, your wallet approves it once.</li></ol>${optVenueStatus()}</div>`; optWireStatus(); return; }
  const { k, t: ty } = op.sel, buy = op.side === 'buy', qs = Object.values(op.quotes), best = optBest(), loading = op.qFor !== op.sel.key;
  if (!op.pick || !op.quotes[op.pick] || op.autoPick) { op.pick = best?.v || qs[0]?.v || null; op.autoPick = true; }
  const r = op.quotes[op.pick], live = r && (buy ? r.ask : r.bid), est = r && optEst(r, optIndexPx()), size = +$('opSize')?.value || op.size || 1, px = +$('opPx')?.value || (live || (est ? +est.toPrecision(4) : 0));
  const [dl] = optDayLabel(op.day), title = `${op.u} ${dl} ${k.toLocaleString()} ${ty === 'C' ? 'Call' : 'Put'}`;
  const be = ty === 'C' ? k + (px || 0) : k - (px || 0), prem = (px || 0) * size;
  t.innerHTML = `<div class="ticket-body">
    <div class="op-title"><b>${esc(title)}</b><button type="button" class="link" id="opClear">Clear</button></div>
    <div class="seg pp-sidebar" id="opSide" style="width:100%;margin:10px 0"><button type="button" data-v="buy" class="${buy ? 'on' : ''}" style="flex:1">Buy</button><button type="button" data-v="sell" class="${buy ? '' : 'on'}" style="flex:1">Sell</button></div>
    <div class="op-quotes">${loading && !qs.length ? '<p class="muted">Reading live books…</p>' : qs.sort((a, b) => (OPT_TRADE.has(b.v) - OPT_TRADE.has(a.v)) || ((buy ? a.ask ?? 1e18 : -(a.bid ?? -1)) - (buy ? b.ask ?? 1e18 : -(b.bid ?? -1)))).map(q => `
      <button type="button" class="oqv ${q.v === op.pick ? 'on' : ''} ${OPT_TRADE.has(q.v) ? '' : 'ext'}" data-pick="${q.v}">
        <span>${best?.v === q.v ? '★ ' : ''}<b>${OPT_NAMES[q.v]}</b>${OPT_TRADE.has(q.v) ? '' : ' ↗'}</span>
        <span class="num">${optPx(q.bid)}<small>${q.bidSz ? ' × ' + q.bidSz : ''}</small></span><span class="num">${optPx(q.ask)}<small>${q.askSz ? ' × ' + q.askSz : ''}</small></span>
        <span class="num muted">${q.iv ? (q.iv * 100).toFixed(1) + '%' : ''}</span></button>`).join('')}
      <div class="oqv head"><span>Venue</span><span>Bid</span><span>Ask</span><span>IV</span></div></div>
    ${Object.keys(OPT_NAMES).filter(v => !op.quotes[v] && !loading).map(v => `<div class="oqv none"><span>${OPT_NAMES[v]}</span><span class="muted" style="grid-column:2 / -1;text-align:left">doesn't list this strike/expiry</span></div>`).join('')}
    <div class="field"><label for="opSize">Contracts <span class="muted">(1 = 1 ${esc(op.u)})</span></label><div class="box"><input id="opSize" type="number" min="0" step="any" value="${size}" inputmode="decimal"><span class="unit">${esc(op.u)}</span></div></div>
    <div class="field"><label for="opPx"><span>Limit price (USD per contract)</span><button type="button" class="link" id="opBestPx">Best</button></label><div class="box"><input id="opPx" type="number" min="0" step="any" value="${px ? +px.toFixed(4) : ''}" inputmode="decimal"><span class="unit">USD</span></div></div>
    ${r && !live ? `<p class="op-warn">No one is ${buy ? 'selling' : 'buying'} this on ${OPT_NAMES[op.pick]} right now. Your order will wait on the book at your price${est ? ` (fair value ≈ $${optPx(est)})` : ''} until someone takes it.</p>` : ''}
    <label class="sw"><input type="checkbox" id="opIoc" ${op.gtc || (r && !live) ? '' : 'checked'}><i></i>Fill now or cancel (IOC)</label>
    <dl class="facts"><div><dt>${buy ? 'You pay' : 'You receive'}</dt><dd class="num">${money(prem)}</dd></div><div><dt>Breakeven at expiry</dt><dd class="num">${px ? '$' + optPx(be) : '—'}</dd></div>
      <div><dt>${buy ? 'Max loss' : 'Max loss'}</dt><dd class="num ${buy ? '' : 'dn'}">${buy ? money(prem) : ty === 'C' ? 'unlimited' : money(Math.max(0, (k - (px || 0)) * size))}</dd></div>
      <div><dt>Delta</dt><dd class="num">${r?.delta != null ? (+r.delta * (buy ? 1 : -1) * size).toFixed(3) : '—'}</dd></div></dl>
    <button class="cta" id="opGo" type="button"></button>
    <p class="fine" id="opFine"></p>
    ${optVenueStatus()}</div>`;
  const go = $('opGo'), v = op.pick, ready = v && optReady(v);
  go.className = 'cta';
  go.disabled = busy || !r || (OPT_TRADE.has(v) && ready && !(size > 0 && +$('opPx').value > 0));
  go.textContent = busy ? 'Waiting…' : !account ? 'Connect wallet' : !r ? 'No venue lists this' : !OPT_TRADE.has(v) ? `Open ${OPT_NAMES[v]} ↗` : !ready ? `Set up ${OPT_NAMES[v]} (one time)` : `${buy ? 'Buy' : 'Sell'} ${size} on ${OPT_NAMES[v]}`;
  go.onclick = !account ? connect : !OPT_TRADE.has(v) ? () => window.open(OPT_APP[v], '_blank', 'noopener') : !ready ? () => optDoSetup(v) : optPlace;
  $('opFine').textContent = !r ? '' : `${OPT_NAMES[v]}: European, cash-settled in USDC at expiry. ${v === 'callput' ? 'Prices are the pool\'s indicative quotes.' : buy ? 'Buying needs the premium as margin.' : 'Selling needs margin on the venue.'} No Vess fee.`;
  $('opClear').onclick = () => { op.sel = null; op.quotes = {}; renderOptions(); };
  document.querySelectorAll('#opSide button').forEach(b => b.onclick = () => { op.side = b.dataset.v; op.autoPick = true; $('opPx').value = ''; renderOptTicket(); renderOptChain(); });
  document.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => { op.pick = b.dataset.pick; op.autoPick = false; const q = op.quotes[op.pick]; $('opPx').value = q && (buy ? q.ask : q.bid) || ''; renderOptTicket(); });
  $('opBestPx').onclick = () => { const q = op.quotes[op.pick]; if (q) { $('opPx').value = (buy ? q.ask : q.bid) || ''; renderOptTicket(); } };
  $('opSize').oninput = () => { op.size = +$('opSize').value; renderOptTicketFacts(); }; $('opPx').oninput = renderOptTicketFacts;
  $('opIoc').onchange = e => { op.gtc = !e.target.checked; };
  optWireStatus();
}
let optFactsT = 0; function renderOptTicketFacts() { clearTimeout(optFactsT); optFactsT = setTimeout(() => { const a = document.activeElement?.id; renderOptTicket(); if (a) { const el = $(a); el?.focus(); el?.setSelectionRange?.(9e9, 9e9); } }, 350); }

function optVenueStatus() {
  if (!account) return '';
  const chips = [...OPT_TRADE].map(v => { const ready = optReady(v);
    return `<div class="ovs"><span><b>${OPT_NAMES[v]}</b> <small class="${ready ? 'up' : 'muted'}">${ready ? 'ready' : v === 'paradex' && optStore('paradex-seen') ? 'sign in' : 'not set up'}</small></span>
      <span>${ready ? '' : `<button type="button" class="btn btn-sm" data-setup="${v}">${v === 'paradex' && optStore('paradex-seen') ? 'Sign in' : 'Set up'}</button>`}<button type="button" class="btn btn-sm" data-dep="${v}">Deposit</button></span></div>`; }).join('');
  const n = [...OPT_TRADE].filter(optReady).length;
  return `<details class="op-accts" ${op.acctOpen ? 'open' : ''} ontoggle="op.acctOpen = this.open"><summary>Venue accounts <span class="muted">· ${n} of ${OPT_TRADE.size} ready</span></summary>${chips}
    <div class="row" id="opDepRow" hidden><input id="opDepAmt" type="number" min="0" step="any" placeholder="USDC" inputmode="decimal" aria-label="USDC to deposit"><button class="btn btn-sm" type="button" id="opDepGo">Deposit</button></div>
    <p class="fine" id="opDepNote"></p></details>`;
}
function optWireStatus() {
  document.querySelectorAll('[data-setup]').forEach(b => b.onclick = () => optDoSetup(b.dataset.setup));
  document.querySelectorAll('[data-dep]').forEach(b => b.onclick = () => {
    op.depV = b.dataset.dep; $('opDepRow').hidden = false; $('opDepAmt').focus();
    const r = (op.chain?.rows || []).find(x => x.v === 'derive' && x.x);
    $('opDepNote').textContent = { derive: `USDC on Ethereum → your Derive ${r?.x?.cur || op.u} options account (min $10). Each underlying group has its own account.`, aevo: 'USDC on Ethereum → Aevo\'s bridge (a few minutes).',
      paradex: 'Opens Paradex\'s bridge (Layerswap / Hyperlane) in a new tab.', hypercall: 'USDC on HyperEVM → your Hypercall account (created on first deposit; needs a little HYPE for gas + account fee). Use Swap & Bridge to get USDC on HyperEVM.' }[op.depV];
  });
  if ($('opDepGo')) $('opDepGo').onclick = async () => {
    busy = true; try {
      const v = op.depV, r = (op.chain?.rows || []).find(x => x.v === 'derive' && x.u === op.u) || (op.chain?.rows || []).find(x => x.v === 'derive');
      if (v === 'derive' && !r) throw new Error(`Derive doesn't list ${op.u} options.`);
      log(await optDeposit(v, +$('opDepAmt').value, r), 'ok');
    } catch (e) { log(e.shortMessage || e.message, 'bad'); } busy = false; renderOptTicket();
  };
}
async function optDoSetup(v) {
  if (!account) return connect();
  busy = true; renderOptTicket();
  try { await OPT_SETUP[v](); if (v === 'paradex') optStore('paradex-seen', 1); log(`${OPT_NAMES[v]} is ready. Orders now go through without wallet pop-ups.`, 'ok'); await optLoadPositions().catch(() => {}); }
  catch (e) { log(e.shortMessage || e.message, 'bad'); }
  busy = false; renderOptions();
}
async function optPlace() {
  const r = op.quotes[op.pick], buy = op.side === 'buy', size = +$('opSize').value, price = +$('opPx').value;
  busy = true; renderOptTicket();
  try { log(`${buy ? 'Buy' : 'Sell'} ${size} ${r.id} on ${OPT_NAMES[r.v]} at $${price}…`); log(`${OPT_NAMES[r.v]}: ${await optSend(r, { isBuy: buy, size, price, ioc: $('opIoc').checked })}`, 'ok'); }
  catch (e) { log(e.shortMessage || e.message, 'bad'); }
  busy = false; await Promise.all([optRefreshQuotes(), optLoadPositions()]).catch(() => {}); renderOptions();
}

function renderOptPositions() {
  const rows = op.pos;
  $('opPosNote').textContent = account ? [...OPT_TRADE].filter(optReady).map(v => OPT_NAMES[v]).join(', ') || 'set up a venue to see positions' : '';
  $('opPos').innerHTML = !account ? '<p class="muted" style="padding:16px 20px">Connect your wallet to see your options on every venue.</p>'
    : !rows.length ? '<p class="muted" style="padding:16px 20px">No open options positions on your set-up venues.</p>'
    : `<div class="table-wrap"><table><thead><tr><th>Contract</th><th>Venue</th><th class="r">Size</th><th class="r hide-sm">Entry</th><th class="r hide-sm">Mark</th><th class="r">PnL</th><th></th></tr></thead><tbody>${rows.map((p, i) => `<tr>
      <td><b>${esc(p.id)}</b> <span class="side-tag ${p.amt > 0 ? 'long' : 'short'}">${p.amt > 0 ? 'LONG' : 'SHORT'}</span></td><td>${OPT_NAMES[p.v]}</td>
      <td class="r num">${Math.abs(p.amt)}</td><td class="r num hide-sm">${optPx(p.entry)}</td><td class="r num hide-sm">${optPx(p.mark)}</td>
      <td class="r num ${p.pnl >= 0 ? 'up' : 'dn'}">${p.pnl == null ? '—' : (p.pnl >= 0 ? '+' : '') + money(p.pnl)}</td>
      <td class="r"><button class="btn btn-sm" data-oc="${i}" ${busy ? 'disabled' : ''}>Close</button></td></tr>`).join('')}</tbody></table></div>`;
  document.querySelectorAll('[data-oc]').forEach(b => b.onclick = () => optClose(op.pos[+b.dataset.oc]));
}

// ---------- wiring ----------
$('opUnders').onclick = async e => { const b = e.target.closest('[data-u]'); if (!b) return; op.u = b.dataset.u; op.sel = null; op.quotes = {}; op.scrolled = false; op.venue = 'all';
  $('opChain').innerHTML = '<p class="muted" style="padding:16px">Loading…</p>'; try { await optLoadChain(true); } catch (er) { log(er.message, 'bad'); } renderOptions(); };
$('opVenue').onclick = e => { const b = e.target.closest('[data-v]'); if (!b || b.disabled) return; op.venue = b.dataset.v; op.scrolled = false; renderOptions(); };
$('opDirs').onclick = e => { const b = e.target.closest('[data-dir]'); if (!b) return; op.dir = b.dataset.dir; op.scrolled = false; renderOptions(); };
$('opDays').onclick = e => { const b = e.target.closest('[data-d]'); if (!b) return; op.day = b.dataset.d; op.sel = null; op.quotes = {}; op.scrolled = false; renderOptions(); };
$('opAllK').onclick = () => { op.all = !op.all; op.scrolled = false; renderOptChain(); };
$('opChain').onclick = e => { const b = e.target.closest('[data-k]'); if (!b) return;
  const k = +b.dataset.k, t = b.dataset.t; op.side = b.dataset.s; op.autoPick = true;
  if (op.sel?.key !== optKey(k, t)) { op.sel = { k, t, key: optKey(k, t) }; op.quotes = {}; }
  if ($('opPx')) $('opPx').value = '';
  renderOptChain(); renderOptTicket(); optRefreshQuotes(); };
$('opRefresh').onclick = async () => { await optLoadPositions().catch(e => log(e.message, 'bad')); renderOptPositions(); };
$('opLinks').innerHTML = OPT_LINKS.map(([n, u, d]) => `<a href="${u}" target="_blank" rel="noopener" class="vchip ext" title="${esc(d)}">${n} ↗ <small class="muted">${esc(d)}</small></a>`).join('');
renderOptions(); // the page may already be on #options when this script loads
