// Morpho Blue markets (borrow) and curated vaults (lend).
// ponytail: Morpho's GraphQL API is deprecated, removal 2027-01-25. Move to api.morpho.org REST once it exposes APYs.
import { gql } from '../../lib/http.js';
import type { BorrowRow, LendRow, MorphoMarketParams, Token } from '../../types.js';
import { BACKING, EARN, LOANS, priced, tok } from './common.js';

export const MORPHO_API = 'https://blue-api.morpho.org/graphql';

type PricedToken = Token & { price?: { usd: number | null } | null };
export interface MorphoMarket {
  marketId: string; morphoBlue: { address: string; chain: { id: number; network: string } };
  loanAsset: PricedToken; collateralAsset: PricedToken | null; lltv: string; oracle: { address: string } | null; irmAddress: string;
  state: { borrowApy: number; liquidityAssetsUsd: number; collateralAssetsUsd?: number; price?: string | null };
}

export const marketParams = (m: MorphoMarket): MorphoMarketParams => ({
  loanToken: m.loanAsset.address, collateralToken: m.collateralAsset!.address, oracle: m.oracle!.address, irm: m.irmAddress, lltv: m.lltv,
});

export async function morpho(): Promise<BorrowRow[]> {
  const { markets } = await gql<{ markets: { items: MorphoMarket[] } }>(MORPHO_API, `{ markets(first:1000, where:{listed:true, supplyAssetsUsd_gte:1000}){ items{
    marketId morphoBlue{address chain{id network}}
    loanAsset{symbol address decimals price{usd}} collateralAsset{symbol address decimals price{usd}}
    lltv oracle{address} irmAddress state{borrowApy liquidityAssetsUsd} } } }`);
  return markets.items
    .filter(m => m.collateralAsset && BACKING.test(m.collateralAsset.symbol) && LOANS.test(m.loanAsset.symbol) && m.oracle)
    .map(m => {
      const lltv = Number(m.lltv) / 1e18;
      return { protocol: 'Morpho', chainId: m.morphoBlue.chain.id, chain: m.morphoBlue.chain.network, market: m.marketId.slice(0, 10),
        rewardAddress: m.marketId, apy: m.state.borrowApy, ltv: lltv, lt: lltv, colApy: 0, liquidityUsd: m.state.liquidityAssetsUsd,
        asset: priced(m.loanAsset, m.loanAsset.price?.usd), collateral: priced(m.collateralAsset!, m.collateralAsset!.price?.usd), tx: { kind: 'morpho', morpho: m.morphoBlue.address, marketParams: marketParams(m) } };
    });
}

interface Allocation { supplyQueueIndex: number | null; supplyCapUsd: number | null; supplyAssetsUsd: number | null }
// New deposits only go to markets in the supply queue, up to each cap. A vault with none left refuses every deposit.
export const vaultRoom = (allocation?: Allocation[] | null) => {
  if (!allocation) return null;
  const queue = allocation.filter(a => a.supplyQueueIndex != null);
  if (queue.some(a => a.supplyCapUsd == null)) return null;
  return queue.reduce((sum, a) => sum + Math.max(0, a.supplyCapUsd! - (a.supplyAssetsUsd || 0)), 0);
};

// Use after-fee base yield so Merkl rewards are counted only once.
interface Vault { address: string; name: string; chain: { id: number; network: string }; asset: Token; state: { netApyExcludingRewards: number; totalAssetsUsd: number; allocation?: Allocation[] | null }; liquidity: { usd: number } }

export async function morphoVaults(): Promise<LendRow[]> {
  const { vaults } = await gql<{ vaults: { items: Vault[] } }>(MORPHO_API, `{ vaults(first:500, where:{listed:true, totalAssetsUsd_gte:100000}){ items{
    address name chain{id network} asset{symbol address decimals} state{ netApyExcludingRewards totalAssetsUsd allocation{ supplyQueueIndex supplyCapUsd supplyAssetsUsd } } liquidity{ usd } } } }`);
  return vaults.items.filter(v => EARN.test(v.asset.symbol)).map(v => ({
    side: 'lend', protocol: 'Morpho', chainId: v.chain.id, chain: v.chain.network, market: v.name.trim(), rewardAddress: v.address, apy: v.state.netApyExcludingRewards,
    tvlUsd: v.state.totalAssetsUsd, roomUsd: vaultRoom(v.state.allocation), liquidityUsd: v.liquidity.usd, asset: tok(v.asset), tx: { kind: 'vault', vault: v.address },
  }));
}
