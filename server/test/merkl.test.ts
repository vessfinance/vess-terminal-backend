import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ethers } from 'ethers';
import { afterEach, expect, it, vi } from 'vitest';
import { collectMerkl, withMerkl } from '../src/services/rates/merkl.js';
import type { LendRow } from '../src/types.js';

const address = '0x' + 'ab'.repeat(20);
const id = '0x' + 'ab'.repeat(32);
const endsAt = 4000000000;
const offer = {
  chainId: 42161, action: 'LEND', protocol: { id: 'aave' }, type: 'AAVE_SUPPLY', identifier: address,
  explorerAddress: ethers.getAddress(address), description: 'Eligible deposits', status: 'LIVE', apr: 2, totalApr: 6,
  dailyRewards: 1, tvl: 36500, liveCampaigns: 1, earliestCampaignEnd: String(endsAt),
  aprRecord: { breakdowns: [{ distributionType: 'DUTCH_AUCTION' }] },
};
const market: LendRow = {
  chainId: 42161, protocol: 'Aave', rewardAddress: address, apy: 0.04, side: 'lend',
  chain: 'Arbitrum', market: 'Core', asset: { symbol: 'USDC', decimals: 6, address }, tx: { kind: 'aave', pool: address },
  tvlUsd: 1e7, roomUsd: null, liquidityUsd: null,
};
const loan = { ...market, side: undefined, collateral: market.asset, colApy: 0, ltv: 0.7, lt: 0.8 };
afterEach(() => vi.unstubAllGlobals());

it('matches live campaigns by chain, protocol, action and exact receipt or market, across pages', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(Array(100).fill({ ...offer, status: 'ENDED' })))
    .mockResolvedValueOnce(Response.json([offer,
      { ...offer, identifier: address + 'WHITELIST_CAMPAIGN' },
      { ...offer, protocol: { id: 'morpho' }, type: 'MORPHOBORROW', action: 'BORROW',
        depositUrl: 'https://app.morpho.org/arbitrum/market/' + id },
    ]));
  vi.stubGlobal('fetch', fetch);
  const results = await collectMerkl();
  expect(fetch.mock.calls[1][0]).toContain('page=1');
  expect(withMerkl([market], results)[0]).toMatchObject({ apy: 0.04, merkl: { apr: 0.02 } });
  expect(market.merkl).toBeUndefined();
  expect(withMerkl([loan], results)[0].merkl).toBeUndefined();
  const morpho = { ...loan, protocol: 'Morpho', rewardAddress: id };
  expect(withMerkl([morpho], results)[0].merkl?.apr).toBe(0.02);
  for (const other of [{ ...market, chainId: 1 }, { ...market, protocol: 'Spark' },
    { ...market, rewardAddress: '0x' + 'cc'.repeat(20) }, { ...morpho, rewardAddress: address }])
    expect(withMerkl([other], results)[0].merkl).toBeUndefined();
});

it('annualizes only the bonus of a target rate and drops expired or ambiguous matches', async () => {
  const target = { ...offer, type: 'AAVE_NET_LENDING', apr: 5, aprRecord: { breakdowns: [{ distributionType: 'AAVE_NET_APR' }] } };
  for (const [offers, expected] of [
    [[target], 0.01], [[target, offer], undefined], [[{ ...offer, earliestCampaignEnd: '1' }], undefined],
  ] as const) {
    vi.stubGlobal('fetch', async () => Response.json(offers));
    expect(withMerkl([market], await collectMerkl())[0].merkl?.apr).toBe(expected);
  }
});

it('labels the APR with unique payout tokens from contributing campaigns only', async () => {
  const payout = (onChainCampaignId: string, symbol: string, type = 'TOKEN') => ({ onChainCampaignId, token: { symbol, type } });
  vi.stubGlobal('fetch', async () => Response.json([{
    ...offer,
    aprRecord: { breakdowns: ['a','b','c'].map(identifier => ({ identifier, distributionType: 'DUTCH_AUCTION' })) },
    rewardsRecord: { breakdowns: [
      payout('a', 'FXN'), payout('b', 'USDC'), payout('c', 'FXN'), payout('d', 'WELL'), payout('e', 'Points', 'POINT'),
    ] },
  }]));
  const [row] = withMerkl([market], await collectMerkl());
  expect(row.merkl?.tokens).toEqual(['FXN', 'USDC']);
  expect(client().merklRate(row)).toContain('in FXN + USDC');
});

