// Read-only feeds used by www.lockstep.fund/vaults and /explore. All rates are fractions.
import { z } from 'zod';
import { swr, type Swr } from '../lib/cache.js';
import { fetchJson } from '../lib/http.js';

export const origin = 'https://lockstep-production-aafa.up.railway.app';
export const timestamp = z.number().int().positive();
const vaultFeed = z.object({ updatedAt: timestamp, vaults: z.record(z.string(), z.unknown()) });
const marketFeed = z.object({
  updatedAt: timestamp,
  opportunities: z.array(z.unknown()),
  fundingDaily: z.record(z.string(), z.array(z.object({ t: timestamp, apr: z.number() }))).catch({}),
});
const num = z.number().nullish();
const label = z.string().max(100);
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const position = z.object({
  underlying: label,
  units: z.number(),
  entry: num,
  mark: num,
  upnl: num,
  funding: num,
  strike: num,
  expiry: num,
  side: label.optional(),
  notional: num,
  avg7: num,
  avg30: num,
  opened: num,
});
const vaults = [
  { slug: 'lagoon-usdc', name: 'Lagoon', chain: 'Ethereum' },
  { slug: 'orchard', name: 'Orchard', chain: 'Arbitrum' },
  { slug: 't3tris', name: 'T3tris', chain: 'Arbitrum' },
];
const vaultEntry = z.object({
  error: z.null().optional(),
  state: z.object({
    slug: z.string(),
    updatedAt: timestamp,
    chain: z.string().optional(),
    vault: address.optional(),
    nav: z.object({ now: z.number(), priceNow: num, settled: num, price: num }),
    queue: z.object({ deposits: num, redemptions: num }).nullish(),
    balances: z.array(z.object({ label, usd: num, address: address.nullish() })).catch([]),
    margin: z.array(z.object({ account: label, equity: num, initial: num, maintenance: num, cash: num })).catch([]),
    forwards: z.array(position).catch([]),
    perps: z.array(position).catch([]),
    history: z.array(z.object({ t: timestamp, nav: z.number(), price: z.number() })).catch([]),
    settlements: z.array(z.object({ at: timestamp, kind: label, amount: num, price: num })).catch([]),
    addresses: z.array(z.object({ label, address, chain: label.optional() })).catch([]),
    leverage: z.number().nonnegative(),
    estApy30: z.number().nullable(),
    fees: z.object({ performance: z.number().nullable(), entry: num, exit: num, management: num }),
  }),
});
const marketEntry = z.object({
  network: z.enum(['derive', 'paradex', 'hypercall']),
  slug: z
    .string()
    .max(100)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)+$/),
  underlying: z.string().min(1).max(24),
  maturity: timestamp.max(8640000000000),
  funding: z
    .object({
      currentApr: num,
      trailing: z.object({ d7: num, d30: num, d90: num }),
      proxySource: label.nullish(),
      proxyUntil: num,
    })
    .nullish()
    .catch(null),
  basis: z.object({ strike: z.number() }).nullish(),
  perp: z.object({ name: label, bid: num, ask: num, index: num }).nullish(),
  chain: z
    .object({
      quotes: z.array(
        z.object({
          strike: z.number(),
          callName: label,
          putName: label,
          callBid: num,
          callAsk: num,
          putBid: num,
          putAsk: num,
        }),
      ),
    })
    .nullish()
    .catch(null),
  previews: z.object({
    optionsPerp: z.object({
      direction: z.enum(['buyFwd', 'sellFwd']),
      apy: z.number(),
      apyStress: z.number().nullable(),
      breakevenFundingApr: z.number(),
      gate: z.object({ open: z.boolean() }),
    }),
  }),
});

