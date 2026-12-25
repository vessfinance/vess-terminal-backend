// Venus core pool on BNB Chain. One account holds every collateral and every loan.
import { fetchJson } from '../../lib/http.js';
import type { BorrowRow, LendRow } from '../../types.js';
import { BACKING, EARN, LOANS, priced } from './common.js';

const POOL = '0xfD36E2c2a6789Db23113685031d7F16329158384';
export interface VenusMarket {
  address: string; symbol: string; underlyingAddress: string | null; underlyingSymbol: string; underlyingDecimal: number;
  collateralFactorMantissa: string; liquidationThresholdMantissa: string; isBorrowable: boolean; canBeCollateral: boolean; isListed: boolean; isPriceInvalid: boolean;
  borrowApyDecimal: string; supplyApyDecimal: string; tokenPriceCents: string; liquidityCents: string; totalSupplyUnderlyingCents: number; totalBorrowCents: number;
  supplyCapsMantissa: string; borrowCapsMantissa: string; pausedActionsBitmap: number; poolComptrollerAddress: string;
}
// Paused actions, one bit each: supplying, taking out, borrowing.
const stopped = (m: VenusMarket, bit: number) => (m.pausedActionsBitmap & (1 << bit)) !== 0;
const usd = (cents: string | number) => Number(cents) / 100;
const cap = (m: VenusMarket, mantissa: string) => (Number(mantissa) / 10 ** m.underlyingDecimal) * usd(m.tokenPriceCents);

export function venusRows(markets: VenusMarket[]): (BorrowRow | LendRow)[] {
  // vBNB takes the network's own coin. The market for wrapped BNB does the same job.
  const live = markets.filter((m) => m.isListed && !m.isPriceInvalid && m.symbol !== 'vBNB' && /^0x[0-9a-f]{40}$/i.test(m.underlyingAddress ?? '')
    && m.poolComptrollerAddress.toLowerCase() === POOL.toLowerCase());
  const base = { protocol: 'Venus', chainId: 56, chain: 'BSC', market: 'Core pool' };
  const token = (m: VenusMarket) => priced({ symbol: m.underlyingSymbol, address: m.underlyingAddress!, decimals: m.underlyingDecimal }, usd(m.tokenPriceCents));
  const room = (m: VenusMarket) => cap(m, m.supplyCapsMantissa) - usd(m.totalSupplyUnderlyingCents);
  const backs = live.filter((m) => m.canBeCollateral && Number(m.collateralFactorMantissa) > 0 && BACKING.test(m.underlyingSymbol));
  return live.flatMap((m): (BorrowRow | LendRow)[] => {
    const rows: (BorrowRow | LendRow)[] = [];
    if (EARN.test(m.underlyingSymbol) && !stopped(m, 0) && !stopped(m, 1))
      rows.push({ side: 'lend', ...base, apy: Number(m.supplyApyDecimal), tvlUsd: usd(m.totalSupplyUnderlyingCents), roomUsd: Math.max(0, room(m)), liquidityUsd: usd(m.liquidityCents),
        asset: token(m), tx: { kind: 'venus', pool: POOL, vault: m.address } });
    if (!m.isBorrowable || stopped(m, 2) || !LOANS.test(m.underlyingSymbol)) return rows;
    const left = Math.max(0, Math.min(usd(m.liquidityCents), cap(m, m.borrowCapsMantissa) - usd(m.totalBorrowCents)));
    for (const c of backs) {
      if (c === m) continue;
      rows.push({ ...base, apy: Number(m.borrowApyDecimal), ltv: Number(c.collateralFactorMantissa) / 1e18, lt: Number(c.liquidationThresholdMantissa) / 1e18,
        colApy: Number(c.supplyApyDecimal), liquidityUsd: left, asset: token(m), collateral: token(c),
        ...((stopped(c, 0) || room(c) <= 0) && { full: true }), tx: { kind: 'venus', pool: POOL, vault: m.address, back: c.address } });
    }
    return rows;
  });
}
export async function venus() {
  const { result } = await fetchJson<{ result: VenusMarket[] }>('https://api.venus.io/markets/core-pool?limit=60&chainId=56');
  return venusRows(result);
}
