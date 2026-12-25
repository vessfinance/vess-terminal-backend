// Compound v3. Each market lends one asset against several collaterals, and only that asset earns.
// Addresses: github.com/compound-finance/comet, deployments/<network>/<market>/roots.json.
import { type Call, arg, readChain, toAddress, toText } from '../../lib/chain.js';
import { mapLimit } from '../../lib/http.js';
import type { BorrowRow, LendRow, Token } from '../../types.js';
import { BACKING, EARN, LOANS } from './common.js';

const MARKETS: Record<number, [name: string, comets: string[]]> = {
  1: ['Ethereum', [
    '0xc3d688B66703497DAA19211EEdff47f25384cdc3', '0xA17581A9E3356d9A858b789D68B4d866e593aE94', '0x3Afdc9BCA9213A35503b077a6072F3D0d5AB0840',
    '0x5D409e56D886231aDAf00c8775665AD0f9897b56', '0xe85Dc543813B8c2CFEaAc371517b925a166a9293',
  ]],
  10: ['Optimism', ['0x2e44e174f7D53F0212823acC11C01A11d58c5bCB', '0xE36A30D249f7761327fd973001A32010b521b6Fd', '0x995E394b8B2437aC8Ce61Ee0bC610D617962B214']],
  137: ['Polygon', ['0xF25212E676D1F7F89Cd72fFEe66158f541246445', '0xaeB318360f27748Acb200CE616E389A6C9409a07']],
  8453: ['Base', ['0xb125E6687d4313864e53df431d5425969c15Eb2F', '0x46e6b214b524310239732D51387075E0e70970bf']],
  42161: ['Arbitrum', ['0x9c4ec768c28520B50860ea7a15bd7213a9fF58bf', '0x6f7D514bbD4aFf3BcD1140B7344b32f063dEe486', '0xd98Be00b5D27fc98112BdE293e487f8D4cA57d07']],
};
const yearly = (perSecond: bigint | undefined) => (1 + (Number(perSecond ?? 0n) / 1e18) * 86400) ** 365 - 1;
const units = (value: bigint | undefined, decimals: number) => Number(value ?? 0n) / 10 ** decimals;

async function network(chainId: number, chain: string, comets: string[]) {
  const first = await readChain(chainId, comets.flatMap((c): Call[] => [
    [c, '0xc55dae63'], [c, '0x7eb71131'], [c, '0xa46fe83b'], [c, '0x18160ddd'], [c, '0x0bc47ad1'], [c, '0x67800b5f'],
  ]));
  const markets = comets.flatMap((comet, i) => {
    const [base, use, count, supplied, supplyOff, withdrawOff] = first.slice(i * 6, i * 6 + 6).map((x) => x?.[0]);
    if (!base || use == null || !count || withdrawOff) return [];
    return [{ comet, base: toAddress(base), use, count: Number(count), supplied, open: !supplyOff }];
  });
  const second = await mapLimit(markets, 4, (m) => readChain(chainId, [
    [m.comet, '0xd955759d' + arg(m.use)], [m.comet, '0x9fa83b5a' + arg(m.use)], [m.base, '0x70a08231' + arg(m.comet)],
    ...Array.from({ length: m.count }, (_, i): Call => [m.comet, '0xc8c7fe6b' + arg(i)]),
  ]));
  // (offset, asset, price feed, scale, borrow factor, liquidation factor, penalty, supply cap)
  const listed = second.map((r) => r!.slice(3).flatMap((x) => x && x[4]! > 0n
    ? [{ address: toAddress(x[1]!), ltv: Number(x[4]) / 1e18, lt: Number(x[5]) / 1e18, cap: x[7]! }] : []));
  const addresses = [...new Set([...markets.map((m) => m.base), ...listed.flat().map((x) => x.address)])];
  const named = await readChain(chainId, addresses.flatMap((a): Call[] => [[a, '0x95d89b41'], [a, '0x313ce567']]));
  const tokens = new Map(addresses.map((address, i): [string, Token] =>
    [address, { address, symbol: toText(named[i * 2]), decimals: Number(named[i * 2 + 1]?.[0] ?? 18n) }]));
  const pairs = markets.flatMap((m, i) => listed[i]!.map((x) => ({ comet: m.comet, ...x })));
  const inside = await readChain(chainId, pairs.map((p): Call => [p.comet, '0x59e017bd' + arg(p.address)]));
  const full = new Set(pairs.filter((p, i) => (inside[i]?.[0] ?? 0n) >= p.cap).map((p) => p.comet + p.address));

  return markets.flatMap((m, i): (BorrowRow | LendRow)[] => {
    const asset = tokens.get(m.base)!, cash = units(second[i]![2]?.[0], asset.decimals);
    if (!LOANS.test(asset.symbol)) return [];
    const row = { protocol: 'Compound', chainId, chain, market: asset.symbol, tx: { kind: 'compound' as const, comet: m.comet }, asset };
    const rows: (BorrowRow | LendRow)[] = listed[i]!.flatMap((x) => {
      const collateral = tokens.get(x.address)!;
      if (!BACKING.test(collateral.symbol)) return [];
      return [{ ...row, apy: yearly(second[i]![1]?.[0]), ltv: x.ltv, lt: x.lt, colApy: 0, liquidityUsd: cash, collateral, ...((!m.open || full.has(m.comet + x.address)) && { full: true }) }];
    });
    if (m.open && EARN.test(asset.symbol))
      rows.push({ side: 'lend', ...row, apy: yearly(second[i]![0]?.[0]), tvlUsd: units(m.supplied, asset.decimals), roomUsd: null, liquidityUsd: cash });
    return rows;
  });
}

// Amounts are in the market's own asset here. index.ts puts them in dollars once it knows the price.
export async function compound(): Promise<(BorrowRow | LendRow)[]> {
  const settled = await Promise.allSettled(Object.entries(MARKETS).map(([id, [name, comets]]) => network(+id, name, comets)));
  if (settled.every((r) => r.status === 'rejected')) throw Error('All Compound networks unavailable');
  return settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
}
