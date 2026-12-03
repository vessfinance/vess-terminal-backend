// Fixed-window rate limit per client IP, as Hono middleware.
// ponytail: in-memory, so limits are per instance. With several replicas, move the counters to Redis (or the edge).
import type { Context, MiddlewareHandler } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { config } from '../config.js';

export function clientIp(c: Context): string {
  if (config.TRUST_PROXY) { const f = c.req.header('x-forwarded-for'); if (f) return f.split(',')[0]!.trim(); }
  try { return getConnInfo(c).remote.address ?? 'unknown'; } catch { return 'unknown'; }
}

export function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return {
    /** true if allowed; otherwise the seconds until the window resets */
    take(key: string, now = Date.now()): true | number {
      let h = hits.get(key);
      if (!h || h.reset <= now) {
        if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k); // sweep expired
        h = { n: 0, reset: now + windowMs }; hits.set(key, h);
      }
      return ++h.n <= max ? true : Math.ceil((h.reset - now) / 1000);
    },
  };
}

export function rateLimit(name: string, max: number, windowMs: number): MiddlewareHandler {
  const l = limiter(max, windowMs);
  return async (c, next) => {
    const r = l.take(`${name}:${clientIp(c)}`);
    if (r !== true) {
      c.header('retry-after', String(r));
      return c.json({ error: { code: 'RATE_LIMITED', message: `Too many requests. Try again in ${r}s.` } }, 429);
    }
    await next();
  };
}
