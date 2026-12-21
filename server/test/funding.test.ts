import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../../funding.js', import.meta.url), 'utf8');
const owner = '0x' + '11'.repeat(20), router = '0x' + '22'.repeat(20), escrow = '0x' + '33'.repeat(20);
const hash = '0x' + 'ab'.repeat(32), destHash = '0x' + 'cd'.repeat(32);
const usdc = { symbol: 'USDC', decimals: 6, chainId: 8453, address: '0x' + '44'.repeat(20) };
const target = { ...usdc, chainId: 1337, address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831' };
const plan = { owner, receiver: owner, router, source: usdc, target, minimum: '5000000', input: '10000000' };
const quote = {
  transactionRequest: { chainId: 8453, from: owner, to: router, data: '0x12345678', value: '0x0' },
  action: { slippage:0.005, fromChainId: 8453, toChainId: 1337, fromAddress: owner, toAddress: owner, fromToken: usdc, toToken: target, fromAmount: plan.input },
  estimate: { approvalAddress: router, toAmount: '9900000', toAmountMin: '9800000' },
};
const job = { kind: 'hl', hash, owner, receiver: owner, target, from: 8453, floor: '9800000', at: Date.now() };
const status = {
  status: 'DONE', substatus: 'COMPLETED', fromAddress: owner, toAddress: owner,
  sending: { chainId: 8453, txHash: hash }, receiving: { chainId: 1337, txHash: destHash, amount: '9900000', token: target },
};
function harness() {
  const info = vi.fn(), deriveCall = vi.fn(), lifi = vi.fn(), swChain = vi.fn();
  const api = runInNewContext(source + '\nFunding', {
    account: null, $: () => ({ close() {} }), clearTimeout, window: {}, FORK: 0,
    ethers: { ZeroAddress: '0x' + '00'.repeat(20), formatUnits: String, parseUnits: (s: string, d: number) => BigInt(Math.round(Number(s) * 10 ** d)) },
    isNative: () => false, chainOf: () => ({ diamondAddress: router }), swChain, lifi, LIFI_INTEGRATOR: 'vess',
    HL: { info }, OPTV: { deriveCall, deriveHeaders: async () => ({}) }, deriveSession: async () => ({ w: {} }),
  });
  return { api, info, deriveCall, lifi, swChain };
}

describe('cross-chain funding', () => {
  it('keeps the transaction hash visible when a saved amount cannot be formatted on connect', () => {
    const nodes = new Map();
    function $(id: string) {
      if (!nodes.has(id)) nodes.set(id, { close() {} });
      return nodes.get(id);
    }
    const saved = { ...job, done: true, arrival: { hash: destHash, amount: 'bad' } };
    runInNewContext(source, {
      account: owner, $, clearTimeout, window: {}, FORK: 0,
      localStorage: { getItem: () => JSON.stringify(saved), setItem: vi.fn() },
      ethers: { formatUnits() { throw Error('Invalid amount'); } },
    });
    expect($('fundHash').textContent).toContain(hash);
    expect($('fundStatus').textContent).toContain('Saved transfer amount unavailable');
  });

  it('routes to the Hyperliquid perps token, never an Arbitrum bridge contract or spot', async () => {
    const { api, lifi } = harness();
    lifi.mockResolvedValue(quote);
    await api.route(usdc, api.hyper(), plan.input, owner);
    expect(lifi).toHaveBeenCalledWith('/quote', expect.objectContaining({ toChain: 1337, toAddress: owner, toToken: target.address }));
  });

  it('rejects insufficient destination amounts, wrong tokens, recipients, chain, spender and unexpected native value', () => {
    const { api } = harness();
    expect(api.validate(quote, plan).value).toBe(0n);
    for (const change of [{ toAddress: router }, { toChainId: 999 }, { fromAddress: router }, { fromAmount: '10000001' }, { toToken: usdc }]) {
      expect(() => api.validate({ ...quote, action: { ...quote.action, ...change } }, plan)).toThrow();
    }
    for (const change of [{ to: owner }, { value: '1' }, { chainId: 1 }]) {
      expect(() => api.validate({ ...quote, transactionRequest: { ...quote.transactionRequest, ...change } }, plan)).toThrow();
    }
    for (const change of [{ approvalAddress: owner }, { toAmountMin: '4999999' }]) {
      expect(() => api.validate({ ...quote, estimate: { ...quote.estimate, ...change } }, plan)).toThrow();
    }
  });

  it('checks Derive wallet, manager, deposit address and minimum before transferring', async () => {
    const { api, deriveCall, lifi } = harness();
    const dest = api.derive({ x: { mgr: 1, cur: 'ETH' } });
    const valid = { wallet: owner, manager_id: 1, deposit_address: escrow };
    for (const change of [{ wallet: escrow }, { manager_id: 2 }, { deposit_address: owner }, { deposit_address: null }]) {
      deriveCall.mockResolvedValueOnce({ ...valid, ...change });
      await expect(api.route(usdc, dest, plan.input, owner)).rejects.toThrow();
    }
    deriveCall.mockResolvedValue(valid);
    await expect(api.route(dest.token, dest, '9999999', owner)).rejects.toThrow();
    expect(await api.route(dest.token, dest, plan.input, owner)).toMatchObject({ direct: true, plan: { receiver: escrow } });
    expect(lifi).not.toHaveBeenCalled();
  });

  it('fails closed on refunds, partial output, wrong recipient and unrelated transfers', () => {
    const { api } = harness();
    expect(api.delivered(job, { status: 'PENDING' })).toBeNull();
    for (const change of [{ status: 'FAILED' }, { substatus: 'REFUNDED' }, { substatus: 'PARTIAL' },
      { toAddress: escrow }, { sending: { ...status.sending, txHash: destHash } },
      { receiving: { ...status.receiving, token: usdc } }, { receiving: { ...status.receiving, amount: '9799999' } }]) {
      expect(api.delivered(job, { ...status, ...change }).stopped).toBe(true);
    }
    expect(api.delivered(job, status)).toEqual({ hash: destHash, amount: '9900000' });
  });

  it('requires a matching Hyperliquid ledger credit before completion', async () => {
    const { api, info } = harness();
    const transfer = { ...job, arrival: api.delivered(job, status) };
    const delta = { type: 'send', destination: owner, token: 'USDC', amount: '9.9' };
    info.mockResolvedValueOnce([{ hash, delta }, { hash: destHash, delta: { ...delta, destination: escrow } }]);
    expect((await api.verify(transfer)).done).toBeFalsy();
    info.mockResolvedValueOnce([{ hash: destHash, delta }]);
    expect((await api.verify(transfer)).done).toBe(true);
  });

  it('distinguishes Derive settlement, fallback accounts and unrelated deposits', async () => {
    const { api, deriveCall } = harness();
    const transfer = { ...job, kind: 'derive', receiver: escrow, arrival: api.delivered(job, status) };
    const row = { wallet: owner, l1_tx_hash: destHash, batch_status: 'Settled', subaccount_id: 8, amount: '9.9', fee: '0' };
    deriveCall.mockResolvedValueOnce({ deposits: [{ ...row, l1_tx_hash: hash }] });
    expect((await api.verify(transfer)).done).toBeFalsy();
    deriveCall.mockResolvedValueOnce({ deposits: [{ ...row, is_fallback: true }] });
    expect((await api.verify(transfer)).stopped).toBe(true);
    deriveCall.mockResolvedValueOnce({ deposits: [row] });
    expect((await api.verify(transfer)).done).toBe(true);
  });
});

describe('funding source picker', () => {
  const eth = { chainId: 1, symbol: 'ETH', address: '0x' + '00'.repeat(20), decimals: 18 };
  const sourceToken = { ...usdc, verificationStatus: 'verified' };
  const other = { ...usdc, symbol: 'WETH', decimals: 18, address: '0x' + '55'.repeat(20), verificationStatus: 'verified' };
  const dest = { kind: 'wallet', name: 'Morpho collateral', token: eth };
  function picker(index: object[], cold = false) {
    const nodes = new Map();
    function $(id: string) {
      if (!nodes.has(id)) nodes.set(id, { showModal() {}, close() {}, replaceChildren() {}, value: '' });
      return nodes.get(id);
    }
    const chains = [5042, 1, 8453].map(id => ({ id, name: String(id), chainType: 'EVM', diamondAddress: router }));
    const loadTokens = vi.fn(async (id: number) => id === 8453 ? [sourceToken, other] : [eth]);
    const discover = vi.fn(async (_owner, add) => index.forEach(add));
    const tokenBalance = vi.fn(async (): Promise<number | null> => null);
    const portfolio = readFileSync(new URL('../../portfolio.js', import.meta.url), 'utf8');
    const app = runInNewContext(portfolio + '\n' + source +
      '\nObject.assign(Portfolio, { discover, earlyBalances: async () => {} }); ({openFunding,fund})', {
      $, account: owner, window: {}, FORK: 0, clearTimeout, setTimeout, localStorage: {}, sw: { chains }, RPCS: {},
      walletProvider: () => ({ request: async () => '0x13b2' }), home: cold ? {} : { owner, index, at: new Date(), chains: {} },
      discover, loadTokens, tokenBalance, chainLabel: String, fmtAmt: String, PIN: ['USDC'],
      isNative: (t: typeof eth) => t.address === eth.address, ethers: { ZeroAddress: eth.address, isAddress: Boolean },
      setPicker(button: { value: string }, _choices: unknown, value: unknown) { button.value = String(value); },
    });
    return { $, app, loadTokens, discover, tokenBalance };
  }

  it.each([false, true])('prefers the funded contract over Arc USDC, including direct visits (%s)', async cold => {
    const { $, app, discover } = picker([{ ...other, usd: 1500, amt: 0.5 }, { ...sourceToken, usd: 2, amt: 2 }], cold);
    await app.openFunding(dest, '1000');
    expect(discover).toHaveBeenCalledTimes(cold ? 1 : 0);
    expect($('fundChain').value).toBe('8453');
    expect(app.fund.tokens[$('fundToken').value]).toBe(other);
    expect($('fundAmt').value).toBe('');
  });

  it('skips a no-op transfer and an unrelated contract with the same symbol', async () => {
    const { $, app } = picker([{ ...eth, amt: 1, usd: 3000 }, { ...usdc, address: router, amt: 250, usd: 250 },
      { ...sourceToken, amt: 10, usd: 10 }]);
    await app.openFunding(dest, '5');
    expect($('fundChain').value).toBe('8453');
    expect(app.fund.tokens[$('fundToken').value]).toBe(sourceToken);
    expect($('fundAmt').value).toBe('5');
  });

  it('skips a stale indexed balance when the live balance is zero', async () => {
    const { $, app, tokenBalance } = picker([{ ...other, usd: 2000, amt: 1 }, { ...sourceToken, usd: 10, amt: 10 }]);
    tokenBalance.mockResolvedValueOnce(0).mockResolvedValue(10);
    await app.openFunding(dest);
    expect(app.fund.tokens[$('fundToken').value]).toBe(sourceToken);
  });

  it('preserves a manual network change during automatic selection', async () => {
    const { $, app, loadTokens } = picker([{ ...sourceToken, amt: 10, usd: 10 }]);
    let resolve!: (tokens: typeof sourceToken[]) => void;
    loadTokens.mockReturnValueOnce(new Promise<typeof sourceToken[]>(r => { resolve = r; }));
    const pending = app.openFunding(dest);
    await vi.waitFor(() => expect(loadTokens).toHaveBeenCalled());
    $('fundChain').value = '1';
    await $('fundChain').onchange();
    resolve([sourceToken]);
    await pending;
    expect($('fundChain').value).toBe('1');
    expect(app.fund.tokens).toHaveLength(0);
  });
});
