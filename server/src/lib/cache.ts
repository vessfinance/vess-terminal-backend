// Stale-while-revalidate cache for expensive aggregations.
// Fresh → served from memory. Stale (up to maxStaleMs) → served immediately while one background refresh runs.
// Empty or too old → callers wait for the refresh. Concurrent misses share one upstream fetch (single-flight).
// Each cache is also snapshotted to disk (CACHE_DIR), so a restart serves the last data at once and refreshes behind it
// instead of making the first visitors wait on every upstream API.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.js';
import { errMsg, log } from './log.js';

export interface CacheStatus { name: string; ageMs: number | null; refreshing: boolean; lastError: string | null }
export interface Swr<T> { get(): Promise<{ value: T; ageMs: number; stale: boolean }>; status(): CacheStatus; warm(): void }

const registry: Swr<unknown>[] = [];
export const cacheStatuses = () => registry.map(c => c.status());

const DISK_MAX_AGE = 24 * 3600_000; // older snapshots are ignored
const file = (name: string) => config.NODE_ENV !== 'test' && config.CACHE_DIR && join(config.CACHE_DIR, name.replace(/[^\w-]/g, '_') + '.json');
function readSnapshot<T>(name: string): { at: number; value: T } | null {
  const f = file(name); if (!f) return null;
  try { const s = JSON.parse(readFileSync(f, 'utf8')); return Date.now() - s.at < DISK_MAX_AGE ? s : null; } catch { return null; }
}
function writeSnapshot(name: string, at: number, value: unknown) {
  const f = file(name); if (!f) return;
  try { mkdirSync(config.CACHE_DIR!, { recursive: true }); writeFileSync(f + '.tmp', JSON.stringify({ at, value })); renameSync(f + '.tmp', f); } // rename = never a half-written file
  catch (e) { log.warn('cache snapshot failed', { cache: name, error: errMsg(e) }); }
}

export function swr<T>(name: string, ttlMs: number, load: () => Promise<T>, maxStaleMs = 10 * 60_000): Swr<T> {
  const snap = config.NODE_ENV === 'test' ? null : readSnapshot<T>(name);
  let value: T | undefined = snap?.value, at = snap?.at ?? 0, fromDisk = !!snap, inflight: Promise<T> | null = null, lastError: string | null = null, savedAt = 0;

  const refresh = (): Promise<T> => inflight ??= (async () => {
    const t0 = Date.now();
    try {
      const v = await load();
      value = v; at = Date.now(); lastError = null; fromDisk = false;
      log.debug('cache refreshed', { cache: name, ms: at - t0 });
      if (at - savedAt > 60_000) { savedAt = at; setImmediate(() => writeSnapshot(name, at, v)); } // at most once a minute, off the request path
      return v;
    } catch (e) {
      lastError = errMsg(e); log.warn('cache refresh failed', { cache: name, error: lastError });
      throw e;
    } finally { inflight = null; }
  })();

  const c: Swr<T> = {
    async get() {
      const age = Date.now() - at;
      if (value !== undefined && age < ttlMs) return { value, ageMs: age, stale: false };
      // ponytail: background refresh outlives the response on a Node server; on serverless use the platform's waitUntil
      // a snapshot loaded at boot is served whatever its age (<24 h) until the first live refresh replaces it
      if (value !== undefined && (age < maxStaleMs || fromDisk)) { refresh().catch(() => {}); return { value, ageMs: age, stale: true }; }
      const v = await refresh();
      return { value: v, ageMs: 0, stale: false };
    },
    status: () => ({ name, ageMs: at ? Date.now() - at : null, refreshing: !!inflight, lastError }),
    warm: () => { refresh().catch(() => {}); },
  };
  registry.push(c as Swr<unknown>);
  return c;
}

/** Small TTL map for keyed responses (relay catalog GETs). Bounded so it can't grow without limit. */
export function ttlMap<V>(ttlMs: number, max = 500) {
  const m = new Map<string, { v: V; exp: number }>();
  return {
    get(k: string) { const e = m.get(k); if (!e) return undefined; if (e.exp < Date.now()) { m.delete(k); return undefined; } return e.v; },
    set(k: string, v: V) { if (m.size >= max) m.delete(m.keys().next().value!); m.set(k, { v, exp: Date.now() + ttlMs }); },
  };
}
