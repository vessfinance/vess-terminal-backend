import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { warmOptions } from '../src/services/options/index.js';
import { perpsCache } from '../src/services/perps/index.js';
import { ratesCache } from '../src/services/rates/index.js';

const feeds = vi.hoisted(() => {
  function delayed() {
    let resolve!: (rows: object[]) => void;
    const promise = new Promise<object[]>(done => { resolve = done; });
    return { promise, resolve };
  }
  const address='0x'+'11'.repeat(20),asset={address,symbol:'USDC',decimals:6};
  const market={apy:0.03,ltv:0.7,lt:0.8,asset,collateral:{...asset,symbol:'WETH',decimals:18},chainId:1,market:'Aave',protocol:'Aave',tx:{kind:'aave',pool:address}};
  return {
    market,address,
    pt: delayed(), fixed: delayed(), derive: delayed(),
    publish: (_rows: object[]) => {},
    gtrade: vi.fn(async (): Promise<object[]> => []),
  };
});
vi.mock('../src/services/rates/aave.js', () => ({ aave: async () => [{ ...feeds.market, rewardAddress: feeds.address }] }));
vi.mock('../src/services/rates/spark.js', () => ({ spark: async () => [] }));
vi.mock('../src/services/rates/aave4.js', () => ({ aave4: async () => [], aaveYields: () => ({}) }));
vi.mock('../src/services/rates/compound.js', () => ({ compound: async () => [] }));
vi.mock('../src/services/rates/venus.js', () => ({ venus: async () => [] }));
vi.mock('../src/services/rates/lista.js', () => ({ lista: async () => [] }));
vi.mock('../src/services/rates/curve.js', () => ({ curve: async () => [] }));
vi.mock('../src/services/rates/liquity.js', () => ({ liquity: async () => [] }));
vi.mock('../src/services/rates/euler.js', () => ({ euler: async () => [] }));
vi.mock('../src/services/rates/tradable.js', () => ({ markTradable: (rows: object[]) => rows }));
vi.mock('../src/services/rates/yields.js', () => ({ ownYield: () => 0, yieldCache: { peek: () => ({}), read: () => undefined } }));
vi.mock('../src/services/rates/fluid.js', () => ({ fluid: async () => [] }));
vi.mock('../src/services/rates/morpho.js', () => ({ morpho: async () => [], morphoVaults: async () => [] }));
vi.mock('../src/services/rates/pendleMarkets.js', () => ({ ptMarkets: async () => [] }));
vi.mock('../src/services/rates/pendle.js', () => ({ ptLoops: () => feeds.pt.promise }));
vi.mock('../src/services/rates/tenor.js', () => ({ TENOR_API: '', fixedRates: () => feeds.fixed.promise }));
vi.mock('../src/services/options/venues.js', () => ({
  deriveChains: (publish: (rows: object[]) => void) => {
    feeds.publish = publish;
    return feeds.derive.promise;
  },
}));
vi.mock('../src/services/options/rysk.js', () => ({
  ryskCache: { warm: vi.fn(), read: () => ({ value: { rows: [{ type: 'call' }] } }) },
}));
vi.mock('../src/services/perps/gtrade.js', () => ({ gtrade: feeds.gtrade }));
vi.mock('../src/services/perps/hyperliquid.js', () => ({ hyperliquid: async () => [] }));
vi.mock('../src/services/perps/gmx.js', () => ({ gmx: async () => ({ rows: [], all: {} }) }));
vi.mock('../src/services/perps/books.js', () => ({ lighter: async () => [], aster: async () => [], dydx: async () => [] }));

const app = createApp();
const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve));

