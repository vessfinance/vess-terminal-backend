import { describe, expect, it, vi } from 'vitest';
import { swr, ttlMap } from '../src/lib/cache.js';
import { mapLimit } from '../src/lib/http.js';
import { limiter } from '../src/lib/rateLimit.js';

describe('swr cache', () => {
  it('shares one in-flight load, then serves from memory', async () => {
    const load = vi.fn(async () => 42);
    const c = swr('t1', 1000, load);
    const [a, b] = await Promise.all([c.get(), c.get()]);
    expect(a.value).toBe(42); expect(b.value).toBe(42); expect(load).toHaveBeenCalledTimes(1);
    await c.get(); expect(load).toHaveBeenCalledTimes(1);
  });
  it('serves stale data immediately and refreshes in the background', async () => {
    let n = 0; const c = swr('t2', 0, async () => ++n);
    expect((await c.get()).value).toBe(1);
    const r = await c.get(); // stale: old value now, refresh started
    expect(r).toMatchObject({ value: 1, stale: true });
    await new Promise(r => setTimeout(r, 0));
    expect((await c.get()).value).toBe(2);
  });
  it('keeps the last good value when a refresh fails', async () => {
    let fail = false; const c = swr('t3', 0, async () => { if (fail) throw new Error('down'); return 'ok'; });
    await c.get(); fail = true;
    expect((await c.get()).value).toBe('ok');
    await new Promise(r => setTimeout(r, 0));
    expect(c.status().lastError).toBe('down');
    expect((await c.get()).value).toBe('ok');
  });
  it('surfaces the error when there is nothing to serve', async () => {
    await expect(swr('t4', 1000, async () => { throw new Error('boom'); }).get()).rejects.toThrow('boom');
  });
  it('retries optional feeds after the cooldown even if the loader threw synchronously', async () => {
    vi.useFakeTimers();
    try {
      const load = vi.fn(async () => 42).mockImplementationOnce(() => { throw new Error('down'); });
      const cache = swr('optional', 60_000, load);
      expect(cache.read()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(29_999);
      expect(cache.status()).toMatchObject({ refreshing: false, lastError: 'down' });
      expect(cache.read()).toBeUndefined();
      expect(load).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(cache.read()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(0);
      expect(cache.read()?.value).toBe(42);
      expect(cache.status().lastError).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});

describe('ttlMap', () => {
  it('expires and stays bounded', () => {
    const m = ttlMap<number>(-1, 2); m.set('a', 1); expect(m.get('a')).toBeUndefined();
    const b = ttlMap<number>(1e6, 2); b.set('a', 1); b.set('b', 2); b.set('c', 3);
    expect([b.get('a'), b.get('b'), b.get('c')]).toEqual([undefined, 2, 3]);
  });
});

describe('rate limiter', () => {
  it('allows max per window, then reports seconds to wait', () => {
    const l = limiter(2, 60_000);
    expect(l.take('ip', 0)).toBe(true); expect(l.take('ip', 0)).toBe(true); expect(l.take('ip', 1000)).toBe(59);
    expect(l.take('other', 1000)).toBe(true);
    expect(l.take('ip', 60_001)).toBe(true); // new window
  });
});

describe('mapLimit', () => {
  it('keeps order and never exceeds the limit', async () => {
    let live = 0, peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6], 2, async x => { live++; peak = Math.max(peak, live); await new Promise(r => setTimeout(r, 5)); live--; return x * 10; });
    expect(out).toEqual([10, 20, 30, 40, 50, 60]); expect(peak).toBe(2);
  });
});

it('gives up on a refresh that never answers', async () => {
  const { limited } = await import('../src/lib/cache.js');
  await expect(limited(new Promise(() => {}), 'perps', 5)).rejects.toThrow('perps refresh timed out');
  expect(await limited(Promise.resolve(1), 'perps', 5)).toBe(1);
});

it('waits for new data when what it has is too old, and keeps the old data if that fails', async () => {
  const { swr } = await import('../src/lib/cache.js');
  let n = 0;
  const cache = swr('fresh-test', 1000, async () => {
    if (++n === 3) throw Error('down');
    return n;
  });
  expect((await cache.fresh(60_000)).value).toBe(1);
  expect((await cache.fresh(60_000)).value).toBe(1);
  expect((await cache.fresh(0)).value).toBe(2);
  expect((await cache.fresh(0)).value).toBe(2);
});
