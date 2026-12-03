// GET /api/rates and GET /api/perps: cached aggregations. Cache-Control lets a CDN in front absorb traffic too.
import { Hono } from 'hono';
import { perpsCache } from '../services/perps/index.js';
import { ratesCache } from '../services/rates/index.js';

export const markets = new Hono()
  .get('/rates', async c => {
    const { value } = await ratesCache.get();
    const anyData = value.rates.length > 0, partial = Object.keys(value.errors).length > 0;
    // nothing at all: don't let a CDN cache it. One source down: cache briefly so it retries soon.
    c.header('cache-control', !anyData ? 'no-store' : `public, max-age=0, s-maxage=${partial ? 15 : 60}, stale-while-revalidate=600`);
    return c.json(value, anyData ? 200 : 502);
  })
  .get('/perps', async c => {
    const { value } = await perpsCache.get();
    c.header('cache-control', 'public, max-age=0, s-maxage=15, stale-while-revalidate=60');
    return c.json(value);
  });
