// Derive's own margin engine, per unit of a forward against its perpetual. No account is involved.
import { z } from 'zod';
import { ttlMap } from '../lib/cache.js';
import { fetchJson } from '../lib/http.js';

const name = z.string().regex(/^[A-Z][A-Z0-9]{1,9}-(?:PERP|\d{8}-[0-9_.]+-[CP])$/);
export const marginRequest = z
  .object({
    currency: z.string().regex(/^[A-Z][A-Z0-9]{1,9}$/),
    mode: z.literal('PM2'),
    units: z.number().positive().max(1e6),
    positions: z
      .array(
        z.object({
          instrument_name: name,
          amount: z.number().min(-1e6).max(1e6),
          entry_price: z.number().positive(),
          mark: z.number().nonnegative(),
          perp: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(4),
  })
  .refine(
    (r) =>
      r.positions.every(
        (p) => p.instrument_name.startsWith(r.currency + '-') && !!p.perp === p.instrument_name.endsWith('-PERP'),
      ),
    'Every leg must be on the same asset.',
  );
type MarginRequest = z.infer<typeof marginRequest>;

const reply = z.object({
  result: z.object({ pre_initial_margin: z.coerce.number(), pre_maintenance_margin: z.coerce.number() }),
});
const cache = ttlMap<{ im: number; mm: number }>(60_000);

export async function positionMargin({ currency, mode, units, positions }: MarginRequest) {
  const u = Math.max(units, 0.01);
  const key = [
    mode,
    u.toPrecision(2),
    ...positions.map((p) => `${p.instrument_name}:${(p.amount / u).toFixed(3)}`),
  ].join('|');
  const hit = cache.get(key);
  if (hit) return hit;
  const { result } = await fetchJson<z.infer<typeof reply>>('https://api.derive.xyz/v3/public/get_margin', {
    body: {
      margin_type: mode,
      market: currency,
      simulated_collaterals: [],
      simulated_positions: positions.map((p) => ({
        instrument_name: p.instrument_name,
        amount: p.amount.toFixed(4),
        entry_price: String(p.entry_price),
      })),
    },
    retries: 0,
    schema: reply,
  });
  // Derive answers with value minus requirement: add the value back to get the requirement alone
  const value = positions.reduce((s, p) => s + p.amount * (p.perp ? p.mark - p.entry_price : p.mark), 0);
  const margin = { im: (value - result.pre_initial_margin) / u, mm: (value - result.pre_maintenance_margin) / u };
  cache.set(key, margin);
  return margin;
}
