// Borrow / lend / PT-loop / fixed-rate aggregation. Each source keeps its last good result, so one upstream outage
// shows up in `errors` while its previous rows keep being served.
import { swr } from '../../lib/cache.js';
import { fetchJson } from '../../lib/http.js';
import { errMsg, log } from '../../lib/log.js';
import type { BorrowRow, FixedRow, LendRow, PtRow, RateRow, RatesPayload } from '../../types.js';
import { aave } from './aave.js';
import { fluid } from './fluid.js';
import { morpho, morphoVaults } from './morpho.js';
import { ptLoops } from './pendle.js';
import { spark } from './spark.js';
import { fixedRates } from './tenor.js';

const SOURCES: Record<string, () => Promise<RateRow[]>> = {
  Aave: aave, Morpho: morpho, 'Morpho vaults': morphoVaults, Spark: spark, Fluid: fluid, 'Pendle PT': ptLoops, 'Tenor fixed': fixedRates,
};

const last: Record<string, RateRow[]> = {}, errors: Record<string, string> = {};
let ethUsd: number | null = null;

async function build(): Promise<RatesPayload> {
  await Promise.all(Object.entries(SOURCES).map(async ([name, fn]) => {
    const t0 = Date.now();
    try { last[name] = await fn(); delete errors[name]; log.debug('source ok', { source: name, rows: last[name].length, ms: Date.now() - t0 }); }
    catch (e) { errors[name] = errMsg(e); log.warn('source failed', { source: name, error: errors[name], ms: Date.now() - t0 }); }
  }));
  try { ethUsd = (await fetchJson<{ coins: Record<string, { price: number }> }>('https://coins.llama.fi/prices/current/coingecko:ethereum')).coins['coingecko:ethereum']?.price ?? ethUsd; }
  catch (e) { log.warn('eth price failed', { error: errMsg(e) }); }

  const all = Object.values(last).flat();
  return {
    updatedAt: new Date().toISOString(), ethUsd, errors: { ...errors },
    rates: all.filter((r): r is BorrowRow => !r.side).sort((a, b) => a.apy - b.apy),
    lend: all.filter((r): r is LendRow => r.side === 'lend').sort((a, b) => b.apy - a.apy),
    pt: all.filter((r): r is PtRow => r.side === 'pt').sort((a, b) => (b.fixedApy - b.apy) - (a.fixedApy - a.apy)),
    fixed: all.filter((r): r is FixedRow => r.side === 'fixed').sort((a, b) => a.maturesAt - b.maturesAt),
  };
}

/** Fresh for 60 s; up to 10 min stale while a refresh runs. */
export const ratesCache = swr('rates', 60_000, build);
