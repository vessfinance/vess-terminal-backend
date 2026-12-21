// Lending screen: deposit stablecoins where they earn the most, withdraw any time.
// Aave + Spark: Pool.supply / Pool.withdraw. Morpho vaults + Fluid fTokens: ERC-4626 deposit / redeem.
// Loaded after the main script and uses its helpers ($, esc, send, approve, openBatch, flushBatch, switchChain…).
const VAULT = ['function deposit(uint256,address) returns (uint256)', 'function redeem(uint256,address,address) returns (uint256)',
  'function balanceOf(address) view returns (uint256)', 'function convertToAssets(uint256) view returns (uint256)', 'function maxRedeem(address) view returns (uint256)'];
let lendWant = 'USDC', lendChain = '', lendKey = null, deposits = [];
const isWant = r => lendWant === 'USDT' ? isUsdt(r.asset.symbol) : r.asset.symbol === lendWant;
// Small or illiquid markets can post huge APYs; only list ones with $1M+ deposited that could pay your amount back right now.
const MIN_TVL = 1e6;
const fits = (r, amt) => (r.roomUsd == null || r.roomUsd >= amt) && (r.liquidityUsd == null || r.liquidityUsd >= amt) && (r.tvlUsd == null || r.tvlUsd >= MIN_TVL);
const lendList = () => { const amt = +$('lendAmt').value || 0;
  return (data.lend || []).filter(r => isWant(r) && (!lendChain || String(r.chainId) === lendChain) && fits(r, amt)); };
const units = (v, d, max = 2) => (+ethers.formatUnits(v, d)).toLocaleString(undefined, { maximumFractionDigits: max });

function renderLend() {
  if (document.body.dataset.view !== 'lend') return;
  const all = data.lend || [], list = lendList(), amt = +$('lendAmt').value || 0, sym = lendWant;
  const selected = lendKey ? list.find(r => mkey(r) === lendKey) : list[0];
  $('lendStatRate').textContent = list.length ? pct(list[0].apy) : '—';
  $('lendStatMkts').textContent = all.length || '—';
  $('lendStatNets').textContent = new Set(all.map(r => r.chainId)).size || '—';

  $('lendBest').innerHTML = selected ? `
    <div class="q-top"><span>${lendKey ? 'Selected market' : 'Best rate'}</span><span>${esc(amt.toLocaleString())} ${esc(selected.asset.symbol)}</span></div>
    <div class="q-main"><div class="q-apy num fire">${pct(selected.apy)}</div>
      <div class="q-who"><b>${esc(selected.protocol)}</b><span>${esc(selected.market)} · ${esc(selected.chain)}</span></div></div>
    ${merklRate(selected)}
    <dl class="facts">
      <div><dt>You earn per year</dt><dd class="num">${money(amt * selected.apy)}</dd></div>
      <div><dt>Per month</dt><dd class="num">${money(amt * selected.apy / 12)}</dd></div>
      <div><dt>Total deposits</dt><dd class="num">${fmtUsd(selected.tvlUsd)}</dd></div>
      <div><dt>Withdrawable now</dt><dd class="num">${fmtUsd(selected.liquidityUsd)}</dd></div>
    </dl>
    ${selected.protocol === 'Morpho' ? `<p class="note">A curated Morpho vault: the curator picks which loans it funds. Higher yields usually mean riskier loans.</p>` : ''}
    <button class="cta" ${busy || !(amt > 0) ? 'disabled' : ''}>${busy ? 'Waiting for your wallet…' : !(amt > 0) ? 'Enter an amount' : `Deposit ${esc(amt.toLocaleString())} ${esc(selected.asset.symbol)} on ${esc(selected.protocol)}`}</button>
    <button type="button" class="link fund-link" ${busy ? 'disabled' : ''}>Deposit from another network</button>
    <p class="fine">One confirmation in wallets that batch, two otherwise (approve, deposit). Withdraw any time the market has liquidity.</p>`
    : lendKey ? '<p class="empty">The selected market is unavailable for this amount. Change the amount or select another market.</p>'
    : `<p class="empty">${all.length ? `No market takes ${esc(amt.toLocaleString())} ${esc(sym)}${lendChain ? ' on this network' : ''}. Try a smaller amount${lendChain ? ' or all networks' : ''}.` : 'Checking every market for the best rate…'}</p>`;

  if (selected) {
    $('lendBest').querySelector('.cta').onclick = () => deposit(selected);
    $('lendBest').querySelector('.fund-link').onclick = () => openFunding(Funding.lend(selected), $('lendAmt').value);
  }

  $('lendCount').textContent = list.length ? `· ${list.length}` : '';
  $('lendRows').innerHTML = list.length ? list.map((r, i) => `<tr data-market="${i}" class="${r === selected ? 'top' : ''}">
      <td class="proto"><b>${esc(r.protocol)}${i ? '' : '<span class="best-tag" style="display:inline">BEST</span>'}</b><span><span class="show-sm">${esc(r.chain)} · </span>${esc(r.market)} · ${esc(r.asset.symbol)}</span></td>
      <td class="hide-sm">${esc(r.chain)}</td>
      <td class="r num"><b>${pct(r.apy)}</b>${merklRate(r)}</td>
      <td class="r num hide-sm hide-md">${amt > 0 ? money(amt * r.apy) : '—'}</td>
      <td class="r num hide-sm">${fmtUsd(r.tvlUsd)}</td>
      <td class="r num hide-sm hide-md">${fmtUsd(r.liquidityUsd)}</td>
      <td class="r"><button type="button" class="btn btn-sm" aria-pressed="${r === selected}" aria-label="Select ${esc(r.protocol)} ${esc(r.market)} on ${esc(r.chain)}" ${busy ? 'disabled' : ''}>${r === selected ? 'Selected' : 'Select'}</button></td></tr>`).join('')
    : `<tr><td colspan="7" class="empty">No market takes this amount. Try a smaller amount or another network.</td></tr>`;
  $('lendRows').onclick = e => {
    const row = e.target.closest('[data-market]');
    if (busy || !row || e.target.closest('details')) return;
    lendKey = mkey(list[+row.dataset.market]);
    renderLend();
    $('lendBest').focus({ preventScroll: true });
    $('lendBest').scrollIntoView({ block: 'nearest' });
  };

  // network picker: each network's best rate for this stablecoin and amount, best first
  const ids = [...new Map(all.map(r => [String(r.chainId), r.chain])).entries()];
  const bestOn = id => { const rs = (data.lend || []).filter(r => isWant(r) && (!id || String(r.chainId) === id) && fits(r, amt)); return rs.length ? Math.max(...rs.map(r => r.apy)) : null; };
  const opts = [{ v: '', t: 'All networks', rate: bestOn('') }, ...ids.map(([v, t]) => ({ v, t, rate: bestOn(v) })).sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1))];
  const cur = opts.find(o => o.v === lendChain) || opts[0];
  $('lendChainLabel').textContent = cur.t;
  $('lendChainMeta').textContent = cur.rate != null ? (cur.v ? 'up to ' : 'best ') + pct(cur.rate) : 'no market';
  const item = o => `<button type="button" role="option" data-v="${esc(o.v)}" aria-selected="${o.v === lendChain}"${o.rate == null ? ' class="na"' : ''}><span>${esc(o.t)}</span><span class="num">${o.rate != null ? pct(o.rate) : 'none'}</span></button>`;
  $('lendChainList').innerHTML = item(opts[0]) + '<div class="sep"></div>' + opts.slice(1).map(item).join('');
  $('lendStatus').innerHTML = `Updated ${data.updatedAt ? new Date(data.updatedAt).toLocaleTimeString() : '—'} · refreshes every minute`;
  renderDeposits();
}

