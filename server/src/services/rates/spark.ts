// SparkLend (Aave v3 fork), read on-chain from the Pool's getReserveData.
// ponytail: Ethereum only (Spark's Gnosis market is winding down); liquidity isn't read (shown as unknown).
import { config } from '../../config.js';
import { fetchJson, UpstreamError } from '../../lib/http.js';
import type { BorrowRow, LendRow, Token } from '../../types.js';

const POOL = '0xC13e21B648A5Ee794902342038FF3aDAB66BE987';
const WETH: Token = { symbol: 'WETH', address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', decimals: 18 };
const ASSETS: Token[] = [
  { symbol: 'USDC', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 },
  { symbol: 'USDT', address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', decimals: 6 },
];

// Rates are APRs in ray; compounded per second.
const apy = (ray: bigint) => Math.pow(1 + Number(ray) / 1e27 / 31_536_000, 31_536_000) - 1;

/** ReserveConfigurationMap bits: 0-15 LTV, 16-31 liquidation threshold, 56 active, 57 frozen, 58 borrowing, 60 paused. */
export function decodeReserve(config: bigint, borrowRay: bigint, supplyRay = 0n) {
  const bit = (n: number) => ((config >> BigInt(n)) & 1n) === 1n;
  return { ltv: Number(config & 0xffffn) / 1e4, lt: Number((config >> 16n) & 0xffffn) / 1e4, usable: bit(56) && !bit(57) && !bit(60), borrowable: bit(58),
    apy: apy(borrowRay), supplyApy: apy(supplyRay) };
}

async function reserveData(asset: string) {
  const data = '0x35ea6a75' + asset.slice(2).toLowerCase().padStart(64, '0'); // getReserveData(address)
  const { result, error } = await fetchJson<{ result?: string; error?: { message: string } }>(config.ETH_RPC_URL,
    { body: { jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: POOL, data }, 'latest'] } });
  if (error || !result || result === '0x') throw new UpstreamError('spark rpc: ' + (error?.message ?? 'empty result'));
  const w = (i: number) => BigInt('0x' + result.slice(2 + i * 64, 2 + (i + 1) * 64));
  const token = (i: number) => '0x' + w(i).toString(16).padStart(40, '0');
  return { ...decodeReserve(w(0), w(4), w(2)), receipt: token(8), debt: token(10) };
}

export async function spark(): Promise<(BorrowRow | LendRow)[]> {
  const col = await reserveData(WETH.address), out: (BorrowRow | LendRow)[] = [];
  const base = { protocol: 'Spark', chainId: 1, chain: 'Ethereum', market: 'SparkLend', tx: { kind: 'aave' as const, pool: POOL } };
  for (const a of ASSETS) {
    const d = await reserveData(a.address);
    if (d.usable) out.push({ side: 'lend', ...base, rewardAddress: d.receipt, apy: d.supplyApy, tvlUsd: null, roomUsd: null, liquidityUsd: null, asset: a });
    if (d.usable && d.borrowable) out.push({ ...base, rewardAddress: d.debt, apy: d.apy, ltv: col.ltv, lt: col.lt, colApy: col.supplyApy, liquidityUsd: null, asset: a, collateral: WETH });
  }
  return out;
}
