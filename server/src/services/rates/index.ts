import { coreSchema, ptSchema, fixedSchema, validated } from '../../lib/marketSchemas.js';
import { config } from '../../config.js';
// Borrow / lend / PT-loop / fixed-rate aggregation. Each source keeps its last good result, so one upstream outage
// shows up in `errors` while its previous rows keep being served.
import { swr, timed } from '../../lib/cache.js';
import { fetchJson } from '../../lib/http.js';
import { errMsg, log } from '../../lib/log.js';
import type { BorrowRow, LendRow, RatesPayload } from '../../types.js';
import { merklCache, withMerkl } from './merkl.js';
import { aave } from './aave.js';
import { fluid } from './fluid.js';
import { morpho, morphoVaults } from './morpho.js';
import { ptLoops } from './pendle.js';
import { spark } from './spark.js';
import { fixedRates } from './tenor.js';

type CoreRow = BorrowRow | LendRow;
const SOURCES: Record<string, () => Promise<CoreRow[]>> = {
  Aave: aave,
  Morpho: morpho,
  'Morpho vaults': morphoVaults,
  Spark: spark,
  Fluid: fluid,
};

const last: Record<string, CoreRow[]> = {},
  errors: Record<string, string> = {};
let ethUsd: number | null = null;

async function loadPrice() {
  try {
    ethUsd =
      (
        await fetchJson<{ coins: Record<string, { price: number }> }>(
          'https://coins.llama.fi/prices/current/coingecko:ethereum',
        )
      ).coins['coingecko:ethereum']?.price ?? ethUsd;
  } catch (e) {
    log.warn('eth price failed', { error: errMsg(e) });
  }
}

async function build() {
  const loads = Object.entries(SOURCES).map(async ([name, fn]) => {
    const t0 = Date.now();
    try {
      const rows = validated(coreSchema, await timed(name, fn()));
      if ((!rows.length && last[name]?.length) || rows.some((row) => !Number.isFinite(row.apy)))
        throw Error('No valid rates');
      last[name] = rows;
      delete errors[name];
      log.debug('source ok', { source: name, rows: last[name].length, ms: Date.now() - t0 });
    } catch (e) {
      errors[name] = errMsg(e);
      log.warn('source failed', { source: name, error: errors[name], ms: Date.now() - t0 });
    }
  });
  await Promise.all([...loads, loadPrice()]);

  const all = Object.values(last).flat();
  if (!all.some((row) => !row.side) || Object.keys(errors).length === Object.keys(SOURCES).length)
    throw Error('Core rates unavailable');
  return {
    updatedAt: new Date().toISOString(),
    ethUsd,
    errors: { ...errors },
    rates: all.filter((r): r is BorrowRow => !r.side).sort((a, b) => a.apy - b.apy),
    lend: all.filter((r): r is LendRow => r.side === 'lend').sort((a, b) => b.apy - a.apy),
  };
}

const core = swr('rates', config.RATES_TTL_MS, build);
const pt = swr('rates:pt', config.RATES_TTL_MS, async () =>
  validated(ptSchema, await timed('Pendle PT', ptLoops())).sort((a, b) => b.fixedApy - b.apy - (a.fixedApy - a.apy)),
);
const fixed = swr('rates:fixed', config.RATES_TTL_MS, async () =>
  validated(fixedSchema, await timed('Tenor fixed', fixedRates())).sort((a, b) => a.maturesAt - b.maturesAt),
);

export const ratesCache = {
  ready() {
    return !!core.peek()?.rates?.length;
  },
  refreshDue() {
    core.read();
    merklCache.read();
    pt.read();
    fixed.read();
  },
  warm() {
    core.warm();
    merklCache.read();
    pt.warm();
    fixed.warm();
  },
  async get() {
    // Start optional feeds even when the HTTP app is used without startup warm-up.
    merklCache.read();
    pt.read();
    fixed.read();
    const result = await core.get();
    const base: Partial<RatesPayload> = result.value; // older disk snapshots also contain PT and fixed
    const loops = pt.read(),
      terms = fixed.read();
    const value: RatesPayload = {
      ...result.value,
      errors: { ...result.value.errors },
      pt: loops?.value ?? base.pt ?? [],
      fixed: terms?.value ?? base.fixed ?? [],
    };
    const incentives = merklCache.read();
    if (incentives && !incentives.expired) {
      value.rates = withMerkl(value.rates, incentives.value);
      value.lend = withMerkl(value.lend, incentives.value);
    }
    const pending: NonNullable<RatesPayload['pending']> = [];
    for (const [key, name, ready, status] of [
      ['pt', 'Pendle PT', loops, pt.status()],
      ['fixed', 'Tenor fixed', terms, fixed.status()],
      ['merkl', 'Merkl', incentives, merklCache.status()],
    ] as const) {
      if (status.lastError) value.errors[name] = status.lastError;
      else if (ready?.expired) value.errors[name] = 'Previous snapshot only';
      else delete value.errors[name];
      if (!ready && status.refreshing) pending.push(key);
    }
    if (pending.length) value.pending = pending;
    return { ...result, value };
  },
};
