// Fixed rates: Morpho Midnight markets via Tenor's API. One row per (market, maturity) with a live lend or borrow rate.
// Rates are Tenor's annual simple rates (APR) before fees; fee-inclusive quotes go through the relay (routes/tenor.ts).
// "-collat" collaterals and the loan token itself (looping structures) are left out of the borrow collaterals.
import { config } from '../../config.js';
import { fetchJson, mapLimit } from '../../lib/http.js';
import { errMsg, log } from '../../lib/log.js';
import type { FixedRow, Token } from '../../types.js';
import { tok } from './common.js';

export const TENOR_API = 'https://tenor-api.tenor.finance';
export const TENOR_CHAINS: Record<number, string> = { 1: 'Ethereum', 8453: 'Base', 5042: 'Arc' };

interface TMarket { market_id: string; loan_token: Token; collaterals: { token: Token; lltv: string }[] }
interface TMaturity { maturity_id: string; matures_at: number; status: string; lend_rate: string | null; borrow_rate: string | null; lend_liquidity: string; borrow_liquidity: string }

const tenor = <T>(path: string) => fetchJson<{ data: T }>(`${TENOR_API}${path}`, { headers: config.TENOR_API_KEY ? { 'x-api-key': config.TENOR_API_KEY } : {} }).then(r => r.data);

// Tenor only gives rates one market at a time, and most of its 220 markets have no offers. Markets with offers are read on
// every refresh, the quiet ones in turn. That keeps a refresh to a few seconds and one bad answer from costing the rest.
const TURNS = 5;
const KEEP_MS = 10 * 60_000;
let turn = 0;
const listed = new Map<string, TMarket[]>(); // chain → its markets, for when the list does not load
const found = new Map<string, { at: number; rows: FixedRow[] }>(); // market → its last rows

function rowsOf(id: string, name: string, m: TMarket, ts: TMaturity[] | { maturities: TMaturity[] }) {
  const lt = m.loan_token, rows: FixedRow[] = [];
  const collaterals = m.collaterals.filter(c => !/-collat$/i.test(c.token.symbol) && c.token.address.toLowerCase() !== lt.address.toLowerCase())
    .map(c => ({ ...tok(c.token), lltv: +c.lltv }));
  for (const x of Array.isArray(ts) ? ts : ts.maturities) {
    const lend = Number(x.lend_rate) > 0 ? Number(x.lend_rate) : null, borrow = Number(x.borrow_rate) > 0 ? Number(x.borrow_rate) : null; // 0/null = no offers
    if (x.status !== 'active' || (!lend && !borrow)) continue;
    rows.push({ side: 'fixed', chainId: +id, chain: name, marketId: m.market_id, maturityId: x.maturity_id, maturesAt: x.matures_at,
      asset: tok(lt), collaterals, lendRate: lend, borrowRate: borrow,
      lendLiq: lend ? +x.lend_liquidity / 10 ** lt.decimals : 0, borrowLiq: borrow ? +x.borrow_liquidity / 10 ** lt.decimals : 0 });
  }
  return rows;
}

export async function fixedRates(): Promise<FixedRow[]> {
  const now = turn++;
  let answered = 0, missed = 0, why = '';
  await Promise.all(Object.entries(TENOR_CHAINS).map(async ([id, name]) => {
    try { listed.set(id, await tenor<TMarket[]>(`/v1/markets?chain_id=${id}`)); }
    catch (e) { log.warn('tenor market list failed', { chain: name, error: why = errMsg(e) }); }
    const due = (listed.get(id) ?? []).filter((m, i) => {
      const known = found.get(id + m.market_id);
      return !known || known.rows.length || i % TURNS === now % TURNS;
    });
    // 4 in flight (keyless burst limit is 25/s across all chains)
    await mapLimit(due, 4, async m => {
      try {
        const rows = rowsOf(id, name, m, await tenor(`/v1/markets/${m.market_id}/term-structure?chain_id=${id}`));
        found.set(id + m.market_id, { at: Date.now(), rows });
        answered++;
      } catch (e) { missed++; why = errMsg(e); }
    });
  }));
  if (missed) log.warn('tenor markets failed', { missed, answered, error: why });
  if (!answered) throw Error('Tenor term structures unavailable' + (why && ': ' + why));
  return Object.keys(TENOR_CHAINS).flatMap(id => (listed.get(id) ?? []).flatMap(m => {
    const known = found.get(id + m.market_id);
    return known && Date.now() - known.at < KEEP_MS ? known.rows.filter(r => r.maturesAt * 1000 > Date.now()) : [];
  }));
}
