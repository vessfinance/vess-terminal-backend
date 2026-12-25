import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';

const app = createApp();
const read = () => app.request('/api/yield/lockstep');
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('handles outages, filters loan duplicates and expires cached previews without exposing raw accounts', async () => {
  vi.useFakeTimers();
  const now = Date.now();
  const state = {
    updatedAt: now,
    slug: 'lagoon-usdc',
    nav: { now: 820 },
    leverage: 2,
    estApy30: null,
    fees: { performance: 0.12 },
    addresses: ['not needed'],
  };
  const market = {
    slug: 'btc-derive-2027-02-26',
    network: 'derive',
    underlying: 'BTC',
    maturity: Math.floor(now / 1000) + 120,
    previews: {
      optionsPerp: {
        direction: 'sellFwd',
        apy: -0.02,
        apyStress: -0.15,
        breakevenFundingApr: -0.05,
        gate: { open: false },
      },
    },
  };
  const upstream = vi.fn(async (_url: string) => Response.json({ invalid: true }));
  vi.stubGlobal('fetch', upstream);
  expect((await read()).status).toBe(503);
  upstream.mockImplementation(async (url) =>
    Response.json(
      url.endsWith('/vaults')
        ? { updatedAt: now, vaults: { 'lagoon-usdc': { state, error: null }, orchard: { error: 'offline' } } }
        : { invalid: true },
    ),
  );
  const partial = await read();
  expect(partial.status).toBe(200);
  expect(await partial.json()).toMatchObject({
    vaults: { partial: true, unlisted: [{ name: 'T3tris' }], rows: [{ name: 'Lagoon', estApy30: null }] },
    markets: null,
  });
  upstream.mockImplementation(async () =>
    Response.json({
      updatedAt: now,
      opportunities: [
        market,
        market,
        { ...market, slug: '../bad' },
        { ...market, network: 'base', slug: 'cbbtc-base' },
        { ...market, network: 'hypercall', slug: 'btc-hypercall' },
        { ...market, slug: 'eth-derive', maturity: 1 },
        { ...market, slug: 'ant-derive', previews: null },
      ],
    }),
  );
  const [first, second] = await Promise.all([read(), read()]);
  expect(upstream).toHaveBeenCalledTimes(5);
  const body = (await first.json()) as { markets: { rows: unknown[] } };
  expect(body).toEqual(await second.json());
  expect(body).toMatchObject({ markets: { stale: false, rows: [{ perp: 'long', open: false, apy: -0.02 }] } });
  expect(body.markets.rows).toHaveLength(1);
  expect(body.markets).not.toHaveProperty('hedges');
  expect(JSON.stringify(body)).not.toContain('addresses');
  upstream.mockImplementation(async () => Response.json({ invalid: true }));
  vi.advanceTimersByTime(125000);
  expect(await (await read()).json()).toMatchObject({ markets: { stale: true, rows: [] } });
  vi.advanceTimersByTime(600000);
  expect((await read()).status).toBe(503);
});

it('rejects unauthenticated or unsigned RFQ submissions without forwarding them', async () => {
  for (const method of ['send_rfq', 'execute_quote']) {
    const r = await app.request('/api/derive/private/' + method, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ legs: [{}, {}, {}] }),
    });
    expect(r.status).toBe(400);
  }
  const r = await app.request('/api/derive/private/execute_quote', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-derivewallet': '0x' + '11'.repeat(20),
      'x-derivetimestamp': '1',
      'x-derivesignature': 'placeholder',
    },
    body: JSON.stringify({
      legs: [{}, {}, {}],
      signer: '0x' + '22'.repeat(20),
      direction: 'buy',
      enable_taker_protection: true,
      signature: '0x' + '00'.repeat(65),
    }),
  });
  expect(r.status).toBe(400);
});
