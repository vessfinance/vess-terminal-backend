// GET /api/rates and GET /api/perps: cached aggregations. Cache-Control lets a CDN in front absorb traffic too.
import { Hono } from 'hono';
import { perpsCache } from '../services/perps/index.js';
import { ratesCache } from '../services/rates/index.js';
import { portfolioTokens } from '../services/portfolio.js';

export const markets = new Hono()
  .get('/portfolio/tokens', async c => {
    const { value } = await portfolioTokens.get();
    c.header('cache-control', 'public, max-age=120');
    return c.json(value);
  })
  .get('/rates', async c => {
    const { value } = await ratesCache.get();
    const anyData = value.rates.length > 0, partial = Object.keys(value.errors).length > 0;
    // nothing at all: don't let a CDN cache it. One source down: cache briefly so it retries soon.
    c.header('cache-control', !anyData || value.pending?.length ? 'no-store' : `public, max-age=0, s-maxage=${partial ? 15 : 60}, stale-while-revalidate=600`);
    return c.json(value, anyData ? 200 : 502);
  })
  .get('/perps', async c => {
    const result = await perpsCache.get().catch(() => null);
    if (!result) {
      c.header('cache-control', 'no-store');
      c.header('retry-after', '15');
      return c.json({ error: { code: 'PERPS_UNAVAILABLE', message: 'Perp markets temporarily unavailable' } }, 503);
    }
    c.header('cache-control', 'public, max-age=0, s-maxage=15, stale-while-revalidate=60');
    return c.json(result.value);
  });
