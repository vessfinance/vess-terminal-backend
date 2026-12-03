// GET /api/options → underlyings with venues + expiries. GET /api/options?u=ETH → that underlying's chain on every venue.
import { Hono } from 'hono';
import { optionsSnapshot } from '../services/options/index.js';
import type { OptionsChain } from '../types.js';

export const options = new Hono().get('/', async c => {
  const value = await optionsSnapshot();
  c.header('cache-control', 'public, max-age=0, s-maxage=30, stale-while-revalidate=120');
  const u = c.req.query('u')?.toUpperCase();
  if (!u) return c.json(value.index);
  const rows = value.byU.get(u);
  if (!rows) return c.json({ error: { code: 'NOT_FOUND', message: `No options on ${u}` } }, 404);
  return c.json({ at: value.at, errors: value.errors, u, rows } satisfies OptionsChain);
});
