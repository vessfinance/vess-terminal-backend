// Hyperliquid: the main perp dex plus every USDC-margined HIP-3 (builder-deployed) dex, e.g. xyz's stocks and gold.
// Funding is hourly (positive = longs pay). HIP-3 asset id = 100000 + dex index × 10000 + index in that dex.
import { mapLimit } from '../../lib/http.js';
import type { PerpRow } from '../../types.js';
import { type Categories, getJson, HOURS_PER_YEAR, norm, tradfiCat } from './common.js';

const INFO = 'https://api.hyperliquid.xyz/info';
interface Universe {
  name: string;
  szDecimals: number;
  maxLeverage: number;
  onlyIsolated?: boolean;
  isDelisted?: boolean;
  deployerFeeScale?: string;
  growthMode?: string;
}
interface Ctx {
  funding: string;
  openInterest: string;
  prevDayPx: string;
  dayNtlVlm: string;
  markPx: string | null;
}

// Keep original dex indices for HIP-3 asset IDs. Refresh the collateral registry
// separately so unsupported non-USDC dexes never consume the price feed budget.
let registry: { at: number; entries: { dex: string; k: number }[] } | undefined;
async function supportedDexes() {
  if (registry && Date.now() - registry.at < 600000) return registry.entries;
  const [dexes, metas] = await Promise.all([
    getJson<({ name: string } | null)[]>(INFO, { type: 'perpDexs' }),
    getJson<{ collateralToken: number }[]>(INFO, { type: 'allPerpMetas' }),
  ]);
  if (!Array.isArray(dexes) || !Array.isArray(metas) || !dexes.length || dexes.length !== metas.length)
    throw Error('Invalid Hyperliquid registry');
  const entries = dexes.flatMap((d, k) => (!k || metas[k]?.collateralToken === 0 ? [{ dex: d?.name ?? '', k }] : []));
  registry = { at: Date.now(), entries };
  return entries;
}
export async function hyperliquid(cats: Categories): Promise<PerpRow[]> {
  const entries = await supportedDexes();
  const out: PerpRow[] = [];
  await mapLimit(entries, 3, async ({ dex, k }) => {
    const [meta, ctx] = await getJson<[{ universe: Universe[]; collateralToken?: number }, Ctx[]]>(
      INFO,
      dex ? { type: 'metaAndAssetCtxs', dex } : { type: 'metaAndAssetCtxs' },
    );
    if (dex && meta.collateralToken !== 0) return; // only USDC-margined dexes (the ones Vess can fund)
    meta.universe.forEach((u, i) => {
      const x = ctx[i];
      if (u.isDelisted || !x?.markPx) return;
      const raw = dex ? u.name.split(':')[1]! : u.name,
        s = norm(raw),
        f = +x.funding,
        px = +x.markPx;
      out.push({
        v: 'hl',
        dex,
        id: u.name,
        a: dex ? 100000 + k * 10000 + i : i,
        s,
        n: raw,
        deployerFeeScale: u.deployerFeeScale,
        growthMode: u.growthMode,
        c: dex ? tradfiCat(s, cats) : cats[s] && cats[s] !== 'crypto' ? cats[s] : 'crypto',
        px,
        ch: +x.prevDayPx ? px / +x.prevDayPx - 1 : null,
        vol: +x.dayNtlVlm,
        oi: +x.openInterest * px,
        fl: f * HOURS_PER_YEAR,
        fs: -f * HOURS_PER_YEAR,
        lev: u.maxLeverage,
        sz: u.szDecimals,
        iso: !!u.onlyIsolated,
      });
    });
  });
  return out;
}
