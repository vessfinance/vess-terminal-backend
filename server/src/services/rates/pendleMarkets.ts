// Every Pendle market that pays a fixed rate in dollars or ETH, for buying a PT without a loan.
// Matured ones stay in the list for a while (flagged), so a PT that is still in a wallet can be found and redeemed.
import { fetchJson, mapLimit } from '../../lib/http.js';
import type { PtMarket, Token } from '../../types.js';

const API = 'https://api-v2.pendle.finance/core/v1';
export const PENDLE_CHAINS: Record<number, string> = {
  1: 'Ethereum', 42161: 'Arbitrum', 8453: 'Base', 143: 'Monad', 9745: 'Plasma', 196: 'X Layer', 999: 'HyperEVM', 56: 'BSC',
};
const DAY = 86400_000, KEEP = 200 * DAY, SLOW = 3600_000;
const PAY = /^(USDC|USDT|USDT0|USD₮0|USDe|USDS|DAI|GHO|PYUSD|RLUSD|USDG|WETH)$/;

interface Asset { address: string; symbol: string; decimals: number; price?: { usd?: number | null } | null }
interface Market { name: string; address: string; pt: string; expiry: string; details?: { impliedApy?: number; liquidity?: number } }

// Token lists hardly change and the full list is large, so they are read once an hour. A failure is not kept.
const kept = new Map<string, { at: number; value: Promise<unknown> }>();
function hourly<T>(key: string, load: () => Promise<T>): Promise<T> {
  const known = kept.get(key);
  if (known && Date.now() - known.at < SLOW) return known.value as Promise<T>;
  const value = load();
  kept.set(key, { at: Date.now(), value });
  value.catch(() => kept.delete(key));
  return value;
}
export const marketTokens = (chainId: number, market: string) =>
  hourly(`${chainId}:${market}`, () =>
    fetchJson<{ tokensIn?: string[]; tokensOut?: string[] }>(`${API}/sdk/${chainId}/markets/${market}/tokens`, { retries: 1 }));
// Symbol, decimals and price of what matters here: PTs, and the tokens people pay with.
export const pendleAssets = (chainId: number) =>
  hourly('assets:' + chainId, async () => {
    const all = await fetchJson<Asset[] | { assets: Asset[] }>(`${API}/${chainId}/assets/all`);
    return new Map((Array.isArray(all) ? all : all.assets)
      .filter(a => PAY.test(a.symbol) || a.symbol.startsWith('PT-'))
      .map(a => [a.address.toLowerCase(), a]));
  });
// What someone can pay with: known dollar tokens near $1, or WETH. One token for each name.
export function payable(assets: Map<string, Asset>, accepted: string[] | null, unit: 'USD' | 'ETH'): Token[] {
  const out = new Map<string, Token>();
  for (const [address, a] of assets) {
    const usd = a.price?.usd ?? 0;
    if (!PAY.test(a.symbol) || out.has(a.symbol) || (accepted && !accepted.includes(address))) continue;
    if (unit === 'ETH' ? a.symbol !== 'WETH' : a.symbol === 'WETH' || Math.abs(usd - 1) > 0.02) continue;
    out.set(a.symbol, { symbol: a.symbol, address: a.address, decimals: a.decimals, usd });
  }
  return [...out.values()];
}
// The rate is only fixed in the currency the PT pays out in, and that can trade a little under its dollar (apyUSD, reUSDe).
// Today's price and rate have to add up to about one unit.
export function unitOf(price: number, apy: number, years: number, eth: number): 'USD' | 'ETH' | null {
  const end = price * (1 + apy) ** Math.max(0, years);
  if (Math.abs(end - 1) < 0.05) return 'USD';
  return eth > 0 && Math.abs(end / eth - 1) < 0.05 ? 'ETH' : null;
}

export async function ptMarkets(): Promise<PtMarket[]> {
  const rows: PtMarket[] = [];
  let failed = 0;
  await Promise.all(Object.entries(PENDLE_CHAINS).map(async ([id, chain]) => {
    const chainId = +id;
    try {
      const [assets, active, inactive] = await Promise.all([
        pendleAssets(chainId),
        fetchJson<{ markets: Market[] }>(`${API}/${chainId}/markets/active`),
        hourly('inactive:' + chainId, () => fetchJson<{ markets: Market[] }>(`${API}/${chainId}/markets/inactive`)),
      ]);
      const eth = [...assets.values()].find(a => a.symbol === 'WETH')?.price?.usd ?? 0;
      const seen = new Set<string>();
      const list = [...active.markets, ...inactive.markets].filter(m => {
        const pt = m.pt.split('-')[1]!.toLowerCase();
        return Date.parse(m.expiry) > Date.now() - KEEP && !seen.has(pt) && seen.add(pt);
      });
      await mapLimit(list, 4, async m => {
        const pt = assets.get(m.pt.split('-')[1]!.toLowerCase()), usd = pt?.price?.usd ?? 0;
        if (!pt || !(usd > 0)) return;
        const left = (Date.parse(m.expiry) - Date.now()) / DAY / 365, expired = left <= 0, apy = expired ? 0 : m.details?.impliedApy ?? 0;
        const unit = unitOf(usd, apy, left, eth);
        if (!unit) return;
        const accepted = expired ? null : await marketTokens(chainId, m.address).catch(() => null);
        if (!expired && !accepted) return;
        const both = accepted && (accepted.tokensIn ?? []).filter(t => accepted.tokensOut?.includes(t)).map(t => t.toLowerCase());
        const inputs = payable(assets, both, unit);
        if (!inputs.length) return;
        rows.push({ side: 'fixed-pt', chainId, chain, name: m.name, pendleMarket: m.address, expiry: m.expiry, expired, apy, unit, inputs,
          liquidityUsd: m.details?.liquidity ?? 0, pt: { symbol: pt.symbol, address: pt.address, decimals: pt.decimals, usd } });
      });
    } catch { failed++; }
  }));
  if (failed === Object.keys(PENDLE_CHAINS).length) throw Error('Pendle market data unavailable');
  return rows.sort((a, b) => b.apy - a.apy);
}
