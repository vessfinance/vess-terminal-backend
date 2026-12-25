// Euler v2: vaults that lend to each other's depositors. Only vaults Euler's own list of governed ones holds are read.
import { type Call, arg, readChain, toAddress, toText } from '../../lib/chain.js';
import type { BorrowRow } from '../../types.js';
import { BACKING, LOANS } from './common.js';

const LISTS: Record<number, [name: string, list: string]> = {
  1: ['Ethereum', '0xC0121817FF224a018840e4D15a864747d36e6Eb2'],
  8453: ['Base', '0xafC8545c49DF2c8216305922D9753Bf60bf8c14A'],
};
const LEAST = 25_000; // in the loan's own token
// A cap packs a number: the lowest six bits are the power of ten, the rest is the value in hundredths.
export const capOf = (cap: bigint) => (cap === 0n ? Infinity : (10 ** Number(cap & 63n) * Number(cap >> 6n)) / 100);

async function chunks(chainId: number, calls: Call[], size = 400) {
  const parts = await Promise.all(Array.from({ length: Math.ceil(calls.length / size) }, (_, i) => readChain(chainId, calls.slice(i * size, i * size + size))));
  return parts.flat();
}
async function network(chainId: number, chain: string, list: string): Promise<BorrowRow[]> {
  const words = (await readChain(chainId, [[list, '0x8d5e21d3']]))[0] ?? [],
    vaults = words.slice(2).map(toAddress);
  const READS = ['0x38d52e0f', '0x961be391', '0x7c3a00fd', '0x6a16ef84', '0x18e22d98', '0x01e1d114', '0xcf349b7d'];
  const got = await chunks(chainId, vaults.flatMap((v) => READS.map((s): Call => [v, s])));
  const info = new Map(vaults.map((v, i) => {
    const [asset, cash, rate, ltvs, caps, total, hooks] = got.slice(i * READS.length, (i + 1) * READS.length);
    return [v, { asset: asset?.[0] ? toAddress(asset[0]) : '', cash: cash?.[0] ?? 0n, rate: rate?.[0] ?? 0n, backs: (ltvs ?? []).slice(2).map(toAddress), caps: caps ?? [0n, 0n], total: total?.[0] ?? 0n,
      // Actions a vault has switched off or put behind its own rules.
      open: hooks?.[1] === 0n }];
  }));
  const tokens = [...new Set([...info.values()].map((v) => v.asset).filter(Boolean))];
  const named = await chunks(chainId, tokens.flatMap((t): Call[] => [[t, '0x95d89b41'], [t, '0x313ce567']]));
  const token = new Map(tokens.map((address, i) => [address, { address, symbol: toText(named[i * 2]), decimals: Number(named[i * 2 + 1]?.[0] ?? 18n) }]));
  const pairs = [...info].flatMap(([vault, v]) => {
    const asset = token.get(v.asset);
    if (!asset || !v.open || !LOANS.test(asset.symbol) || Number(v.cash) / 10 ** asset.decimals < (/USD|^U$|DAI|GHO/.test(asset.symbol) ? LEAST : 10)) return [];
    return v.backs.flatMap((back) => {
      const c = info.get(back), collateral = c && token.get(c.asset);
      return c?.open && collateral && collateral.address !== asset.address && BACKING.test(collateral.symbol) ? [{ vault, v, back, c, asset, collateral }] : [];
    });
  });
  const limits = await chunks(chainId, pairs.flatMap((p): Call[] => [[p.vault, '0xbf58094d' + arg(p.back)], [p.vault, '0xaf5aaeeb' + arg(p.back)]]));
  return pairs.flatMap((p, i): BorrowRow[] => {
    const ltv = Number(limits[i * 2]?.[0] ?? 0n) / 1e4, lt = Number(limits[i * 2 + 1]?.[0] ?? 0n) / 1e4;
    if (!ltv || !lt) return [];
    return [{ protocol: 'Euler', chainId, chain, market: p.vault.slice(0, 10), apy: (1 + Number(p.v.rate) / 1e27) ** 31_536_000 - 1, ltv, lt, colApy: 0,
      liquidityUsd: Number(p.v.cash) / 10 ** p.asset.decimals, asset: p.asset, collateral: p.collateral,
      ...(Number(p.c.total) >= capOf(p.c.caps[0]!) && { full: true }), tx: { kind: 'euler', vault: p.vault, back: p.back } }];
  });
}
export async function euler(): Promise<BorrowRow[]> {
  const settled = await Promise.allSettled(Object.entries(LISTS).map(([id, [name, list]]) => network(+id, name, list)));
  if (settled.every((r) => r.status === 'rejected')) throw Error('Euler unavailable');
  return settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
}
