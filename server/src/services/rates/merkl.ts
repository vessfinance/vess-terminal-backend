import { z } from 'zod';
import { swr } from '../../lib/cache.js';
import { fetchJson } from '../../lib/http.js';
import type { BorrowRow, LendRow } from '../../types.js';

const opportunity = z.object({
  chainId: z.number().int().positive(),
  protocol: z.object({ id: z.string() }),
  action: z.enum(['LEND', 'BORROW']),
  status: z.literal('LIVE'),
  type: z.string(),
  identifier: z.string(),
  explorerAddress: z.string().nullable(),
  depositUrl: z.string().nullish(),
  description: z.string().max(1200),
  apr: z.number().positive(),
  liveCampaigns: z.number().int().positive(),
  earliestCampaignEnd: z.coerce.number().int().positive(),
  dailyRewards: z.number().nonnegative(),
  tvl: z.number().nonnegative(),
  aprRecord: z.object({ breakdowns: z.array(z.object({ distributionType: z.string(), identifier: z.string().optional() })) }),
  rewardsRecord: z.object({
    breakdowns: z.array(z.object({
      onChainCampaignId: z.string(),
      token: z.object({ symbol: z.string().trim().min(1).max(48), type: z.string() }),
    }).nullable().catch(null)),
  }).catch({ breakdowns: [] }),
});

type Rewards = Record<string, NonNullable<LendRow['merkl']> | null>;
const key = (protocol: string, chain: number, side: string, address: string) =>
  [protocol, chain, side, address].join(':').toLowerCase();

export async function collectMerkl(): Promise<Rewards> {
  const result: Rewards = {};
  const url = 'https://api.merkl.xyz/v4/opportunities?status=LIVE&items=100&mainProtocolId=aave,morpho,fluid,sparklend';
  for (let page = 0; page < 10; page++) {
    const rows = await fetchJson<unknown[]>(url + '&page=' + page, { retries: 0, schema: z.array(z.unknown()) });
    for (const row of rows) {
      const o = opportunity.safeParse(row).data;
      if (!o || /WHITELIST|BORROW_BL/i.test(o.identifier)) continue;
      const lend = o.action === 'LEND';
      let address = o.explorerAddress;
      if (o.type === 'MORPHOBORROW' && !lend) {
        // explorerAddress is the loan asset and identifier is truncated. Only use the full market ID.
        address = o.depositUrl?.match(/^https:\/\/app\.morpho\.org\/[^/]+\/market\/(0x[a-f0-9]{64})(?:[/?#]|$)/i)?.[1] ?? null;
      } else if (!(lend
        ? ['AAVE_SUPPLY', 'AAVE_NET_LENDING', 'MORPHOVAULT', 'ERC20LOGPROCESSOR'].includes(o.type)
        : ['AAVE_BORROW', 'AAVE_NET_BORROWING', 'FLUIDVAULT_BORROW'].includes(o.type))
        || !address || !/^0x[a-f0-9]{40}$/i.test(address)) continue;
      if (!address) continue;
      // Target APR campaigns include native interest. Estimate only the actual daily incentive spend.
      const target = o.aprRecord.breakdowns.some(b => /NET_APR|TARGET_APR/.test(b.distributionType));
      const apr = target ? o.dailyRewards * 365 / o.tvl : o.apr / 100;
      if (!Number.isFinite(apr) || apr <= 0) continue;
      // An opportunity can also pay points that don't contribute to the displayed APR.
      const campaigns = new Set(o.aprRecord.breakdowns.map(b => b.identifier));
      const tokens = new Set<string>();
      for (const b of o.rewardsRecord.breakdowns) {
        if (!b || !campaigns.has(b.onChainCampaignId) || b.token.type === 'POINT') continue;
        tokens.add(b.token.type === 'PRETGE' ? b.token.symbol + ' (pre-launch)' : b.token.symbol);
      }
      const k = key(o.protocol.id, o.chainId, o.action, address);
      // Distinct opportunities for the same position can have mutually exclusive requirements.
      result[k] = k in result ? null : { apr, tokens: [...tokens], description: o.description, endsAt: o.earliestCampaignEnd };
    }
    if (rows.length < 100) return result;
  }
  throw Error('Merkl opportunity page limit exceeded');
}

export const merklCache = swr('rates:merkl', 300_000, collectMerkl);

export function withMerkl<T extends BorrowRow | LendRow>(rows: T[], rewards: Rewards): T[] {
  return rows.map(row => {
    if (!row.rewardAddress) return row;
    const protocol = row.protocol === 'Spark' ? 'sparklend' : row.protocol;
    const reward = rewards[key(protocol, row.chainId, row.side || 'borrow', row.rewardAddress)];
    return reward && reward.endsAt * 1000 > Date.now() ? { ...row, merkl: reward } : row;
  });
}