const source = readFileSync(new URL('../../merkl.js', import.meta.url), 'utf8');
function client(summary: unknown = []) {
  const panel = { innerHTML: '' }, apiJson = vi.fn(async () => summary);
  const ui = runInNewContext(source + '\n({merklRate,merklRewards,renderMerkl})', {
    ethers, apiJson, FORK: false, $: () => panel, fmtAmt: String,
    esc: (s: string) => s.replaceAll('<', '&lt;'), pct: (n: number) => (100 * n).toFixed(2) + '%',
    portfolioMoney: (n: number) => '$' + n.toFixed(2),
  });
  return { ...ui, apiJson, panel };
}

it('estimates lending yield and borrowing cost in opposite directions and escapes campaign text', () => {
  const { merklRate } = client();
  const merkl = { apr: .015, description: '<script>', endsAt };
  expect(merklRate({ ...loan, merkl: { ...merkl, tokens: ['WELL'] } })).toContain('in WELL');
  expect(merklRate({ ...market, merkl: { ...merkl, tokens: ['<img>'] } })).not.toContain('<img>');
  expect(merklRate({ ...market, merkl })).toContain('Est. yield 5.50%');
  expect(merklRate({ ...loan, merkl })).toContain('Est. cost 2.50%');
  expect(merklRate({ ...market, merkl })).not.toContain('<script>');
  expect(merklRate({ ...market, merkl: { ...merkl, endsAt: 1 } })).toBe('');
});

const token = { address, symbol: 'USDC', decimals: 6, price: 1 };
const chain = { id: 42161, name: 'Arbitrum' };
it('subtracts claimed units before rounding and keeps pending and unpriced tokens separate', async () => {
  const ui = client([
    { chain, rewards: [{ token, amount: '10000000', claimed: '3000000', pending: '500000' }] },
    { chain: { id: 1, name: 'Ethereum' }, rewards: [{ token: { ...token, symbol: '<img>', decimals: 18, price: null },
      amount: '1000000000000000001', claimed: '1000000000000000000', pending: '0' }] },
  ]);
  const owner = ethers.getAddress(address);
  const rows = await ui.merklRewards(owner);
  expect(ui.apiJson.mock.calls[0][0]).toBe('https://api.merkl.xyz/v4/users/' + address + '/rewards/summary');
  expect(rows[0]).toMatchObject({ earned: 10.5, pending: .5, claimable: 7 });
  expect(rows[1].claimable).toBe(1e-18);
  ui.renderMerkl(owner, rows, '42161');
  expect(ui.panel.innerHTML).toContain('$7.00');
  expect(ui.panel.innerHTML).toContain('$0.50');
  expect(ui.panel.innerHTML).toContain('https://app.merkl.xyz/users/' + owner);
  expect(ui.panel.innerHTML).toContain('Claim on Merkl');
  expect(ui.panel.innerHTML).not.toContain('Ethereum');
  ui.renderMerkl(owner, rows, '');
  expect(ui.panel.innerHTML).toContain('Some prices are unavailable');
  expect(ui.panel.innerHTML).not.toContain('<img>');
  ui.renderMerkl(owner, rows, '10');
  expect(ui.panel.innerHTML).toContain('No Merkl rewards');
  ui.renderMerkl(owner, null, '');
  expect(ui.panel.innerHTML).toContain('unavailable');
});

it('does not offer a claim on pending-only balances and rejects inconsistent totals', async () => {
  const reward = { token, amount: '12', claimed: '12', pending: '5' };
  const ui = client([{ chain, rewards: [reward] }]);
  ui.renderMerkl(address, await ui.merklRewards(address), '');
  expect(ui.panel.innerHTML).not.toContain('Claim on Merkl');
  reward.claimed = '13';
  await expect(ui.merklRewards(address)).rejects.toThrow('Inconsistent');
});
