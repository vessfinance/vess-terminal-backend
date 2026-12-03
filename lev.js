// Leverage planner (no DOM, no ethers): turns a position + a target debt into loop legs.
// Up:   borrow stablecoin → swap to ETH → supply, repeated.
// Down: withdraw ETH → swap to stablecoin → repay, repeated.
// No flash loan, so every intermediate step must be valid on its own: each leg stays under
// U × the market's borrow limit at price P. The page sends all legs as one batch (one confirmation).
// Self-check: `node lev.js`
const LEV = { U: 0.9, SLIP_BPS: 50, MAX_LOOPS: 12, DUST: 0.01 };

// Leverage L = exposure / equity. Debt that gives L at price P (equity kept, swap costs ignored).
const targetDebt = (col, debt, P, L) => Math.max(0, (L - 1) * (col * P - debt));
// Leverage after n full loops at cap c is 1 + c + … + c^n; past MAX_LOOPS the planner refuses, so that (minus 3% for swap costs) is the max
const maxLeverage = ltv => { const c = ltv * LEV.U; return Math.min(1 / (1 - c), (1 - c ** (LEV.MAX_LOOPS + 1)) / (1 - c) * 0.97); };

// col: ETH, debt: USD, P: ETH price, lt: liquidation threshold, apys as fractions
function levStats({ col, debt, P, lt, colApy, apy }) {
  const value = col * P, equity = value - debt;
  return {
    value, equity, lev: equity > 0 ? value / equity : Infinity, ltv: value ? debt / value : 0,
    used: value ? debt / value / lt : 0, // share of the liquidation limit in use
    liqPrice: col ? debt / (col * lt) : 0,
    netApy: equity > 0 ? (value * colApy - debt * apy) / equity : 0,
  };
}

// swap(dir, amountIn) -> min amount out; dir 'buy' = stablecoin→ETH, 'sell' = ETH→stablecoin. May be async.
// close: also repay everything (final leg repays 'all').
async function planLegs({ col, debt, P, ltv, target, close = false }, swap) {
  const legs = [], cap = ltv * LEV.U, slip = LEV.SLIP_BPS / 1e4;
  const guard = () => { if (legs.length >= LEV.MAX_LOOPS) throw new Error(`Needs more than ${LEV.MAX_LOOPS} swaps. Pick a lower leverage.`); };
  if (close) target = 0;
  if (target > debt + LEV.DUST) {
    while (target - debt > LEV.DUST) {
      guard();
      const b = Math.min(target - debt, col * P * cap - debt);
      if (b <= LEV.DUST) throw new Error('Position is at its safe borrow limit. Pick a lower leverage.');
      const out = await swap('buy', b);
      legs.push({ borrow: b, supply: out }); col += out; debt += b;
    }
  } else {
    // Sales are sized from the price actually received (swap's guaranteed output per unit sold), which can sit below the
    // oracle P (e.g. Pendle PT oracles). The last leg only claims "repay all" if its guaranteed output covers the debt.
    let pMin = P * (1 - slip);
    while (debt > target + LEV.DUST || (target === 0 && debt > 0)) {
      guard();
      const free = col - debt / (P * cap); // ETH that can leave while staying under the cap
      const final = target === 0;
      // final leg: 0.3% extra over the debt for interest that accrues before the batch lands
      const need = (debt - target) * (final ? 1.003 : 1) / pMin;
      const w = Math.min(need, free);
      if (w <= 1e-9) throw new Error('Too close to the limit to unwind with swaps. Add collateral or repay with stablecoins first.');
      const out = await swap('sell', w);
      pMin = Math.min(pMin, out / w);
      const all = final && out >= debt * 1.001;
      legs.push({ withdraw: w, repay: all ? 'all' : out }); col -= w; debt = all ? 0 : debt - out;
    }
  }
  return { legs, col, debt };
}

if (typeof module !== 'undefined') module.exports = { LEV, targetDebt, maxLeverage, levStats, planLegs };

// ---------- self-check ----------
if (typeof require !== 'undefined' && require.main === module) (async () => {
  const assert = require('assert'), P = 2000, ltv = 0.8, slip = LEV.SLIP_BPS / 1e4;
  const swap = (d, x) => d === 'buy' ? x / P * (1 - slip) : x * P * (1 - slip);
  // every leg keeps debt under cap × collateral value
  const walk = (s, legs) => { let { col, debt } = s; for (const l of legs) {
    if (l.borrow) { debt += l.borrow; assert(debt <= col * P * ltv * LEV.U + 1e-6, 'borrow over cap'); col += l.supply; }
    else { col -= l.withdraw; assert(debt <= col * P * ltv * LEV.U + 1e-6, 'withdraw over cap'); debt = l.repay === 'all' ? 0 : debt - l.repay; } } return { col, debt }; };

  // open 1 ETH at 3x
  let s = { col: 1, debt: 0 }, t = targetDebt(1, 0, P, 3), r = await planLegs({ ...s, P, ltv, target: t }, swap);
  walk(s, r.legs); const st = levStats({ col: r.col, debt: r.debt, P, lt: 0.83, colApy: 0.02, apy: 0.05 });
  assert(Math.abs(st.lev - 3) < 0.05, 'lev ' + st.lev); assert(r.legs.length > 1 && r.legs.length <= LEV.MAX_LOOPS);
  console.log(`open 3x: ${r.legs.length} legs, ${r.col.toFixed(4)} ETH, $${r.debt.toFixed(0)} debt, lev ${st.lev.toFixed(2)}, liq $${st.liqPrice.toFixed(0)}, net ${(st.netApy * 100).toFixed(2)}%`);
  // down to 1.5x
  s = { col: r.col, debt: r.debt }; t = targetDebt(s.col, s.debt, P, 1.5);
  let d = await planLegs({ ...s, P, ltv, target: t }, swap); walk(s, d.legs);
  assert(Math.abs(levStats({ col: d.col, debt: d.debt, P, lt: 0.83, colApy: 0, apy: 0 }).lev - 1.5) < 0.05);
  console.log(`repay to 1.5x: ${d.legs.length} legs, $${d.debt.toFixed(0)} debt left`);
  // close from 3x: ends with an 'all' repay and zero debt
  const c = await planLegs({ ...s, P, ltv, target: 0, close: true }, swap); walk(s, c.legs);
  assert(c.debt === 0 && c.legs.at(-1).repay === 'all' && c.col > 0);
  console.log(`close: ${c.legs.length} legs, ${c.col.toFixed(4)} ETH back`);
  // past the safe limit: refuses instead of planning an invalid leg
  await assert.rejects(planLegs({ col: 1, debt: 0, P, ltv, target: targetDebt(1, 0, P, maxLeverage(ltv) + 1) }, swap));
  // market sells 1% below the oracle P (PT oracles do this): the unwind still ends in a real "repay all"
  const cheap = (d, x) => d === 'buy' ? x / P * (1 - slip) : x * P * 0.99 * (1 - slip);
  const c2 = await planLegs({ ...s, P, ltv, target: 0, close: true }, cheap); walk(s, c2.legs);
  let owed = s.debt; for (const l of c2.legs) { const got = l.withdraw * P * 0.99 * (1 - slip); if (l.repay === 'all') assert(got >= owed, 'repay-all short by ' + (owed - got)); owed -= l.repay === 'all' ? owed : l.repay; }
  assert(c2.debt === 0 && c2.legs.at(-1).repay === 'all');
  console.log(`close with market 1% under oracle: ${c2.legs.length} legs, last leg covers the debt`);
  console.log('max leverage at 80% LTV:', maxLeverage(ltv).toFixed(2) + 'x', '— self-check ok');
})();
