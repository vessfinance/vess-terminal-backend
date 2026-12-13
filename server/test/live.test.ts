// Hits the real upstreams (slow, network). Run with `npm run test:live`. Same sanity checks the old self-checks ran.
import { describe, expect, it } from 'vitest';
import { perpsCache } from '../src/services/perps/index.js';
import { ratesCache } from '../src/services/rates/index.js';

describe.skipIf(!process.env.LIVE)('live upstreams', () => {
  it('rates: every section populated with sane values', async () => {
    let { value: p } = await ratesCache.get();
    while (p.pending?.length) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      p = (await ratesCache.get()).value;
    }
    console.log('rates errors:', p.errors, '| borrow', p.rates.length, 'lend', p.lend.length, 'pt', p.pt.length, 'fixed', p.fixed.length, 'ethUsd', p.ethUsd);
    expect(p.rates.length).toBeGreaterThan(10);
    expect(p.rates.every(r => r.apy >= 0 && r.apy < 1 && r.ltv > 0 && r.ltv < 1 && r.asset.address)).toBe(true);
    expect(p.lend.every(r => r.apy >= 0 && r.apy < 1 && r.asset.address && ('pool' in r.tx || 'vault' in r.tx))).toBe(true);
    expect(p.pt.length).toBeGreaterThan(0);
    expect(p.pt.every(r => r.oraclePx > 0 && r.ltv > 0.5 && r.ltv < 1 && r.pendleMarket && r.expiry)).toBe(true);
    expect(p.fixed.every(r => r.maturityId.length === 66 && r.maturesAt > 1.7e9 && (r.lendRate || r.borrowRate))).toBe(true);
    expect(p.ethUsd).toBeGreaterThan(100);
  }, 120_000);

  it('perps: venues agree on BTC price; funding units sane; HIP-3 equities present', async () => {
    const { value: d } = await perpsCache.get();
    const by = (v: string) => d.rows.filter(r => r.v === v).length;
    console.log('perps errors:', d.errors, Object.fromEntries(['hl', 'gmx', 'gtrade', 'lighter', 'aster', 'dydx'].map(v => [v, by(v)])));
    const btc = d.rows.filter(r => r.s === 'BTC');
    expect(btc.length).toBeGreaterThanOrEqual(5);
    for (const r of btc) { expect(Math.abs(r.px / btc[0]!.px - 1), r.v).toBeLessThan(0.01); expect(Math.abs(r.fl ?? 0), r.v).toBeLessThan(2); }
    expect(d.rows.some(r => r.v === 'hl' && r.dex === 'xyz' && r.c === 'equities')).toBe(true);
    expect(Object.keys(d.gmxAll).length).toBeGreaterThan(10);
  }, 120_000);
});
