import { describe, expect, it } from 'vitest';
import { curveRows } from '../src/services/rates/curve.js';
import { capOf } from '../src/services/rates/euler.js';
import { liquityRows } from '../src/services/rates/liquity.js';
import { type VenusMarket, venusRows } from '../src/services/rates/venus.js';

const POOL = '0xfD36E2c2a6789Db23113685031d7F16329158384';
const venus = (symbol: string, n: string, more: Partial<VenusMarket> = {}): VenusMarket => ({
  address: '0x' + n.repeat(40), symbol: 'v' + symbol, underlyingAddress: '0x' + n.repeat(39) + '0', underlyingSymbol: symbol, underlyingDecimal: 18,
  collateralFactorMantissa: '800000000000000000', liquidationThresholdMantissa: '820000000000000000', isBorrowable: true, canBeCollateral: true, isListed: true, isPriceInvalid: false,
  borrowApyDecimal: '0.04', supplyApyDecimal: '0.02', tokenPriceCents: '100', liquidityCents: '5000000000', totalSupplyUnderlyingCents: 9e9, totalBorrowCents: 4e9,
  supplyCapsMantissa: String(2n * 10n ** 26n), borrowCapsMantissa: String(10n ** 26n), pausedActionsBitmap: 0, poolComptrollerAddress: POOL, ...more,
});

describe('new lenders', () => {
  it('Venus pairs every open collateral with every open loan, up to the borrow cap', () => {
    const rows = venusRows([venus('USDT', '1'), venus('BTCB', '2', { tokenPriceCents: '5000000' }), venus('slisBNB', '3', { isBorrowable: false, pausedActionsBitmap: 4 }), venus('XVS', '4')]);
    const loans = rows.filter((r) => !r.side), usdt = loans.filter((r) => r.asset.symbol === 'USDT');
    expect(usdt.map((r) => r.side ? '' : r.collateral.symbol)).toEqual(['BTCB', 'slisBNB']);
    expect(usdt[0]).toMatchObject({ ltv: 0.8, lt: 0.82, apy: 0.04, liquidityUsd: 5e7 });
    expect(loans.some((r) => r.asset.symbol === 'slisBNB' || r.asset.symbol === 'XVS')).toBe(false);
    expect(venusRows([venus('USDT', '1', { borrowCapsMantissa: String(4n * 10n ** 25n) }), venus('BTCB', '2')]).find((r) => !r.side && r.asset.symbol === 'USDT')?.liquidityUsd).toBe(0);
  });
  it('Venus marks a collateral that takes no more', () => {
    const [row] = venusRows([venus('USDT', '1'), venus('BTCB', '2', { pausedActionsBitmap: 1 })]).filter((r) => !r.side);
    expect(row).toMatchObject({ full: true });
  });
  it('Curve lends less than its discount alone suggests, because the loan is spread over bands', () => {
    const token = (symbol: string) => ({ symbol, address: '0x' + 'a'.repeat(40), decimals: 18 });
    const market = { address: '0x' + 'b'.repeat(40), borrow_apy: 7, borrowable: 2e8, amm_a: 100, price_oracle: 1604, loan_discount: 142900000000000000, liquidation_discount: 92100000000000000, collateral_token: token('WETH'), stablecoin_token: token('crvUSD') };
    const [row] = curveRows([market, { ...market, borrowable: 0 }]);
    // The controller itself answers 80.8% for this market.
    expect(row!.ltv).toBeGreaterThan(0.79);
    expect(row!.ltv).toBeLessThan(0.808);
    expect(row!.lt).toBeCloseTo(0.8625, 3);
    expect(curveRows([{ ...market, borrowable: 0 }])).toHaveLength(0);
  });
  it('Liquity suggests a rate just above the average and leaves a strained branch out', () => {
    const b = { coll_price: '1600', coll_value: '10000000', debt_active: '5000000', interest_rate_avg: '0.0169' };
    const [row] = liquityRows({ WETH: b, wstETH: { ...b, debt_active: '7000000' } }, 1.01);
    expect(row).toMatchObject({ apy: 0.019, min: 2000, tx: { rate: '19000000000000000' } });
    expect(liquityRows({ wstETH: { ...b, debt_active: '7000000' } }, 1)).toHaveLength(0);
  });
  it('reads Euler caps', () => {
    expect(capOf(0n)).toBe(Infinity);
    expect(capOf((250n << 6n) | 12n)).toBe(2.5e12);
  });
});
