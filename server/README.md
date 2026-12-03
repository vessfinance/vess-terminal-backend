# Vess server

TypeScript backend for Vess (Hono on Node 22+). It aggregates market data from public APIs and relays Tenor.
It never holds keys or funds: every transaction is built and signed in the user's browser.

## Run

```bash
cd server
npm ci
cp .env.example .env        # optional; defaults work locally
npm run dev                 # http://localhost:3000, reloads on change, serves the legacy index.html too
npm test                    # unit + API tests (offline)
npm run test:live           # sanity checks against the real upstream APIs
npm run build && npm start  # production build (dist/)
```

Docker (from the repo root): `docker build -f server/Dockerfile -t vess-server . && docker run -p 3000:3000 --env-file server/.env vess-server`

## API

| Route | What | Cache |
|---|---|---|
| `GET /api/rates` | Borrow (`rates`), lend, PT-loop (`pt`) and fixed-rate (`fixed`) markets from Aave, Morpho, Spark, Fluid, Pendle, Tenor | 60 s |
| `GET /api/perps` | Every perp market on Hyperliquid (incl. HIP-3), GMX, gTrade, Lighter, Aster, dYdX | 15 s |
| `GET/POST /api/tenor?path=/v1/...` | Allow-listed relay to Tenor (quotes, prepares, positions). Prepares 10/min, quotes 60/min per IP | catalog 20 s |
| `GET /api/options` | Underlyings with venues and expiries; `?u=ETH` → that underlying's chain on Derive, Aevo, Paradex, Hypercall, CallPut | 30 s (Derive 90 s) |
| `POST /api/derive/<public\|private>/<method>` | Allow-listed relay to Derive's JSON-RPC (its API refuses browser origins). User's signed `X-Derive*` headers pass through | none |
| `GET/POST/DELETE /api/aevo/<path>` | Allow-listed relay to Aevo (refuses browser origins). User's own `AEVO-KEY/SECRET` pass through, never stored | none |
| `GET /health` | Liveness + cache ages / last errors | none |

Response types are in [`src/types.ts`](src/types.ts); import them in the frontend instead of redefining.
Errors are always `{ "error": { "code", "message" } }`.

## How it behaves

- **Caching**: stale-while-revalidate in memory. Fresh data is served from memory; stale data is served at once while one
  refresh runs; concurrent requests share one upstream fetch. `Cache-Control` headers let a CDN absorb more.
  Each cache is snapshotted to `CACHE_DIR` (default `.cache/`), so after a restart the last data is served instantly
  while a refresh runs (snapshots older than 24 h are ignored).
- **Partial outages**: each source keeps its last good data. A failing source shows up in `errors`; the rest are served.
- **Upstream calls**: 12 s timeout, 2 retries with backoff on network errors / 429 / 5xx, limited concurrency on Pendle and Tenor.
- **Security**: CORS allow-list (`CORS_ORIGINS`), secure headers, 64 KB body limit, relay path allow-list, JSON-only bodies,
  per-IP rate limits, secrets only from env.
- **Ops**: JSON logs (one line per request with id/status/latency), graceful shutdown on SIGTERM (10 s drain), Docker healthcheck.

## Production checklist

- Set `CORS_ORIGINS` to the Vite app's domain(s), `TRUST_PROXY=true` behind a load balancer, `TENOR_API_KEY`, and a paid `ETH_RPC_URL`.
- Rate limits and caches are per instance (in memory). For several replicas, move rate-limit counters to Redis.
- Once the Vite frontend is hosted separately, unset `STATIC_DIR` and remove the legacy `COPY` lines from the Dockerfile.

## Layout

```
src/
  index.ts            Node entry: server, legacy static files, warm-up, shutdown
  app.ts              middleware, routes, error handling
  config.ts           env validation (zod)
  types.ts            public response types
  lib/                http (timeouts/retries), cache (SWR), rateLimit, log
  routes/             markets (rates, perps), tenor relay
  services/rates/     aave, morpho, spark, fluid, pendle, tenor (fixed)
  services/perps/     hyperliquid, gmx, gtrade, books (lighter, aster, dydx)
  services/options/   derive, aevo, paradex, hypercall, callput chains (per-venue caches)
test/                 vitest: units, lib, api (offline) + live (LIVE=1)
```
