import { config } from '../../config.js';
import { swr } from '../../lib/cache.js';
import type { OptionRow, OptionsIndex } from '../../types.js';
import { deriveChains } from './venues.js';
import { ryskCache } from './rysk.js';

let firstChains: OptionRow[] = [];
const deriveCache = swr('options:derive', config.DERIVE_TTL_MS, async () => {
  try {
    return await deriveChains(rows => { firstChains = rows; });
  } finally {
    firstChains = [];
  }
}, 30 * 60_000);

export function warmOptions() {
  deriveCache.warm();
  ryskCache.warm();
}

interface Ladder {
  count: number;
  rows: OptionRow[];
  byU: Map<string, OptionRow[]>;
  index: OptionsIndex;
  nextExpiry: number;
}
let ladder: Ladder | undefined;

export function optionsSnapshot() {
  const cached = deriveCache.read();
  const rows = cached?.value ?? firstChains;
  const { lastError } = deriveCache.status();
  const errors: OptionsIndex['errors'] = {};
  // One failed refresh is not an outage. The last contracts are served, and prices come from the live stream.
  if (!cached || cached.expired) errors.derive = lastError ?? 'still loading';

  const now = Date.now() / 1000;
  if (!ladder || ladder.rows !== rows || ladder.count !== rows.length || ladder.nextExpiry <= now) {
    const byU = new Map<string, OptionRow[]>();
    let nextExpiry = Infinity;
    for (const row of rows) {
      if (row.v !== 'derive' || row.exp <= now || row.k <= 0) continue;
      nextExpiry = Math.min(nextExpiry, row.exp);
      if (!byU.has(row.u)) byU.set(row.u, []);
      byU.get(row.u)!.push(row);
    }
    const underlyings: OptionsIndex['underlyings'] = [];
    for (const [u, contracts] of byU) {
      underlyings.push({
        u, idx: contracts.find(r => r.idx)?.idx ?? null, venues: ['derive'], contracts: contracts.length,
        expiries: [...new Set(contracts.map(r => r.exp))].sort((a, b) => a - b),
      });
    }
    underlyings.sort((a, b) => b.contracts - a.contracts);
    ladder = { rows, count: rows.length, byU, nextExpiry, index: { at: Date.now() - (cached?.ageMs ?? 0), errors, underlyings } };
  }
  return { ...ladder.index, errors, byU: ladder.byU };
}
