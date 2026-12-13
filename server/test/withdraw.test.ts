import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';

const owner = '0x' + '11'.repeat(20), stranger = '0x' + '22'.repeat(20);
const usdc = { address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', chainId: 1, symbol: 'USDC', decimals: 6 };
const terms = { owner, venue: 'derive', operation: 'withdrawal-1', sub: 7, fee: '1500000', input: '25000000', source: usdc };
const app = createApp();
const request = (body: object) => app.request('/api/derive/private/withdraw', {
  method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-derivewallet': owner,
    'x-derivetimestamp': '1234', 'x-derivesignature': '0x' + 'ab'.repeat(65) },
});

function client() {
  const fields = new Map();
  const $ = (id: string) => {
    if (!fields.has(id)) fields.set(id, { close() {}, querySelectorAll: () => [], replaceChildren() {} });
    return fields.get(id);
  };
  const storage = new Map();
  const localStorage = { setItem(k: string, v: string) { storage.set(k, v); }, getItem(k: string) { return storage.get(k); } };
  const main = readFileSync(new URL('../../withdraw.js', import.meta.url), 'utf8');
  const boot = (account = owner) => runInNewContext(main + '\n({Payout,wd,wdTokens,wdAction})', {
    $, account, localStorage, clearTimeout, setTimeout: vi.fn(), window: {}, deriveReady: () => false,
    sw: { chains: [{ id: 1 }] }, Option: class {}, isNative: () => false, loadTokens: async () => { throw Error('Token list unavailable'); },
    chainOf: () => ({ name: 'Ethereum' }), switchChain: async () => {}, busy: false, batch: null, FORK: 0, fund: {},
    Funding: { mainnet: usdc, matches: (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase(), amount: String },
    OPTV: { deriveNonce: () => '123' }, ethers: {
      parseUnits: (s: string, d: number) => BigInt(Math.round(Number(s) * 10 ** d)),
      formatUnits: (s: string, d: number) => String(Number(s) / 10 ** d),
    },
  });
  return { boot, $ };
}

describe('withdrawals', () => {
  it('only relays owner-signed USDC requests back to the same wallet', async () => {
    const { Payout } = client().boot();
    const body = { ...Payout.deriveParams(terms), signature: '0x' + 'ab'.repeat(65) };
    const upstream = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ result: { op_uuid: 'fixture' } }));
    vi.stubGlobal('fetch', upstream);
    try {
      for (const changed of [{ signer: stranger }, { recipient: stranger }, { subaccount_id: -1 },
        { amount_in_underlying: '0' }, { asset_name: 'ETH' }, { signature: '0x' }, { extra: true }]) {
        expect((await request({ ...body, ...changed })).status).toBe(400);
      }
      expect(upstream).not.toHaveBeenCalled();
      expect((await request(body)).status).toBe(200);
      expect(upstream).toHaveBeenCalledOnce();
      expect(JSON.parse(String(upstream.mock.calls[0][1].body))).toEqual(body);
    } finally { vi.unstubAllGlobals(); }
  });

  it('binds Hyperliquid withdrawals to the owner and exact USDC units', () => {
    const { Payout } = client().boot();
    expect(Payout.hlAction({ ...terms, input: '25000001' }, 123)).toEqual({
      type: 'withdraw3', destination: owner, amount: '25.000001', time: 123,
    });
    for (const s of ['0', '-1', '1e12', 'NaN', '']) expect(() => Payout.decimal(s, 6)).toThrow();
    expect(Payout.direct({ source: usdc, target: usdc })).toBe(true);
    expect(Payout.direct({ source: usdc, target: { ...usdc, chainId: 8453 } })).toBe(false);
  });

  it('requires the settled Derive operation and uses the actual fee for the outgoing route', () => {
    const { Payout } = client().boot();
    const row = { wallet: owner, recipient: owner, asset: 'USDC', erc20_address: usdc.address, amount: '25',
      fee: '1.125', subaccount_id: 7, operation_id: terms.operation, batch_status: 'Settled' };
    for (const diff of [{ recipient: stranger }, { subaccount_id: 8 }, { operation_id: 'other' }, { batch_status: 'Proving' }]) {
      expect(Payout.deriveSettlement(terms, [{ ...row, ...diff }])).toBeNull();
    }
    for (const diff of [{ amount: '10' }, { fee: '1.51' }, { batch_status: 'SettledError' }]) {
      expect(() => Payout.deriveSettlement(terms, [{ ...row, ...diff }])).toThrow();
    }
    expect(Payout.deriveSettlement(terms, [row])).toBe('23875000');
  });

  it('keeps the direct USDC payout available when the destination token list fails', async () => {
    const { boot, $ } = client();
    const ui = boot();
    ui.wd.venue = 'derive';
    $('wdChain').value = '1';
    await ui.wdTokens();
    expect(ui.wd.tokens).toEqual([usdc]);
    expect($('wdGo').disabled).toBe(false);
    $('wdChain').value = '8453';
    await ui.wdTokens();
    expect(ui.wd.tokens).toEqual([]);
    expect($('wdGo').disabled).toBe(true);
  });

  it('restores only the initiating wallet’s pending job and prevents duplicate submission', async () => {
    const { boot, $ } = client();
    const ui = boot();
    const submit = vi.fn(async (job, started) => started());
    ui.Payout.submit = submit;
    ui.wd.review = { ...terms, reviewed: Date.now(), target: usdc };
    ui.wd.venue = 'derive';
    await Promise.all([ui.wdAction(), ui.wdAction()]);
    expect(submit).toHaveBeenCalledOnce();
    const restored = boot();
    expect(restored.wd.job.operation).toBe(terms.operation);
    expect($('wdGo').textContent).toContain('Sign to check');
    restored.Payout.submit = submit;
    restored.Payout.findPayment = vi.fn(async () => null);
    await restored.wdAction();
    expect(restored.Payout.findPayment).toHaveBeenCalledOnce();
    expect(boot(stranger).wd.job).toBeNull();
    expect(submit).toHaveBeenCalledOnce();
  });
});
