// Every perp market on six venues, normalized so the frontend can compare them. A failing venue is reported in
// `errors` and left out; the others are still served.
import { swr } from '../../lib/cache.js';
import { errMsg, log } from '../../lib/log.js';
import type { PerpRow, PerpsPayload, Venue } from '../../types.js';
import { aster, dydx, lighter } from './books.js';
import type { Categories } from './common.js';
import { gmx } from './gmx.js';
import { gtrade } from './gtrade.js';
import { hyperliquid } from './hyperliquid.js';

async function build(): Promise<PerpsPayload> {
  const errors: PerpsPayload['errors'] = {};
  const safe = async <T>(v: Venue, p: Promise<T>, empty: T): Promise<T> => {
    try { return await p; } catch (e) { errors[v] = errMsg(e); log.warn('venue failed', { venue: v, error: errors[v] }); return empty; }
  };
  // gTrade first: its pair groups give the other venues' TradFi names a category
  const gt = await safe('gtrade', gtrade(), []);
  const cats: Categories = {};
  for (const r of gt) if (!cats[r.s] || r.c !== 'crypto') cats[r.s] = r.c;
  const [hl, gm, li, as, dy] = await Promise.all([
    safe('hl', hyperliquid(cats), []), safe('gmx', gmx(cats), { rows: [], all: {} }),
    safe('lighter', lighter(cats), []), safe('aster', aster(cats), []), safe('dydx', dydx(cats), []),
  ]);
  const rows: PerpRow[] = [...hl, ...gm.rows, ...gt, ...li, ...as, ...dy].filter(r => Number.isFinite(r.px) && r.px > 0);
  for (const r of rows) for (const k of ['ch', 'vol', 'oi', 'fl', 'fs'] as const) if (r[k] != null && !Number.isFinite(r[k])) r[k] = null;
  if (!rows.length) throw new Error('every perp venue failed'); // don't replace good cached data with nothing
  return { at: Date.now(), errors, rows, gmxAll: gm.all };
}

/** Fresh for 15 s; up to 5 min stale while a refresh runs. */
export const perpsCache = swr('perps', 15_000, build, 5 * 60_000);
