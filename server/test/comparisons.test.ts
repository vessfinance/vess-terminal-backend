import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { cryptoVenueCat, norm } from '../src/services/perps/common.js';

const script = (name: string) => readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
const { comparisons } = runInNewContext(script('portfolio.js') + '\nPortfolio', {
  same: (a: string, b: string) => a.toLowerCase() === b.toLowerCase(),
});
const { recommend, rankVenues } = runInNewContext(script('venues.js') + '\n({ recommend, rankVenues })');
const asset = { address: '0x1111', symbol: 'USDC' };
const current = { protocol: 'Aave', market: 'Core', asset, chainId: 1, tx: { kind: 'aave', pool: 'A' },
  collateral: { address: '0x2222' }, lt: 0.83, ltv: 0.8, liquidityUsd: 1e6, apy: 0.07, colApy: 0.01 };
const other = { ...current, tx: { kind: 'morpho' }, protocol: 'Morpho', lt: 0.85, apy: 0.04, colApy: 0 };
const loan = { kind: 'loan', r: current, supplied: 2000, debt: 1000, colKey: 'A' };

describe('Home credit comparisons', () => {
  it('uses refreshed rates and subtracts lost collateral earnings', () => {
    const ideas = comparisons([loan], { rates: [{ ...current, apy: 0.08 }, other] });
    expect(ideas).toHaveLength(1);
    expect(ideas[0].saving).toBeCloseTo(20);
    expect(ideas[0].target).toBe(other);
  });
  it('rejects dissimilar loans, unsupported balances and negative net savings', () => {
    for (const change of [{ chainId: 10 }, { collateral: asset }, { asset: { address: 'other' } },
      { liquidityUsd: 2.2e6 }, { liquidityUsd: 0 }, { lt: 0.82 }, { lt: 0.95 }, { ltv: 0.6 }, { apy: 0.065 }]) {
      expect(comparisons([loan], { rates: [current, { ...other, ...change }] })).toEqual([]);
    }
    expect(comparisons([loan, { ...loan }], { rates: [current, other] })).toEqual([]);
    expect(comparisons([{ ...loan, debt: 1800 }], { rates: [current, other] })).toEqual([]);
  });
  it('checks capacity and market type before comparing deposit yields', () => {
    const deposit = { kind: 'deposit', r: current, supplied: 500 };
    const target = { ...other, tx: { kind: 'aave', pool: 'B' }, apy: 0.1 };
    const feed = { lend: [current, target, { ...other, apy: 0.5 }] };
    expect(comparisons([deposit], feed, () => true)[0].saving).toBeCloseTo(15);
    expect(comparisons([deposit], feed, () => false)).toEqual([]);
  });
});

describe('perp venue comparison', () => {
  const hl = { v: 'hl', oi: 4e8, fl: -0.04, fs: 0.04 };
  const lighter = { v: 'lighter', takerFee: 0, oi: 1e6, fl: 0.03, fs: -0.03, minQuote: 10 };
  it('groups the S&P index across venues and prioritizes the lower fee for $5k', () => {
    expect(norm('SP500')).toBe(norm('US500'));
    expect(cryptoVenueCat('US500', {})).toBe('indices');
    expect(norm('SPX')).not.toBe(norm('US500'));
    expect(recommend([hl, lighter], true, 5000).row).toBe(lighter);
    expect(recommend([hl, lighter], true, 50000).row).toBe(hl);
    expect(recommend([hl, lighter], false, 5)).toBeNull();
  });
  it('uses side-specific funding then liquidity to break equal fee ties', () => {
    const equal = { ...lighter, takerFee: 0.00045 };
    expect(recommend([hl, equal], true, 5000).row).toBe(hl);
    expect(recommend([hl, equal], false, 5000).row).toBe(equal);
    expect(recommend([{ ...equal, fl: hl.fl }, hl], true, 5000).row).toBe(hl);
    expect(recommend([hl], true, 5000).daily).toBeCloseTo(-200 / 365);
  });
  it('applies builder and HIP-3 fees, pool capacity and missing data checks', () => {
    const dex = { ...hl, dex: 'xyz', deployerFeeScale: '1', growthMode: 'enabled' };
    expect(recommend([dex], true, 5000, { hl: 0.0004, builder: 0.0001 }).fee).toBeCloseTo(0.9);
    const pool = { v: 'gmx', pool: { liqL: 4000, liqS: 6000 }, fl: 0, fs: 0 };
    expect(recommend([pool], true, 5000)).toBeNull();
    expect(recommend([pool], false, 5000).fee).toBeCloseTo(3);
    expect(recommend([{ ...lighter, fl: null }, { ...hl, v: 'aster' }], true, 5000)).toBeNull();
    expect(rankVenues([{ ...hl, v: 'dydx' }, hl], true, 5000)[0].row).toBe(hl);
  });
});
