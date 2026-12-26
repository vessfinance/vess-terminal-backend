// GET /api/rates and GET /api/perps: cached aggregations. Cache-Control lets a CDN in front absorb traffic too.
import { config } from '../config.js';
import { Hono } from 'hono';
import { perpsCache } from '../services/perps/index.js';
import { ratesCache } from '../services/rates/index.js';
import { lockstepYield } from '../services/lockstep.js';
import { bodyLimit } from 'hono/body-limit';
import { rateLimit } from '../lib/rateLimit.js';
import { relay } from '../lib/relay.js';
import { marginRequest, positionMargin } from '../services/deriveMargin.js';
import { lockstepStats } from '../services/lockstepStats.js';
import { portfolioTokens } from '../services/portfolio.js';

export const markets = new Hono()
  .get('/yield/lockstep', async (c) => {
    const data = await lockstepYield();
    c.header('cache-control', 'no-store');
    if (!data.vaults && !data.markets)
      return c.json({ error: { code: 'LOCKSTEP_UNAVAILABLE', message: 'Lockstep data temporarily unavailable' } }, 503);
    return c.json(data);
  })
  .post('/yield/margin', bodyLimit({ maxSize: 4096 }), rateLimit('yield-margin', 60, 60_000), async (c) => {
    c.header('cache-control', 'no-store');
    const request = marginRequest.safeParse(await c.req.json().catch(() => null));
    if (!request.success) return c.json({ error: { code: 'BAD_REQUEST', message: 'Invalid positions.' } }, 400);
    const margin = await positionMargin(request.data).catch(() => null);
    if (!margin) return c.json({ error: { code: 'MARGIN_UNAVAILABLE', message: 'Derive margin unavailable' } }, 502);
    return c.json(margin);
  })
  .get('/yield/stats', async (c) => {
    const data = await lockstepStats();
    c.header('cache-control', 'no-store');
    if (!data.stats && !data.volume)
      return c.json({ error: { code: 'STATS_UNAVAILABLE', message: 'Lockstep stats temporarily unavailable' } }, 503);
    return c.json(data);
  })
  // Claimable rewards of one wallet. Merkl sends no CORS headers, so browsers cannot ask it directly. The address is in the
  // query, which the access log leaves out.
  .get('/merkl/rewards', rateLimit('merkl-rewards', 30, 60_000), async (c) => {
    const owner = c.req.query('owner') ?? '';
    if (!/^0x[0-9a-f]{40}$/i.test(owner))
      return c.json({ error: { code: 'BAD_REQUEST', message: 'Invalid wallet.' } }, 400);
    return relay(c, 'Merkl', 'https://api.merkl.xyz/v4/users/' + owner.toLowerCase() + '/rewards/summary', {});
  })
  .get('/portfolio/tokens', async (c) => {
    const { value, stale } = await portfolioTokens.get();
    c.header('cache-control', stale ? 'no-store' : 'public, max-age=120');
    return c.json(value);
  })
  .get('/rates', async (c) => {
    const result = await ratesCache.get().catch(() => null);
    if (!result) {
      c.header('cache-control', 'no-store');
      return c.json({ error: { code: 'RATES_UNAVAILABLE', message: 'Rates temporarily unavailable' } }, 503);
    }
    const { value, stale, ageMs } = result;
    if (stale) c.header('x-data-age-ms', String(ageMs));
    const anyData = value.rates.length > 0,
      partial = Object.keys(value.errors).length > 0;
    // nothing at all: don't let a CDN cache it. One source down: cache briefly so it retries soon.
    c.header(
      'cache-control',
      stale || !anyData || value.pending?.length
        ? 'no-store'
        : `public, max-age=0, s-maxage=${Math.min(partial ? 15 : Infinity, Math.floor(config.RATES_TTL_MS / 1000))}, stale-while-revalidate=600`,
    );
    return c.json({ ...value, stale, ageMs }, anyData ? 200 : 502);
  })
  .get('/perps', async (c) => {
    const result = await perpsCache.get().catch(() => null);
    if (!result) {
      c.header('cache-control', 'no-store');
      c.header('retry-after', '15');
      return c.json({ error: { code: 'PERPS_UNAVAILABLE', message: 'Perp markets temporarily unavailable' } }, 503);
    }
    c.header(
      'cache-control',
      result.stale || Object.keys(result.value.errors).length
        ? 'no-store'
        : `public, max-age=0, s-maxage=${Math.floor(config.PERPS_TTL_MS / 1000)}, stale-while-revalidate=60`,
    );
    return c.json({ ...result.value, stale: result.stale, ageMs: result.ageMs });
  });
