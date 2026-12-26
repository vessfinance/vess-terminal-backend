// What the pages are told when a source fails, and when.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const feeds = vi.hoisted(() => {
  const address = '0x' + '11'.repeat(20),
    asset = { address, symbol: 'USDC', decimals: 6 };
  const loan = (protocol: string) => ({
    apy: 0.03, ltv: 0.7, lt: 0.8, asset, collateral: { ...asset, symbol: 'WETH', decimals: 18, usd: 2000 }, chainId: 1,
    market: protocol, protocol, tx: { kind: 'aave', pool: address },
  });
  const fixed = {
    side: 'fixed', chainId: 1, asset, marketId: '0x' + '11'.repeat(32), maturityId: '0x' + '22'.repeat(32), maturesAt: 4e9,
    collaterals: [],
  };
  return {
    aave: vi.fn(async (): Promise<object[]> => [loan('Aave')]),
    venus: vi.fn(async (): Promise<object[]> => [loan('Venus')]),
    fixed: vi.fn(async (): Promise<object[]> => [fixed]),
    fixedRow: fixed,
    gmx: vi.fn(async (): Promise<object> => ({ rows: [{ v: 'gmx', px: 1, s: 'BTC', id: 1 }], all: {} })),
  };
});
const none = async () => [];
vi.mock('../src/services/rates/aave.js', () => ({ aave: feeds.aave }));
vi.mock('../src/services/rates/venus.js', () => ({ venus: feeds.venus }));
vi.mock('../src/services/rates/aave4.js', () => ({ aave4: none, aaveYields: () => ({}) }));
vi.mock('../src/services/rates/spark.js', () => ({ spark: none }));
vi.mock('../src/services/rates/compound.js', () => ({ compound: none }));
vi.mock('../src/services/rates/lista.js', () => ({ lista: none }));
vi.mock('../src/services/rates/curve.js', () => ({ curve: none }));
vi.mock('../src/services/rates/liquity.js', () => ({ liquity: none }));
vi.mock('../src/services/rates/euler.js', () => ({ euler: none }));
vi.mock('../src/services/rates/fluid.js', () => ({ fluid: none }));
vi.mock('../src/services/rates/morpho.js', () => ({ morpho: none, morphoVaults: none }));
vi.mock('../src/services/rates/pendle.js', () => ({ ptLoops: none }));
vi.mock('../src/services/rates/pendleMarkets.js', () => ({ ptMarkets: none }));
vi.mock('../src/services/rates/tenor.js', () => ({ TENOR_API: '', fixedRates: feeds.fixed }));
vi.mock('../src/services/rates/tradable.js', () => ({ markTradable: (rows: object[]) => rows }));
vi.mock('../src/services/rates/yields.js', () => ({ ownYield: () => 0, yieldCache: { peek: () => ({}), read: () => undefined } }));
vi.mock('../src/services/perps/gmx.js', () => ({ gmx: feeds.gmx }));
vi.mock('../src/services/perps/gtrade.js', () => ({ gtrade: async () => [{ v: 'gtrade', px: 1, s: 'BTC', id: 1 }] }));
vi.mock('../src/services/perps/hyperliquid.js', () => ({ hyperliquid: none }));
vi.mock('../src/services/perps/books.js', () => ({ lighter: none, aster: none, dydx: none }));

const MIN = 60_000;
let now = 1_800_000_000_000;
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise<void>((r) => setImmediate(r)); };
const later = (ms: number) => vi.setSystemTime((now += ms));
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  vi.stubGlobal('fetch', async (url: string) =>
    Response.json(url.includes('merkl') ? [] : { coins: { 'coingecko:ethereum': { price: 2000 } } }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const start = async () => {
  const { createApp } = await import('../src/app.js');
  const app = createApp();
  const get = async (path: string) => (await app.request(path)).json() as Promise<ReturnType<typeof JSON.parse>>;
  const read = async (path: string) => { await get(path); await settle(); return get(path); };
  return { get, read };
};

it('calls data from before a restart loading, not unavailable', async () => {
  const { get, read } = await start();
  await read('/api/rates');
  // The same cache a night later: old rows, and the first refresh still on its way.
  later(13 * 60 * MIN);
  let finish!: (rows: object[]) => void;
  feeds.fixed.mockImplementationOnce(() => new Promise<object[]>((r) => { finish = r; }));
  const morning = await get('/api/rates');
  expect(morning.errors).toEqual({});
  expect(morning.pending).toEqual(expect.arrayContaining(['rates', 'fixed']));
  expect(morning.fixed).toHaveLength(1);
  await settle();
  expect(await get('/api/rates')).toMatchObject({ errors: {}, pending: ['fixed'] });
  finish([feeds.fixedRow]);
  await settle();
  const done = await get('/api/rates');
  expect(done.errors).toEqual({});
  expect(done.pending).toBeUndefined();
});

it('says nothing about one failed refresh and only reports a source whose data is really old', async () => {
  const { read } = await start();
  await read('/api/rates');
  feeds.venus.mockRejectedValue(new Error('responded 500'));
  feeds.fixed.mockRejectedValue(new Error('down'));
  later(2 * MIN);
  const after = await read('/api/rates');
  expect(after.errors).toEqual({});
  expect(after.loans.map((r: { protocol: string }) => r.protocol).sort()).toEqual(['Aave', 'Venus']);
  later(11 * MIN);
  expect(Object.keys((await read('/api/rates')).errors).sort()).toEqual(['Tenor fixed', 'Venus']);
  feeds.venus.mockResolvedValue([]);
  feeds.fixed.mockResolvedValue([feeds.fixedRow]);
});

it('keeps the rows of a perps venue that misses one refresh without calling it down', async () => {
  const { read } = await start();
  await read('/api/perps');
  feeds.gmx.mockRejectedValue(new Error('timeout'));
  later(MIN);
  const once = await read('/api/perps');
  expect(once.errors).toEqual({});
  expect(once.rows.map((r: { v: string }) => r.v).sort()).toEqual(['gmx', 'gtrade']);
  later(6 * MIN);
  expect((await read('/api/perps')).errors).toEqual({ gmx: 'timeout' });
});
