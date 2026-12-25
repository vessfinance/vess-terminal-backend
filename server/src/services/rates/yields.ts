// What a token earns by itself while it sits as collateral: staking, savings and credit tokens. DefiLlama reads each issuer.
// Aave and Morpho publish some too, and fill the gaps.
import { swr } from '../../lib/cache.js';
import { fetchJson, gql } from '../../lib/http.js';
import { MORPHO_API } from './morpho.js';
import { aaveYields } from './aave4.js';

// Token: [DefiLlama project, the symbol it uses there]. Only the issuer's own pool counts.
const ISSUERS: Record<string, [project: string, symbol: string]> = {
  wstETH: ['lido', 'STETH'], weETH: ['ether.fi-stake', 'WEETH'], rETH: ['rocket-pool', 'RETH'], cbETH: ['coinbase-wrapped-staked-eth', 'CBETH'],
  osETH: ['stakewise-v3', 'OSETH'], ETHx: ['stader', 'ETHX'], ezETH: ['renzo', 'EZETH'], rsETH: ['kelp', 'RSETH'], LsETH: ['liquid-collective', 'LSETH'],
  wOETH: ['origin-ether', 'OETH'], wsuperOETHb: ['origin-ether', 'SUPEROETHB'], tETH: ['treehouse-protocol', 'TETH'], savETH: ['avant-aveth', 'SAVETH'],
  sUSDe: ['ethena-usde', 'SUSDE'], sUSDS: ['sky-lending', 'SUSDS'], syrupUSDC: ['maple', 'USDC'], syrupUSDT: ['maple', 'USDT'], syrupUSDG: ['maple', 'USDG'],
  sUSDai: ['usd-ai', 'SUSDAI'], siUSD: ['infinifi', 'SIUSD'], reUSD: ['re', 'REUSD'], reUSDe: ['re', 'REUSDE'], USD3: ['3jane-lending', 'USD3'],
  strUSD: ['tori-finance', 'STRUSD'], savUSD: ['avant-avusd', 'SAVUSD'], PRIME: ['hastra', 'PRIME'], LBTC: ['lombard-lbtc', 'LBTC'],
  wBETH: ['binance-staked-eth', 'WBETH'], slisBNB: ['lista-liquid-staking', 'SLISBNB'],
};
interface Pool { project: string; symbol: string; apyBase: number | null; tvlUsd: number }

export function pickYields(pools: Pool[]) {
  const out: Record<string, number> = {};
  for (const [token, [project, symbol]] of Object.entries(ISSUERS)) {
    const best = pools
      .filter((p) => p.project === project && p.symbol.toUpperCase() === symbol && (p.apyBase ?? 0) > 0)
      .sort((a, b) => b.tvlUsd - a.tvlUsd)[0];
    if (best) out[token] = best.apyBase! / 100;
  }
  return out;
}
async function morphoYields() {
  const { markets } = await gql<{ markets: { items: { collateralAsset: { symbol: string; yield: { apr: number } | null } | null }[] } }>(MORPHO_API,
    '{ markets(first:1000, where:{listed:true, supplyAssetsUsd_gte:100000}){ items{ collateralAsset{ symbol yield{apr} } } } }');
  return Object.fromEntries(markets.items.flatMap(({ collateralAsset: c }) => (c?.yield && c.yield.apr > 0 ? [[c.symbol, c.yield.apr]] : [])));
}
// The pool list is large and staking yields move slowly, so once an hour is enough.
export const yieldCache = swr('rates:yields', 3600_000, async () => {
  const [llama, morpho] = await Promise.allSettled([
    fetchJson<{ data: Pool[] }>('https://yields.llama.fi/pools', { timeoutMs: 30_000 }).then((r) => pickYields(r.data)),
    morphoYields(),
  ]);
  const found = { ...(morpho.status === 'fulfilled' ? morpho.value : {}), ...(llama.status === 'fulfilled' ? llama.value : {}) };
  if (!Object.keys(found).length) throw Error('No yields');
  return found;
});
export const ownYield = (symbol: string) => {
  const found: Record<string, number> = { ...aaveYields(), ...yieldCache.read()?.value };
  return found[symbol] ?? 0;
};
