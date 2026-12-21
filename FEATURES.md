# Vess — features

One page, no backend custody: your wallet signs transactions and can authorize short-lived trading keys.

## Browser wallets
- **Connect wallet** lists extensions that share a provider with this page. Choose a wallet and, if it already shares accounts, choose an address. **Choose another account** opens the wallet's permission picker where supported.
- Vess remembers the wallet and public address in this browser until you choose **Disconnect**. Reloading or reopening Vess reconnects the same account when the wallet is unlocked and still grants access. On phones, open Vess in a wallet’s in-app browser. WalletConnect is unavailable.
- Hyperliquid and Derive trading keys expire within seven days. Reloading, changing accounts or disconnecting clears local secrets. Use **Revoke** to request venue-side removal or expiry with your wallet. Review open orders separately.
- The transaction code has not been independently audited. Vess checks supported contracts, quote terms and wallet identity. Review every signature. Wallets with atomic batching can confirm grouped calls once. Other wallets confirm individual steps.
- Home aggregates supported networks. My loans, deposits and PT controls show the wallet’s selected network. Use Refresh for an updated portfolio.
- APR uses simple annualization. APY includes compounding. Perps funding uses a simple annual estimate at the current hourly rate.

## Merkl rewards
- Merkl badges in **Lend**, **Borrow** and **Leverage** show the incentive APR and the reward tokens that contribute to it. Open a badge for campaign details and the end date. Vess matches live opportunities by network, protocol, action and receipt token, debt token, vault or full market ID. It skips ambiguous matches and known allowlist-only offers. Actual eligibility and rewards depend on the campaign.
- Estimates add the reward APR to lending APY or subtract it from borrowing APY, assuming the whole position qualifies at current rates. Target-rate bonuses use annualized daily incentives divided by eligible TVL. Rankings, interest projections and leverage calculations use the base rates.
- Home sends the connected public address to Merkl to show wallet-wide rewards, including activity outside Vess. Filter by distribution network. Earned includes claimed, claimable and pending amounts, valued at current token prices. Rewards are tracked separately from net worth.
- **Claim on Merkl** opens the [wallet dashboard](https://app.merkl.xyz/users/). Connect the same address there. Use **Refresh** on Home after Merkl indexes a claim. Vess never requests a signature for this integration.

## Cross-chain funding
- Search networks on Home or in the funding dialog. The funding dialog prioritizes networks with wallet balances and suggests a funded native or verified token when available. Search by symbol or contract address to change it.
- Choose the source EVM network, token and amount in the market ticket. Vess requests a LI.FI route and shows the recipient, expected and minimum output, estimated fees and timing before the wallet confirms.
- Hyperliquid routes target the perps account. Derive routes send USDC to the registered Ethereum address for the selected options manager. Supported lending routes deliver the selected market’s receipt tokens.
- Rysk, GMX, gTrade, Borrow, PT Loop, Leverage and Fixed Rate can receive collateral in the connected wallet on the target chain. Review the position separately after delivery. The wallet may need native gas on that network.
- Track the current transfer after closing the panel or reloading in the same browser. Vess checks the routing status, verifies ERC-20 delivery for wallet and lending routes, and checks venue credit for Hyperliquid and Derive. Confirmation time and route availability vary.

## Exchange withdrawals
- Withdraw USDC from Hyperliquid to Arbitrum or from a Derive subaccount to Ethereum. Sign with the account owner’s wallet. Derive’s fee cap defaults to $1.50 and can be changed before review.
- Choose a different EVM network or receive token when LI.FI offers a route. Vess checks the exchange payout, then requests a fresh quote for the amount received. Confirm the transfer in Vess and keep gas on the payout network.
- Rysk, GMX and gTrade let you move available wallet tokens. This leaves open positions and locked collateral untouched.

## Home
- Use the sidebar toggle to expand or collapse navigation. Vess remembers the choice across screens and reloads. Phones use a drawer.
- **Money map**: type an amount (USDC / USDT / ETH) → see the best move, with live branches for Lend, Borrow, 2× Leverage and Perps; click any market to jump there prefilled.
- **Portfolio** combines wallet tokens, exchange equity and supplied assets, less debt. View all balances together, filter by network or select **Exchanges only**. Unpriced tokens stay visible. Missing reads are flagged.
- **Hide under $1** filters small balances from the token breakdown and its subtotal. Net worth, debts and unpriced tokens stay visible. Portfolio icons use the verified token catalog and Trust Wallet assets, with initials as a fallback.
- **Token breakdown** opens on the Wallet tab below “Where should your money go?” on Home after connecting. Search by symbol, network or contract. All holdings includes credit and exchange balances, with debts shown as negative amounts.
- **Wallet** scans native balances and selected ERC-20 contracts on 16 networks, plus tokens discovered through Routescan. The list includes small balances and tokens outside Vess credit markets.
- **Exchanges** includes Derive subaccounts, Hyperliquid spot balances, vaults and supported perps, plus estimated GMX and gTrade positions with supported collateral. Locked Rysk options and unsupported protocols are outside this estimate.
- **Compare your rates** compares variable loans and deposits across protocols using the same network and token contracts. Alternatives must have enough available liquidity for the position and between half and twice the current market’s liquidity. Loans must use the same collateral, stay within five percentage points of both loan limits and have an equal or higher liquidation threshold. Estimates include changes to collateral earnings. Shared collateral loans are excluded. Deposits require the same market type and sufficient cap space. Gas and switching costs are excluded. Similar parameters do not guarantee equivalent risks.
- **Activity** shows confirmed transactions submitted through Vess’s shared transaction flow during this wallet session. It clears on account change, disconnect or reload.
- **Credit** includes Lend, Borrow, PT Loop, Leverage and Fixed Rates. Manage supported positions directly from Home.

## Borrow
- Cheapest USDC/USDT borrow rate against ETH across **Aave, Morpho, Spark, Fluid** on every EVM chain, refreshed every minute.
- Auto-sized collateral, liquidation price, risk gauge; one-click borrow and **repay & get ETH back**.

## Lend
- Best stablecoin yield across Aave, Spark, Morpho vaults and Fluid (85 markets, filtered to $1M+ and withdrawable).
- Deposit and withdraw in one click; "My deposits" with live interest.

## Leverage
- Long ETH up to ~4.1× on Aave / Spark / Morpho by looping borrow → swap → supply.
- Open, boost, reduce or close in one confirmation with compatible wallets. The overview shows liquidation price, net APY and exposure.
- **Repay from collateral** uses up to three wallet transactions across the Leverage markets. A wallet that supports atomic batching gets a single batch request. Wallets may show extra setup, multisig or network prompts. Closing returns the collateral token (usually WETH) without a separate unwrap.
- Where available, [Aave’s repayment adapter](https://aave.com/docs/aave-v3/smart-contracts/swap-features) buys the debt through ParaSwap on Uniswap V3. The review shows the fee, maximum cost and transaction count. Approve the capped collateral receipt amount if needed, repay, then optionally withdraw.
- Other repayments use KyberSwap. Without wallet batching, the app asks you to deploy a [one-use contract](server/Repay.sol), grant permission and execute the swaps and repayments together. Deployment costs gas even if you cancel later. The contract has no independent audit. Only the connected wallet can run it for the selected market, once, within 15 minutes. Morpho records account-wide manager permission even after the contract becomes unusable. Aave and Spark use a capped token allowance.
- A missing route, insufficient collateral or unsafe price can prevent repayment. No failed submission is automatically retried. Opening and boosting still use the wallet’s usual confirmations.

## Fixed Rate (Morpho Midnight, via Tenor)
- Lend or borrow USDC/WETH at a rate **locked until maturity** on Base, Ethereum and Arc: markets × maturities with lend APR, borrow APR and liquidity.
- Pick a maturity, get a live fee-inclusive quote (amount at maturity, interest, rate impact); borrow shows collateral value, limit used and liquidation price.
- One confirmation per action, built by Tenor for your wallet: **lend · borrow against collateral · exit a lend early · redeem at maturity · repay early or at maturity (collateral back in the same step) · withdraw collateral**.
- "My fixed-rate positions" plus fixed-rate rows on Home. Runs through a small server relay (`/api/tenor`); set `TENOR_API_KEY` for production limits.

## PT Loop (Pendle)
- Leveraged **fixed yield**: buy Pendle PT, supply it on Morpho, borrow the stablecoin, buy more PT — up to ~5× (22 loopable markets: Pendle must be able to trade the loan token ⇄ PT).
- Markets table: fixed APY, maturity countdown, borrow rate, LLTV, max leverage, net APY at your leverage.
- Overview: health gauge, net APY, **profit if held to maturity**, **borrow rate at which it turns unprofitable**, entry cost (Pendle price impact + fee), PT liquidity, near-maturity warnings.
- Lifecycle, with batching when available: **open · boost / reduce · close (sell, or repay and keep PT) · roll into a later maturity · redeem 1:1 after maturity**.
- **PT in your wallet**: any PT you hold, with Sell (before maturity) or Redeem (after).

## Perps (aggregator: 6 venues)
- **One market picker for every on-chain perp**: Hyperliquid (incl. its HIP-3 TradFi dexes: stocks, gold, indices), GMX, gTrade, Lighter, Aster, dYdX (~1,400 markets, ~700 assets). Search, Crypto / TradFi (Equities, Commodities, Indices, FX), favourites, filter by venue, sort by price, 24h change, volume, open interest or yearly funding; keyboard (`/`, ↑↓, Enter, Esc).
- **Venue comparison** filters by minimum order size and side-specific GMX capacity. For other venues, order size must fit within 1% of open interest plus daily volume. This is a liquidity estimate. Qualifying venues are ranked by estimated taker fee, then daily holding cost for the selected side, then liquidity. Fees include gTrade spread and applicable Hyperliquid account, deployer and builder adjustments. Lighter uses the public market fee. Markets missing fee or funding data remain visible without a recommendation. Gas, keeper fees and price impact are excluded.
- **Layout follows the venue**: order-book venues show a live book (Hyperliquid, Lighter, Aster, dYdX); pool venues (GMX, gTrade) show the pool: long/short skew, funding + borrow per side, room left, fees.
- **Trade in-app on Hyperliquid, GMX and gTrade** (Lighter, Aster, dYdX: live data + "Trade on …" link). Positions and open orders from all three in one table, with Close.
- Hyperliquid: candles, live book and trades, market/limit, reduce-only, trade history; session setup (trading key with no withdrawal permission); Vess **builder code** (0.01%) once the builder wallet holds ≥100 USDC; direct Arbitrum and cross-chain funding; HIP-3 margin moves between dexes with one free signature.
- GMX / gTrade on Arbitrum support grouped approval and order where available, keeper fills at the oracle price within your slippage. No Vess fee on these yet.

## Options

- **Traditional Ladder on Derive**. Options opens here by default. View calls and puts by strike and expiry, inspect a live quote, and submit limit orders with optional IOC. Includes wallet-authorized trading sessions, USDC deposits from supported EVM networks, position tracking and closing.
- **Covered Calls and Cash-Secured Puts on Rysk**. Choose a network, asset, settlement currency, expiry, strike and size. Preview live premiums and fees without connecting or funding a wallet. To trade, connect your wallet, approve collateral if needed, sign the quote and track settlement in Vess.

## Swap & Bridge
- Swap supported tokens across EVM networks with LI.FI. The wallet must already support the source chain. The slippage limit is 0.5% or less.

## Everywhere
- **One-click batching** (EIP-5792) on wallets that support it; step-by-step fallback otherwise.
- Dark theme with sage accents, a collapsible desktop sidebar and a mobile menu.
- Local testing on an anvil fork with fake money (`?fork`). Fixed Rate needs a mainnet-exact fork: `anvil --fork-url … --chain-id 1 --hardfork osaka`.

## Not yet
- PT looping on Aave (it lists PT collateral via eModes, but its only live PT — on Plasma — has matured) and Euler.
- Yields section, Perps TP-SL, in-app trading on Lighter / Aster / dYdX, GMX & gTrade referral fees, swap fee (ready once registered with LI.FI), audit.
