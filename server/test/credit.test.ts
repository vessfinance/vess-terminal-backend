import { ethers } from 'ethers';
import { expect, it } from 'vitest';
import { decodeCalls, encodeCalls, toText } from '../src/lib/chain.js';
import { bestMode } from '../src/services/rates/aave.js';
import { type Reserve4, rows4 } from '../src/services/rates/aave4.js';
import { kindOf } from '../src/services/rates/common.js';
import { withPrices } from '../src/services/rates/index.js';
import { keepsWorth, nextSales, salesOf } from '../src/services/rates/tradable.js';
import { pickYields } from '../src/services/rates/yields.js';
import type { BorrowRow } from '../src/types.js';

const at = (n: number) => '0x' + String(n).repeat(40);

it('packs and reads multicalls the way ethers does', () => {
  const abi = new ethers.Interface(['function aggregate3((address,bool,bytes)[]) returns ((bool,bytes)[])']);
  const calls: [string, string][] = [[at(1), '0x95d89b41'], [at(2), '0x70a08231' + '3'.repeat(40).padStart(64, '0')]];
  expect(encodeCalls(calls)).toBe(abi.encodeFunctionData('aggregate3', [calls.map(([to, data]) => [to, true, data])]));
  const text = ethers.AbiCoder.defaultAbiCoder().encode(['string'], ['USD₮0']);
  const answer = abi.encodeFunctionResult('aggregate3', [[[true, text], [false, '0x'], [true, ethers.toBeHex(7, 32)]]]);
  const [name, failed, seven] = decodeCalls(answer);
  expect([toText(name), failed, seven]).toEqual(['USD₮0', null, [7n]]);
  expect(toText([BigInt(ethers.encodeBytes32String('MKR'))])).toBe('MKR');
});

it('knows which prices move together', () => {
  expect(['wstETH', 'syrupUSDC', 'USDC', 'LBTC', 'LINK', 'PEPE'].map(kindOf)).toEqual(['ETH', 'USD', 'USD', 'BTC', 'other', null]);
});

it('uses an Aave mode only for a pair whose prices move together', () => {
  const mode = (categoryId: number, max: string, back: boolean, loan: boolean) =>
    ({ categoryId, maxLTV: { value: max }, liquidationThreshold: { value: '0.95' }, canBeCollateral: back, canBeBorrowed: loan });
  const reserve = (symbol: string, eModeInfo: unknown[]) => ({ underlyingToken: { symbol, address: at(1), decimals: 18 }, eModeInfo }) as never;
  const staked = reserve('wstETH', [mode(1, '0.9', true, false), mode(3, '0.93', true, false), mode(9, '0.95', false, true)]);
  const eth = reserve('WETH', [mode(1, '0.9', false, true), mode(3, '0.93', true, true)]);
  expect(bestMode(staked, eth)?.categoryId).toBe(3);
  expect(bestMode(staked, reserve('USDC', [mode(3, '0.93', false, true)]))).toBe(null);
});

it('pairs Aave v4 reserves within a spoke and charges for riskier collateral', () => {
  const pct = (n: number) => ({ normalized: String(n) }), usd = (n: number) => ({ exchange: { value: String(n) } });
  const reserve = (id: number, symbol: string, spoke: number, loan: boolean, factor: number, risk = 0) => ({
    onChainId: String(id), chain: { chainId: 1, name: 'Ethereum' }, spoke: { name: 'Main', address: at(spoke) }, canBorrow: loan, canSupply: true, canUseAsCollateral: factor > 0,
    status: { frozen: false, paused: false, active: true }, asset: { hub: { name: 'Core' }, underlying: { address: at(id + 1), info: { symbol, decimals: 18 } } },
    settings: { collateralFactor: pct(factor), collateralRisk: pct(risk) },
    summary: { supplied: { ...usd(5e6), exchangeRate: '2' }, suppliable: usd(1e6), borrowable: usd(2e6), supplyApy: pct(1), borrowApy: pct(4), underlyingApy: pct(0) },
  }) as unknown as Reserve4;
  const rows = rows4([reserve(0, 'USDC', 1, true, 0), reserve(1, 'WETH', 1, false, 80), reserve(2, 'wstETH', 1, false, 75, 25), reserve(3, 'WETH', 2, false, 80)]);
  const loans = rows.filter((r): r is BorrowRow => !r.side);
  expect(loans.map((r) => [r.collateral.symbol, +r.apy.toFixed(3), r.ltv, r.tx])).toEqual([
    ['WETH', 0.04, 0.8, { kind: 'aave4', spoke: at(1), reserve: 0, back: 1 }],
    ['wstETH', 0.05, 0.75, { kind: 'aave4', spoke: at(1), reserve: 0, back: 2 }],
  ]);
  expect(rows.filter((r) => r.side)).toHaveLength(1);
});

it('puts on-chain sources in dollars and drops loans nobody can price', () => {
  const token = (symbol: string, usd?: number) => ({ symbol, address: at(1), decimals: 18, ...(usd && { usd }) });
  const row = (protocol: string, asset: object, collateral: object) =>
    ({ protocol, chainId: 1, chain: 'Ethereum', market: '', apy: 0.02, ltv: 0.8, lt: 0.85, colApy: 0, liquidityUsd: 10, asset, collateral, tx: { kind: 'aave', pool: at(1) } }) as BorrowRow;
  const out = withPrices([
    row('Aave', token('USDC', 1), token('wstETH', 2400)), row('Compound', token('WETH'), token('wstETH')), row('Compound', token('USDC'), token('COMP')),
  ], 2000) as BorrowRow[];
  expect(out.map((r) => [r.asset.usd, r.collateral.usd, r.liquidityUsd])).toEqual([[1, 2400, 10], [2000, 2400, 20000]]);
});

it("takes each token's yield from its issuer only", () => {
  const pool = (project: string, symbol: string, apyBase: number, tvlUsd: number) => ({ project, symbol, apyBase, tvlUsd });
  expect(pickYields([pool('pendle-v2', 'SUSDE', 20, 9e9), pool('ethena-usde', 'SUSDE', 4.8, 8e8), pool('lido', 'STETH', 2.5, 1e10), pool('maple', 'USDC', 4.8, 6e8)]))
    .toEqual({ sUSDe: 0.048, wstETH: 0.025, syrupUSDC: 0.048 });
});

it('tries each collateral once, against the loan token with the most to lend', () => {
  const row = (collateral: number, asset: number, liquidityUsd: number, chainId = 1) =>
    ({ chainId, liquidityUsd, asset: { symbol: 'USDC', address: at(asset), decimals: 6, usd: 1 }, collateral: { symbol: 'X', address: at(collateral), decimals: 18, usd: 2 } }) as BorrowRow;
  const sales = [...salesOf([row(1, 2, 5), row(1, 3, 9), row(4, 2, 1), row(5, 2, 1, 999)]).values()];
  expect(sales.map((r) => [r.collateral.address, r.asset.address])).toEqual([[at(1), at(3)], [at(4), at(2)]]);
  const now = 1e12, all = salesOf([row(1, 2, 5), row(4, 2, 1), row(6, 2, 1)]);
  const known = { ['1:' + at(1)]: { ok: true, at: now - 1000 }, ['1:' + at(4)]: { ok: false, at: now - 7 * 3600_000 } };
  expect(nextSales(all, known, now).map(([key]) => key)).toEqual(['1:' + at(6), '1:' + at(4)]);
  expect([keepsWorth(2990, 3000, 1), keepsWorth(2900, 3000, 1)]).toEqual([true, false]);
});
