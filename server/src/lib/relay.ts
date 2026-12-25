import type { Context } from 'hono';
import { config } from '../config.js';
import { errMsg, log } from './log.js';
import { CapacityError, upstreamFetch } from './upstream.js';
import { ttlMap } from './cache.js';

const catalog = ttlMap<{ status: number; body: string }>(config.CATALOG_TTL_MS);

type Reply = { status: number; text: string; retry: string | null };
const reads = new Map<string, Promise<Reply>>();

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
  const publicRead =
    venue === 'Derive' &&
    !Object.keys(headers).length &&
    /\/public\/(get_instrument|get_risk_universes|get_subaccounts|margin_watch|get_all_instruments|get_ticker|get_tickers|get_currency|get_all_currencies|get_all_live_instruments|get_margin|get_funding_rate_history|get_option_settlement_prices|get_onchain_action_history)$/.test(
      url,
    );
  const key = !body || publicRead ? JSON.stringify([url, body]) : null;
  const send = async (): Promise<Reply> => {
    const r = await upstreamFetch(
      url,
      {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        headers: {
          accept: 'application/json',
          'user-agent': 'vess-server',
          ...(body ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body,
      },
      config.RELAY_TIMEOUT_MS,
      !body ? 75000 : publicRead ? 12000 : 0,
    );
    const text = await r.text();
    if (cacheable && r.ok) catalog.set(url, { status: r.status, body: text });
    return { status: r.status, text, retry: r.headers.get('retry-after') };
  };
  try {
    let request = key ? reads.get(key) : undefined;
    if (!request) {
      request = send().finally(() => {
        if (key) reads.delete(key);
      });
      if (key) reads.set(key, request);
    }
    const result = await request;
    if (result.retry) c.header('retry-after', result.retry);
    return reply(result.status, result.text);
  } catch (e) {
    if (e instanceof CapacityError) {
      c.header('retry-after', String(e.seconds));
      return reply(503, JSON.stringify({ error: { code: 'PROVIDER_BUSY', message: e.message } }));
    }
    const timeout = e instanceof Error && e.name === 'TimeoutError';
    log.warn('relay failed', { venue, error: errMsg(e) });
    return c.json(
      { error: { code: timeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM', message: `Could not reach ${venue}.` } },
      timeout ? 504 : 502,
    );
  }
}