it('serves base rates before Merkl, PT and fixed feeds finish', async () => {
  let finish!: (value: Response) => void;
  const merkl = new Promise<Response>(resolve => { finish = resolve; });
  vi.stubGlobal('fetch', async (url: string) => url.includes('api.merkl.xyz') ? merkl :
    Response.json({ coins: { 'coingecko:ethereum': { price: 2000 } } }));
  try {
    ratesCache.warm();
    const first = await app.request('/api/rates');
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(await first.json()).toMatchObject({ ethUsd: 2000, rates: [{ apy: 0.03 }], loans: [{ collateral: { usd: 2000 } }], pending: ['pt', 'fixed', 'merkl'] });
    finish(Response.json([{
      chainId: 1, protocol: { id: 'aave' }, action: 'BORROW', type: 'AAVE_NET_BORROWING', status: 'LIVE',
      identifier: 'abc', explorerAddress: feeds.address, apr: 0.5, liveCampaigns: 1, earliestCampaignEnd: '4000000000',
      description: 'Eligible debt', dailyRewards: 1, tvl: 73000, aprRecord: { breakdowns: [{ distributionType: 'DUTCH_AUCTION', identifier: '1' }] },
      rewardsRecord: { breakdowns: [{ onChainCampaignId: '1', token: { type: 'TOKEN', symbol: 'ARB' } }] },
    }]));
    feeds.pt.resolve([{ ...feeds.market, side:'pt',pendleMarket:feeds.address,fixedApy:.04,oraclePx:1 }]);
    await nextTurn();
    expect(await (await app.request('/api/rates')).json()).toMatchObject({ pt: [{ side: 'pt' }], pending: ['fixed'] });
    feeds.fixed.resolve([{side:'fixed',chainId:1,asset:feeds.market.asset,marketId:'0x'+'11'.repeat(32),maturityId:'0x'+'22'.repeat(32),maturesAt:4e9,collaterals:[]}]);
    await nextTurn();
    const full = await app.request('/api/rates');
    expect(full.headers.get('cache-control')).toContain('s-maxage=60');
    expect(await full.json()).toMatchObject({ rates: [{ apy: 0.03, merkl: { apr: 0.005, tokens: ['ARB'] } }], fixed: [{ side: 'fixed' }] });
  } finally { vi.unstubAllGlobals(); }
}, 500);

it('serves Rysk and the first Derive expiry while the rest of the ladder loads', async () => {
  warmOptions();
  await nextTurn();
  expect(await (await app.request('/api/options/rysk')).json()).toMatchObject({ rows: [{ type: 'call' }] });
  const rows = [{ v: 'derive', u: 'ETH', exp: 4e9, k: 2100 }];
  feeds.publish(rows);
  const partial = await app.request('/api/options?u=ETH');
  expect(partial.headers.get('cache-control')).toBe('no-store');
  expect(await partial.json()).toMatchObject({ rows, errors: { derive: 'still loading' } });
  rows.push({ v: 'derive', u: 'ETH', exp: 4e9 + 100, k: 2200 });
  feeds.derive.resolve(rows);
  await nextTurn();
  const chain = await app.request('/api/options?u=ETH');
  expect(await chain.json()).toMatchObject({ rows, errors: {} });
}, 500);

it('reports an empty perps warm-up as temporary and recovers on the next load', async () => {
  perpsCache.warm();
  const failed = await app.request('/api/perps');
  expect(failed.status).toBe(503);
  expect(failed.headers.get('cache-control')).toBe('no-store');
  feeds.gtrade.mockResolvedValueOnce([{ v: 'gtrade', px: 1,s:'BTC',id:1 }]);
  expect((await app.request('/api/perps')).status).toBe(200);
  await ratesCache.get();
  expect((await app.request('/ready')).status).toBe(200);
});

it('shares a cold market refresh across 300 simultaneous readers', async () => {
  vi.resetModules();
  const { createApp } = await import('../src/app.js');
  const fresh = createApp();
  feeds.gtrade.mockResolvedValueOnce([{ v:'gtrade', px:1, s:'BTC', id:1 }]);
  feeds.derive.resolve([{v:'derive',u:'ETH',exp:4e9,k:2100}]);
  const calls = feeds.gtrade.mock.calls.length;
  vi.stubGlobal('fetch', async (url: string) => Response.json(url.includes('api.merkl.xyz') ? [] : { coins: { 'coingecko:ethereum': { price: 2000 } } }));
  try {
    const { warmOptions } = await import('../src/services/options/index.js');
    warmOptions();
    await nextTurn();
    const requests = Array.from({ length: 300 }, () =>
      Promise.all(['/api/rates','/api/perps','/api/options?u=ETH','/api/options/rysk'].map(async path => {
        const response = await fresh.request(path);
        expect(response.status).toBe(200);
      })));
    await Promise.all(requests);
    expect(feeds.gtrade.mock.calls.length).toBe(calls + 1);
  } finally { vi.unstubAllGlobals(); }
});
