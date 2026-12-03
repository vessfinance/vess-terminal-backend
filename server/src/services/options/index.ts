// Options aggregation. Each venue has its own cache (Derive needs ~70 s to page through its chains under its rate limit),
// so a slow venue never holds up the others: a request waits at most a few seconds for a venue that has no data yet,
// and that venue joins on a later request once its first load lands. Served one underlying at a time.
import { swr, type Swr } from '../../lib/cache.js';
import { errMsg } from '../../lib/log.js';
import type { OptionRow, OptionsIndex, OptVenue } from '../../types.js';
import { aevoChains, callputChains, deriveChains, hypercallChains, paradexChains } from './venues.js';

const VENUES: Record<OptVenue, () => Promise<OptionRow[]>> = { derive: deriveChains, aevo: aevoChains, paradex: paradexChains, hypercall: hypercallChains, callput: callputChains };
const caches = Object.fromEntries(Object.entries(VENUES).map(([v, f]) => [v, swr(`options:${v}`, v === 'derive' ? 90_000 : 30_000, f, 30 * 60_000)])) as Record<OptVenue, Swr<OptionRow[]>>;

const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error('still loading')), ms))]);

export interface OptionsSnapshot { at: number; errors: Partial<Record<OptVenue, string>>; byU: Map<string, OptionRow[]>; index: OptionsIndex }

let memo: { key: string; snap: OptionsSnapshot } | null = null;

export async function optionsSnapshot(): Promise<OptionsSnapshot> {
  const errors: Partial<Record<OptVenue, string>> = {}, parts: OptionRow[][] = [], stamp: number[] = [];
  await Promise.all((Object.keys(caches) as OptVenue[]).map(async v => {
    try { const r = await within(caches[v].get(), 1500); parts.push(r.value); stamp.push(Date.now() - r.ageMs); }
    catch (e) { errors[v] = errMsg(e); }
    const st = caches[v].status(); if (st.lastError) errors[v] = st.lastError;
  }));
  // regroup only when some venue's data changed
  const key = stamp.sort().join(',') + '|' + parts.length;
  if (memo?.key === key) return { ...memo.snap, errors };
  const now = Date.now() / 1000, byU = new Map<string, OptionRow[]>();
  for (const r of parts.flat()) if (r.exp > now && r.k > 0) (byU.get(r.u) ?? byU.set(r.u, []).get(r.u)!).push(r);
  const underlyings = [...byU].map(([u, rows]) => ({
    u, idx: rows.find(r => r.v === 'derive' && r.idx)?.idx ?? rows.find(r => r.idx)?.idx ?? null,
    venues: [...new Set(rows.map(r => r.v))], contracts: rows.length, expiries: [...new Set(rows.map(r => r.exp))].sort((a, b) => a - b),
  })).sort((a, b) => b.venues.length - a.venues.length || b.contracts - a.contracts);
  const at = Date.now(), snap = { at, errors, byU, index: { at, errors, underlyings } };
  memo = { key, snap };
  return snap;
}

export const warmOptions = () => { for (const c of Object.values(caches)) c.warm(); };
