// Stale-while-revalidate cache for expensive aggregations.
// Fresh → served from memory. Stale (up to maxStaleMs) → served immediately while one background refresh runs.
// On refresh failure keep the last good value, including beyond maxStaleMs. Empty → callers wait for the refresh. Concurrent misses share one upstream fetch (single-flight).
// Each cache is also snapshotted to disk (CACHE_DIR), so a restart serves the last data at once and refreshes behind it
// instead of making the first visitors wait on every upstream API.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.js';
import { errMsg, log } from './log.js';

export interface CacheStatus {
  name: string;
  durationMs: number | null;
  ageMs: number | null;
  refreshing: boolean;
  lastError: string | null;
}
interface Cached<T> {
  value: T;
  ageMs: number;
  stale: boolean;
  expired?: boolean;
}
export interface Swr<T> {
  get(): Promise<Cached<T>>;
  /** Like get(), but waits for a refresh when the value is older than maxMs. */
  fresh(maxMs: number): Promise<Cached<T>>;
  read(): Cached<T> | undefined;
  status(): CacheStatus;
  peek(): T | undefined;
  warm(): void;
}

export const sourceDurations: Record<string, number> = {};
export async function timed<T>(name: string, task: Promise<T>): Promise<T> {
  const started = performance.now();
  try {
    return await task;
  } finally {
    sourceDurations[name] = Math.round(performance.now() - started);
  }
}
const registry: Swr<unknown>[] = [];
export const cacheStatuses = () => registry.map((c) => c.status());

const DISK_MAX_AGE = 24 * 3600_000; // older snapshots are ignored
const file = (name: string) =>
  config.NODE_ENV !== 'test' && config.CACHE_DIR && join(config.CACHE_DIR, name.replace(/[^\w-]/g, '_') + '.json');
function readSnapshot<T>(name: string): { at: number; value: T } | null {
  const f = file(name);
  if (!f) return null;
  try {
    const s = JSON.parse(readFileSync(f, 'utf8'));
    return Date.now() - s.at < DISK_MAX_AGE ? s : null;
  } catch {
    return null;
  }
}
function writeSnapshot(name: string, at: number, value: unknown) {
  const f = file(name);
  if (!f) return;
  try {
    mkdirSync(config.CACHE_DIR!, { recursive: true });
    writeFileSync(f + '.tmp', JSON.stringify({ at, value }));
    renameSync(f + '.tmp', f);
  } catch (e) {
    // rename = never a half-written file
    log.warn('cache snapshot failed', { cache: name, error: errMsg(e) });
  }
}

// A laptop that sleeps mid-request can leave a fetch that never settles. Without a limit that one
// refresh would block every later one, and the cache would serve the same data for days.
const LOAD_LIMIT_MS = 90_000;
export function limited<T>(task: Promise<T>, name: string, ms = LOAD_LIMIT_MS): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    task,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error(name + ' refresh timed out')), ms);
      timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
}

export function swr<T>(name: string, ttlMs: number, load: () => Promise<T>, maxStaleMs = 10 * 60_000): Swr<T> {
  const snap = config.NODE_ENV === 'test' ? null : readSnapshot<T>(name);
  let value: T | undefined = snap?.value,
    at = snap?.at ?? 0,
    inflight: Promise<T> | null = null,
    lastError: string | null = null,
    savedAt = 0;

  let retryAt = 0,
    durationMs: number | null = null;
  const refresh = (): Promise<T> =>
    (inflight ??= Promise.resolve().then(async () => {
      const t0 = Date.now();
      try {
        const v = await limited(load(), name);
        value = v;
        at = Date.now();
        lastError = null;
        retryAt = 0;
        log.debug('cache refreshed', { cache: name, ms: at - t0 });
        if (at - savedAt > 60_000) {
          const timestamp = (savedAt = at);
          setImmediate(() => writeSnapshot(name, timestamp, v));
        }
        return v;
      } catch (e) {
        retryAt = Date.now() + Math.min(ttlMs, 30_000);
        lastError = errMsg(e);
        log.warn('cache refresh failed', { cache: name, error: lastError });
        throw e;
      } finally {
        durationMs = Date.now() - t0;
        inflight = null;
      }
    }));

  const c: Swr<T> = {
    // Optional feeds can join a later response. Don't block on a miss or retry on every poll.
    read() {
      const age = Date.now() - at;
      if (value !== undefined && age < ttlMs) return { value, ageMs: age, stale: false };
      if (!inflight && Date.now() >= retryAt) c.warm();
      if (value !== undefined) return { value, ageMs: age, stale: true, expired: age >= maxStaleMs };
    },
    async get() {
      const cached = c.read();
      if (cached) return cached;
      const v = await refresh();
      return { value: v, ageMs: 0, stale: false };
    },
    async fresh(maxMs) {
      if (value !== undefined && Date.now() - at < maxMs) return c.get();
      if (!inflight && Date.now() < retryAt) return c.get();
      try {
        await refresh();
      } catch (e) {
        if (value === undefined) throw e;
      }
      return c.get();
    },
    peek: () => value,
    status: () => ({ name, durationMs, ageMs: at ? Date.now() - at : null, refreshing: !!inflight, lastError }),
    warm: () => {
      refresh().catch(() => {});
    },
  };
  registry.push(c as Swr<unknown>);
  return c;
}

/** Small TTL map for keyed responses (relay catalog GETs). Bounded so it can't grow without limit. */
export function ttlMap<V>(ttlMs: number, max = 500) {
  const m = new Map<string, { v: V; exp: number }>();
  return {
    get(k: string) {
      const e = m.get(k);
      if (!e) return undefined;
      if (e.exp < Date.now()) {
        m.delete(k);
        return undefined;
      }
      return e.v;
    },
    set(k: string, v: V) {
      if (m.size >= max) m.delete(m.keys().next().value!);
      m.set(k, { v, exp: Date.now() + ttlMs });
    },
  };
}
