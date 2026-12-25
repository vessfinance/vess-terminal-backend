// Multiplying an asset means buying it with the loan and selling it again to leave. Some listed collateral has no market
// for that, so each one is tried once every few hours with a normal-sized sale.
import { swr } from '../../lib/cache.js';
import { fetchJson } from '../../lib/http.js';
import type { BorrowRow } from '../../types.js';

const NETWORKS: Record<number, string> = {
  1: 'ethereum', 10: 'optimism', 56: 'bsc', 137: 'polygon', 143: 'monad', 8453: 'base', 9745: 'plasma', 42161: 'arbitrum', 43114: 'avalanche', 59144: 'linea',
};
const SIZE = 3000, // dollars
  LOSS = 0.015,
  BATCH = 12,
  AGAIN = 6 * 3600_000,
  PACE = 700; // KyberSwap allows 20 requests in 10 seconds
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const tradeKey = (chainId: number, address: string) => chainId + ':' + address.toLowerCase();

let wanted: BorrowRow[] = [];
/** One sale per asset, into the loan token with the most to lend. */
export function salesOf(rows: BorrowRow[]) {
  const best = new Map<string, BorrowRow>();
  for (const r of rows) {
    if (!NETWORKS[r.chainId] || !r.collateral.usd || !r.asset.usd) continue;
    const key = tradeKey(r.chainId, r.collateral.address), known = best.get(key);
    if (!known || (r.liquidityUsd ?? 0) > (known.liquidityUsd ?? 0)) best.set(key, r);
  }
  return best;
}
export const keepsWorth = (out: number, inUsd: number, outPrice: number) => (out * outPrice) / inUsd >= 1 - LOSS;

async function sell(r: BorrowRow): Promise<boolean | null> {
  const amount = BigInt(Math.floor((SIZE / r.collateral.usd!) * 1e6)) * 10n ** BigInt(r.collateral.decimals) / 1_000_000n;
  const url = `https://aggregator-api.kyberswap.com/${NETWORKS[r.chainId]}/api/v1/routes?tokenIn=${r.collateral.address}&tokenOut=${r.asset.address}&amountIn=${amount}&excludeRFQSources=true`;
  try {
    const { code, data } = await fetchJson<{ code: number; data?: { routeSummary?: { amountOut: string } } }>(url, { headers: { 'x-client-id': 'vess' }, retries: 1 });
    const out = data?.routeSummary?.amountOut;
    // 4008 is "route not found". Anything else is the service having a moment.
    if (!out) return code === 4008 ? false : null;
    return keepsWorth(Number(out) / 10 ** r.asset.decimals, SIZE, r.asset.usd!);
  } catch (e) {
    return /\b400\b|404/.test(String(e)) ? false : null;
  }
}
type Known = Record<string, { ok: boolean; at: number }>;
/** The ones to try next: never tried first, then those that are due again. */
export const nextSales = (sales: Map<string, BorrowRow>, known: Known, now: number) =>
  [...sales]
    .filter(([key]) => !(now - (known[key]?.at ?? 0) < AGAIN))
    .sort(([a], [b]) => (known[a]?.at ?? 0) - (known[b]?.at ?? 0))
    .slice(0, BATCH);
// A few at a time, so one round fits in the time a refresh gets.
const cache = swr('rates:tradable', 30_000, async () => {
  const known: Known = { ...cache.peek() };
  for (const [key, r] of nextSales(salesOf(wanted), known, Date.now())) {
    const ok = await sell(r);
    if (ok != null) known[key] = { ok, at: Date.now() };
    await pause(PACE);
  }
  return known;
});
/** Marks collateral that cannot be sold for close to its price. Unknown stays unmarked until it was tried. */
export function markTradable(rows: BorrowRow[]): BorrowRow[] {
  wanted = rows;
  const known = cache.read()?.value;
  return known ? rows.map((r) => (known[tradeKey(r.chainId, r.collateral.address)]?.ok === false ? { ...r, tradable: false } : r)) : rows;
}
