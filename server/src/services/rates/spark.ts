// SparkLend (an Aave v3 fork), read on-chain.
// ponytail: Ethereum only (Spark's Gnosis market is winding down).
import { type Call, arg, readChain, toAddress, toText } from '../../lib/chain.js';
import type { BorrowRow, LendRow, Token } from '../../types.js';
import { BACKING, EARN, kindOf, LOANS } from './common.js';

const POOL = '0xC13e21B648A5Ee794902342038FF3aDAB66BE987';

// Rates are APRs in ray; compounded per second.
const apy = (ray: bigint) => Math.pow(1 + Number(ray) / 1e27 / 31_536_000, 31_536_000) - 1;

/** ReserveConfigurationMap bits: 0-15 LTV, 16-31 liquidation threshold, 56 active, 57 frozen, 58 borrowing, 60 paused, 168-175 e-mode. */
export function decodeReserve(config: bigint, borrowRay: bigint, supplyRay = 0n) {
  const bit = (n: number) => ((config >> BigInt(n)) & 1n) === 1n;
  return { ltv: Number(config & 0xffffn) / 1e4, lt: Number((config >> 16n) & 0xffffn) / 1e4, usable: bit(56) && !bit(57) && !bit(60), borrowable: bit(58),
    mode: Number((config >> 168n) & 0xffn), cap: Number((config >> 116n) & 0xfffffffffn), apy: apy(borrowRay), supplyApy: apy(supplyRay) };
}

export async function spark(): Promise<(BorrowRow | LendRow)[]> {
  const [list, ...modes] = await readChain(1, [[POOL, '0xd1946dbc'], ...[1, 2, 3].map((n): Call => [POOL, '0x6c6f6ae1' + arg(n)])]);
  const addresses = (list ?? []).slice(2).map(toAddress);
  if (!addresses.length) throw Error('spark: no reserves');
  const read = await readChain(1, addresses.flatMap((a): Call[] => [[POOL, '0x35ea6a75' + arg(a)], [a, '0x95d89b41'], [a, '0x313ce567']]));
  const live = addresses.flatMap((address, i) => {
    const d = read[i * 3], symbol = toText(read[i * 3 + 1]), decimals = Number(read[i * 3 + 2]?.[0] ?? 18n);
    if (!d) return [];
    const reserve = decodeReserve(d[0]!, d[4]!, d[2]!);
    return reserve.usable ? [{ ...reserve, receipt: toAddress(d[8]!), debt: toAddress(d[10]!), token: { symbol, address, decimals } as Token }] : [];
  });
  const held = await readChain(1, live.flatMap((r): Call[] => [[r.token.address, '0x70a08231' + arg(r.receipt)], [r.receipt, '0x18160ddd']]));
  const amount = (i: number, decimals: number) => Number(held[i]?.[0] ?? 0n) / 10 ** decimals;
  const rows = live.map((r, i) => ({ ...r, cash: amount(i * 2, r.token.decimals), supplied: amount(i * 2 + 1, r.token.decimals) }));

  const shared = { protocol: 'Spark', chainId: 1, chain: 'Ethereum', market: 'SparkLend' }, tx = { kind: 'aave' as const, pool: POOL };
  const out: (BorrowRow | LendRow)[] = [];
  // Amounts are in the token here. index.ts puts them in dollars once it knows the price.
  for (const r of rows) {
    const { symbol } = r.token;
    if (EARN.test(symbol) && r.borrowable && r.cap !== 1)
      out.push({ side: 'lend', ...shared, tx, rewardAddress: r.receipt, apy: r.supplyApy, tvlUsd: r.supplied, roomUsd: r.cap ? Math.max(0, r.cap - r.supplied) : null, liquidityUsd: r.cash, asset: r.token });
    if (!LOANS.test(symbol) || !r.borrowable) continue;
    for (const col of rows) {
      if (col === r || !BACKING.test(col.token.symbol)) continue;
      // Struct behind an offset: LTV, liquidation threshold, bonus, price source, label.
      const mode = col.mode && col.mode === r.mode && kindOf(symbol) === kindOf(col.token.symbol) ? modes[col.mode - 1] : null;
      const ltv = Number(mode?.[1] ?? 0n) / 1e4, special = ltv > col.ltv;
      if (!special && !col.ltv) continue;
      out.push({ ...shared, rewardAddress: r.debt, apy: r.apy, ltv: special ? ltv : col.ltv, lt: special ? Number(mode![2]) / 1e4 : col.lt, colApy: col.supplyApy, liquidityUsd: r.cash, ...(col.cap && col.supplied >= col.cap && { full: true }),
        asset: r.token, collateral: col.token, tx: special ? { ...tx, emode: col.mode, base: { ltv: col.ltv, lt: col.lt } } : tx });
    }
  }
  return out;
}
