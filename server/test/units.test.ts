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

import { paradexExpiry } from '../src/services/options/venues.js';
describe('options', () => {
  it('reads Paradex expiry codes (crypto 08:00 UTC, TradFi 16:00 UTC)', () => {
    expect(new Date(paradexExpiry('11DEC26', 'ETH') * 1000).toISOString()).toBe('2026-12-11T08:00:00.000Z');
    expect(new Date(paradexExpiry('2JAN27', 'US500') * 1000).toISOString()).toBe('2027-01-02T16:00:00.000Z');
  });
});
