// Fixed rates: Morpho Midnight markets via Tenor's API. One row per (market, maturity) with a live lend or borrow rate.
// Rates are Tenor's annual simple rates (APR) before fees; fee-inclusive quotes go through the relay (routes/tenor.ts).
// "-collat" collaterals and the loan token itself (looping structures) are left out of the borrow collaterals.
import { config } from '../../config.js';
import { fetchJson, mapLimit } from '../../lib/http.js';
import type { FixedRow, Token } from '../../types.js';
import { tok } from './common.js';

export const TENOR_API = 'https://tenor-api.tenor.finance';
export const TENOR_CHAINS: Record<number, string> = { 1: 'Ethereum', 8453: 'Base', 5042: 'Arc' };

interface TMarket { market_id: string; loan_token: Token; collaterals: { token: Token; lltv: string }[] }
interface TMaturity { maturity_id: string; matures_at: number; status: string; lend_rate: string | null; borrow_rate: string | null; lend_liquidity: string; borrow_liquidity: string }

const tenor = <T>(path: string) => fetchJson<{ data: T }>(`${TENOR_API}${path}`, { headers: config.TENOR_API_KEY ? { 'x-api-key': config.TENOR_API_KEY } : {} }).then(r => r.data);

export async function fixedRates(): Promise<FixedRow[]> {
  const out: FixedRow[] = [];
  let successful=0;
  await Promise.all(Object.entries(TENOR_CHAINS).map(async ([id, name]) => {
    const markets = await tenor<TMarket[]>(`/v1/markets?chain_id=${id}`);
    // 4 in flight (keyless burst limit is 25/s across all chains); a market that errors is skipped, not fatal
    await mapLimit(markets, 4, async m => {
      let ts: TMaturity[] | { maturities: TMaturity[] };
      try { ts = await tenor(`/v1/markets/${m.market_id}/term-structure?chain_id=${id}`); } catch { return; }
      successful++;
      const lt = m.loan_token;
      const collaterals = m.collaterals.filter(c => !/-collat$/i.test(c.token.symbol) && c.token.address.toLowerCase() !== lt.address.toLowerCase())
        .map(c => ({ ...tok(c.token), lltv: +c.lltv }));
      for (const x of Array.isArray(ts) ? ts : ts.maturities) {
        const lend = Number(x.lend_rate) > 0 ? Number(x.lend_rate) : null, borrow = Number(x.borrow_rate) > 0 ? Number(x.borrow_rate) : null; // 0/null = no offers
        if (x.status !== 'active' || (!lend && !borrow)) continue;
        out.push({ side: 'fixed', chainId: +id, chain: name, marketId: m.market_id, maturityId: x.maturity_id, maturesAt: x.matures_at,
          asset: tok(lt), collaterals, lendRate: lend, borrowRate: borrow,
          lendLiq: lend ? +x.lend_liquidity / 10 ** lt.decimals : 0, borrowLiq: borrow ? +x.borrow_liquidity / 10 ** lt.decimals : 0 });
      }
    });
  }));
  if(!successful) throw Error('Tenor term structures unavailable');
  return out;
}
