// /api/tenor?path=/v1/...: relay to Tenor's API (fixed-rate lending/borrowing on Morpho Midnight).
// Tenor sends no CORS headers, so browsers can't call it directly. Only the routes Vess uses are forwarded; the API key
// (if set) is added here and never reaches the browser. Quotes / prepares are rate-limited per client IP because every
// user shares this server's Tenor budget.
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { config } from '../config.js';
import { ttlMap } from '../lib/cache.js';
import { errMsg, log } from '../lib/log.js';
import { rateLimit } from '../lib/rateLimit.js';
import { TENOR_API } from '../services/rates/tenor.js';

const H64 = '0x[0-9a-fA-F]{64}', ADDR = '0x[0-9a-fA-F]{40}';
const GET_ALLOW = [
  /^\/v1\/(chains|tokens|markets)$/,
  new RegExp(`^/v1/markets/${H64}(/(term-structure|maturities))?$`),
  new RegExp(`^/v1/maturities/${H64}(/depth)?$`),
  new RegExp(`^/v1/accounts/${ADDR}/positions(/[\\w-]+)?$`),
  new RegExp(`^/v1/transactions/${H64}$`),
];
const POST_ALLOW = [/^\/v1\/quotes(\/term-structure)?$/, /^\/v1\/(lend|borrow|repay|redeem|resell|manage)\/prepare$/];
const CATALOG = /^\/v1\/(chains|tokens|markets)/; // same for everyone: cacheable
const catalog = ttlMap<{ status: number; body: string }>(20_000);

const bad = (c: Context, code: string, message: string, status: 400 | 413 | 502 | 504) => c.json({ error: { code, message } }, status);

async function forward(c: Context, method: 'GET' | 'POST', path: string, body?: string) {
  const q = new URLSearchParams(c.req.query()); q.delete('path');
  const url = `${TENOR_API}${path}${q.size ? '?' + q : ''}`;
  const cacheable = method === 'GET' && CATALOG.test(path);
  const hit = cacheable ? catalog.get(url) : undefined;
  const reply = (status: number, text: string) => {
    c.header('cache-control', cacheable ? 'public, max-age=0, s-maxage=20, stale-while-revalidate=120' : 'no-store');
    return c.body(text, status as 200, { 'content-type': 'application/json' });
  };
  if (hit) return reply(hit.status, hit.body);
  try {
    const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'vess-server' };
    if (config.TENOR_API_KEY) headers['x-api-key'] = config.TENOR_API_KEY;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const r = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(20_000) });
    const text = await r.text(), ra = r.headers.get('retry-after');
    if (ra) c.header('retry-after', ra);
    if (cacheable && r.ok) catalog.set(url, { status: r.status, body: text });
    return reply(r.status, text);
  } catch (e) {
    const timeout = e instanceof Error && e.name === 'TimeoutError';
    log.warn('tenor relay failed', { path, error: errMsg(e) });
    return bad(c, timeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM', timeout ? 'Tenor did not answer in time.' : 'Could not reach Tenor.', timeout ? 504 : 502);
  }
}

export const tenor = new Hono()
  .get('/', async c => {
    const path = c.req.query('path') ?? '';
    if (!GET_ALLOW.some(re => re.test(path))) return bad(c, 'NOT_ALLOWED', `GET ${path} isn't relayed`, 400);
    return forward(c, 'GET', path);
  })
  .post('/',
    bodyLimit({ maxSize: 64 * 1024, onError: c => bad(c, 'TOO_LARGE', 'Request body too large.', 413) }),
    async (c, next) => { // quotes are cheap and frequent; prepares build transactions and are scarce
      const path = c.req.query('path') ?? '';
      if (!POST_ALLOW.some(re => re.test(path))) return bad(c, 'NOT_ALLOWED', `POST ${path} isn't relayed`, 400);
      await next();
    },
    async (c, next) => (/\/prepare$/.test(c.req.query('path')!) ? prepareLimit : quoteLimit)(c, next),
    async c => {
      let json: unknown;
      try { json = await c.req.json(); } catch { return bad(c, 'BAD_JSON', 'Body must be JSON.', 400); }
      if (!json || typeof json !== 'object' || Array.isArray(json)) return bad(c, 'BAD_JSON', 'Body must be a JSON object.', 400);
      return forward(c, 'POST', c.req.query('path')!, JSON.stringify(json));
    });

const quoteLimit = rateLimit('tenor-quote', 60, 60_000);
const prepareLimit = rateLimit('tenor-prepare', 10, 60_000);
