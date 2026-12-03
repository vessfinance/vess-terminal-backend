# Vess — features

One page, no backend custody: every action is signed by the user's own wallet.

## Home
- **Money map**: type an amount (USDC / USDT / ETH) → see the best move, with live branches for Lend, Borrow, 2× Leverage and Perps; click any market to jump there prefilled.
- **Portfolio** across 16 networks at once (no network switching): net worth, wallet balances, every loan, deposit and PT loop with health and APY, one-click Repay / Withdraw / Leverage / Manage.

## Borrow
- Cheapest USDC/USDT borrow rate against ETH across **Aave, Morpho, Spark, Fluid** on every EVM chain, refreshed every minute.
- Auto-sized collateral, liquidation price, risk gauge; one-click borrow and **repay & get ETH back**.

## Lend
- Best stablecoin yield across Aave, Spark, Morpho vaults and Fluid (85 markets, filtered to $1M+ and withdrawable).
- Deposit and withdraw in one click; "My deposits" with live interest.

## Leverage
- Long ETH up to ~4.1× on Aave / Spark / Morpho by looping borrow → swap → supply (no custom contracts).
- Open, boost, reduce or close in **one confirmation**; DeFi Saver-style overview (liq. price, net APY, exposure). Swaps via KyberSwap.

## Fixed Rate (Morpho Midnight, via Tenor)
- Lend or borrow USDC/WETH at a rate **locked until maturity** on Base, Ethereum and Arc: markets × maturities with lend APR, borrow APR and liquidity.
- Pick a maturity, get a live fee-inclusive quote (amount at maturity, interest, rate impact); borrow shows collateral value, limit used and liquidation price.
- One confirmation per action, built by Tenor for your wallet: **lend · borrow against collateral · exit a lend early · redeem at maturity · repay early or at maturity (collateral back in the same step) · withdraw collateral**.
- "My fixed-rate positions" plus fixed-rate rows on Home. Runs through a small server relay (`/api/tenor`); set `TENOR_API_KEY` for production limits.

## PT Loop (Pendle)
- Leveraged **fixed yield**: buy Pendle PT, supply it on Morpho, borrow the stablecoin, buy more PT — up to ~5× (22 loopable markets: Pendle must be able to trade the loan token ⇄ PT).
- Markets table: fixed APY, maturity countdown, borrow rate, LLTV, max leverage, net APY at your leverage.
- Overview: health gauge, net APY, **profit if held to maturity**, **borrow rate at which it turns unprofitable**, entry cost (Pendle price impact + fee), PT liquidity, near-maturity warnings.
- Lifecycle, each in one confirmation: **open · boost / reduce · close (sell, or repay and keep PT) · roll into a later maturity · redeem 1:1 after maturity**.
- **PT in your wallet**: any PT you hold, with Sell (before maturity) or Redeem (after).

## Perps (aggregator: 6 venues)
- **One market picker for every on-chain perp**: Hyperliquid (incl. its HIP-3 TradFi dexes: stocks, gold, indices), GMX, gTrade, Lighter, Aster, dYdX (~1,400 markets, ~700 assets). Search, Crypto / TradFi (Equities, Commodities, Indices, FX), favourites, filter by venue, sort by price, 24h change, volume, open interest or yearly funding; keyboard (`/`, ↑↓, Enter, Esc).
- **Recommended venue per asset**, for your side (long/short): the cheapest to hold among venues with deep liquidity. A venue strip shows every venue's funding for that asset; one click switches.
- **Layout follows the venue**: order-book venues show a live book (Hyperliquid, Lighter, Aster, dYdX); pool venues (GMX, gTrade) show the pool: long/short skew, funding + borrow per side, room left, fees.
- **Trade in-app on Hyperliquid, GMX and gTrade** (Lighter, Aster, dYdX: live data + "Trade on …" link). Positions and open orders from all three in one table, with Close.
- Hyperliquid: candles, live book and trades, market/limit, reduce-only, trade history; one-time setup (trading key that can't withdraw); Vess **builder code** (0.01%) once the builder wallet holds ≥100 USDC; USDC deposit from Arbitrum; HIP-3 margin moves between dexes with one free signature.
- GMX / gTrade on Arbitrum: one confirmation (approve + order), keeper fills at the oracle price within your slippage. No Vess fee on these yet.

## Options (5 venues)
- **One option chain across Derive, Aevo, Paradex, Hypercall and CallPut** (~30k contracts, 25+ underlyings incl. stocks, gold, oil, indices): pick underlying, expiry and venue; calls | strike | puts with the best bid/ask across venues, IV and delta; at-the-money centred.
- Click any price → Vess reads the **live book for that exact contract on every venue** and picks the best one for your side (lowest ask to buy, highest bid to sell). Limit price, size, IOC, premium, breakeven, max loss, delta.
- **Trade in-app on Derive, Aevo, Paradex and Hypercall**: one-time setup per venue signed by your wallet (a trading key that can't withdraw; Paradex re-signs each visit), then orders without wallet pop-ups. Deposits from the page (Derive / Aevo: USDC on Ethereum; Hypercall: USDC on HyperEVM; Paradex via its bridge).
- "My options" across all set-up venues, with Close. CallPut prices shown (indicative pool quotes, trade on its app); Rysk, Dream, Enhanced linked.

## Swap & Bridge
- Any token → any token across **59 EVM chains**, best route over DEXs and bridges (LI.FI); one confirmation, bridge tracked until it arrives.

## Everywhere
- **One-click batching** (EIP-5792) on wallets that support it; step-by-step fallback otherwise.
- Dark flame UI, sidebar navigation, works on phones.
- Local testing on an anvil fork with fake money (`?fork`). Fixed Rate needs a mainnet-exact fork: `anvil --fork-url … --chain-id 1 --hardfork osaka`.

## Not yet
- PT looping on Aave (it lists PT collateral via eModes, but its only live PT — on Plasma — has matured) and Euler.
- Yields section, Perps withdrawals / TP-SL, in-app trading on Lighter / Aster / dYdX, CallPut / Rysk options, GMX & gTrade referral fees, swap fee (ready once registered with LI.FI), audit.
