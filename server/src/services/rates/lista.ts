// Lista runs a copy of Morpho Blue on BNB Chain, called Moolah. Its API names the markets, the chain has their terms.
import { type Call, arg, readChain, toAddress, toText } from '../../lib/chain.js';
import { fetchJson } from '../../lib/http.js';
import type { BorrowRow } from '../../types.js';
import { BACKING, LOANS, priced } from './common.js';

const MOOLAH = '0x8F73b65B4caAf64FBA2aF91cC5D4a2A1318E5D8C',
  API = 'https://api.lista.org/api/moolah/borrow/markets?chain=bsc&pageSize=50&page=';
interface Market { id: string; rate: string; liquidityUsd: string; collateral: string; loan: string }

export async function lista(): Promise<BorrowRow[]> {
  const page = (n: number) => fetchJson<{ data: { total: number; list: Market[] } }>(API + n).then((r) => r.data);
  const first = await page(1),
    more = await Promise.all(Array.from({ length: Math.min(9, Math.ceil(first.total / 50) - 1) }, (_, i) => page(i + 2)));
  const markets = [first, ...more].flatMap((p) => p.list).filter((m) => Number(m.liquidityUsd) >= 25_000);
  const terms = await readChain(56, markets.map((m): Call => [MOOLAH, '0x2c3c9157' + arg(m.id)]));
  const known = markets.flatMap((m, i) => {
    const [loan, collateral, oracle, irm, lltv] = terms[i] ?? [];
    return loan && collateral && lltv ? [{ m, loan: toAddress(loan), collateral: toAddress(collateral), oracle: toAddress(oracle!), irm: toAddress(irm!), lltv }] : [];
  });
  const answers = await readChain(56, known.flatMap((k): Call[] => [
    [MOOLAH, '0x1e6189b4' + arg(k.m.id) + arg(k.collateral)], [MOOLAH, '0x1e6189b4' + arg(k.m.id) + arg(k.loan)], [MOOLAH, '0x2b9a878a' + arg(k.m.id)],
    [k.collateral, '0x95d89b41'], [k.collateral, '0x313ce567'], [k.loan, '0x95d89b41'], [k.loan, '0x313ce567'],
    [k.oracle, '0xacefafae' + arg(k.collateral)], [k.oracle, '0xacefafae' + arg(k.loan)],
  ]));
  return known.flatMap((k, i): BorrowRow[] => {
    const a = answers.slice(i * 9, i * 9 + 9), lltv = Number(k.lltv) / 1e18;
    // Some markets only take these tokens through a contract of Lista's own, or lend for a fixed term. Those are left out.
    if ([a[0], a[1], a[2]].some((x) => x?.[0] !== 0n)) return [];
    const collateral = { symbol: toText(a[3]), address: k.collateral, decimals: Number(a[4]?.[0] ?? 18n) },
      asset = { symbol: toText(a[5]), address: k.loan, decimals: Number(a[6]?.[0] ?? 18n) };
    if (!BACKING.test(collateral.symbol) || !LOANS.test(asset.symbol) || !a[7]?.[0] || !a[8]?.[0]) return [];
    return [{ protocol: 'Lista', chainId: 56, chain: 'BSC', market: k.m.id.slice(0, 10), apy: Number(k.m.rate), ltv: lltv, lt: lltv, colApy: 0,
      liquidityUsd: Number(k.m.liquidityUsd), min: 15, asset: priced(asset, Number(a[8][0]) / 1e8), collateral: priced(collateral, Number(a[7][0]) / 1e8),
      tx: { kind: 'morpho', morpho: MOOLAH, marketParams: { loanToken: k.loan, collateralToken: k.collateral, oracle: k.oracle, irm: k.irm, lltv: String(k.lltv) } } }];
  });
}
