// Aave v3: official GraphQL API, every live chain.
import { gql } from '../../lib/http.js';
import type { BorrowRow, LendRow, Token } from '../../types.js';
import { BORROW, COLLATERAL, tok } from './common.js';

const API = 'https://api.v3.aave.com/graphql';

interface Reserve {
  aToken: { address: string }; vToken: { address: string } | null;
  underlyingToken: Token; isFrozen: boolean; isPaused: boolean;
  borrowInfo: { apy: { value: string }; availableLiquidity: { usd: string }; borrowingState: string } | null;
  supplyInfo: {
    canBeCollateral: boolean; maxLTV: { value: string }; liquidationThreshold: { value: string }; apy: { value: string };
    total: { value: string }; supplyCap: { usd: string; amount: { value: string } }; supplyCapReached: boolean;
  };
}
interface Market { name: string; address: string; chain: { chainId: number; name: string }; reserves: Reserve[] }

export async function aave(): Promise<(BorrowRow | LendRow)[]> {
  const { chains } = await gql<{ chains: { chainId: number; name: string }[] }>(API, '{ chains { chainId name } }');
  const ids = chains.filter(c => !/sepolia|testnet/i.test(c.name)).map(c => c.chainId);
  const { markets } = await gql<{ markets: Market[] }>(API, `{ markets(request:{chainIds:${JSON.stringify(ids)}}){
    name address chain{chainId name}
    reserves{ aToken{address} vToken{address} underlyingToken{symbol address decimals} isFrozen isPaused
      borrowInfo{ apy{value} availableLiquidity{usd} borrowingState }
      supplyInfo{ canBeCollateral maxLTV{value} liquidationThreshold{value} apy{value} total{value} supplyCap{usd amount{value}} supplyCapReached } } } }`);

  const out: (BorrowRow | LendRow)[] = [];
  for (const m of markets) {
    const base = { protocol: 'Aave', chainId: m.chain.chainId, chain: m.chain.name, market: m.name, tx: { kind: 'aave' as const, pool: m.address } };
    for (const r of m.reserves) {
      const si = r.supplyInfo;
      if (!BORROW.test(r.underlyingToken.symbol) || r.isFrozen || r.isPaused || si.supplyCapReached) continue;
      const total = +si.total.value, capped = +si.supplyCap.amount.value > 0; // stablecoins: token amount ≈ USD
      out.push({ side: 'lend', ...base, rewardAddress: r.aToken?.address, apy: +si.apy.value, tvlUsd: total, roomUsd: capped ? Math.max(0, +si.supplyCap.usd - total) : null,
        liquidityUsd: r.borrowInfo ? +r.borrowInfo.availableLiquidity.usd : null, asset: tok(r.underlyingToken) });
    }
    const col = m.reserves.find(r => COLLATERAL.test(r.underlyingToken.symbol) && r.supplyInfo.canBeCollateral && +r.supplyInfo.maxLTV.value > 0 && !r.isFrozen && !r.isPaused);
    if (!col) continue;
    for (const r of m.reserves) {
      if (!BORROW.test(r.underlyingToken.symbol) || r.borrowInfo?.borrowingState !== 'ENABLED' || r.isFrozen || r.isPaused) continue;
      out.push({ ...base, rewardAddress: r.vToken?.address, apy: +r.borrowInfo.apy.value, ltv: +col.supplyInfo.maxLTV.value, lt: +col.supplyInfo.liquidationThreshold.value,
        colApy: +col.supplyInfo.apy.value, liquidityUsd: +r.borrowInfo.availableLiquidity.usd, asset: tok(r.underlyingToken), collateral: tok(col.underlyingToken) });
    }
  }
  return out;
}
