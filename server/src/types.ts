// Response shapes of the public API. The frontend (index.html today, the Vite app next) consumes exactly these,
// so import them from here instead of redefining: `import type { RatesPayload } from '<server>/src/types'`.

export interface Token { symbol: string; address: string; decimals: number }

export interface MorphoMarketParams { loanToken: string; collateralToken: string; oracle: string; irm: string; lltv: string }

/** How the frontend talks to the market on-chain. */
export type TxTarget =
  | { kind: 'aave'; pool: string }                                     // Aave v3 / SparkLend Pool
  | { kind: 'morpho'; morpho: string; marketParams: MorphoMarketParams } // Morpho Blue market
  | { kind: 'fluid'; vault: string }                                    // Fluid T1 vault
  | { kind: 'vault'; vault: string };                                   // ERC-4626 (Morpho vaults, Fluid lending)

interface Incentives {
  rewardAddress?: string; // receipt/debt token, or the full Morpho market ID
  merkl?: { apr: number; tokens: string[]; description: string; endsAt: number };
}

/** Borrow a stablecoin against ETH. apy/colApy/ltv/lt are fractions (0.05 = 5%). */
export interface BorrowRow extends Incentives {
  side?: undefined;
  protocol: string; chainId: number; chain: string; market: string;
  apy: number;            // borrow APY
  ltv: number;            // borrow limit
  lt: number;             // liquidation threshold
  colApy: number;         // what the ETH collateral earns
  liquidityUsd: number | null;
  asset: Token; collateral: Token; tx: TxTarget;
}

/** Deposit a stablecoin to earn. */
export interface LendRow extends Incentives {
  side: 'lend';
  protocol: string; chainId: number; chain: string; market: string;
  apy: number;
  tvlUsd: number | null;      // deposits in the market
  roomUsd: number | null;     // supply cap left (null = no cap)
  liquidityUsd: number | null; // withdrawable now
  asset: Token; tx: TxTarget;
}

/** Pendle PT used as Morpho collateral (PT loop). */
export interface PtRow {
  side: 'pt';
  protocol: 'Morpho'; chainId: number; chain: string;
  market: string;              // PT symbol
  pendleMarket: string;
  expiry: string; expired: boolean;
  fixedApy: number; underlyingApy: number | null; pendleLiquidityUsd: number;
  apy: number;                 // Morpho borrow APY
  ltv: number; lt: number;
  liquidityUsd: number; collateralUsd: number;
  oraclePx: number;            // Morpho's value of 1 PT in loan-token units
  routable: boolean | null;    // Pendle can trade loan token ⇄ PT (null = unknown)
  asset: Token; collateral: Token;
  tx: Extract<TxTarget, { kind: 'morpho' }>;
}

/** Morpho Midnight fixed-rate market × maturity (via Tenor). Rates are APRs before fees. */
export interface FixedRow {
  side: 'fixed';
  chainId: number; chain: string;
  marketId: string; maturityId: string; maturesAt: number; // unix seconds
  asset: Token;
  collaterals: (Token & { lltv: number })[];
  lendRate: number | null; borrowRate: number | null;
  lendLiq: number; borrowLiq: number; // token units
}

export type RateRow = BorrowRow | LendRow | PtRow | FixedRow;

export interface RatesPayload {
  pending?: ('pt' | 'fixed' | 'merkl')[];
  updatedAt: string | null;
  ethUsd: number | null;
  errors: Record<string, string>; // source → last error (its previous data is still served)
  rates: BorrowRow[]; lend: LendRow[]; pt: PtRow[]; fixed: FixedRow[];
}

// ---------- perps ----------
export type Venue = 'hl' | 'gmx' | 'gtrade' | 'lighter' | 'aster' | 'dydx';
export type PerpCategory = 'crypto' | 'equities' | 'commodities' | 'indices' | 'fx';

/**
 * One perp market. fl / fs = yearly cost of holding a long / short as a fraction (negative = that side earns).
 * GMX and gTrade include their borrow fee in fl/fs.
 */
export interface PerpRow {
  v: Venue;
  id: string | number;          // venue market id (HL coin, GMX market token, gTrade pair index, …)
  s: string;                    // normalized asset symbol (groups the same asset across venues)
  n: string;                    // display name on that venue
  c: PerpCategory;
  px: number;
  ch: number | null;            // 24h change, fraction
  vol: number | null;           // 24h volume, USD
  oi: number | null;            // open interest, USD
  fl: number | null; fs: number | null;
  takerFee?: number | null; // fraction of notional, when published
  minQuote?: number;
  deployerFeeScale?: string;
  growthMode?: string;
  lev: number | null;           // max leverage
  dex?: string;                 // Hyperliquid: HIP-3 dex ('' = main)
  a?: number;                   // Hyperliquid asset id
  sz?: number; iso?: boolean;   // Hyperliquid size decimals, isolated-only
  pool?: GmxPool | GtradePool;
}

export interface GmxPool {
  name: string; idx: string; dec: number; sym: string | undefined; long: string;
  liqL: number; liqS: number; oiL: number; oiS: number;
  fundL: number; fundS: number; borL: number; borS: number; liq: number;
}
export interface GtradePool {
  oiL: number; oiS: number; fundL: number; fundS: number; bor: number;
  fee: number; minPos: number; minLev: number; spread: number;
}

export interface GmxMarketRef { s: string; n: string; idx: string; dec: number; long: string }

export interface PerpsPayload {
  at: number;
  errors: Partial<Record<Venue, string>>;
  rows: PerpRow[];
  gmxAll: Record<string, GmxMarketRef>; // every GMX USDC pool by market token (lowercase), for positions
}

// ---------- options ----------
export interface RyskMarket {
  asset: string; underlying: string; chainId: number; currency: string; type: 'call' | 'put';
  assetAddress: string; collateralAsset: string; usd: string;
  decimals: number; minTradeSize: string; maxTradeSize: string;
  expiry: number; strike: number; spot: number; apr: number | null;
}

export type OptVenue = 'derive';

/** One option contract on one venue. Prices in USD per contract (1 contract = 1 unit of the underlying). */
export interface OptionRow {
  v: OptVenue;
  id: string;                 // venue instrument name
  u: string;                  // normalized underlying (ETH, BTC, XAU, …)
  exp: number;                // expiry, unix seconds
  k: number;                  // strike
  t: 'C' | 'P';
  bid: number | null; ask: number | null; bidSz: number | null; askSz: number | null; // null = not in bulk data (fetch the book) or empty
  mark: number | null; iv: number | null;
  delta: number | null; gamma: number | null; theta: number | null; vega: number | null;
  oi: number | null; idx: number | null; // open interest (contracts), underlying index price
  x?: Record<string, string | number>;    // venue-specific order params (Derive asset/subId/manager, tick sizes, …)
}

export interface OptionsIndex {
  at: number;
  errors: Partial<Record<OptVenue, string>>;
  underlyings: { u: string; idx: number | null; venues: OptVenue[]; contracts: number; expiries: number[] }[];
}

export interface OptionsChain { at: number; errors: Partial<Record<OptVenue, string>>; u: string; rows: OptionRow[] }