$('lendAmt').oninput = renderLend;
document.querySelectorAll('#lendSeg button').forEach(b => b.onclick = () => {
  if (lendWant !== b.dataset.v) lendKey = null;
  lendWant = b.dataset.v;
  document.querySelectorAll('#lendSeg button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); });
  renderLend();
});
const lendDD = $('lendDD'), lendDDBtn = lendDD.querySelector('.dd-btn');
const lendOpen = open => { lendDD.classList.toggle('open', open); $('lendChainList').hidden = !open; lendDDBtn.setAttribute('aria-expanded', open); };
lendDDBtn.onclick = () => lendOpen($('lendChainList').hidden);
$('lendChainList').onclick = e => { const b = e.target.closest('[data-v]'); if (!b) return;
  if (lendChain !== b.dataset.v) lendKey = null;
  lendChain = b.dataset.v; lendOpen(false); renderLend();
};
document.addEventListener('click', e => { if (!lendDD.contains(e.target)) lendOpen(false); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && lendDD.classList.contains('open')) { lendOpen(false); lendDDBtn.focus(); } });
$('refreshDep').onclick = () => loadDeposits();

async function deposit(r) {
  if (!account) return connect();
  const amtStr = $('lendAmt').value, sym = r.asset.symbol;
  if (!(+amtStr > 0)) return log('Enter an amount to deposit.', 'bad');
  busy = true; renderLend();
  try {
    await switchChain(r.chainId);
    const s = await signer(), me = await s.getAddress(), amt = ethers.parseUnits(amtStr, r.asset.decimals), tok = new ethers.Contract(r.asset.address, ERC20, s);
    const have = await tok.balanceOf(me);
    if (have < amt) throw new Error(`You have ${units(have, r.asset.decimals)} ${sym} on ${r.chain}, not ${amtStr}.`);
    log(`Depositing ${amtStr} ${sym} into ${r.protocol} ${r.market} on ${r.chain}`);
    validateMarket(r);
    await openBatch(r.chainId,s);
    const to = r.tx.kind==='aave'?r.tx.pool:r.tx.vault;
    await approve(tok, to, amt, sym);
    await (r.tx.kind === 'aave' ? send(`Deposit ${sym}`, new ethers.Contract(to, POOL, s), 'supply', [r.asset.address, amt, me, 0])
      : send(`Deposit ${sym}`, new ethers.Contract(to, VAULT, s), 'deposit', [amt, me]));
    await flushBatch('Deposit');
    busy = false; log(`Done. ${amtStr} ${sym} is earning ${pct(r.apy)} on ${r.protocol}.`, 'ok');
    $('tab-deposits').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) { batch = null; busy = false; log(userError(e), 'bad'); }
  busy = false; renderLend(); await loadDeposits();
}

