# Vess application review follow-up

This tracks the findings in `vess-application-review.md`. The changes are in the application and deployment files. Production rollout and external assurance still require separate verification.

## Priority checks

| Review item | Change | How to check |
| --- | --- | --- |
| 1. Browser dependencies | Serve pinned ethers and chart distributions locally. Extract the CSS, page script and event handlers. Limit executable scripts to the same origin and use explicit network origins. | Inspect the CSP and response URLs in DevTools. Inline styles are still allowed for the dynamic charts and controls. |
| 2. Transaction input | Swap uses the funding validator with a pinned source router, current recipient and a 0.5% maximum slippage setting. Check Pendle selectors, inputs, minimums, recipient, approvals and V4 target. Inspect Tenor approval, authorization and nested Bundler3 adapter calls. Decode Kyber swap terms. Check chain-specific credit targets. | Review `contracts.js`, `safety.js`, `funding.js` and `server/test/review.test.ts`. Unsupported transactions fail before signing. |
| 3. Deployment readiness | Named cache volume, Docker health check and separate readiness endpoint. | Start with an empty volume. Confirm `/ready` changes from 503 to 200. Restart with the same volume. Keep `/health` for liveness. |
| 4. Stale data | Refresh rates and perps while idle. Keep previous results on failed refresh and label older data. | Check `/health` for source durations, age and failures. Inspect `Server-Timing` and the market response stale flag. |
| 5. Trading keys | Seven-day approvals, page-memory secrets, legacy secret cleanup, public key metadata for revocation, clearing on account change or disconnect. | Test with dedicated venue accounts before rollout. Disconnecting removes local access. Revocation needs an owner signature. Check venue permissions afterwards. |
| 6. Startup | Preload rates, defer the UI, load chart code only on Perps and request options on demand. ETags support conditional requests. | Check the network panel on a disconnected Home load. No design mockups or individual source files are routable. |
| 7. Home | Overlap credit scans, token discovery, account reads and pricing. Use bounded parallel multicalls, share the selected provider and refresh on explicit actions. | Use the Home refresh control and inspect `vess.home-scan`. Routescan pagination remains sequential because each page supplies the next cursor. |
| 8. Derive | Publish instruments before fetching fallback prices. Subscribe to the visible underlying only. Cache the index, back off during startup and load subaccounts concurrently. | Switch underlyings, hide the page and leave Options. Check the websocket subscriptions and REST fallback. Unquoted strikes can remain blank. |
| 9. Perps | Stream the selected Hyperliquid book and wallet state. Retain polling for stale streams and open orders. Filter unsupported collateral markets before fetching contexts. Keep the last known GMX and gTrade results separately. | See `server/test/perps-sync.test.ts`. Simulate stale, missing and failed snapshots. |
| 10. Wallet steps | Verify account and network, bound status waits, number sequential confirmations and report completed steps on interruption. Use review dialogs for liquidation risk, closing options and stopping tracking. | Reject a later confirmation on a test wallet. Inspect confirmed transactions before retrying. A timeout does not imply cancellation. |
| 11. Relays | Trust only the last address supplied by a trusted proxy. Bound the limiter, canonicalize Tenor requests, limit reads and writes separately, share relay transport and reject wildcard production CORS. | Check `server/test/api.test.ts` and `server/test/review.test.ts`. Block direct access to a proxied origin. Apply an edge limiter before scaling out. |
| 12. Tooling | Node 22.12 minimum, locked installs, Biome, CI and local Anvil checks. | See `server/README.md`. Network-dependent fork tests can be started with workflow dispatch. |

## Additional findings

- The mobile sidebar supports keyboard focus, Escape and expanded state. Home tabs and asset controls expose their selection and respond to arrow keys. Small type was raised to 12 px.
- Wallet discovery supports announced icons, explicit disconnect and optional tab reload recovery for an already authorized provider. On a phone use the wallet browser.
- The interface explains network scope, APR and APY, external venues and unaudited transaction code. The empty Yields navigation group is removed. Take-profit, stop-loss and referral fees remain roadmap items.
- Browser features share a module scope, explicit feature references, RPC helpers, wallet errors and timing utilities. The existing feature scripts remain coupled within that module. A complete Vite rewrite was outside this patch.
- Shared HTTP handling validates response envelopes and key market fields. Feed fixtures cover credit, options and perp response shapes. The tests also check rejected wallets, partial confirmation, key expiry and transaction inputs.

## Checks still needed outside the local environment

1. Run the container in the deployment region with a writable persistent volume. Configure the load balancer to use `/ready`. Check idle refresh latency and quotas for every replica.
2. Inspect browser User Timing entries for first data, first position, portfolio scans and quotes. They are local and contain no wallet address. Connecting them to real-user monitoring needs a production destination and an appropriate privacy review.
3. Check all enabled contracts and asset pairs against protocol deployments as part of releases. The credit allowlist is a static snapshot of observed markets. Newly listed contracts require review. A pinned target and decoded parameters cannot guarantee the behavior of every nested route, contract upgrade or external settlement.
4. Test venue key approval, revocation, fills and settlement with controlled accounts. Local Anvil tests simulate the exchange and bridge. The Ethereum fork uses public state with local writes. Neither proves real exchange settlement.
5. Arrange an independent security audit before handling meaningful funds.

## Local verification

- A clean install with Node 22.17 passed lint, typecheck, build and 88 offline tests. The two separate live market checks passed. The production dependency audit reported zero known vulnerabilities.
- A local production process returned 503 while cold and 200 at the first readiness check after restart with persisted snapshots. Compose configuration validated. The Docker daemon was unavailable for an image build.
- One warm production-build run in headless Chrome measured 246 ms from navigation to the first rates render, 536 ms from scan start to the first position or exchange balance, and 6.73 s for the Home scan. The injected wallet was simulated and used a public dummy address. These timings depend on network conditions and holdings.
- Unsigned public quotes passed the Pendle buy and sell, Tenor lend and Kyber swap validators. Local funding and withdrawal simulations checked final token balances. The Aave fork supplied WETH, borrowed USDC, repaid the debt and withdrew WETH.
