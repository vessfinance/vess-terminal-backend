import { describe, expect, it } from 'vitest';
import { catOfGroup, norm } from '../src/services/perps/common.js';
import { gtradeFunding } from '../src/services/perps/gtrade.js';
import { decodeReserve } from '../src/services/rates/spark.js';

describe('spark decodeReserve', () => {
  it('reads LTV, threshold, flags and ray rates', () => {
    const d = decodeReserve(8000n | (8500n << 16n) | (1n << 56n) | (1n << 58n), 5n * 10n ** 25n, 2n * 10n ** 25n);
    expect(d).toMatchObject({ ltv: 0.8, lt: 0.85, usable: true, borrowable: true });
    expect(d.apy).toBeCloseTo(0.05127, 4); // 5% APR compounded per second
    expect(d.supplyApy).toBeCloseTo(0.0202, 4);
  });
  it('frozen or paused reserves are not usable', () => {
    expect(decodeReserve((1n << 56n) | (1n << 57n), 0n).usable).toBe(false);
    expect(decodeReserve((1n << 56n) | (1n << 60n), 0n).usable).toBe(false);
  });
});

describe('perp symbols', () => {
  it('groups the same asset across venues', () => {
    expect(['kPEPE', '1000PEPE', '1000000MOG', '1MBABYDOGE', 'GOLD', 'SP500', 'btc'].map(norm)).toEqual(['PEPE', 'PEPE', 'MOG', 'BABYDOGE', 'XAU', 'US500', 'BTC']);
  });
  it('leaves real K-tickers alone', () => {
    expect(['KAITO', 'KAS', 'KNC'].map(norm)).toEqual(['KAITO', 'KAS', 'KNC']);
  });
  it('maps gTrade groups to categories', () => {
    expect(['crypto', 'altcoins', 'forex-minor', 'stocks-2', 'commodities-1', 'indices'].map(catOfGroup)).toEqual(['crypto', 'crypto', 'fx', 'equities', 'commodities', 'indices']);
  });
});

describe('gTrade funding units', () => {
  // live sample: rate 383986945703 with long OI 2× short → /holding-rates said long 1.389e-5/h, short −2.779e-5/h
  it('matches gTrade holding-rates', () => {
    const f = gtradeFunding('383986945703', 6.03, 3.015);
    expect(f.long / 8760).toBeCloseTo(1.3824e-5, 8);
    expect(f.short / 8760).toBeCloseTo(-2.7647e-5, 8);
  });
});

import { parseRyskMarkets } from '../src/services/options/rysk.js';

it('reads covered calls and cash-secured puts from the Rysk asset and inventory feeds', () => {
  const asset = '0x5555555555555555555555555555555555555555';
  const strikeAsset = '0xb88339cb7199b77e23db6e890353e22632ba630f';
  const base = { expiration_timestamp: 4e9, index: 60, apy: 12 };
  const combinations = {
    call: { ...base, isPut: false, strike: 70, products: [{ asset, strikeAsset, collateralAsset: asset }] },
    put: { ...base, isPut: true, strike: 50, products: [{ asset, strikeAsset, collateralAsset: strikeAsset }] },
  };
  const props = {
    serverAssets: { 999: [{ chainId: 999, active: true, address: asset, underlying: 'HYPE', symbol: 'WHYPE',
      underlyingAssetAddress: asset, decimals: 18, minTradeSize: '25000000000000000000', maxTradeSize: '5000000000000000000000' }] },
    serverInventory: { HYPE: { combinations } },
  };
  expect(parseRyskMarkets(props.serverAssets, props.serverInventory)).toMatchObject([
    { type: 'call', asset: 'WHYPE', currency: 'USDC', strike: 70, apr: 0.12, assetAddress: asset, collateralAsset: asset, decimals: 18 },
    { type: 'put', asset: 'WHYPE', currency: 'USDC', strike: 50, apr: 0.12, usd: strikeAsset, collateralAsset: strikeAsset, decimals: 6 },
  ]);
});
