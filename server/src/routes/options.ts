// The Derive order book and Rysk's collateralized strategies load independently.
import { Hono } from 'hono';
import { optionsSnapshot } from '../services/options/index.js';
import { ryskCache } from '../services/options/rysk.js';
import type { OptionsChain } from '../types.js';

export const options = new Hono()
  .get('/rysk', (c) => {
    const result = ryskCache.read();
    if (!result) {
      c.header('cache-control', 'no-store');
      if (ryskCache.status().refreshing) return c.json({ rows: [], pending: true }, 202);
      return c.json({ error: { code: 'RYSK_UNAVAILABLE', message: 'Rysk markets unavailable' } }, 503);
    }
    c.header('cache-control', result.stale ? 'no-store' : 'public, max-age=0, s-maxage=30');
    return c.json({ ...result.value, stale: result.stale });
  })
  .get('/', (c) => {
    const { byU, ...value } = optionsSnapshot();
    const loading = Object.values(value.errors).includes('still loading');
    c.header(
      'cache-control',
      loading || Object.keys(value.errors).length || !byU.size
        ? 'no-store'
        : 'public, max-age=0, s-maxage=30, stale-while-revalidate=120',
    );
    const u = c.req.query('u')?.toUpperCase();
    if (!u) return c.json(value);
    const rows = byU.get(u);
    if (!rows && loading)
      return c.json({ at: value.at, errors: value.errors, u, rows: [] } satisfies OptionsChain, 202);
    if (!rows) return c.json({ error: { code: 'NOT_FOUND', message: `No options on ${u}` } }, 404);
    return c.json({ at: value.at, errors: value.errors, u, rows } satisfies OptionsChain);
  });
