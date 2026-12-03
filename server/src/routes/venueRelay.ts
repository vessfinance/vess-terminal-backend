// Relays for options venues whose APIs refuse browser origins (Derive, Aevo). Allow-listed methods only.
// Users' own venue credentials (Derive signed headers, Aevo key/secret) pass through untouched; never stored or logged.
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { errMsg, log } from '../lib/log.js';
import { rateLimit } from '../lib/rateLimit.js';

async function pass(c: Context, url: string, method: 'GET' | 'POST' | 'DELETE', fwdHeaders: string[], venue: string) {
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'vess-server' };
  for (const h of fwdHeaders) { const v = c.req.header(h); if (v) headers[h] = v; }
  let body: string | undefined;
  if (method === 'POST') {
    headers['content-type'] = 'application/json';
    try { const j = await c.req.json(); if (!j || typeof j !== 'object') throw 0; body = JSON.stringify(j); }
    catch { return c.json({ error: { code: 'BAD_JSON', message: 'Body must be a JSON object.' } }, 400); }
  }
  try {
    const r = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(20_000) });
    c.header('cache-control', 'no-store');
    return c.body(await r.text(), r.status as 200, { 'content-type': 'application/json' });
  } catch (e) {
    log.warn('venue relay failed', { venue, error: errMsg(e) });
    return c.json({ error: { code: 'UPSTREAM', message: `Could not reach ${venue}.` } }, 502);
  }
}

// Derive JSON-RPC over HTTP: POST /api/derive/<public|private>/<method>
const DERIVE_METHODS = new Set(['public/get_ticker', 'public/get_tickers', 'public/get_all_instruments', 'public/get_subaccounts', 'public/register_deposit_address', 'public/get_pending_deposits',
  'private/get_subaccounts', 'private/get_positions', 'private/get_open_orders', 'private/get_collaterals', 'private/get_subaccount', 'private/order', 'private/order_debug',
  'private/cancel', 'private/set_session_key', 'private/set_session_key_debug', 'private/get_trade_history']);
export const deriveRelay = new Hono().post('/:scope/:method', bodyLimit({ maxSize: 32 * 1024 }), rateLimit('derive', 120, 60_000), async c => {
  const m = `${c.req.param('scope')}/${c.req.param('method')}`;
  if (!DERIVE_METHODS.has(m)) return c.json({ error: { code: 'NOT_ALLOWED', message: `${m} isn't relayed` } }, 400);
  return pass(c, `https://api.derive.xyz/v3/${m}`, 'POST', ['x-derivewallet', 'x-derivetimestamp', 'x-derivesignature'], 'Derive');
});

// Aevo REST: /api/aevo/<path>
const AEVO = [/^GET \/(orderbook|instrument\/[\w-]+|index|account|positions|orders|portfolio)$/, /^POST \/(register|orders)$/, /^DELETE \/orders\/[\w-]+$/];
export const aevoRelay = new Hono().all('/*', bodyLimit({ maxSize: 32 * 1024 }), rateLimit('aevo', 120, 60_000), async c => {
  const path = c.req.path.replace(/^\/api\/aevo/, ''), method = c.req.method as 'GET' | 'POST' | 'DELETE';
  if (!AEVO.some(re => re.test(`${method} ${path}`))) return c.json({ error: { code: 'NOT_ALLOWED', message: `${method} ${path} isn't relayed` } }, 400);
  const q = new URL(c.req.url).search;
  return pass(c, `https://api.aevo.xyz${path}${q}`, method, ['aevo-key', 'aevo-secret'], 'Aevo');
});
