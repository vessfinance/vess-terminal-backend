# Vess server

TypeScript backend for Vess (Hono on Node 22.12+). It aggregates market data from public APIs and relays Tenor.
The server never holds wallet keys or funds. The Rysk endpoint supplies market data and sizing limits. The browser requests and signs quotes directly with Rysk.

## Run

```bash
cd server
npm ci
cp .env.example .env        # optional; defaults work locally
npm run dev                 # http://localhost:3000, API only, reloads on change
npm test                    # unit + API tests (offline)
npm run test:live           # sanity checks against the real upstream APIs
npm run build && npm start  # production build (dist/)
```

From the repository root, `docker compose up --build` mounts a persistent cache and checks readiness. Configure production secrets in the deployment environment.

## API

| Route | What | Cache |
|---|---|---|
| `GET /api/portfolio/tokens` | Public LI.FI token metadata for portfolio scans. Includes native currencies and verified tokens, with a smaller selection on large networks. | 5 min |
| `GET /api/rates` | USDC and USDT against ETH (`rates`), every dollar loan against every supported collateral (`loans`), lend, PT-loop (`pt`) and fixed-rate (`fixed`) markets from Aave v3 and v4, Morpho, Spark, Fluid, Compound, Venus, Lista, Curve, Liquity, Euler, Pendle, Tenor | 60 s |
| `GET /api/yield/lockstep` | Lockstep USDC vaults and options/perpetual market previews. Read-only. | 60 s per feed |
| `GET /api/yield/stats` | Anonymous totals and open positions from the Lockstep keeper, plus Derive's trading volume for the `lockstep` referral code. Read-only. | 60 s, volume 5 min |
| `GET /api/perps` | Every perp market on Hyperliquid (incl. HIP-3), GMX, gTrade, Lighter, Aster, dYdX | 15 s |
| `GET/POST /api/tenor?path=/v1/...` | Allow-listed relay to Tenor (quotes, prepares, positions). GET 90/min, prepares 10/min, quotes 60/min per IP | catalog 20 s |
| `GET /api/merkl/rewards?owner=0x…` | Relay to a wallet's claimable Merkl rewards. 30/min per IP | none |
| `GET /api/options` | Derive assets and expiries. `?u=ETH` returns the ETH ladder. Expiries appear progressively during startup. | 90 s |
| `GET /api/options/rysk` | Covered call and cash-secured put markets from the Rysk V12 inventory. Both options endpoints can return pending data during startup. | 30 s |
| `POST /api/derive/<public\|private>/<method>` | Allow-listed relay to Derive's JSON-RPC (its API refuses browser origins). User's signed `X-Derive*` headers pass through | none |
| `POST /api/derive/mainnet/<public\|private>/<method>` | Allow-listed relay for funding positions, signed with the trading key the owner registered. USDC transfers and read-only keys need the owner's own signature. 300/min per IP | none |
| `POST /api/yield/margin` | Derive portfolio margin per unit for up to four option and perpetual legs | 60 s |
| `GET /health` | Liveness, cache ages, source timings and last errors | none |
| `GET /ready` | Returns 503 until rates and perp markets both contain data | none |

Response types are in [`src/types.ts`](src/types.ts); import them in the frontend instead of redefining.
Errors are always `{ "error": { "code", "message" } }`.

## Lockstep Yield

