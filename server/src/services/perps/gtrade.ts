// gTrade (Gains Network, Arbitrum): pool-based. Pair index = position in trading-variables `pairs`.
// Units: leverage ×1e3, fees/spreads % ×1e10, funding %/s ×1e18 (long side; the short side scales by the OI ratio, checked
// against /holding-rates), borrow %/s ×1e10. Prices come from the pricing backend's current candle.
import type { GtradePool, PerpRow } from '../../types.js';
import { catOfGroup, getJson, HOURS_PER_YEAR, norm } from './common.js';

const USDC_INDEX = 3; // USDC collateral on Arbitrum

interface Tv {
  tradingState: string;
  pairs: { from: string; to: string; spreadP: string; groupIndex: string; feeIndex: string }[];
  groups: { name: string; minLeverage: string; maxLeverage: string }[];
  fees: { totalPositionSizeFeeP: string; minPositionSizeUsd: string }[];
  pairInfos: { maxLeverages: (string | number)[] };
  collaterals: {
    collateralIndex: string;
    pairOis: ({ token?: { oiLongToken: string; oiShortToken: string } } | undefined)[];
    fundingFees: { pairData: { lastFundingRatePerSecondP: string }[]; pairParams: ({ fundingFeesEnabled?: boolean } | undefined)[] };
    borrowingFees: { v2: { pairParams: ({ borrowingRatePerSecondP: string } | undefined)[] } };
  }[];
}

/** Yearly funding for longs and shorts from gTrade's raw per-second rate and the pair's OI. */
export function gtradeFunding(ratePerSecondP: string, oiLong: number, oiShort: number) {
  const long = +ratePerSecondP / 1e18 / 100 * 3600 * HOURS_PER_YEAR;
  return { long, short: -long * (oiShort ? oiLong / oiShort : 1) };
}

export async function gtrade(): Promise<PerpRow[]> {
  const [tv, ch] = await Promise.all([
    getJson<Tv>('https://backend-arbitrum.gains.trade/trading-variables'),
    getJson<{ closes: (number | null)[] }>('https://backend-pricing.eu.gains.trade/charts'),
  ]);
  if (+tv.tradingState !== 0) return []; // paused / close-only
  const usdc = tv.collaterals.find(c => +c.collateralIndex === USDC_INDEX);
  if (!usdc) throw new Error('gTrade: USDC collateral missing');
  const out: PerpRow[] = [];

  tv.pairs.forEach((p, i) => {
    const g = tv.groups[+p.groupIndex]!, px = ch.closes[i] ?? 0, own = +(tv.pairInfos.maxLeverages[i] ?? 0) / 1e3, lev = own || +g.maxLeverage / 1e3;
    if (lev < +g.minLeverage / 1e3 || !(px > 0)) return; // delisted
    let oiL = 0, oiS = 0;
    for (const c of tv.collaterals) { const o = c.pairOis[i]?.token; if (o) { oiL += +o.oiLongToken / 1e18 * px; oiS += +o.oiShortToken / 1e18 * px; } }
    const on = usdc.fundingFees.pairParams[i]?.fundingFeesEnabled !== false, uo = usdc.pairOis[i]?.token;
    const f = on ? gtradeFunding(usdc.fundingFees.pairData[i]?.lastFundingRatePerSecondP ?? '0', +(uo?.oiLongToken ?? 0), +(uo?.oiShortToken ?? 0)) : { long: 0, short: 0 };
    const bor = +(usdc.borrowingFees.v2.pairParams[i]?.borrowingRatePerSecondP ?? 0) / 1e10 / 100 * 3600 * HOURS_PER_YEAR;
    const fee = tv.fees[+p.feeIndex]!, s = p.to === 'USD' ? norm(p.from) : `${p.from}/${p.to}`;
    const pool: GtradePool = { oiL, oiS, fundL: f.long, fundS: f.short, bor, fee: +fee.totalPositionSizeFeeP / 1e12, minPos: +fee.minPositionSizeUsd / 1e3, minLev: +g.minLeverage / 1e3, spread: +p.spreadP / 1e12 };
    out.push({ v: 'gtrade', id: i, s, n: p.to === 'USD' ? p.from : s, c: catOfGroup(g.name), px, ch: null, vol: null, oi: oiL + oiS, fl: f.long + bor, fs: f.short + bor, lev, pool });
  });
  return out;
}
