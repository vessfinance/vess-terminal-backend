import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';

const app = createApp();
const owner = '0x' + '11'.repeat(20);
const key = '0x' + '22'.repeat(20);
const signature = '0x' + 'ab'.repeat(65);
const auth = { 'x-derivewallet': owner, 'x-derivetimestamp': '1', 'x-derivesignature': '0xsig' };
const post = (method: string, body: object, headers: Record<string, string> = auth) =>
  app.request('/api/derive/mainnet/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
afterEach(() => vi.unstubAllGlobals());

it('forwards trades signed by a trading key, and only the Derive auth headers', async () => {
  const upstream = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ result: { status: 'filled' } }));
  vi.stubGlobal('fetch', upstream);
  const quote = { legs: [{}, {}, {}], direction: 'buy', enable_taker_protection: true, signer: key, signature };
  expect((await post('private/execute_quote', quote, { ...auth, cookie: 'secret' })).status).toBe(200);
  const [url, init] = upstream.mock.calls[0]!;
  expect(url).toBe('https://api.derive.xyz/v3/private/execute_quote');
  expect(JSON.stringify(init.headers)).not.toContain('secret');
  expect(JSON.stringify(init.headers)).toContain(owner);
});

it('refuses withdrawals, transfers or keys not signed by the owner, and unprotected quotes', async () => {
  const upstream = vi.fn(async () => Response.json({ result: {} }));
  vi.stubGlobal('fetch', upstream);
  const readKey = { signer: owner, signature, protocol_scopes: [], offchain_scopes: ['account_info'] };
  const refused: [string, object, Record<string, string>?][] = [
    ['private/withdraw', { signer: owner, signature }],
    ['private/transfer_spot_external', { signer: owner, signature }],
    ['private/transfer_spot', { asset_name: 'USDC', signer: key, signature }],
    ['private/transfer_spot', { asset_name: 'ETH', signer: owner, signature }],
    ['private/set_session_key', { ...readKey, signer: key }],
    ['private/set_session_key', { ...readKey, protocol_scopes: ['trade'] }],
    ['private/set_session_key', { ...readKey, offchain_scopes: ['account_info', 'admin'] }],
    ['private/execute_quote', { legs: [{}], direction: 'buy', signer: key, signature }],
    ['private/order', { signer: key }],
    ['private/get_subaccounts', { wallet: owner }, {}],
  ];
  for (const [method, body, headers] of refused) expect((await post(method, body, headers)).status, method).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
  expect((await post('private/set_session_key', readKey)).status).toBe(200);
  expect((await post('private/transfer_spot', { asset_name: 'USDC', signer: owner, signature })).status).toBe(200);
});

it('prices portfolio margin per unit and rejects legs on another asset', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ result: { pre_initial_margin: '-900', pre_maintenance_margin: '-600' } })),
  );
  const leg = { instrument_name: 'BTC-20270226-44000-C', amount: 2, entry_price: 100, mark: 100 };
  const perp = { instrument_name: 'BTC-PERP', amount: -2, entry_price: 44000, mark: 44000, perp: true };
  const ask = (positions: object[]) =>
    app.request('/api/yield/margin', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ currency: 'BTC', mode: 'PM2', units: 2, positions }),
    });
  expect(await (await ask([leg, perp])).json()).toEqual({ im: 550, mm: 400 });
  expect((await ask([leg, { ...perp, instrument_name: 'ETH-PERP' }])).status).toBe(400);
});