The server reads the public JSON feeds used by [Vaults](https://www.lockstep.fund/vaults) and [Explore](https://www.lockstep.fund/explore). The URLs and schemas in `src/services/lockstep.ts` depend on Lockstep's web app and may change. No user credentials or signed payloads are sent. New vault slugs and networks need an explicit mapping. Vess signs vault actions in the browser against pinned destinations. The separate Derive relay supports instrument metadata, portfolio margin discovery, RFQ creation, quote preview, cancellation and owner-signed execution. Signed calls are never retried. Vess itself runs no automatic close service: the frontend hands protected orders and auto-close to the Lockstep keeper directly.

Each of `vaults` and `markets` includes `rows`, `updatedAt` (Unix milliseconds) and `stale`. Rates and fees are fractions. Market expiry is in Unix milliseconds. The service omits expired markets and filters out duplicate chain-specific loan entries. An unavailable feed is null. If both feeds are unavailable the route returns 503. Snapshots older than ten minutes are withheld.

`GET /api/yield/stats` returns `stats` and `volume`. Either is null when its source is down, and the route returns 503 if both are. Open positions carry no wallet, account or exact time. Derive answers at most 28 days per request, so the server asks span by span and keeps finished spans in memory. `volume.traders` is a minimum because Derive does not say which accounts overlap.

## Capacity and provider limits

Run `npm --prefix server test -- test/capacity.test.ts test/cold-start.test.ts test/perps-sync.test.ts` from the repository root. These offline tests use controlled time, simulated browser sessions and mock upstream responses. They cover 300 readers of shared market snapshots, 300 Perps sessions with distinct wallets, Derive wallet lookups, and 900 Tenor position reads. They do not measure live exchange throughput or simultaneous order execution.

- [Hyperliquid](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits) shares REST weight across an IP. Vess reserves up to 480 weight per minute for browser reads and up to 24 metadata calls of weight 20 per server process. Browser tabs share the counter when local storage is available. Users sharing an IP, other apps, and signed actions also consume provider capacity. Positions, orders, fills, market prices and books use streams with periodic REST recovery.
- [Derive](https://docs.derive.xyz/rate-limits) public portfolio reads normally use one short-lived browser WebSocket. The server shares its public allowance between market refreshes and the relay. If many users lose WebSocket access together, some fallback reads may time out. Authenticated requests remain separate.
- [Tenor](https://docs.tenor.finance/api-docs/concepts/#rate-limits) uses separate budgets for reads, quotes and prepares. Without a key, 900 distinct position reads take about 65 seconds to dispatch in an otherwise idle process. Quotes and prepares cannot sustain 300 simultaneous users placing orders on the standard tiers. Request appropriate provider capacity before a trading launch.
- The server queues reads and honors upstream cooldowns. It never queues or automatically retries signed actions. A local capacity refusal returns `503 PROVIDER_BUSY` with `Retry-After`. Upstream and per-client rejections remain visible. Each server process tracks its own usage. Multiple workers sharing an IP or API key need a shared outbound limiter or a single fetch worker before scaling horizontally.

## How it behaves

- **Caching**: stale-while-revalidate in memory. Fresh data is served from memory; stale data is served at once while one
  refresh runs; concurrent requests share one upstream fetch. `Cache-Control` headers let a CDN absorb more.
  Each cache is snapshotted to `CACHE_DIR` (default `.cache/`), so after a restart the last data is served instantly
  while a refresh runs (snapshots older than 24 h are ignored).
- **Partial outages**: each source keeps its last good data. `errors` only names a source whose data is missing or over 10 minutes old (5 for perps). Single failed refreshes only go to the server's log and `/health`.
- **After a restart**: the saved snapshot is served at once, and `pending` lists the feeds whose first refresh is still running.
- **Tenor**: rates come one market at a time. Markets with offers are read on every refresh, the quiet ones every fifth.
- **Upstream calls**: 12 s timeout, 2 retries with backoff on network errors / 429 / 5xx, limited concurrency on Pendle and Tenor.
- **Security**: CORS allow-list (`CORS_ORIGINS`), secure headers, 64 KB body limit, relay path allow-list, JSON-only bodies,
  per-IP rate limits, secrets only from env.
- **Ops**: JSON logs (one line per request with id/status/latency), graceful shutdown on SIGTERM (10 s drain), Docker healthcheck.

## Production checklist

- Point your load balancer readiness probe at `/ready` and its liveness probe at `/health`. Connect a writable volume to `CACHE_DIR`. The Compose service mounts `vess-cache` at `/app/.cache`.
- Set `CORS_ORIGINS` to explicit web origins. Production refuses wildcards. Only enable `TRUST_PROXY` when the origin accepts traffic exclusively from a trusted proxy that appends the real client IP as the final forwarded address.
- Rates and perps refresh while idle. Outages retain the most recent snapshot with stale or source-error indicators. Inspect `Server-Timing`, `/health` and structured warnings. Review the example environment for cache lifetimes and per-minute limits.
- Keep `TENOR_API_KEY` and any custom `ETH_RPC_URL` on the server. For multiple replicas, use an edge rate limiter or shared counter store. Each process has independent counters and needs its own snapshot directory.
- Run or deploy `vess-terminal-frontend` separately. Its Vite development server proxies `/api` to this service.

## Layout

```
src/
  index.ts            Node entry: server, warm-up, shutdown
  app.ts              middleware, routes, error handling
  config.ts           env validation (zod)
  types.ts            public response types
  lib/                http (timeouts/retries), cache (SWR), rateLimit, log
  routes/             markets (rates, perps), tenor relay
  services/rates/     aave, aave4, morpho, spark, fluid, compound, venus, lista, curve, liquity, euler, pendle, tenor (fixed)
  services/perps/     hyperliquid, gmx, gtrade, books (lighter, aster, dydx)
  services/options/   Derive ladder and Rysk Earn inventory
test/                 vitest: units, lib, api (offline) + live (LIVE=1)
```

## Local transaction tests

Run `npm run test:anvil` from the repository root after `npm ci` with Foundry's `anvil` on your PATH. Run `npm run test:fork` for a disposable Aave fork. It uses a public Ethereum read endpoint by default. Run `npm run test:fork -- --arbitrum` to test reducing leverage, repaying in full and closing a WETH/USDC position on an Arbitrum fork with wallet batching disabled. You can also pass `--ethereum`, `--optimism` or `--base` instead of `--arbitrum`. Set `FORK_RPC_URL` for a dedicated endpoint on the selected network. The fork checks its loopback Anvil endpoint and chain ID before sending any transactions. CI runs local simulations on pushes and pull requests. Manually dispatch the workflow for the network-dependent fork.

The repayment simulation runs the browser transaction path and the compiled one-use contract against local mock tokens, lending pools and swaps. After changing `server/Repay.sol`, run `node server/test/repay-code.mjs --write` from the repository root. `npm test` checks the shipped bytecode and runtime hash against the Solidity source.

The funding test launches three isolated Anvil nodes for Ethereum, Arbitrum and Base. It exercises the browser's deposit and withdrawal actions with temporary wallets, test tokens and a local router. Checks cover signing, source debits, allowance consumption, settlement, destination receipts and final balances. Exchange responses, quotes and bridge liquidity are simulated. No mainnet keys or funds are needed.

The Derive relay accepts withdrawal requests only for USDC with matching signer, recipient and wallet header. The browser verifies the signed action against the withdrawal preview and Derive authenticates the request. The offline tests also cover rejected requests, wallet changes, duplicate submissions, partial transfers, refunds and venue credit matching.

The production browser uses [LI.FI status](https://docs.li.fi/api-reference/check-the-status-of-a-cross-chain-transfer), [Hyperliquid ledger updates](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals) and [Derive deposit history](https://docs.derive.xyz/api-reference/history/privateget_deposit_history). Only the Derive API calls use the Vess relay.
