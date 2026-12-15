import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';
import { config } from '../src/config.js';
import { tenor } from '../src/routes/tenor.js';
import { deriveRelay } from '../src/routes/venueRelay.js';
import { fetchJson } from '../src/lib/http.js';
import { upstreamFetch } from '../src/lib/upstream.js';

const proxy = config.TRUST_PROXY,
  key = config.TENOR_API_KEY;
const users = Array.from({ length: 300 }, (_, i) => ({
  address: '0x' + (i + 1).toString(16).padStart(40, '0'),
  headers: { 'x-forwarded-for': '192.0.' + Math.floor(i / 200) + '.' + (1 + (i % 200)) },
}));
afterEach(() => {
  config.TRUST_PROXY = proxy;
  config.TENOR_API_KEY = key;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('shares 300 simultaneous catalog reads and paces three Tenor chains for 300 separate wallets', async () => {
  config.TRUST_PROXY = true;
  config.TENOR_API_KEY = undefined;
  vi.useFakeTimers();
  const starts: number[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      starts.push(Date.now());
      return Response.json({ data: url });
    }),
  );
  const catalog = await Promise.all(
    users.map(({ headers }) => tenor.request('/?path=/v1/markets&chain_id=1', { headers })),
  );
  expect(catalog.every((r) => r.status === 200)).toBe(true);
  expect(starts.length).toBe(1);
  const all = Promise.all(
    users.flatMap(({ address, headers }) =>
      [1, 8453, 5042].map(async (chain) => {
        const path = '/v1/accounts/' + address + '/positions';
        const response = await tenor.request('/?path=' + path + '&chain_id=' + chain, { headers });
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({
          data: 'https://tenor-api.tenor.finance' + path + '?chain_id=' + chain,
        });
      }),
    ),
  );
  await vi.advanceTimersByTimeAsync(75000);
  await all;
  expect(starts.length).toBe(901);
  for (const [n, ms] of [
    [25, 1000],
    [150, 10000],
    [1000, 60000],
  ] as const) {
    expect(starts.slice(n).every((at, i) => at - starts[i]! >= ms)).toBe(true);
  }
});

it('uses one budget for Derive market reads and the public relay, without combining signed calls', async () => {
  config.TRUST_PROXY = true;
  vi.useFakeTimers();
  const starts: number[] = [];
  const request = vi.fn(async () => {
    starts.push(Date.now());
    return Response.json({ result: {} });
  });
  vi.stubGlobal('fetch', request);
  const all = Promise.all([
    ...users.map(({ headers }) =>
      deriveRelay.request('/public/get_ticker', { method: 'POST', headers, body: '{"instrument_name":"ETH"}' }),
    ),
    ...Array.from({ length: 30 }, () => fetchJson('https://api.derive.xyz/v3/public/get_tickers', { body: {} })),
  ]);
  await vi.advanceTimersByTimeAsync(11000);
  await all;
  expect(starts).toHaveLength(31);
  expect(starts.slice(25).every((at, i) => at - starts[i]! >= 5000)).toBe(true);
  request.mockImplementation(async () => new Response('{}', { status: 429 }));
  for (let i = 0; i < 2; i++) {
    const result = await deriveRelay.request('/private/order', {
      method: 'POST',
      body: '{}',
      headers: { 'x-derivesignature': 'signed' },
    });
    expect(result.status).toBe(429);
  }
  expect(request).toHaveBeenCalledTimes(33);
});

it('honors upstream Retry-After for all readers without a retry storm', async () => {
  vi.useFakeTimers();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'retry-after': '9' } }))
    .mockImplementation(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetch);
  const url = 'https://example.org/markets';
  const read = fetchJson(url);
  await vi.advanceTimersByTimeAsync(500);
  const concurrent = fetchJson(url);
  await vi.advanceTimersByTimeAsync(8499);
  expect(fetch).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(await Promise.all([read, concurrent])).toEqual([{ ok: true }, { ok: true }]);
});

it('caps server Hyperliquid metadata independently of incoming traffic', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async () => Response.json({}));
  vi.stubGlobal('fetch', fetch);
  const info = () => upstreamFetch('https://api.hyperliquid.xyz/info', { method: 'POST' }, 1000, 0);
  await Promise.all(Array.from({ length: 24 }, info));
  await expect(info()).rejects.toThrow(/busy/);
  expect(fetch).toHaveBeenCalledTimes(24);
  await vi.advanceTimersByTimeAsync(60050);
  await info();
  expect(fetch).toHaveBeenCalledTimes(25);
});

