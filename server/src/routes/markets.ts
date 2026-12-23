// GET /api/rates and GET /api/perps: cached aggregations. Cache-Control lets a CDN in front absorb traffic too.
import { config } from '../config.js';
import { Hono } from 'hono';
import { perpsCache } from '../services/perps/index.js';
import { ratesCache } from '../services/rates/index.js';
import { lockstepYield } from '../services/lockstep.js';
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
  .get('/yield/stats', async (c) => {
    const data = await lockstepStats();
    c.header('cache-control', 'no-store');
    if (!data.stats && !data.volume)
      return c.json({ error: { code: 'STATS_UNAVAILABLE', message: 'Lockstep stats temporarily unavailable' } }, 503);
    return c.json(data);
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
