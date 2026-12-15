# Vess server

TypeScript backend for Vess (Hono on Node 22.12+). It aggregates market data from public APIs and relays Tenor.
The server never holds wallet keys or funds. The Rysk endpoint supplies market data and sizing limits. The browser requests and signs quotes directly with Rysk.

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

From the repository root, `docker compose up --build` mounts a persistent cache and checks readiness. Configure production secrets in the deployment environment.

## API

| Route | What | Cache |
|---|---|---|
| `GET /api/portfolio/tokens` | Public LI.FI token metadata for portfolio scans. Includes native currencies and verified tokens, with a smaller selection on large networks. | 5 min |
| `GET /api/rates` | Borrow (`rates`), lend, PT-loop (`pt`) and fixed-rate (`fixed`) markets from Aave, Morpho, Spark, Fluid, Pendle, Tenor | 60 s |
| `GET /api/perps` | Every perp market on Hyperliquid (incl. HIP-3), GMX, gTrade, Lighter, Aster, dYdX | 15 s |
| `GET/POST /api/tenor?path=/v1/...` | Allow-listed relay to Tenor (quotes, prepares, positions). GET 90/min, prepares 10/min, quotes 60/min per IP | catalog 20 s |
| `GET /api/options` | Derive assets and expiries. `?u=ETH` returns the ETH ladder. Expiries appear progressively during startup. | 90 s |
| `GET /api/options/rysk` | Covered call and cash-secured put markets from the Rysk V12 inventory. Both options endpoints can return pending data during startup. | 30 s |
| `POST /api/derive/<public\|private>/<method>` | Allow-listed relay to Derive's JSON-RPC (its API refuses browser origins). User's signed `X-Derive*` headers pass through | none |
| `GET /health` | Liveness, cache ages, source timings and last errors | none |
| `GET /ready` | Returns 503 until rates and perp markets both contain data | none |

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

- Point your load balancer readiness probe at `/ready` and its liveness probe at `/health`. Connect a writable volume to `CACHE_DIR`. The Compose service mounts `vess-cache` at `/app/.cache`.
- Set `CORS_ORIGINS` to explicit web origins. Production refuses wildcards. Only enable `TRUST_PROXY` when the origin accepts traffic exclusively from a trusted proxy that appends the real client IP as the final forwarded address.
- Rates and perps refresh while idle. Outages retain the most recent snapshot with stale or source-error indicators. Inspect `Server-Timing`, `/health` and structured warnings. Review the example environment for cache lifetimes and per-minute limits.
- Keep `TENOR_API_KEY` and any custom `ETH_RPC_URL` on the server. For multiple replicas, use an edge rate limiter or shared counter store. Each process has independent counters and needs its own snapshot directory.
- The browser bundle requires the pinned JS distributions. The Docker build copies them to `vendor/` before pruning development dependencies. For a local full installation, `STATIC_DIR=..` serves the client from the repository root.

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
  services/options/   Derive ladder and Rysk Earn inventory
test/                 vitest: units, lib, api (offline) + live (LIVE=1)
```

## Local funding test

Run `npm run test:anvil` from the repository root after `npm ci` with Foundry's `anvil` on your PATH. Run `npm run test:fork` for a disposable Aave fork. It uses a public Ethereum read endpoint by default. Set `FORK_RPC_URL` for a dedicated endpoint. The fork checks its loopback Anvil endpoint and chain ID before sending any transactions. CI runs local simulations on pushes and pull requests. Manually dispatch the workflow for the network-dependent fork.

The test launches three isolated Anvil nodes for Ethereum, Arbitrum and Base. It exercises the browser's deposit and withdrawal actions with temporary wallets, test tokens and a local router. Checks cover signing, source debits, allowance consumption, settlement, destination receipts and final balances. Exchange responses, quotes and bridge liquidity are simulated. No mainnet keys or funds are needed.

The Derive relay accepts withdrawal requests only for USDC with matching signer, recipient and wallet header. The browser verifies the signed action against the withdrawal preview and Derive authenticates the request. The offline tests also cover rejected requests, wallet changes, duplicate submissions, partial transfers, refunds and venue credit matching.

The production browser uses [LI.FI status](https://docs.li.fi/api-reference/check-the-status-of-a-cross-chain-transfer), [Hyperliquid ledger updates](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals) and [Derive deposit history](https://docs.derive.xyz/api-reference/history/privateget_deposit_history). Only the Derive API calls use the Vess relay.