const loanEntry = z.object({
  network: z.enum(['ethereum', 'base', 'arc']),
  marketId: z.string().uuid(),
  underlying: label,
  loanSymbol: label,
  collateralSymbol: label,
  maturity: timestamp.max(8640000000000),
  capacity: z.number().positive(),
  bestBorrowApr: z.number(),
  preview: z.object({ apy: z.number(), fixedApr: num, hedgeCarryApr: num, liqMove: num }).nullish(),
  previews: z
    .object({
      lendPerp: z
        .object({ venue: label, apy: z.number(), apyStress: num, breakevenFundingApr: num, liqMove: num })
        .nullish(),
    })
    .nullish(),
});
const options = { timeoutMs: 7000, retries: 0 };
const vaultCache = swr('lockstep-vaults-v5', 60000, async () => {
  const feed = await fetchJson<z.infer<typeof vaultFeed>>(origin + '/vaults', { ...options, schema: vaultFeed });
  const rows = vaults.flatMap((vault) => {
    const entry = vaultEntry.safeParse(feed.vaults[vault.slug]);
    if (!entry.success) return [];
    const state = entry.data.state;
    if (state.slug !== vault.slug || (state.chain ?? 'ethereum') !== vault.chain.toLowerCase()) return [];
    return [
      {
        ...vault,
        updatedAt: state.updatedAt,
        nav: state.nav.now,
        contract: state.vault,
        price: state.nav.priceNow,
        settled: state.nav.settled,
        settledPrice: state.nav.price,
        balances: state.balances,
        margin: state.margin,
        forwards: state.forwards,
        perps: state.perps,
        history: state.history.slice(-720),
        settlements: state.settlements.slice(-30),
        queue: state.queue,
        fees: state.fees,
        contracts: state.addresses,
        estApy30: state.estApy30,
        leverage: state.leverage,
        performanceFee: state.fees.performance,
      },
    ];
  });
  if (!rows.length) throw Error('Lockstep vaults unavailable');
  return {
    updatedAt: Math.min(feed.updatedAt, ...rows.map((r) => r.updatedAt)),
    rows,
    // In the feed but unreadable. A vault that Lockstep no longer lists is not an error.
    partial: vaults.some((v) => feed.vaults[v.slug] && !rows.some((r) => r.slug === v.slug)),
    unlisted: vaults.filter((v) => !feed.vaults[v.slug]).map((v) => ({ slug: v.slug, name: v.name })),
  };
});

const marketCache = swr('lockstep-markets-v2', 60000, async () => {
  const feed = await fetchJson<z.infer<typeof marketFeed>>(origin + '/opportunities', {
    ...options,
    schema: marketFeed,
  });
  // Chain-specific Tenor loan rows repeat the venue previews. Only list direct options/perp markets.
  const seen = new Set<string>();
  const rows = feed.opportunities.flatMap((raw) => {
    const result = marketEntry.safeParse(raw);
    if (!result.success) return [];
    const { slug, underlying, network, maturity, previews, funding, basis, chain, perp } = result.data;
    if (seen.has(slug)) return [];
    seen.add(slug);
    const { direction, apy, apyStress, breakevenFundingApr, gate } = previews.optionsPerp;
    return [
      {
        slug,
        asset: underlying,
        funding,
        quote: chain?.quotes.find((q) => q.strike === basis?.strike),
        future: perp,
        historyKey: (network === 'derive' ? '' : network === 'hypercall' ? 'hl:' : 'paradex:') + underlying,
        venue: network,
        expiry: maturity * 1000,
        perp: direction === 'buyFwd' ? 'short' : 'long',
        apy,
        apyStress,
        breakevenFundingApr,
        open: gate.open,
      },
    ];
  });
  const history = Object.fromEntries(
    [...new Set(rows.map((r) => r.historyKey))].map((k) => [k, feed.fundingDaily[k]?.slice(-365) ?? []]),
  );
  // Loan hedges have separate assumptions and are never used as executable forward quotes.
  const hedges = feed.opportunities.flatMap((raw) => {
    const result = loanEntry.safeParse(raw);
    if (!result.success) return [];
    const {
      network,
      marketId,
      underlying,
      loanSymbol,
      collateralSymbol,
      maturity,
      preview,
      previews,
      capacity,
      bestBorrowApr,
    } = result.data;
    const common = {
      asset: underlying,
      venue: network,
      loanSymbol,
      collateralSymbol,
      expiry: maturity * 1000,
      capacity,
      borrowApr: bestBorrowApr,
    };
    const slug = marketId + '-' + maturity;
    const rows = [];
    if (preview) rows.push({ ...common, slug: 'fixed-' + slug, strategy: 'fixed', ...preview });
    if (previews?.lendPerp)
      rows.push({
        ...common,
        slug: 'funding-' + slug,
        strategy: 'funding',
        ...previews.lendPerp,
        venue: network,
        hedgeVenue: previews.lendPerp.venue,
      });
    return rows;
  });
  return {
    updatedAt: feed.updatedAt,
    history,
    hedges: hedges.sort((a, b) => b.apy - a.apy),
    rows: rows.sort((a, b) => b.apy - a.apy),
  };
});

async function snapshot<T extends { updatedAt: number }>(cache: Swr<T>, delayedMs: number) {
  // After a restart the first visitor waits a moment instead of getting yesterday's numbers or none.
  const result = await cache.fresh(600_000).catch(() => null);
  if (!result || result.expired) return null;
  const age = Date.now() - result.value.updatedAt;
  if (age > 600000 || age < -60000) return null;
  return {
    ...result.value,
    stale: age > delayedMs || (result.stale && (result.ageMs >= 120000 || !!cache.status().lastError)),
  };
}

export async function lockstepYield() {
  const [vaults, markets] = await Promise.all([snapshot(vaultCache, 360000), snapshot(marketCache, 180000)]);
  if (markets) markets.rows = markets.rows.filter((r) => r.expiry > Date.now());
  if (markets) markets.hedges = markets.hedges.filter((r) => r.expiry > Date.now());
  return { vaults, markets };
}
