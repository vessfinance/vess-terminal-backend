import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';

const app = createApp();
const original = config.NEAR_INTENTS_JWT;
afterEach(() => {
  config.NEAR_INTENTS_JWT = original;
  vi.unstubAllGlobals();
});
const post = (body: unknown, action = 'quote') =>
  app.request('/api/privacy/near/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const input = {
  originAsset: 'nep141:arb-0xaf88d065e77c8cc2239327c5edb3a432268e5831.omft.near',
  destinationAsset: 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near',
  amount: '100000000',
  refundTo: '0x' + '1'.repeat(40),
  recipient: '0x' + '2'.repeat(40),
};
const depositAddress = '0x' + '3'.repeat(40);
it('lists privacy protocols and reviewed adjacent products without forwarding execution metadata', async () => {
  const row = { slug: 'tacit', name: 'Tacit', category: 'Privacy', chains: ['Ethereum'], tvl: 100 };
  const request = vi.fn(async (url: string) => {
    expect(url).toBe('https://api.llama.fi/protocols');
    return Response.json([
      { ...row, url: 'https://untrusted.example', address: depositAddress, calldata: '0x01' },
      { ...row, name: 'Options', slug: 'paradex-options', category: 'Options', tvl: null },
      { ...row, slug: 'other', category: 'Options' },
      { ...row, slug: 'https://example.org' },
    ]);
  });
  vi.stubGlobal('fetch', request);
  const response = await app.request('/api/privacy/protocols');
  expect(await response.json()).toEqual({
    protocols: [row, { ...row, name: 'Options', slug: 'paradex-options', category: 'Options', tvl: null }],
    ageMs: 0,
    stale: false,
  });
  await app.request('/api/privacy/protocols');
  expect(request).toHaveBeenCalledTimes(1);
});
it('does not disclose addresses or call public routing without confidential access', async () => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  config.NEAR_INTENTS_JWT = undefined;
  expect(await (await app.request('/api/privacy')).json()).toEqual({ near: false });
  expect((await post(input)).status).toBe(503);
  config.NEAR_INTENTS_JWT = 'test-jwt';
  for (const bad of [
    { confidentiality: 'basic' },
    { recipient: input.refundTo },
    { amount: '-1' },
    { recipient: 'bad' },
    { url: 'https://example.org' },
  ])
    expect((await post({ ...input, ...bad })).status).toBe(400);
  expect(request).not.toHaveBeenCalled();
});
it('pins advanced confidentiality and rejects downgraded or substituted responses', async () => {
  config.NEAR_INTENTS_JWT = 'test-jwt';
  let extra = {};
  const request = vi.fn(async (_url: string, init: RequestInit) => {
    const payload = JSON.parse(String(init.body));
    return Response.json({
      quoteRequest: { ...payload, ...extra },
      quote: {
        depositAddress,
        amountIn: input.amount,
        amountOut: '99000000',
        minAmountOut: '98505000',
        deadline: new Date(Date.now() + 300000).toISOString(),
      },
      internal: 'private',
    });
  });
  vi.stubGlobal('fetch', request);
  const res = await post(input);
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(await res.text()).not.toContain('internal');
  const [url, init] = request.mock.calls[0];
  expect(url).toBe('https://1click.chaindefuser.com/v0/quote');
  expect(init.headers).toMatchObject({ authorization: 'Bearer test-jwt' });
  expect(JSON.parse(String(init.body))).toMatchObject({ ...input, confidentiality: 'advanced', dry: false });
  for (extra of [{ confidentiality: 'basic' }, { recipient: depositAddress }])
    expect((await post(input)).status).toBe(502);
  extra = {};
  const hypercore = '1cs_v1:hypercore:hip1:0x6d1e7cde53ba9467b783cb7c530ce054';
  const funding = { ...input, destinationAsset: hypercore };
  expect((await post(funding)).status).toBe(200);
  expect(JSON.parse(String(request.mock.calls[3][1].body))).toMatchObject({
    ...funding,
    confidentiality: 'advanced',
    recipientType: 'DESTINATION_CHAIN',
  });
  extra = { destinationAsset: input.destinationAsset };
  expect((await post(funding)).status).toBe(502);
  expect((await post({ ...input, originAsset: hypercore })).status).toBe(400);
  expect((await post({ ...input, destinationAsset: hypercore + '0' })).status).toBe(400);
  expect(request).toHaveBeenCalledTimes(5);
});
it('returns only status from the authenticated poll', async () => {
  config.NEAR_INTENTS_JWT = 'test-jwt';
  vi.stubGlobal('fetch', async () => Response.json({ status: 'PROCESSING', quoteRequest: input }));
  expect(await (await post({ depositAddress }, 'status')).json()).toEqual({ status: 'PROCESSING' });
});
it('reads public Tacit relay health and Bitcoin sync without fetching notes', async () => {
  vi.stubGlobal('fetch', async (url: string) =>
    Response.json(
      url.endsWith('/relay')
        ? { state: 'ok', proving: true, settling: true }
        : { network: 'mainnet', attestedHeight: 909000, confirmations: 24 },
    ),
  );
  expect(await (await app.request('/api/privacy/tacit')).json()).toEqual({
    ready: true,
    attestedHeight: 909000,
    confirmations: 24,
  });
});

it('only relays an exact hash and redacts Protect transaction metadata', async () => {
  const hash = '0x' + 'ab'.repeat(32);
  const query = (value: string) =>
    app.request('/api/privacy/flashbots', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hash: value }),
    });
  const send = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ status: 'PENDING', hash, seenInMempool: true, transaction: { from: 'sensitive' } }),
    )
    .mockResolvedValueOnce(Response.json({ status: 'INCLUDED', hash: '0x' + 'cd'.repeat(32) }))
    .mockResolvedValueOnce(Response.json({ status: 'UNKNOWN', hash: '' }));
  vi.stubGlobal('fetch', send);
  expect((await query(hash + '?x')).status).toBe(400);
  expect(send).not.toHaveBeenCalled();
  const response = await query(hash);
  expect(send.mock.calls[0][0]).toBe('https://protect.flashbots.net/tx/' + hash);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ status: 'PENDING', seenInMempool: true });
  expect((await query(hash)).status).toBe(502);
  expect(await (await query(hash)).json()).toEqual({ status: 'UNKNOWN', seenInMempool: false });
});
