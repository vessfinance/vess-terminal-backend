// GMX v2 (Arbitrum): pool-based. Values in the REST API are USD × 1e30; prices are per smallest token unit × 1e30.
// netRateLong/Short are yearly costs (funding + borrow), positive = that side pays.
import type { GmxMarketRef, GmxPool, PerpRow } from '../../types.js';
import { type Categories, cryptoVenueCat, getJson, norm } from './common.js';

const API = 'https://arbitrum-api.gmxinfra.io', ARB_USDC = '0xaf88d065e77c8cc2239327c5edb3a432268e5831', E30 = 1e30;

interface Market {
  name: string; marketToken: string; indexToken: string; longToken: string; shortToken: string; isListed: boolean;
  openInterestLong: string; openInterestShort: string; availableLiquidityLong: string; availableLiquidityShort: string;
  fundingRateLong: string; fundingRateShort: string; borrowingRateLong: string; borrowingRateShort: string; netRateLong: string; netRateShort: string;
}

export async function gmx(cats: Categories): Promise<{ rows: PerpRow[]; all: Record<string, GmxMarketRef> }> {
  const [{ markets }, tick, { tokens }] = await Promise.all([
    getJson<{ markets: Market[] }>(`${API}/markets/info`),
    getJson<{ tokenAddress: string; minPrice: string; maxPrice: string }[]>(`${API}/prices/tickers`),
    getJson<{ tokens: { address: string; symbol: string; decimals: number }[] }>(`${API}/tokens`),
  ]);
  const tokenOf = new Map(tokens.map(t => [t.address.toLowerCase(), t]));
  const price = new Map(tick.map(t => [t.tokenAddress.toLowerCase(), (+t.minPrice + +t.maxPrice) / 2]));
  const best: Record<string, PerpRow & { pool: GmxPool }> = {}, all: Record<string, GmxMarketRef> = {};

  for (const m of markets) {
    // USDC-collateral pools with a real index token (swap-only pools have none)
    if (!m.isListed || m.shortToken.toLowerCase() !== ARB_USDC || /^0x0+$/.test(m.indexToken) || !m.name.includes('/USD')) continue;
    const idx = m.indexToken.toLowerCase(), t = tokenOf.get(idx), p = price.get(idx);
    if (!t || !p) continue;
    const raw = m.name.split('/')[0]!, s = norm(raw), liqL = +m.availableLiquidityLong / E30, liqS = +m.availableLiquidityShort / E30;
    const row = {
      v: 'gmx' as const, id: m.marketToken, s, n: raw, c: cryptoVenueCat(s, cats), px: p / 10 ** (30 - t.decimals), ch: null, vol: null,
      oi: (+m.openInterestLong + +m.openInterestShort) / E30, fl: +m.netRateLong / E30, fs: +m.netRateShort / E30,
      // ponytail: fixed caps; GMX's per-market minCollateralFactor lives in its DataStore. Read it if keepers reject high-leverage orders.
      lev: s === 'BTC' || s === 'ETH' ? 100 : 50,
      pool: { name: m.name, idx: m.indexToken, dec: t.decimals, sym: t.symbol, long: m.longToken, liqL, liqS,
        oiL: +m.openInterestLong / E30, oiS: +m.openInterestShort / E30, fundL: +m.fundingRateLong / E30, fundS: +m.fundingRateShort / E30,
        borL: +m.borrowingRateLong / E30, borS: +m.borrowingRateShort / E30, liq: liqL + liqS },
    };
    all[m.marketToken.toLowerCase()] = { s, n: m.name, idx: m.indexToken, dec: t.decimals, long: m.longToken };
    if (!best[s] || row.pool.liq > best[s].pool.liq) best[s] = row; // one pool per asset: the deepest
  }
  return { rows: Object.values(best), all };
}