// Deposits for `me` on one chain; p is any provider for that chain (wallet for My deposits, public RPC for Home).
async function scanDeposits(p, chainId, me) {
  const found = [];
  await Promise.all((data.lend || []).filter(r => r.chainId === chainId).map(async r => {
    if (r.tx.kind === 'aave') {
      const a = (await new ethers.Contract(r.tx.pool, POOL, p).getReserveData(r.asset.address)).aToken;
      const assets = await new ethers.Contract(a, ERC20, p).balanceOf(me);
      if (assets > 0n) found.push({ r, assets, receipt: a });
    } else {
      const v = new ethers.Contract(r.tx.vault, VAULT, p), shares = await v.balanceOf(me);
      const assets = shares > 0n ? await v.convertToAssets(shares) : 0n;
      if (assets > 0n) found.push({ r, shares, assets, receipt: r.tx.vault });
    }
  }));
  return found.sort((a, b) => b.r.apy - a.r.apy);
}

async function loadDeposits(provider,network) {
  const revision = walletRevision, owner = account;
  if (!account) { deposits = []; return renderDeposits(); }
  try {
    const p = provider || new ethers.BrowserProvider(walletProvider()), chainId = network ?? (n => n === FORK ? 1 : n)(Number((await p.getNetwork()).chainId));
    if (revision !== walletRevision) return;
    $('depChain').textContent = `on ${chainLabel(chainId)}`;
    const found = await scanDeposits(p, chainId, owner);
    if (revision !== walletRevision) return;
    deposits = found;
  } catch (e) { log('Could not load deposits: ' + (userError(e)), 'bad'); }
  renderDeposits();
}

function renderDeposits() {
  $('deposits').innerHTML = !account
    ? '<p class="empty">Connect your wallet to see your deposits and withdraw them. <button class="link" data-action="connect">Connect wallet</button></p>'
    : !deposits.length ? '<p class="empty">No deposits on this network. Deposited elsewhere? Switch network in your wallet.</p>'
    : deposits.map((d, i) => `<div class="loan">
        <div><b>${esc(d.r.protocol)}</b><small>${esc(d.r.chain)} · ${esc(d.r.market)}</small></div>
        <div><small>Deposited, with interest</small><b class="num">${units(d.assets, d.r.asset.decimals, 4)} ${esc(d.r.asset.symbol)}</b></div>
        <div><small>Earning</small><b class="num">${pct(d.r.apy)}</b></div>
        <button class="btn btn-sm" data-w="${i}" ${busy ? 'disabled' : ''}>Withdraw all</button></div>`).join('');
  document.querySelectorAll('button[data-w]').forEach(b => b.onclick = () => withdrawDeposit(deposits[+b.dataset.w]));
}

async function withdrawDeposit(d) {
  const { r } = d, sym = r.asset.symbol;
  busy = true; renderLend(); renderDeposits();
  try {
    await switchChain(r.chainId);
    const s = await signer(), me = await s.getAddress();
    log(`Withdrawing ${units(d.assets, r.asset.decimals, 4)} ${sym} from ${r.protocol} ${r.market}`);
    validateMarket(r);
    await openBatch(r.chainId,s);
    if (r.tx.kind === 'aave') await send(`Withdraw ${sym}`, new ethers.Contract(r.tx.pool, POOL, s), 'withdraw', [r.asset.address, MAX, me]);
    else {
      const v = new ethers.Contract(r.tx.vault, VAULT, s), max = await v.maxRedeem(me);
      // maxRedeem rounds down (Morpho vaults report a few wei under the balance), so within 0.01% take it as "all".
      // Further below means the vault lent the rest out and can't pay it back right now.
      if (max < d.shares - d.shares / 10000n) throw new Error(`${r.market} can only pay out ${units(await v.convertToAssets(max), r.asset.decimals)} ${sym} right now (the rest is lent out). Try again later.`);
      await send(`Withdraw ${sym}`, v, 'redeem', [max < d.shares ? max : d.shares, me, me]);
    }
    await flushBatch('Withdraw');
    busy = false; log(`Withdrawn. ${sym} is back in your wallet.`, 'ok');
  } catch (e) { batch = null; busy = false; log(userError(e), 'bad'); }
  busy = false; renderLend(); await loadDeposits();
}
