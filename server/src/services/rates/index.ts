import { coreSchema, ptSchema, ptMarketSchema, fixedSchema, validated } from '../../lib/marketSchemas.js';
import { config } from '../../config.js';
// Borrow / lend / PT-loop / fixed-rate aggregation. Each source keeps its last good result, so one upstream outage
// shows up in `errors` while its previous rows keep being served.
import { swr, timed } from '../../lib/cache.js';
import { fetchJson } from '../../lib/http.js';
import { errMsg, log } from '../../lib/log.js';
import type { BorrowRow, LendRow, RatesPayload } from '../../types.js';
import { BORROW, COLLATERAL, DOLLARS } from './common.js';
import { merklCache, withMerkl } from './merkl.js';
import { aave } from './aave.js';
import { aave4 } from './aave4.js';
import { compound } from './compound.js';
import { curve } from './curve.js';
import { euler } from './euler.js';
import { fluid } from './fluid.js';
import { liquity } from './liquity.js';
import { lista } from './lista.js';
import { morpho, morphoVaults } from './morpho.js';
import { ptLoops } from './pendle.js';
import { ptMarkets } from './pendleMarkets.js';
import { spark } from './spark.js';
import { fixedRates } from './tenor.js';
import { markTradable } from './tradable.js';
import { venus } from './venus.js';
import { ownYield, yieldCache } from './yields.js';

type CoreRow = BorrowRow | LendRow;
const SOURCES: Record<string, () => Promise<CoreRow[]>> = {
  Aave: aave,
  'Aave v4': aave4,
  Morpho: morpho,
  'Morpho vaults': morphoVaults,
  Spark: spark,
  Fluid: fluid,
  Compound: compound,
  Venus: venus,
  Lista: lista,
  Curve: curve,
  Liquity: liquity,
  Euler: euler,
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

// Compound, Spark and Euler are read on-chain, without prices. The other sources know what the same tokens are worth, and until
// then their amounts are in tokens.
const PRICELESS = new Set(['Compound', 'Spark', 'Euler']);
const nameOf = (symbol: string) => symbol.replace(/^WETH$/, 'ETH').toLowerCase();
export function withPrices(all: CoreRow[], eth: number | null): CoreRow[] {
  const known = new Map<string, number>(eth ? [['eth', eth]] : []);
  for (const r of all)
    for (const t of [r.asset, r.side ? null : r.collateral])
      if (t?.usd && !known.has(nameOf(t.symbol))) known.set(nameOf(t.symbol), t.usd);
  const priced = <T extends CoreRow['asset']>(t: T): T => (t.usd ? t : { ...t, usd: known.get(nameOf(t.symbol)) });
  return all.flatMap((r): CoreRow[] => {
    const asset = priced(r.asset),
      scale = PRICELESS.has(r.protocol) ? (asset.usd ?? (DOLLARS.test(asset.symbol) ? 1 : 0)) : 1;
    if (!scale) return [];
    const usd = (n: number | null) => (n == null ? null : n * scale);
    if (r.side) return [{ ...r, asset, liquidityUsd: usd(r.liquidityUsd), tvlUsd: usd(r.tvlUsd), roomUsd: usd(r.roomUsd) }];
    const collateral = priced(r.collateral);
    // A loan cannot be sized without knowing what backs it.
    return collateral.usd ? [{ ...r, asset, collateral, liquidityUsd: usd(r.liquidityUsd) }] : [];
  });
}

// Rates do not wait for yields once some are known, and only briefly the first time.
const firstYields = () =>
  yieldCache.peek() ? yieldCache.read() : Promise.race([yieldCache.get().catch(() => null), new Promise((r) => setTimeout(r, 6000).unref())]);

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
  await Promise.all([...loads, loadPrice(), firstYields()]);

  const all = Object.values(last).flat();
  if (!all.some((row) => !row.side) || Object.keys(errors).length === Object.keys(SOURCES).length)
    throw Error('Core rates unavailable');
  const rows = withPrices(all, ethUsd);
  const loans = rows
    .filter((r): r is BorrowRow => !r.side)
    .map((r) => {
      const earns = ownYield(r.collateral.symbol);
      return earns ? { ...r, colApy: r.colApy + earns, colYield: earns } : r;
    })
    .sort((a, b) => a.apy - b.apy);
  return {
    updatedAt: new Date().toISOString(),
    ethUsd,
    errors: { ...errors },
    rates: loans.filter((r) => COLLATERAL.test(r.collateral.symbol) && BORROW.test(r.asset.symbol)),
    loans,
    lend: rows.filter((r): r is LendRow => r.side === 'lend').sort((a, b) => b.apy - a.apy),
  };
}

const core = swr('rates', config.RATES_TTL_MS, build);
const pt = swr('rates:pt', config.RATES_TTL_MS, async () =>
  validated(ptSchema, await timed('Pendle PT', ptLoops())).sort((a, b) => b.fixedApy - b.apy - (a.fixedApy - a.apy)),
);
const pts = swr('rates:pts', config.RATES_TTL_MS, async () => validated(ptMarketSchema, await timed('Pendle markets', ptMarkets())));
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
    pts.read();
    fixed.read();
  },
  warm() {
    core.warm();
    merklCache.read();
    pt.warm();
    pts.warm();
    fixed.warm();
  },
  async get() {
    // Start optional feeds even when the HTTP app is used without startup warm-up.
    merklCache.read();
    pt.read();
    pts.read();
    fixed.read();
    const result = await core.get();
    const base: Partial<RatesPayload> = result.value; // older disk snapshots also contain PT and fixed
    const loops = pt.read(),
      held = pts.read(),
      terms = fixed.read();
    const value: RatesPayload = {
      ...result.value,
      loans: result.value.loans ?? result.value.rates, // snapshots written before `loans` existed
      errors: { ...result.value.errors },
      pt: loops?.value ?? base.pt ?? [],
      pts: held?.value ?? base.pts ?? [],
      fixed: terms?.value ?? base.fixed ?? [],
    };
    const incentives = merklCache.read();
    if (incentives && !incentives.expired) {
      value.rates = withMerkl(value.rates, incentives.value);
      value.loans = withMerkl(value.loans, incentives.value);
      value.lend = withMerkl(value.lend, incentives.value);
    }
    value.loans = markTradable(value.loans);
    const pending: NonNullable<RatesPayload['pending']> = [];
    for (const [key, name, ready, status] of [
      ['pt', 'Pendle PT', loops, pt.status()],
      ['pts', 'Pendle markets', held, pts.status()],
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
