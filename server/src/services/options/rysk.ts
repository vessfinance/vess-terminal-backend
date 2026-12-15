import { fetchJson } from '../../lib/http.js';
import { z } from 'zod';
import { config } from '../../config.js';
import { swr } from '../../lib/cache.js';
import type { RyskMarket } from '../../types.js';

interface Asset {
  chainId: number; address: string; symbol: string; underlying: string; active: boolean;
  underlyingAssetAddress: string; decimals: number; minTradeSize: string; maxTradeSize: string;
  marketStatus?: { isOpen: boolean };
}
interface Combination {
  isPut: boolean; expiration_timestamp: number; strike: number; index: number; apy: number;
  products: { asset: string; strikeAsset: string; collateralAsset: string }[];
}
type Assets = Record<string, Asset[]>;
type Inventory = Record<string, { combinations: Record<string, Combination> }>;

// Only these six-decimal settlement assets are supported by the order ticket.
const currencies: Record<string, [number, string]> = {
  '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': [1, 'USDC'],
  '0xdac17f958d2ee523a2206206994597c13d831ec7': [1, 'USDT'],
  '0xb88339cb7199b77e23db6e890353e22632ba630f': [999, 'USDC'],
  '0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb': [999, 'USDT0'],
};

export function parseRyskMarkets(serverAssets: Assets, serverInventory: Inventory): RyskMarket[] {
  const assets = new Map(Object.values(serverAssets).flat()
    .filter(a => a.active && a.marketStatus?.isOpen !== false)
    .map(a => [`${a.chainId}:${a.address.toLowerCase()}`, a]));
  const markets: RyskMarket[] = [];
  for (const [underlying, inventory] of Object.entries(serverInventory)) {
    for (const item of Object.values(inventory.combinations)) {
      if (!(item.expiration_timestamp > Date.now() / 1000 && item.strike > 0 && item.index > 0)) continue;
      for (const product of item.products) {
        const usd = product.strikeAsset.toLowerCase();
        if (!Object.hasOwn(currencies, usd)) continue;
        const [chainId, currency] = currencies[usd];
        const asset = assets.get(`${chainId}:${product.asset.toLowerCase()}`);
        const collateralAsset = product.collateralAsset.toLowerCase();
        if (!asset || asset.underlying !== underlying || collateralAsset !== (item.isPut ? usd : product.asset.toLowerCase())) continue;
        const { underlyingAssetAddress, decimals, minTradeSize, maxTradeSize } = asset;
        if (!/^0x[\da-f]{40}$/i.test(underlyingAssetAddress) || !/^0x[\da-f]{40}$/.test(collateralAsset)
          || !Number.isInteger(decimals) || decimals < 0 || decimals > 18
          || !/^[1-9]\d{0,77}$/.test(minTradeSize) || !/^[1-9]\d{0,77}$/.test(maxTradeSize)
          || BigInt(minTradeSize) > BigInt(maxTradeSize)) continue;
        markets.push({
          asset: asset.symbol, underlying, chainId, currency, type: item.isPut ? 'put' : 'call',
          assetAddress: underlyingAssetAddress.toLowerCase(), collateralAsset, usd,
          decimals: item.isPut ? 6 : decimals, minTradeSize, maxTradeSize,
          expiry: item.expiration_timestamp, strike: item.strike, spot: item.index,
          apr: Number.isFinite(item.apy) ? item.apy / 100 : null,
        });
      }
    }
  }
  return markets;
}

async function ryskData<T>(path: 'assets' | 'inventory'): Promise<T> {
  const entries = z.record(z.string(),z.looseObject({combinations:z.record(z.string(),z.looseObject({products:z.array(z.looseObject({}))}))}));
  const assets = z.record(z.string(),z.array(z.looseObject({address:z.string(),symbol:z.string()})));
  return fetchJson<T>('https://v12.rysk.finance/api/'+path,{schema:path==='assets'?assets:entries});
}

// A strike from an old snapshot can become a restricted custom strike as spot moves.
export const ryskCache = swr('options:rysk-inventory', config.RYSK_TTL_MS, async () => {
  const [assets, inventory] = await Promise.all([ryskData<Assets>('assets'), ryskData<Inventory>('inventory')]);
  const rows = parseRyskMarkets(assets, inventory);
  if (!rows.length) throw new Error('No active Rysk markets');
  return { at: Date.now(), rows };
});
