// Borrow / lend / PT-loop / fixed-rate aggregation. Each source keeps its last good result, so one upstream outage
// shows up in `errors` while its previous rows keep being served.
import { swr } from '../../lib/cache.js';
import { fetchJson } from '../../lib/http.js';
import { errMsg, log } from '../../lib/log.js';
import type { BorrowRow, LendRow, RatesPayload } from '../../types.js';
import { aave } from './aave.js';
import { fluid } from './fluid.js';
import { morpho, morphoVaults } from './morpho.js';
import { ptLoops } from './pendle.js';
import { spark } from './spark.js';
import { fixedRates } from './tenor.js';

type CoreRow = BorrowRow | LendRow;
const SOURCES: Record<string, () => Promise<CoreRow[]>> = {
  Aave: aave, Morpho: morpho, 'Morpho vaults': morphoVaults, Spark: spark, Fluid: fluid,
};

const last: Record<string, CoreRow[]> = {}, errors: Record<string, string> = {};
let ethUsd: number | null = null;

async function loadPrice() {
  try { ethUsd = (await fetchJson<{ coins: Record<string, { price: number }> }>('https://coins.llama.fi/prices/current/coingecko:ethereum')).coins['coingecko:ethereum']?.price ?? ethUsd; }
  catch (e) { log.warn('eth price failed', { error: errMsg(e) }); }
}

async function build() {
  const loads = Object.entries(SOURCES).map(async ([name, fn]) => {
    const t0 = Date.now();
    try { last[name] = await fn(); delete errors[name]; log.debug('source ok', { source: name, rows: last[name].length, ms: Date.now() - t0 }); }
    catch (e) { errors[name] = errMsg(e); log.warn('source failed', { source: name, error: errors[name], ms: Date.now() - t0 }); }
  });
  await Promise.all([...loads, loadPrice()]);

  const all = Object.values(last).flat();
  return {
    updatedAt: new Date().toISOString(), ethUsd, errors: { ...errors },
    rates: all.filter((r): r is BorrowRow => !r.side).sort((a, b) => a.apy - b.apy),
    lend: all.filter((r): r is LendRow => r.side === 'lend').sort((a, b) => b.apy - a.apy),
  };
}

const core = swr('rates', 60_000, build);
const pt = swr('rates:pt', 60_000, async () =>
  (await ptLoops()).sort((a, b) => (b.fixedApy - b.apy) - (a.fixedApy - a.apy)));
const fixed = swr('rates:fixed', 60_000, async () =>
  (await fixedRates()).sort((a, b) => a.maturesAt - b.maturesAt));

export const ratesCache = {
  warm() { core.warm(); pt.warm(); fixed.warm(); },
  async get() {
    // Start all three even when the HTTP app is used without startup warm-up.
    pt.read();
    fixed.read();
    const result = await core.get();
    const base: Partial<RatesPayload> = result.value; // older disk snapshots also contain PT and fixed
    const loops = pt.read(), terms = fixed.read();
    const value: RatesPayload = {
      ...result.value, errors: { ...result.value.errors },
      pt: loops?.value ?? base.pt ?? [], fixed: terms?.value ?? base.fixed ?? [],
    };
    const pending: ('pt' | 'fixed')[] = [];
    for (const [key, name, ready, status] of [
      ['pt', 'Pendle PT', loops, pt.status()],
      ['fixed', 'Tenor fixed', terms, fixed.status()],
    ] as const) {
      if (status.lastError) value.errors[name] = status.lastError;
      else delete value.errors[name];
      if (!ready && status.refreshing) pending.push(key);
    }
    if (pending.length) value.pending = pending;
    return { ...result, value };
  },
};