const source = (file: string) => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
it('serves 300 different Derive accounts through their own public connections without hitting the relay', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn();
  const wallets = new Set<string>();
  class Socket {
    readyState = 1;
    onmessage?: (e: { data: string }) => void;
    send(raw: string) {
      const { id, method, params } = JSON.parse(raw);
      expect(method).toBe('public/get_subaccounts');
      wallets.add(params.wallet);
      this.onmessage?.({ data: JSON.stringify({ id, result: { wallet: params.wallet, subaccount_ids: [] } }) });
    }
    close() {}
  }
  const clients = users.map(({ address }) => {
    const api = runInNewContext(source('optvenues.js') + '\nwindow.OPTV', {
      window: { location: {}, ethers: {}, WebSocket: Socket },
      setTimeout,
      clearTimeout,
      fetch,
      Date,
    });
    const read = () => api.deriveCall('public/get_subaccounts', { wallet: address });
    return Promise.all([read(), read()]).then(([a, b]) => {
      expect(a.wallet).toBe(address);
      expect(b).toBe(a);
    });
  });
  await Promise.all(clients);
  expect(wallets.size).toBe(300);
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps 300 active Perps clients inside their read budgets for a minute of trading history', async () => {
  vi.useFakeTimers();
  try {
    const scripts =
      source('hl.js') +
      '\nconst HL = window.HL;\n' +
      source('perps.js') +
      `
      renderPerps = renderTicket = renderPositions2 = loadPools = () => {};
      pp.tab='hist'; pp.builderOk=true; pp.aggAt=Date.now();
      pp.agg={rows:[{v:'hl',id:'ETH',dex:''}]};
      pp.markets=[{name:'ETH',updated:Date.now()}];
      ({pp,tick,onWs,subsFor});
    `;
    const types: Record<string, number> = {};
    const clients = users.map(({ address }) => {
      const state = { assetPositions: [], time: 1, marginSummary: { accountValue: '100' } };
      const fetch = async (_url: string, init: RequestInit) => {
        const { type, user } = JSON.parse(String(init.body));
        if (user !== address) throw Error('mixed wallet');
        types[type] = (types[type] ?? 0) + 1;
        return Response.json(type === 'clearinghouseState' ? state : type === 'userAbstraction' ? 'disabled' : []);
      };
      const w = runInNewContext(scripts, {
        window: { ethers: {} },
        Date,
        AbortSignal,
        fetch,
        account: address,
        $: () => ({}),
        agentKey: () => null,
        tradingKey: () => null,
        document: {
          body: { dataset: { view: 'perps' } },
          visibilityState: 'visible',
          addEventListener() {},
          querySelectorAll: () => [],
        },
        requestAnimationFrame: () => 1,
      });
      expect(w.subsFor().map((s: { type: string }) => s.type)).toEqual(
        expect.arrayContaining(['activeAssetCtx', 'openOrders', 'userFills']),
      );
      return async (i: number) => {
        w.pp.aggAt = Date.now();
        const send = (channel: string, data: unknown) => w.onWs({ channel, data });
        send('activeAssetCtx', { coin: 'ETH', ctx: { markPx: '3000', midPx: '3001' } });
        if (i) {
          send('allDexsClearinghouseState', { user: address, clearinghouseStates: [['', state]] });
          send('openOrders', { user: address, dex: '', orders: [] });
          send('userFills', { user: address, fills: [] });
        }
        await w.tick();
        if (w.pp.sync.failed.size) throw Error('read failed');
      };
    });
    for (let i = 0; i < 15; i++) {
      await Promise.all(clients.map((tick) => tick(i)));
      vi.setSystemTime(Date.now() + 4000);
    }
    expect(types).toEqual({
      userAbstraction: 300,
      extraAgents: 300,
      userFees: 300,
      maxBuilderFee: 300,
      clearinghouseState: 300,
      frontendOpenOrders: 300,
      userFills: 300,
    });
  } finally {
    vi.useRealTimers();
  }
}, 15000);

it('shares a rolling Hyperliquid budget across tabs and respects a real 429 without replaying an action', async () => {
  vi.useFakeTimers();
  const storage = new Map<string, string>();
  const fetch = vi
    .fn(async () => Response.json({}))
    .mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'retry-after': '12' } }));
  const tab = () =>
    runInNewContext(source('hl.js') + '\nwindow.HL', {
      window: { ethers: {}, localStorage: { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) } },
      Date,
      fetch,
    });
  const first = tab(),
    second = tab();
  await expect(first.info({ type: 'l2Book' })).rejects.toThrow('429');
  await vi.advanceTimersByTimeAsync(11999);
  await expect(second.info({ type: 'l2Book' })).rejects.toThrow('paused');
  expect(fetch).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  for (let i = 0; i < 23; i++) await (i % 2 ? first : second).info({ type: 'frontendOpenOrders' });
  await expect(first.info({ type: 'frontendOpenOrders' })).rejects.toThrow('paused');
  fetch.mockResolvedValueOnce(new Response('{}', { status: 429 }));
  await expect(first.exchange({}, 1, {})).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(25);
  await vi.advanceTimersByTimeAsync(60001);
  await second.info({ type: 'frontendOpenOrders' });
  expect(fetch).toHaveBeenCalledTimes(26);
});

it('backs off browser requests only on the affected venue', async () => {
  vi.useFakeTimers();
  const fetch = vi
    .fn(async () => Response.json({}))
    .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'retry-after': '18' } }));
  const read = runInNewContext(source('runtime.js') + '\nvenueFetch', { fetch, Date, URL });
  await read('https://li.quest/v1/quote');
  await expect(read('https://li.quest/v1/status')).rejects.toThrow('18s');
  await read('https://arbitrum-api.gmxinfra.io/prices/tickers');
  await vi.advanceTimersByTimeAsync(18000);
  await read('https://li.quest/v1/status');
  expect(fetch).toHaveBeenCalledTimes(3);
});
