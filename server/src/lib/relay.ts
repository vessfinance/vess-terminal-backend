import type { Context } from 'hono';
import { config } from '../config.js';
import { errMsg, log } from './log.js';
import { ttlMap } from './cache.js';

const catalog = ttlMap<{ status: number; body: string }>(config.CATALOG_TTL_MS);

// Never retry a signed request. Each caller supplies only its allowlisted headers.
export async function relay(
  c: Context,
  venue: string,
  url: string,
  headers: Record<string, string>,
  body?: string,
  cacheable = false,
) {
  const reply = (status: number, text: string) => {
    c.header(
      'cache-control',
      cacheable && status === 200
        ? `public, max-age=0, s-maxage=${Math.floor(config.CATALOG_TTL_MS / 1000)}, stale-while-revalidate=120`
        : 'no-store',
    );
    return c.body(text, status as 200, { 'content-type': 'application/json' });
  };
  const hit = cacheable && catalog.get(url);
  if (hit) return reply(hit.status, hit.body);
  try {
    if (body) headers['content-type'] = 'application/json';
    const r = await fetch(url, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: { accept: 'application/json', 'user-agent': 'vess-server', ...headers },
      body,
      signal: AbortSignal.timeout(config.RELAY_TIMEOUT_MS),
    });
    const text = await r.text(),
      ra = r.headers.get('retry-after');
    if (ra) c.header('retry-after', ra);
    if (cacheable && r.ok) catalog.set(url, { status: r.status, body: text });
    return reply(r.status, text);
  } catch (e) {
    const timeout = e instanceof Error && e.name === 'TimeoutError';
    log.warn('relay failed', { venue, error: errMsg(e) });
    return c.json(
      { error: { code: timeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM', message: `Could not reach ${venue}.` } },
      timeout ? 504 : 502,
    );
  }
}
