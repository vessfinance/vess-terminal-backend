import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { referralSpans } from '../src/services/lockstepStats.js';

const app = createApp();
const read = () => app.request('/api/yield/stats');
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('splits the referral history into adjoining spans of at most 28 days', () => {
  const day = 86400000;
  const spans = referralSpans(0, 60 * day);
  expect(spans).toHaveLength(3);
  expect(spans[1]![0]).toBe(spans[0]![1] + 1);
  expect(spans.every(([a, b]) => b - a < 28 * day)).toBe(true);
  expect(spans.at(-1)![1]).toBe(60 * day);
});

it('serves anonymous positions and volume, and survives either source failing', async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 23), toFake: ['Date'] });
  const now = Date.now();
  const position = {
    asset: 'BTC',
    venue: 'derive',
    side: 'long',
    expiry: 1801209600,
    units: 1,
    notional: 60000,
    deposit: null,
    openedDay: now - 86400000,
    auto: true,
    wallet: '0xsecret',
  };
  const stats = {
    updatedAt: now,
    since: now - 86400000,
    positions: { total: 2, open: 1 },
    deposits: { total: 200, open: 100 },
    open: [position, { ...position, units: 'bad' }],
    apyHistory: [],
  };
  const trade = { notional_volume: '100.5', unique_traders_referred: 2 };
  let statsDown = true;
  const upstream = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/stats')) return Response.json(statsDown ? { invalid: true } : stats);
    const { start_ms } = JSON.parse(String(init?.body));
    // only the latest period has trades
    return Response.json({
      result: { rewards: now - start_ms < 29 * 86400000 ? { taker: { BTC: { option: trade, perp: trade } } } : {} },
    });
  });
  vi.stubGlobal('fetch', upstream);
  const partial = (await (await read()).json()) as { volume: { periods: unknown[] } };
  expect(partial).toMatchObject({
    stats: null,
    volume: { total: 201, options: 100.5, last28: 201, traders: 2, assets: [{ asset: 'BTC', volume: 201 }] },
  });
  expect(partial.volume.periods).toHaveLength(1);
  statsDown = false;
  vi.setSystemTime(now + 31000);
  await read();
  await vi.waitFor(async () => {
    const body = (await (await read()).json()) as { stats: { open: unknown[] } };
    expect(body.stats.open).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain('secret');
  });
  statsDown = true;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ invalid: true })),
  );
  vi.setSystemTime(now + 2 * 3600000);
  expect((await read()).status).toBe(503);
});
