import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { ethers } from 'ethers';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { frontend } from '../src/lib/frontend.js';
import { swr } from '../src/lib/cache.js';
import { limiter } from '../src/lib/rateLimit.js';
import { fetchJson } from '../src/lib/http.js';

const root = resolve('..');
const script = (file: string) => readFileSync(resolve(root, file + '.js'), 'utf8');
const owner = '0x' + '11'.repeat(20),
  other = '0x' + '22'.repeat(20);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('requires both core datasets and serves only revalidatable public assets', async () => {
  const app = createApp();
  app.route('/', frontend(root));
  expect((await app.request('/ready')).status).toBe(503);
  expect((await app.request('/designs/console.html')).status).toBe(404);
  expect((await app.request('/.env')).status).toBe(404);
  const home = await app.request('/');
  expect(home.headers.get('content-security-policy')).toContain("script-src 'self'");
  expect(home.headers.get('content-security-policy')).toContain('https://api.merkl.xyz');
  expect(home.headers.get('server-timing')).toContain('dur=');
  const html = await home.text();
  expect(html).not.toMatch(/onclick=|<script>|src="https:|charts.js/);
  for (const url of ['/', '/vess.js', '/app.css', '/ethers.js', '/charts.js']) {
    const response = await app.request(url);
    expect(response.status).toBe(200);
    const headers = { 'If-None-Match': response.headers.get('etag')! };
    expect((await app.request(url, { headers })).status).toBe(304);
    if (url === '/vess.js') {
      const bundle = await response.text();
      expect(() => new Function('"use strict";' + bundle)).not.toThrow();
    }
  }
});

it('keeps last good data through outage beyond the soft stale window', async () => {
  vi.useFakeTimers();
  const cache = swr('outage', 1000, vi.fn().mockResolvedValueOnce(8).mockRejectedValue(Error('down')), 1500);
  await cache.get();
  await vi.advanceTimersByTimeAsync(10000);
  expect(await cache.get()).toMatchObject({ stale: true, value: 8 });
  await vi.advanceTimersByTimeAsync(1);
  expect(cache.status().lastError).toBe('down');
  expect(cache.read()?.value).toBe(8);
});

it('caps limiter cardinality and frees expired clients', () => {
  const l = limiter(2, 1000, 1);
  expect(l.take('one', 0)).toBe(true);
  expect(l.take('two', 1)).toBe(1);
  expect(l.take('two', 1001)).toBe(true);
});

it('normalizes catalog URLs, ignores spoofed proxy prefixes and limits GET traffic', async () => {
  const old = config.TRUST_PROXY;
  config.TRUST_PROXY = true;
  const fetch = vi.fn(async () => Response.json({ data: [] }));
  vi.stubGlobal('fetch', fetch);
  try {
    const app = createApp();
    for (let n = 0; n <= config.TENOR_GET_RPM; n++) {
      const res = await app.request('/api/tenor?path=/v1/markets&chain_id=5042&extra=' + n, {
        headers: { 'x-forwarded-for': '192.0.2.' + n + ', 198.51.100.4' },
      });
      expect(res.status).toBe(n === config.TENOR_GET_RPM ? 429 : 200);
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('https://tenor-api.tenor.finance/v1/markets?chain_id=5042', expect.any(Object));
  } finally {
    config.TRUST_PROXY = old;
  }
});

it('rejects non-structured upstream responses', async () => {
  vi.stubGlobal('fetch', async () => Response.json('bad'));
  await expect(fetchJson('https://test.invalid')).rejects.toThrow(/invalid response/);
});

function wallet(atomic: boolean, capabilities?: object) {
  const request = vi.fn(async ({ method }: { method: string }) => {
    if (method === 'eth_accounts') return [owner];
    if (method === 'eth_chainId') return '0x1';
    if (method === 'wallet_getCapabilities') return capabilities ?? { '0x1': { atomicBatch: { supported: atomic } } };
    if (method === 'wallet_sendCalls') return { id: 'test' };
    return { status: capabilities ? 200 : 100 };
  });
  const s = { getAddress: async () => owner },
    provider = { request },
    sendTx = vi.fn().mockResolvedValueOnce('hash').mockRejectedValueOnce({ code: 4001 });
  const app = runInNewContext(
    script('runtime') +
      '\n' +
      script('transactions') +
      '\n({openBatch,flushBatch,verify:fn=>batch.verifyDeployment=fn,add:label=>batch.calls.push({label,tx:{to:account,data:"0x1234"}})})',
    {
      ethers,
      account: owner,
      walletRevision: 1,
      FORK: 0,
      log: vi.fn(),
      recordTransaction: vi.fn(),
      same,
      walletProvider: () => provider,
      Date,
      setTimeout,
      clearTimeout,
      sendTx,
    },
  );
  return { app, s, sendTx, request };
}

it('blocks unexpected chains before signing', async () => {
  const { app, s, request } = wallet(true);
  await expect(app.openBatch(10, s)).rejects.toThrow(/network changed/);
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'wallet_sendCalls' }));
});
it('uses one atomic request when batching is supported across networks', async () => {
  vi.useFakeTimers();
  const { app, s, request, sendTx } = wallet(false, { '0x0': { atomic: { status: 'supported' } } });
  await app.openBatch(1, s);
  for (let i = 0; i < 18; i++) app.add('Repayment step');
  const done = app.flushBatch('Repay');
  await vi.advanceTimersByTimeAsync(1600);
  await done;
  expect(request.mock.calls.filter(([a]) => a.method === 'wallet_sendCalls')).toHaveLength(1);
  expect(sendTx).not.toHaveBeenCalled();
});
it('honors a network that opts out of global batching', async () => {
  const { app, s, sendTx } = wallet(false, {
    '0x0': { atomic: { status: 'supported' } },
    '0x1': { atomic: { status: 'unsupported' } },
  });
  await app.openBatch(1, s);
  app.add('Repay');
  await app.flushBatch('Repay');
  expect(sendTx).toHaveBeenCalledTimes(1);
});
it('never grants manager permission after a mismatched deployment', async () => {
  const { app, s, sendTx } = wallet(false);
  await app.openBatch(1, s);
  app.add('Deploy');
  app.add('Authorize');
  app.add('Repay');
  app.verify(() => {
    throw Error('Unexpected contract');
  });
  await expect(app.flushBatch('Repay')).rejects.toThrow(/Unexpected contract/);
  expect(sendTx).toHaveBeenCalledTimes(1);
});
it('caps direct Aave repayments and validates the quote before approval', async () => {
  const r = {
    chainId: 42161,
    tx: { kind: 'aave', pool: '0x794a61358d6845594f94dc1db02a252b5b4814ad' },
    collateral: { address: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1', decimals: 18 },
    asset: { address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', decimals: 6, symbol: 'USDC' },
  };
  const quote = vi.fn().mockRejectedValue(Error('no route'));
  let allowance = 0n;
  class Contract {
    getReserveData = () => ({ aToken: owner, variableDebtToken: other });
    FLASHLOAN_PREMIUM_TOTAL = () => 5n;
    balanceOf = () => (this.address === owner ? ethers.parseEther('1') : 1000_000000n);
    allowance = () => allowance;
    quoteExactOutputSingle = { staticCall: quote };
    constructor(public address: string) {}
  }
  const calls: string[] = [];
  const api = runInNewContext(['contracts', 'safety', 'lev', 'repay'].map(script).join('\n;\n') + ';repayAave', {
    ethers: { ...ethers, Contract },
    same,
    POOL: [],
    ERC20: [],
    MAX: ethers.MaxUint256,
    data: { ethUsd: 2000 },
    batch: { calls },
    send: (_label: string, _contract: unknown, fn: string) => calls.push(fn),
    reviewAction: () => true,
    openBatch() {},
    flushBatch() {},
  });
  await expect(api(r, {}, owner, 0n, true)).resolves.toBe(false);
  quote.mockResolvedValue(ethers.parseEther('0.8'));
  await expect(api(r, {}, owner, 0n, true)).rejects.toThrow(/too much collateral/);
  expect(calls).toEqual([]);
  quote.mockResolvedValue(ethers.parseEther('0.5'));
  await api(r, {}, owner, 0n, true);
  expect(calls).toEqual(['approve', 'flashLoanSimple', 'withdraw']);
  calls.length = 0;
  allowance = ethers.parseEther('0.51');
  await api(r, {}, owner, 0n, false);
  expect(calls).toEqual(['flashLoanSimple']);
});
it('reports partial completion after a wallet rejection', async () => {
  const { app, s } = wallet(false);
  await app.openBatch(1, s);
  app.add('Supply collateral');
  app.add('Borrow');
  await expect(app.flushBatch('Borrow')).rejects.toThrow(
    /Step 2 of 2.*cancelled.*Confirmed: Supply collateral.*My loans/,
  );
});
it('stops polling pending wallet batches and never resubmits them', async () => {
  vi.useFakeTimers();
  const { app, s, request } = wallet(true);
  await app.openBatch(1, s);
  app.add('Borrow');
  const result = expect(app.flushBatch('Borrow')).rejects.toThrow(/Confirmation unknown/);
  await vi.advanceTimersByTimeAsync(121000);
  await result;
  expect(request.mock.calls.filter(([a]) => a.method === 'wallet_sendCalls')).toHaveLength(1);
});
it('pins credit deployments and rejects altered Pendle and Tenor requests', () => {
  const api = runInNewContext(
    script('contracts') + script('safety') + ';({validateMarket,validatePendle,validateTenor})',
    { ethers, same },
  );
  const pool = '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2';
  const market = { chainId: 1, tx: { kind: 'aave', pool }, protocol: 'Aave' };
  api.validateMarket(market);
  expect(() => api.validateMarket({ ...market, chainId: 10 })).toThrow();
  const input = owner,
    output = other;
  const data =
    '0x594a88cc' +
    ethers.AbiCoder.defaultAbiCoder()
      .encode(
        ['address', 'address', 'uint256', '(address,uint256,address,address,(uint8,address,bytes,bool))'],
        [owner, pool, 100n, [output, 95n, pool, pool, [0, pool, '0x', false]]],
      )
      .slice(2);
  const tx = { to: '0x888888888889758F76e7103c6CbF23ABbF58F946', data };
  const j = { routes: [{ tx, outputs: [{ token: output }] }], requiredApprovals: [{ token: input, amount: '100' }] };
  const pt = { collateral: { address: input }, pendleMarket: pool };
  api.validatePendle(j, pt, input, output, 100, owner, 95n);
  expect(() => api.validatePendle(j, pt, input, output, 100, other, 95n)).toThrow();
  expect(() => api.validatePendle(j, pt, input, output, 100, owner, 96n)).toThrow();
  expect(() => api.validatePendle(j, pt, input, output, 101, owner, 95n)).toThrow();
  tx.to = other;
  expect(() => api.validatePendle(j, pt, input, output, 100, owner, 95n)).toThrow();
  const request = { chain_id: 1, wallet: owner };
  expect(() =>
    api.validateTenor(
      { ...request, status: 'ready', action: 'manage', steps: [{ role: 'main', transaction: tx }] },
      request,
      'manage',
      { asset: { address: pool } },
    ),
  ).toThrow(/Tenor/);
});

it('builds GMX, gTrade and leverage amounts in protocol units', async () => {
  const api = runInNewContext(script('venues') + '\n' + script('lev') + ';({gnsTrade,gmxParams,planLegs})', { ethers });
  const trade = api.gnsTrade(owner, 4, { long: true, lev: 3, col: 42n, px: 1500 });
  expect(trade).toMatchObject({ user: owner, leverage: 3000, openPrice: 15000000000000n, collateralAmount: 42n });
  const gmx = api.gmxParams(owner, other, other, {
    usd: 5000,
    px: 1500,
    dec: 18,
    long: true,
    increase: true,
    slip: 0.005,
    fee: 10n,
  });
  expect(gmx.addresses.receiver).toBe(owner);
  expect(gmx.numbers.sizeDeltaUsd).toBe(5000n * 10n ** 30n);
  const plan = await api.planLegs(
    { col: 1, debt: 0, P: 2000, ltv: 0.8, target: 1800 },
    (_: string, x: number) => x / 2000,
  );
  expect(plan.legs.length).toBeGreaterThan(1);
  expect(plan.debt).toBeCloseTo(1800);
});

it('never persists trading secrets, expires them and clears them on disconnect', () => {
  const saved = new Map<string, string>();
  const localStorage = { setItem: (k: string, v: string) => saved.set(k, v), getItem: (k: string) => saved.get(k) };
  vi.useFakeTimers();
  const keys = runInNewContext(script('sessions') + ';({saveKey,clearTradingKeys,tradingKey})', {
    account: owner,
    ethers,
    localStorage,
    Date,
    $: () => ({}),
  });
  const wallet = ethers.Wallet.createRandom();
  keys.saveKey('hl', owner, wallet, Date.now() / 1000 + 60);
  expect(keys.tradingKey('hl').key).toBe(wallet.privateKey);
  expect([...saved.values()].join('')).not.toContain(wallet.privateKey);
  vi.advanceTimersByTime(61000);
  expect(keys.tradingKey('hl')).toBeNull();
  keys.saveKey('derive', owner, wallet, Date.now() / 1000 + 60);
  keys.clearTradingKeys(owner);
  expect(keys.tradingKey('derive')).toBeNull();
});

it('checks the Kyber recipient, input and minimum in the encoded swap', () => {
  const validate = runInNewContext(script('safety') + ';validateKyber', { ethers, same });
  const abi = new ethers.Interface([
    'function swap((address,address,bytes,(address,address,address[],uint256[],address[],uint256[],address,uint256,uint256,uint256,bytes),bytes))',
  ]);
  const route = { tokenIn: owner, tokenOut: other, amountIn: 100 };
  const build = (receiver: string, min: number) => ({
    routerAddress: '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5',
    amountOut: 1000,
    data: abi.encodeFunctionData('swap', [
      [other, other, '0x', [owner, other, [], [], [], [], receiver, 100, min, 0, '0x'], '0x'],
    ]),
  });
  validate(route, build(owner, 995), owner, other, 100, owner);
  expect(() => validate(route, build(other, 995), owner, other, 100, owner)).toThrow();
  expect(() => validate(route, build(owner, 994), owner, other, 100, owner)).toThrow();
});
