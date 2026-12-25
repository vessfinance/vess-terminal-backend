// Fluid: T1 vaults (single collateral / single debt) for borrowing, fTokens for lending.
import { fetchJson } from '../../lib/http.js';
import type { BorrowRow, LendRow, Token } from '../../types.js';
import { BACKING, EARN, LOANS, priced } from './common.js';

const API = 'https://api.fluid.instadapp.io/v2';
const CHAINS: Record<string, string> = { 1: 'Ethereum', 42161: 'Arbitrum', 8453: 'Base', 137: 'Polygon', 56: 'BSC', 9745: 'Plasma' };

type FToken = Token & { price: string };
interface FVault {
  id: string; type: string; address: string; borrowable: string; collateralFactor: number; liquidationThreshold: number;
  supplyToken: { token0: FToken }; borrowToken: { token0: FToken };
  borrowRate: { vault: { rate: string } }; supplyRate: { vault: { rate: string } };
}
interface FLend { symbol: string; address: string; assetAddress: string; decimals: number; totalAssets: string; totalRate: string; asset: FToken }

export async function fluid(): Promise<(BorrowRow | LendRow)[]> {
  const settled = await Promise.allSettled([
    ...Object.entries(CHAINS).map(async ([id, chain]): Promise<BorrowRow[]> => {
      const vaults = await fetchJson<FVault[]>(`${API}/${id}/vaults`);
      return vaults.filter(v => v.type === '1' && BACKING.test(v.supplyToken.token0.symbol) && LOANS.test(v.borrowToken.token0.symbol)).map(v => {
        const b = v.borrowToken.token0;
        return { protocol: 'Fluid', chainId: +id, chain, market: `Vault #${v.id}`, rewardAddress: v.address, apy: +v.borrowRate.vault.rate / 1e4,
          ltv: v.collateralFactor / 1e4, lt: v.liquidationThreshold / 1e4, colApy: +v.supplyRate.vault.rate / 1e4,
          liquidityUsd: (Number(v.borrowable) / 10 ** b.decimals) * +b.price, asset: priced(b, b.price), collateral: priced(v.supplyToken.token0, v.supplyToken.token0.price), tx: { kind: 'fluid', vault: v.address } };
      });
    }),
    ...Object.entries(CHAINS).map(async ([id, chain]): Promise<LendRow[]> => {
      const { data } = await fetchJson<{ data: FLend[] }>(`${API}/lending/${id}/tokens`);
      return data.filter(t => EARN.test(t.asset.symbol)).map(t => ({
        side: 'lend', protocol: 'Fluid', chainId: +id, chain, market: t.symbol, rewardAddress: t.address, apy: +t.totalRate / 1e4,
        tvlUsd: Number(t.totalAssets) / 10 ** t.decimals * +t.asset.price, roomUsd: null, liquidityUsd: null,
        asset: priced({ ...t.asset, address: t.assetAddress }, t.asset.price), tx: { kind: 'vault', vault: t.address } }));
    }),
  ]);
  if(settled.every(r=>r.status==='rejected')) throw Error('All Fluid networks unavailable');
  return settled.flatMap((r): (BorrowRow | LendRow)[] => (r.status === 'fulfilled' ? r.value : [])); // one chain down doesn't drop the rest
}
