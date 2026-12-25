// Numbers behind Yield → Stats: the Lockstep keeper's anonymous totals and Derive's record of the "lockstep" referral code.
import { z } from 'zod';
import { swr, type Swr } from '../lib/cache.js';
import { fetchJson } from '../lib/http.js';
import { origin, timestamp, venues } from './lockstep.js';

const count = z.number().int().nonnegative();
const amount = z.number().nonnegative();
const openPosition = z.object({
  asset: z.string().min(1).max(24),
  venue: venues,
  side: z.enum(['long', 'short']).nullable(),
  expiry: timestamp.max(8640000000000), // seconds
  units: amount,
  notional: amount,
  deposit: amount.nullable(),
  openedDay: timestamp,
  auto: z.boolean(),
});
const statsFeed = z.object({
  updatedAt: timestamp,
  since: timestamp.nullable(),
  positions: z.object({ total: count, open: count }),
  deposits: z.object({ total: amount, open: amount }),
  open: z.array(z.unknown()),
  apyHistory: z.array(z.object({ t: timestamp, apy: z.record(z.string(), z.number()) })).catch([]),
});

const statsCache = swr('lockstep-stats-v2', 60_000, async () => {
  const feed = await fetchJson<z.infer<typeof statsFeed>>(origin + '/stats', {
    timeoutMs: 7000,
    retries: 1,
    schema: statsFeed,
  });
  return {
    updatedAt: feed.updatedAt,
    since: feed.since,
    positions: feed.positions,
    deposits: feed.deposits,
    // the schema also drops any field the keeper adds later, so nothing identifying can slip through
    open: feed.open.flatMap((raw) => {
      const row = openPosition.safeParse(raw);
      return row.success ? [row.data] : [];
    }),
    // keys are venue:asset; earlier days also hold venues Lockstep has since dropped
    apyHistory: feed.apyHistory.slice(-365).map(({ t, apy }) => ({
      t,
      apy: Object.fromEntries(Object.entries(apy).filter(([k]) => venues.safeParse(k.split(':')[0]).success)),
    })),
  };
});

const DAY = 86_400_000;
const SPAN = 28 * DAY; // the longest period Derive answers at once
const REFERRAL_FROM = Date.UTC(2026, 9, 1); // Derive v3 went live in October 2026
const decimal = z.coerce.number().nonnegative().catch(0);
const product = z.object({ notional_volume: decimal, unique_traders_referred: decimal });
const referral = z.object({
  result: z.object({
    // taker / maker → asset → option / perp
    rewards: z.record(
      z.string(),
      z.record(z.string(), z.object({ option: product.optional(), perp: product.optional() })),
    ),
  }),
});
type Rewards = z.infer<typeof referral>['result']['rewards'];

/** Spans to ask Derive for, oldest first: inclusive [start, end] in ms. */
export function referralSpans(from: number, to: number): [number, number][] {
  const spans: [number, number][] = [];
  for (let start = from; start < to; start += SPAN) spans.push([start, Math.min(to, start + SPAN - 1)]);
  return spans;
}

async function readSpan([start_ms, end_ms]: [number, number]) {
  const { result } = await fetchJson<z.infer<typeof referral>>(
    'https://api.derive.xyz/v3/public/get_referral_performance',
    { body: { referral_code: 'lockstep', start_ms, end_ms }, retries: 1, schema: referral },
  );
  return result.rewards;
}
const finished = new Map<number, Rewards>(); // a span that has ended can't change

const volumeCache = swr('lockstep-volume-v1', 5 * 60_000, async () => {
  const now = Date.now();
  const spans = referralSpans(REFERRAL_FROM, now);
  // The last 28 days straddle two spans, so they need their own request.
  const [recent, ...answers] = await Promise.all([
    readSpan([now - SPAN + 1, now]),
    ...spans.map(async (span) => {
      const known = finished.get(span[0]);
      if (known) return known;
      const rewards = await readSpan(span);
      // trades can reach Derive's record a little late
      if (span[1] < now - DAY) finished.set(span[0], rewards);
      return rewards;
    }),
  ]);
  const assets = new Map<string, number>();
  let options = 0,
    perps = 0,
    traders = 0;
  const sum = (
    rewards: Rewards,
    each?: (asset: string, kind: 'option' | 'perp', v: number, traders: number) => void,
  ) => {
    let total = 0;
    for (const side of Object.values(rewards))
      for (const [asset, kinds] of Object.entries(side))
        for (const kind of ['option', 'perp'] as const) {
          const p = kinds[kind];
          if (!p) continue;
          total += p.notional_volume;
          each?.(asset, kind, p.notional_volume, p.unique_traders_referred);
        }
    return total;
  };
  const periods = answers.map((rewards, i) => ({
    start: spans[i]![0],
    end: spans[i]![1],
    volume: sum(rewards, (asset, kind, v, n) => {
      assets.set(asset, (assets.get(asset) ?? 0) + v);
      if (kind === 'option') options += v;
      else perps += v;
      traders = Math.max(traders, n);
    }),
  }));
  return {
    updatedAt: now,
    total: options + perps,
    options,
    perps,
    traders,
    last28: sum(recent!),
    assets: [...assets].map(([asset, volume]) => ({ asset, volume })).sort((a, b) => b.volume - a.volume),
    periods: periods.filter((p) => p.volume > 0),
  };
});

async function snapshot<T extends { updatedAt: number }>(cache: Swr<T>, delayedMs: number, maxMs: number) {
  const result = await cache.fresh(maxMs).catch(() => null);
  if (!result) return null;
  const age = Date.now() - result.value.updatedAt;
  if (age > maxMs || age < -60_000) return null;
  return { ...result.value, stale: age > delayedMs };
}

export async function lockstepStats() {
  const [stats, volume] = await Promise.all([
    snapshot(statsCache, 180_000, 600_000),
    snapshot(volumeCache, 15 * 60_000, 60 * 60_000),
  ]);
  return { stats, volume };
}
