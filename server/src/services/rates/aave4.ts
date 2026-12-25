// Aave v4: every spoke is its own market. Reserves are numbered, and one spoke can lend the same token from two hubs.
import { gql } from '../../lib/http.js';
import type { BorrowRow, LendRow } from '../../types.js';
import { BACKING, EARN, LOANS, priced } from './common.js';

const API = 'https://api.aave.com/graphql';
type Pct = { normalized: string };
type Usd = { exchange: { value: string } };
export interface Reserve4 {
  onChainId: string; chain: { chainId: number; name: string }; spoke: { name: string; address: string };
  canBorrow: boolean; canSupply: boolean; canUseAsCollateral: boolean; status: { frozen: boolean; paused: boolean; active: boolean };
  asset: { hub: { name: string }; underlying: { address: string; info: { symbol: string; decimals: number } } };
  settings: { collateralFactor: Pct; collateralRisk: Pct };
  summary: { supplied: Usd & { exchangeRate: string | { value: string } }; suppliable: Usd; borrowable: Usd; supplyApy: Pct; borrowApy: Pct; underlyingApy: Pct };
}
const share = (p?: Pct | null) => Number(p?.normalized ?? 0) / 100;
const worth = (u?: Usd | null) => Number(u?.exchange.value ?? 0);
let own: Record<string, number> = {};
/** What these tokens earn by themselves, as Aave publishes it. */
export const aaveYields = () => own;

export function rows4(reserves: Reserve4[]): (BorrowRow | LendRow)[] {
  const out: (BorrowRow | LendRow)[] = [];
  const live = reserves.filter((r) => r.status.active && !r.status.frozen && !r.status.paused);
  const token = (r: Reserve4) => {
    const { address, info } = r.asset.underlying, rate = r.summary.supplied.exchangeRate;
    return priced({ address, symbol: info.symbol, decimals: info.decimals }, typeof rate === 'string' ? rate : rate?.value);
  };
  const base = (r: Reserve4) => ({ protocol: 'Aave v4', chainId: r.chain.chainId, chain: r.chain.name });
  for (const r of live) {
    const { symbol } = r.asset.underlying.info, spoke = r.spoke.address, reserve = Number(r.onChainId);
    if (r.canSupply && r.canBorrow && EARN.test(symbol) && worth(r.summary.supplied) > 0)
      out.push({ side: 'lend', ...base(r), market: r.spoke.name + ', ' + r.asset.hub.name, apy: share(r.summary.supplyApy), tvlUsd: worth(r.summary.supplied),
        roomUsd: worth(r.summary.suppliable), liquidityUsd: worth(r.summary.borrowable), asset: token(r), tx: { kind: 'aave4', spoke, reserve } });
    if (!r.canBorrow || !LOANS.test(symbol)) continue;
    for (const col of live) {
      if (col === r || col.spoke.address !== spoke || col.chain.chainId !== r.chain.chainId || !col.canUseAsCollateral) continue;
      const factor = share(col.settings.collateralFactor);
      if (!(factor > 0) || !BACKING.test(col.asset.underlying.info.symbol) || col.asset.underlying.address === r.asset.underlying.address) continue;
      // Riskier collateral makes the loan dearer by its own percentage.
      out.push({ ...base(r), market: r.spoke.name, apy: share(r.summary.borrowApy) * (1 + share(col.settings.collateralRisk)), ltv: factor, lt: factor,
        colApy: share(col.summary.supplyApy), liquidityUsd: worth(r.summary.borrowable), asset: token(r), collateral: token(col),
        ...(!col.canSupply && { full: true }), tx: { kind: 'aave4', spoke, reserve, back: Number(col.onChainId) } });
    }
  }
  return out;
}

export async function aave4(): Promise<(BorrowRow | LendRow)[]> {
  const { chains } = await gql<{ chains: { chainId: number }[] }>(API, '{ chains(request:{query:{filter:MAINNET_ONLY}}){ chainId } }');
  const { reserves } = await gql<{ reserves: Reserve4[] }>(API, `{ reserves(request:{query:{chainIds:${JSON.stringify(chains.map((c) => c.chainId))}}, filter:ALL}){
    onChainId chain{chainId name} spoke{name address} canBorrow canSupply canUseAsCollateral status{frozen paused active}
    asset{ hub{name} underlying{address info{symbol decimals}} } settings{ collateralFactor{normalized} collateralRisk{normalized} }
    summary{ supplied{exchange{value} exchangeRate{value}} suppliable{exchange{value}} borrowable{exchange{value}} supplyApy{normalized} borrowApy{normalized} underlyingApy{normalized} } } }`);
  own = Object.fromEntries(reserves.filter((r) => share(r.summary.underlyingApy) > 0).map((r) => [r.asset.underlying.info.symbol, share(r.summary.underlyingApy)]));
  return rows4(reserves);
}
