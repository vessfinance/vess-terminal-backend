// Curve: crvUSD against one collateral. As the price falls the collateral turns into crvUSD bit by bit, over ten bands here.
import { fetchJson } from '../../lib/http.js';
import type { BorrowRow } from '../../types.js';
import { BACKING, priced } from './common.js';

export const BANDS = 10;
export interface CurveMarket {
  address: string; borrow_apy: number; borrowable: number; amm_a: number; price_oracle: number; loan_discount: number; liquidation_discount: number;
  collateral_token: { address: string; symbol: string; decimals: number }; stablecoin_token: { address: string; symbol: string; decimals: number };
}
// What the bands take off the highest loan, as Curve's controller counts it.
const kept = (discount: number, A: number) => (1 - discount / 1e18) * (1 - BANDS / (2 * A));
export const curveRows = (markets: CurveMarket[]): BorrowRow[] =>
  markets
    .filter((m) => m.borrowable >= 25_000 && BACKING.test(m.collateral_token.symbol) && m.stablecoin_token.symbol === 'crvUSD')
    .map((m) => ({
      protocol: 'Curve', chainId: 1, chain: 'Ethereum', market: m.collateral_token.symbol, apy: m.borrow_apy / 100,
      ltv: kept(m.loan_discount, m.amm_a) - 0.012, lt: kept(m.liquidation_discount, m.amm_a), colApy: 0, liquidityUsd: m.borrowable,
      asset: priced(m.stablecoin_token, 1), collateral: priced(m.collateral_token, m.price_oracle), tx: { kind: 'curve' as const, vault: m.address },
    }));
export async function curve() {
  const { data } = await fetchJson<{ data: CurveMarket[] }>('https://prices.curve.finance/v1/crvusd/markets/ethereum?page=1&per_page=50');
  return curveRows(data);
}
