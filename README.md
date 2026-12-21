# vess-terminal-backend

Vess: borrow, lend, leverage, fixed rate, PT loops, perps (6 venues), options (Rysk and Derive) and swap/bridge across DeFi, from one page.
Vess is noncustodial. Your wallet authorizes transactions and optional trading keys. Trading secrets stay in page memory. For Rysk covered calls and cash-secured puts, the browser connects directly to the [V12 taker API](https://github.com/rysk-finance/sdks/blob/main/docs/v12.md). The user approves collateral and signs the order in their wallet. Rysk submits the settlement transaction.

- `server/`: TypeScript backend (Hono, Node 22.12+): market aggregation (rates, perps, options), Tenor and Derive relays. See [server/README.md](server/README.md).
- The React UI lives in the separate `vess-terminal-frontend` repository. Make frontend changes there. The root JavaScript files here support the legacy simulation and regression tests.
- [FEATURES.md](FEATURES.md): what the product does.

## Portfolio

Connect on **Home** to see your portfolio. Choose **Wallet** to see token balances by network or **All holdings** to include credit and exchange balances. Search by ticker, network or token address.

When a comparable credit market offers a better estimated return, **Compare your rates** shows the annual difference. **Review** opens the relevant Credit screen with the position size filled in. Moving a position requires separate wallet actions.

The browser reads public RPCs, Routescan, Hyperliquid and the Vess relays for Derive and Tenor using the connected address. No wallet signature is needed. Vess uses public token prices and checks DeFiLlama by contract for missing prices. Tokens with no price remain visible but do not contribute to the total.

The scan covers supported markets, native currencies and indexed or selected ERC-20s. Unknown tokens, locked Rysk positions and other unsupported protocols can be missing. Use **Refresh** to retry failed sources. See [coverage](FEATURES.md#home).

## Cross-chain funding

Use **Add funds** or **Fund from another network** in a market ticket. The wallet authorizes each funding request on the source network. Vess delegates routing to LI.FI and never stores a spending key. A token approval may require another confirmation. Only use the same destination address on networks where you control it, especially with smart wallets.

Review the recipient, minimum received and fees before confirming. Keep the transaction hash. The tracker resumes for the same wallet in this browser. A pending or unverified transfer may still settle. Check the transaction before sending again. See [funding coverage](FEATURES.md#cross-chain-funding) and the [local transfer test](server/README.md#local-funding-test).

## Exchange withdrawals

Select **Withdraw USDC** in Hyperliquid or Derive and choose the destination network and token. Hyperliquid pays your connected wallet on Arbitrum and Derive pays it on Ethereum. For another token or network, return to the tracker after settlement and confirm a fresh route. Keep gas on the payout network for this step. If you decline the route or it becomes unavailable, the USDC remains in your wallet on the payout network.

Reconnect the same wallet in the same browser to resume tracking. Stopping tracking cannot cancel a submitted withdrawal. If the result is uncertain, check the exchange history and your wallet before submitting another request.

## Run

```bash
nvm use        # Node 22.12 or newer
npm ci         # installs locked server dependencies
npm run dev    # http://localhost:3000 (API only)
npm test       # backend tests
```

Run `npm run dev` separately in `vess-terminal-frontend` and open http://localhost:5173.

Config: copy `server/.env.example` to `server/.env` (never commit it). Docker: `docker build -f server/Dockerfile -t vess-server .`

## Verification

Run `npm run lint`, `npm run typecheck`, `npm test` and `npm run build`. Use `npm run format` to apply the Biome formatter. Foundry tests and deployment settings are documented in [the server guide](server/README.md). See [review follow-up](REVIEW-FIXES.md) for test coverage, supported routes and operational checks.
