// Aave v3: official GraphQL API, every live chain.
import { gql } from '../../lib/http.js';
import type { BorrowRow, LendRow, Token } from '../../types.js';
import { BACKING, EARN, kindOf, LOANS, priced } from './common.js';

const API = 'https://api.v3.aave.com/graphql';

interface EMode { categoryId: number; maxLTV: { value: string }; liquidationThreshold: { value: string }; canBeCollateral: boolean; canBeBorrowed: boolean }
interface Reserve {
  aToken: { address: string }; vToken: { address: string } | null;
  underlyingToken: Token; usdExchangeRate?: string; isFrozen: boolean; isPaused: boolean;
  eModeInfo?: EMode[];
  borrowInfo: { apy: { value: string }; availableLiquidity: { usd: string }; borrowingState: string } | null;
  supplyInfo: {
    canBeCollateral: boolean; maxLTV: { value: string }; liquidationThreshold: { value: string }; apy: { value: string };
    total: { value: string }; supplyCap: { usd: string; amount: { value: string } }; supplyCapReached: boolean;
  };
}
// Aave lends more on pairs whose prices move together, once the account is switched to that pair's mode.
export function bestMode(col: Reserve, debt: Reserve) {
  if (kindOf(col.underlyingToken.symbol) !== kindOf(debt.underlyingToken.symbol)) return null;
  return (col.eModeInfo || [])
    .filter(m => m.canBeCollateral && debt.eModeInfo?.some(d => d.categoryId === m.categoryId && d.canBeBorrowed))
    .sort((a, b) => +b.maxLTV.value - +a.maxLTV.value || a.categoryId - b.categoryId)[0] ?? null;
}
interface Market { name: string; address: string; chain: { chainId: number; name: string }; reserves: Reserve[] }

export async function aave(): Promise<(BorrowRow | LendRow)[]> {
  const { chains } = await gql<{ chains: { chainId: number; name: string }[] }>(API, '{ chains { chainId name } }');
  const ids = chains.filter(c => !/sepolia|testnet/i.test(c.name)).map(c => c.chainId);
  const { markets } = await gql<{ markets: Market[] }>(API, `{ markets(request:{chainIds:${JSON.stringify(ids)}}){
    name address chain{chainId name}
    reserves{ aToken{address} vToken{address} underlyingToken{symbol address decimals} usdExchangeRate isFrozen isPaused
      eModeInfo{ categoryId maxLTV{value} liquidationThreshold{value} canBeCollateral canBeBorrowed }
      borrowInfo{ apy{value} availableLiquidity{usd} borrowingState }
      supplyInfo{ canBeCollateral maxLTV{value} liquidationThreshold{value} apy{value} total{value} supplyCap{usd amount{value}} supplyCapReached } } } }`);

  const out: (BorrowRow | LendRow)[] = [];
  for (const m of markets) {
    const shared = { protocol: 'Aave', chainId: m.chain.chainId, chain: m.chain.name, market: m.name, tx: { kind: 'aave' as const, pool: m.address } };
    const usd = (r: Reserve) => Number(r.usdExchangeRate) || 1;
    const live = m.reserves.filter(r => !r.isFrozen && !r.isPaused);
    for (const r of live) {
      const si = r.supplyInfo;
      if (!EARN.test(r.underlyingToken.symbol) || si.supplyCapReached) continue;
      const total = +si.total.value * usd(r), capped = +si.supplyCap.amount.value > 0;
      out.push({ side: 'lend', ...shared, rewardAddress: r.aToken?.address, apy: +si.apy.value, tvlUsd: total, roomUsd: capped ? Math.max(0, +si.supplyCap.usd - total) : null,
        liquidityUsd: r.borrowInfo ? +r.borrowInfo.availableLiquidity.usd : null, asset: priced(r.underlyingToken, r.usdExchangeRate) });
    }
    // Everything this market lends, against every collateral it takes.
    const backing = live.filter(r => BACKING.test(r.underlyingToken.symbol));
    for (const col of backing)
      for (const r of live) {
        if (r === col || !LOANS.test(r.underlyingToken.symbol) || r.borrowInfo?.borrowingState !== 'ENABLED') continue;
        const si = col.supplyInfo, base = si.canBeCollateral ? +si.maxLTV.value : 0, mode = bestMode(col, r);
        const special = mode && +mode.maxLTV.value > base ? mode : null;
        if (!special && !(base > 0)) continue;
        out.push({ ...shared, rewardAddress: r.vToken?.address, apy: +r.borrowInfo.apy.value,
          ltv: special ? +special.maxLTV.value : base, lt: special ? +special.liquidationThreshold.value : +si.liquidationThreshold.value,
          ...(si.supplyCapReached && { full: true }), colApy: +si.apy.value, liquidityUsd: +r.borrowInfo.availableLiquidity.usd, asset: priced(r.underlyingToken, r.usdExchangeRate), collateral: priced(col.underlyingToken, col.usdExchangeRate),
          tx: { kind: 'aave', pool: m.address, ...(special && { emode: special.categoryId, base: { ltv: base, lt: +si.liquidationThreshold.value } }) } });
      }
  }
  return out;
}
