// Morpho Blue markets (borrow) and curated vaults (lend).
// ponytail: Morpho's GraphQL API is deprecated, removal 2027-01-25. Move to api.morpho.org REST once it exposes APYs.
import { gql } from '../../lib/http.js';
import type { BorrowRow, LendRow, MorphoMarketParams, Token } from '../../types.js';
import { BORROW, COLLATERAL, tok } from './common.js';

export const MORPHO_API = 'https://blue-api.morpho.org/graphql';

export interface MorphoMarket {
  marketId: string; morphoBlue: { address: string; chain: { id: number; network: string } };
  loanAsset: Token; collateralAsset: Token | null; lltv: string; oracle: { address: string } | null; irmAddress: string;
  state: { borrowApy: number; liquidityAssetsUsd: number; collateralAssetsUsd?: number; price?: string | null };
}

export const marketParams = (m: MorphoMarket): MorphoMarketParams => ({
  loanToken: m.loanAsset.address, collateralToken: m.collateralAsset!.address, oracle: m.oracle!.address, irm: m.irmAddress, lltv: m.lltv,
});

export async function morpho(): Promise<BorrowRow[]> {
  const { markets } = await gql<{ markets: { items: MorphoMarket[] } }>(MORPHO_API, `{ markets(first:1000, where:{listed:true, supplyAssetsUsd_gte:1000}){ items{
    marketId morphoBlue{address chain{id network}}
    loanAsset{symbol address decimals} collateralAsset{symbol address decimals}
    lltv oracle{address} irmAddress state{borrowApy liquidityAssetsUsd} } } }`);
  return markets.items
    .filter(m => m.collateralAsset && COLLATERAL.test(m.collateralAsset.symbol) && BORROW.test(m.loanAsset.symbol) && m.oracle)
    .map(m => {
      const lltv = Number(m.lltv) / 1e18;
      return { protocol: 'Morpho', chainId: m.morphoBlue.chain.id, chain: m.morphoBlue.chain.network, market: m.marketId.slice(0, 10),
        rewardAddress: m.marketId, apy: m.state.borrowApy, ltv: lltv, lt: lltv, colApy: 0, liquidityUsd: m.state.liquidityAssetsUsd,
        asset: tok(m.loanAsset), collateral: tok(m.collateralAsset!), tx: { kind: 'morpho', morpho: m.morphoBlue.address, marketParams: marketParams(m) } };
    });
}

// Use after-fee base yield so Merkl rewards are counted only once.
interface Vault { address: string; name: string; chain: { id: number; network: string }; asset: Token; state: { netApyExcludingRewards: number; totalAssetsUsd: number }; liquidity: { usd: number } }

export async function morphoVaults(): Promise<LendRow[]> {
  const { vaults } = await gql<{ vaults: { items: Vault[] } }>(MORPHO_API, `{ vaults(first:500, where:{listed:true, totalAssetsUsd_gte:100000}){ items{
    address name chain{id network} asset{symbol address decimals} state{ netApyExcludingRewards totalAssetsUsd } liquidity{ usd } } } }`);
  return vaults.items.filter(v => BORROW.test(v.asset.symbol)).map(v => ({
    side: 'lend', protocol: 'Morpho', chainId: v.chain.id, chain: v.chain.network, market: v.name.trim(), rewardAddress: v.address, apy: v.state.netApyExcludingRewards,
    tvlUsd: v.state.totalAssetsUsd, roomUsd: null, liquidityUsd: v.liquidity.usd, asset: tok(v.asset), tx: { kind: 'vault', vault: v.address },
  }));
}
