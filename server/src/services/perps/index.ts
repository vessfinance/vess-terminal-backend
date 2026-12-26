import { validated, perpSchema } from '../../lib/marketSchemas.js';
import { config } from '../../config.js';
// Every perp market on six venues, normalized so the frontend can compare them. A failing venue keeps
// its last rows, and is reported in `errors` once those are missing or over 5 minutes old.
import { swr, timed } from '../../lib/cache.js';
import { errMsg, log } from '../../lib/log.js';
import type { PerpRow, PerpsPayload, Venue } from '../../types.js';
import { aster, dydx, lighter } from './books.js';
import type { Categories } from './common.js';
import { gmx } from './gmx.js';
import { gtrade } from './gtrade.js';
import { hyperliquid } from './hyperliquid.js';

const TOO_OLD = 5 * 60_000;
const goodAt: Partial<Record<Venue, number>> = {};

async function build(): Promise<PerpsPayload> {
  const errors: PerpsPayload['errors'] = {},
    down = new Set<Venue>(),
    previous = perpsCache.peek();
  const safe = async <T>(v: Venue, p: Promise<T>, empty: T): Promise<T> => {
    try {
      const result = await timed(v, p);
      goodAt[v] = Date.now();
      return result;
    } catch (e) {
      const error = errMsg(e);
      down.add(v);
      goodAt[v] ??= previous?.rows.some((r) => r.v === v) ? previous.at : 0; // a restart starts from the saved rows
      if (Date.now() - goodAt[v] > TOO_OLD) errors[v] = error;
      log.warn('venue failed', { venue: v, error });
      return empty;
    }
  };
  const cats: Categories = {};
  const [gt, hl, gm, li, as, dy] = await Promise.all([
    safe('gtrade', gtrade(), []),
    safe('hl', hyperliquid(cats), []),
    safe('gmx', gmx(cats), { rows: [], all: {} }),
    safe('lighter', lighter(cats), []),
    safe('aster', aster(cats), []),
    safe('dydx', dydx(cats), []),
  ]);
  for (const r of gt) if (!cats[r.s] || r.c !== 'crypto') cats[r.s] = r.c;
  const rows: PerpRow[] = validated(perpSchema, [...hl, ...gm.rows, ...gt, ...li, ...as, ...dy]);
  for (const row of rows) if (row.v !== 'gtrade' && cats[row.s]) row.c = cats[row.s]!;
  for (const r of rows)
    for (const k of ['ch', 'vol', 'oi', 'fl', 'fs'] as const) if (r[k] != null && !Number.isFinite(r[k])) r[k] = null;
  if (!rows.length) throw new Error('every perp venue failed'); // don't replace good cached data with nothing
  // Preserve market identity for account lookups when a venue drops out of this
  // refresh. A venue whose rows are too old must remain visibly flagged in the response.
  if (previous) {
    for (const row of previous.rows) if (down.has(row.v)) rows.push(row);
  }
  return { at: Date.now(), errors, rows, gmxAll: down.has('gmx') && previous ? previous.gmxAll : gm.all };
}

/** Fresh for 15 s; up to 5 min stale while a refresh runs. */
export const perpsCache = swr('perps', config.PERPS_TTL_MS, build, 5 * 60_000);
