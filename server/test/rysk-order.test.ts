import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

// Exercise the browser's wire format without opening a socket or using a wallet.
const source = readFileSync(new URL('../../runtime.js', import.meta.url), 'utf8') + '\n' + readFileSync(new URL('../../rysk.js', import.meta.url), 'utf8');
const gas = vi.fn();
const api = runInNewContext(source + '\nRysk', { URL, crypto, fetch: gas, AbortSignal, setTimeout, clearTimeout, WebSocket: { OPEN: 1 } });
const asset = '0x5555555555555555555555555555555555555555';
const usd = '0xb88339cb7199b77e23db6e890353e22632ba630f';
const taker = '0x' + '11'.repeat(20);
const market = {
  chainId: 999, type: 'put', asset: 'WHYPE', assetAddress: asset, collateralAsset: usd, usd, expiry: 4e9,
  minTradeSize: '25000000000000000000', maxTradeSize: '5000000000000000000000', decimals: 6,
};
const quantity = 25n * 10n ** 18n;
const put = api.order(market, quantity, 4350000000n, taker);
const quote = {
  ...put.request, assetAddress: asset, isTakerBuy: false, maker: '0x' + '22'.repeat(20),
  price: '1200000000000000000', signature: '0x' + '55'.repeat(65), nonce: '100', validUntil: 3e9,
};

it('scales option sizes into six-decimal put collateral and eight-decimal call collateral', () => {
  expect(put.amount).toBe(1087500000n);
  expect(put.pool).toBe('0x24a44f1dc25540c62c1196ffc297dfc951c91ab4');
  const call = api.order({ ...market, chainId: 1, type: 'call', decimals: 8, minTradeSize: '50000000000000000' },
    50000000000000000n, 9000000000000n, taker);
  expect(call.amount).toBe(5000000n);
  expect(call.pool).toBe('0x684404f2aebad87a6803f13741b1d638bfe2c671');
  for (const size of [0n, quantity - 1n, quantity + 1n, quantity * 201n]) {
    expect(() => api.order(market, size, 4350000000n, taker)).toThrow();
  }
});

it('rejects expired or altered quotes and nonpositive proceeds', async () => {
  for (const change of [{ collateralAsset: asset }, { assetAddress: usd }, { usd: asset }, { isTakerBuy: true },
    { isPut: false }, { expiry: 1 }, { chainId: 1 }, { quantity: '1' }, { strike: '1' }, { validUntil: 1 }]) {
    await expect(api.review(put, { ...quote, ...change })).rejects.toThrow();
  }
  expect(gas).not.toHaveBeenCalled();
  gas.mockResolvedValueOnce(Response.json({ gasFee: '30000000' }));
  await expect(api.review(put, quote)).rejects.toThrow(/entire premium/);
});

it('signs the reviewed confirmation and ignores echoed changes from the fee endpoint', async () => {
  gas.mockResolvedValueOnce(Response.json({ gasFee: '100001', collateralAmount: '999999999999', taker: asset }));
  const { terms, premium, net } = await api.review(put, quote);
  expect(premium).toBe(30000000n);
  expect(net).toBe(29899999n);
  const signTypedData = vi.fn(async (..._args: unknown[]) => '0x1234');
  const signed = await api.sign({ signTypedData }, terms, true);
  const [domain, , message] = signTypedData.mock.calls[0];
  expect(domain).toEqual({ name: 'rysk', version: '0.0.0', chainId: 999, verifyingContract: '0x8c8bcb6d2c0e31c5789253ecc8431ca6209b4e35' });
  expect(message).toMatchObject({ taker, gasFee: '100001', collateralAmount: '1087500000', quoteNonce: '100', quoteSignature: quote.signature });
  expect(message).not.toHaveProperty('validUntil');
  expect(signed).toMatchObject({ isEIP1271: true, signature: '0x1234', quoteValidUntil: quote.validUntil });
});

it('does not resend a signed confirmation when the socket closes without a receipt', async () => {
  const socket = { readyState: 1, send: vi.fn(), onclose: () => {} };
  const pending = api.rpc(socket, 'confirm', { signature: '0x1234' });
  socket.onclose();
  await expect(pending).rejects.toThrow(/interrupted/);
  expect(socket.send).toHaveBeenCalledTimes(1);
});

// Run the ticket handlers with an inert DOM and a fake wallet. Only the RFQ may be sent.
const ticketSource = readFileSync(new URL('../../options.js', import.meta.url), 'utf8');
function preview(owner: string | null) {
  const nodes = new Map();
  function $(id: string) {
    if (!nodes.has(id)) nodes.set(id, { value: '25', classList: { toggle() {} } });
    return nodes.get(id);
  }
  const zero = '0x' + '00'.repeat(20);
  const rpc = vi.fn(async (_socket, method, params) => {
    expect(method).toBe('request');
    expect(params.taker).toBe(owner || zero);
    return quote;
  });
  const approve = vi.fn(), sign = vi.fn();
  let balance = 0n;
  class Token {
    balanceOf() { return balance; }
    allowance() { return 2n ** 256n - 1n; }
    decimals() { return 6; }
  }
  const ethereum = { request: async ({ method }: { method: string }) =>
    ({ eth_chainId: '0x3e7', eth_accounts: [owner], eth_getCode: '0x' })[method] };
  const ui = runInNewContext(ticketSource + '\n({ rysk, runRysk })', {
    $, window: { ethereum }, walletProvider: () => ethereum, document: { body: { dataset: {} } }, account: owner,
    FORK: 0, busy: false, batch: null, AbortSignal, fetch: () => new Promise(() => {}),
    setInterval: vi.fn(), clearInterval: vi.fn(), clearTimeout, signer: async () => ({}), approve,
    same: (a: string, b: string) => a === b, ERC20: [],
    ethers: { Contract: Token, ZeroAddress: zero, parseUnits: (s: string, d: number) => BigInt(s) * 10n ** BigInt(d),
      formatUnits: (x: bigint, d: number) => String(Number(x) / 10 ** d) },
    WebSocket: class { static OPEN = 1; readyState = 1; close() {} },
    Rysk: { ...api, rpc, sign, review: async () => ({ premium: 30000000n, net: 29000000n, terms: { gasFee: '1000000', validUntil: 3e9 } }) },
  });
  const ticket = ui.rysk.ticket = { owner, market: { ...market, strike: 50, currency: 'USDC' }, symbol: 'USDC' };
  return { $, click: () => ui.runRysk(ticket), fund: () => { balance = 1250000000n; }, rpc, approve, sign };
}

it('shows a live quote before asking for a wallet', async () => {
  const ui = preview(null);
  await ui.click();
  expect(ui.rpc).toHaveBeenCalledOnce();
  expect(ui.$('ryskNet').textContent).toBe('29 USDC');
  expect(ui.$('ryskAction').textContent).toBe('Connect wallet');
});

it('keeps the quote at zero balance and requires another click after funding even with an allowance', async () => {
  const ui = preview(taker);
  await ui.click();
  expect(ui.$('ryskNet').textContent).toBe('29 USDC');
  expect(ui.$('ryskHint').textContent).toContain('Add 1250 USDC');
  expect(ui.$('ryskAction').textContent).toBe('Check balance');
  await ui.click();
  ui.fund();
  await ui.click();
  expect(ui.$('ryskAction').textContent).toBe('Sign and submit order');
  expect(ui.rpc).toHaveBeenCalledOnce();
  expect(ui.approve).not.toHaveBeenCalled();
  expect(ui.sign).not.toHaveBeenCalled();
});
