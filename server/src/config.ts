// Environment, validated once at startup. A bad value stops the process with a clear message instead of failing later.
import { z } from 'zod';

const bool = z.enum(['true', 'false']).default('false').transform(v => v === 'true');

const Env = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  // Comma-separated browser origins allowed to call the API (the Vite app). "*" allows any.
  CORS_ORIGINS: z.string().default('http://localhost:5173,http://localhost:3000'),
  // Behind a load balancer / CDN: take the client IP from X-Forwarded-For (used by rate limiting).
  TRUST_PROXY: bool,
  // Tenor "trade"-scope key (contact@tenor.finance): 120 prepares/min instead of the shared keyless 15. Server-side only.
  TENOR_API_KEY: z.string().min(1).optional(),
  // Ethereum RPC for on-chain reads (SparkLend). Use a paid endpoint in production.
  ETH_RPC_URL: z.url().default('https://ethereum-rpc.publicnode.com'),
  // Directory holding the legacy index.html + *.js frontend. Unset = API only.
  STATIC_DIR: z.string().optional(),
  // Where cache snapshots live so restarts serve instantly. Set to '' to disable.
  CACHE_DIR: z.string().default('.cache'),
});

export type Config = z.infer<typeof Env> & { corsOrigins: string[] };

function load(): Config {
  // blank values (`KEY=` in .env) mean unset, so the defaults apply
  const r = Env.safeParse(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== '')));
  if (!r.success) {
    console.error(JSON.stringify({ level: 'error', msg: 'invalid environment', issues: r.error.issues.map(i => `${i.path.join('.')}: ${i.message}`) }));
    process.exit(1);
  }
  // local dev serves the legacy index.html from the repo root unless told otherwise
  const CACHE_DIR = process.env.CACHE_DIR === '' ? '' : r.data.CACHE_DIR;
  const STATIC_DIR = r.data.STATIC_DIR ?? (r.data.NODE_ENV === 'development' ? '..' : undefined);
  return { ...r.data, STATIC_DIR, CACHE_DIR, corsOrigins: r.data.CORS_ORIGINS.split(',').map(s => s.trim()).filter(Boolean) };
}

export const config = load();
