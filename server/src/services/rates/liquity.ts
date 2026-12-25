// Liquity v2: BOLD against ETH and two staked kinds. The borrower sets the yearly rate. Loans with the lowest rates are the
// first to be paid back early by others, so the suggestion sits a little above the average.
// Addresses: github.com/liquity/bold, contracts/addresses/1.json.
import { fetchJson } from '../../lib/http.js';
import type { BorrowRow } from '../../types.js';
import { priced } from './common.js';

const BOLD = { symbol: 'BOLD', address: '0x6440f144b7e50D6a8439336510312d2F54beB01D', decimals: 18 };
const BRANCHES = [
  { symbol: 'WETH', address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', vault: '0x372abd1810eaf23cb9d941bbe7596dfb2c46bc65', manager: '0x7bcb64b2c9206a5b699ed43363f6f98d4776cf5a', least: 1.1 },
  { symbol: 'wstETH', address: '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', vault: '0xa741a32f9dcfe6adba088fd0f97e90742d7d5da3', manager: '0xa2895d6a3bf110561dfe4b71ca539d84e1928b22', least: 1.2 },
  { symbol: 'rETH', address: '0xae78736Cd615f374D3085123A210448E74Fc6393', vault: '0xe8119fc02953b27a1b48d2573855738485a17329', manager: '0xb2b2abeb5c357a234363ff5d180912d319e3e19e', least: 1.2 },
];
export interface Branch { coll_price: string; coll_value: string; debt_active: string; interest_rate_avg: string }

export const liquityRows = (branches: Record<string, Branch>, bold: number): BorrowRow[] =>
  BRANCHES.flatMap(({ symbol, address, vault, manager, least }) => {
    const b = branches[symbol];
    // Below 150% for the whole branch, new loans have to improve it.
    if (!b || Number(b.coll_value) < Number(b.debt_active) * 1.6) return [];
    const rate = Math.round(Math.max(0.005, Number(b.interest_rate_avg) + 0.002) * 1000) / 1000;
    return [{ protocol: 'Liquity', chainId: 1, chain: 'Ethereum', market: symbol, apy: rate, ltv: 1 / least - 0.01, lt: 1 / least, colApy: 0, min: 2000,
      // There is no pool that can run out. What limits a loan is how much BOLD can be sold without moving its price.
      liquidityUsd: 2_000_000, asset: priced(BOLD, bold), collateral: priced({ symbol, address, decimals: 18 }, b.coll_price),
      tx: { kind: 'liquity' as const, vault, manager, rate: String(BigInt(Math.round(rate * 1e6)) * 10n ** 12n) } }];
  });
export async function liquity() {
  const { branch, prices } = await fetchJson<{ branch: Record<string, Branch>; prices: { BOLD: string } }>('https://api.liquity.org/v2/ethereum.json');
  return liquityRows(branch, Number(prices.BOLD));
}
