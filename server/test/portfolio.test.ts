import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ethers } from 'ethers';
import { describe, expect, it, vi } from 'vitest';
import { walletCatalog } from '../src/services/portfolio.js';

const source = readFileSync(new URL('../../runtime.js', import.meta.url), 'utf8') + '\n' + readFileSync(new URL('../../portfolio.js', import.meta.url), 'utf8');
const owner = '0x' + 'ab'.repeat(20), address = '0x' + 'cd'.repeat(20), zero = '0x' + '0'.repeat(40);
const token = { chainId: 1, address, amt: 10, decimals: 6, symbol: 'USDC', usd: 10 };
function client(extra = {}) {
  return runInNewContext(source + '\nPortfolio', {
    URL, setTimeout, clearTimeout, AbortSignal, fmtAmt: String, chainLabel: String, same: (a: string, b: string) => a.toLowerCase() === b.toLowerCase(),
    ethers: { ZeroAddress: zero, formatUnits: (raw: string, d: number) => Number(raw) / 10 ** d }, ...extra,
  });
}

describe('Home portfolio', () => {
  it('keeps the shimmer until the last source settles, then labels missing data', async () => {
    const homeJs = readFileSync(new URL('../../home.js', import.meta.url), 'utf8');
    const field = () => ({
      value: '', innerHTML: '', textContent: '', hidden: false, checked: false, classList: { toggle() {} },
      closest() { return this; }, querySelectorAll: () => [], replaceChildren() {},
      querySelector() { return this.innerHTML.includes('pf-shimmer'); },
    });
    const nodes: Record<string, ReturnType<typeof field>> = {};
    const $ = (id: string) => nodes[id] ??= field();
    let finishRates!: () => void;
    const initialRates = new Promise<void>(resolve => { finishRates = resolve; });
    const app = runInNewContext(homeJs.split('async function homeManage')[0] +
      '\n scanChain = async () => chain; const done = loadHome(); ({home,renderHome,renderBreakdown,done})', {
      $, document: { body: { dataset: { view: 'home' } }, querySelectorAll: () => [] },
      Portfolio: client(), account: owner, data: { rates: [{}] }, FORK: true, chainLabel: String,
      initialRates, performance, measure() {}, requestAnimationFrame() {}, setPicker() {},
      chain: { tokens: [token], loans: [], deposits: [], pt: [], missing: ['loans'] },
      renderMap() {}, esc: String, fits: vi.fn(), money: String, ethers: { ZeroAddress: zero },
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(app.home.chains[1].tokens).toContain(token);
    app.renderHome();
    expect($('hPortfolio').innerHTML).toContain('pf-shimmer');
    expect($('hPortfolio').innerHTML).not.toContain('$10');
    expect($('hBalances').innerHTML).not.toContain('USDC');
    finishRates();
    await app.done;
    app.renderHome();
    expect($('hPortfolio').innerHTML).toContain('$10.00');
    expect($('hPortfolio').innerHTML).toContain('partial');
    expect($('hBalances').innerHTML).toContain('USDC');
    expect($('hNote').textContent).toContain('1 (loans)');
    $('hHideSmall').checked = true;
    app.home.index.push({ ...token, address: owner, symbol: 'SMALL', usd: 0.55 });
    app.renderHome();
    expect($('hPortfolio').innerHTML).toContain('$10.55');
    expect($('hBalances').innerHTML).not.toContain('SMALL');
    expect($('hTokTotal').textContent).toContain('$10.00');
    $('hSearch').value = 'SMALL';
    app.renderHome();
    expect($('hBalanceState').textContent).toContain('under $1');
    $('hSearch').value = '';
    app.renderBreakdown([
      { ...token, symbol: 'ONE', kind: 'w', usd: 1 },
      { ...token, symbol: 'UNPRICED', kind: 'w', usd: null },
      { ...token, symbol: 'DEBT', kind: 'd', usd: -0.05 },
    ], 'all');
    for (const symbol of ['ONE', 'UNPRICED', 'DEBT']) expect($('hBalances').innerHTML).toContain(symbol);
  });

  it('matches verified icons by chain and contract and falls back to a checksummed Trust Wallet path', () => {
    const { icon } = client({ ethers });
    const logoURI = 'https://coin-images.coingecko.com/coins/images/1/large/token.png';
    const catalog = walletCatalog({ 1: [{ ...token, verificationStatus: 'verified', logoURI }] });
    expect(icon(token, catalog)).toBe(logoURI);
    expect(icon({ ...token, chainId: 10 }, catalog)).toBeNull();
    expect(icon({ ...token, address: owner }, catalog)).toBeNull();
    catalog[1][0].logoURI = 'https://assets.coingecko.com.invalid/coin.png';
    expect(icon(token, catalog)).toBe('https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/' + ethers.getAddress(address) + '/logo.png');
  });

  it('reads USDC and FLUID without waiting for a catalog, index or price service', async () => {
    const usdc = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
    const fluid = '0x6f40d4a6237c257fff2db00fa0510deeecd303eb';
    const api = client({
      RPCS: new Proxy({}, { get: () => ['local'] }), ERC20: [],
      ethers: {
        JsonRpcProvider: class { destroy() {} },
        Contract: class {
          constructor(readonly address: string) {}
          async balanceOf(wallet: string) {
            if (wallet !== owner) throw Error('Unexpected owner');
            if (this.address === usdc) return 99000000n;
            if (this.address === fluid) return 8250000000000000000n;
            return 0n;
          }
        },
        formatUnits: (value: bigint, decimals: number) => Number(value) / 10 ** decimals,
      },
    });
    const found = vi.fn();
    await api.earlyBalances(owner, found);
    const rows = api.breakdown(found.mock.calls.map(([row]) => row), [], []);
    expect(rows).toMatchObject([
      { symbol: 'USDC', amt: 99, chainId: 1, address: usdc },
      { symbol: 'FLUID', amt: 8.25, usd: null, chainId: 1, address: fluid },
    ]);
    expect(rows.map(api.icon)).toEqual(['/coin-usdc.png', '/coin-fluid.png']);
    expect(api.icon({ ...rows[1], address: owner })).toBeNull();
  });

  it('shows individual Derive tokens and only the remaining position value on top of collateral', async () => {
    const deriveCall = async (method: string) => method === 'public/get_subaccounts' ? { wallet: owner, subaccount_ids: [5] } :
      { subaccount_id: 5, subaccount_value: '118', positions: [{}], collaterals: [
        { asset_name: 'USDC', amount: '100', mark_value: '100' }, { asset_name: 'ETH', amount: '0.01', mark_value: '20' }] };
    const api = client({ OPTV: { deriveCall } }), add = vi.fn();
    await api.derive(owner, add, vi.fn());
    const rows = api.breakdown([], [add.mock.calls[0][0]], []);
    expect(rows).toMatchObject([
      { symbol: 'USDC', amt: 100, usd: 100, source: 'Derive · #5' },
      { symbol: 'ETH', amt: 0.01, usd: 20 },
      { symbol: 'Position value', amt: null, usd: -2 },
    ]);
  });

  it('keeps identical tickers separate by network and counts shared Aave supply once with both debts', () => {
    const loan = { kind: 'loan', colKey: 'shared', col: 2, supplied: 4000, debt: 300 };
    const r = { protocol: 'Aave', chainId: 1, asset: token, collateral: { symbol: 'WETH' } };
    const rows = client().breakdown([token, { ...token, chainId: 10, usd: null }], [], [
      { ...loan, r }, { ...loan, r: { ...r, asset: { symbol: 'DAI' } }, debt: 100 },
    ]);
    expect(rows).toMatchObject([
      { symbol: 'WETH', amt: 2, usd: 4000 }, { symbol: 'USDC', amt: -300, usd: -300 },
      { symbol: 'DAI', amt: -100, usd: -100 }, { source: 'Wallet · 1', usd: 10 }, { source: 'Wallet · 10', usd: null },
    ]);
  });

  it('shows fixed-rate collateral in its own units and the loan in the borrowed token', () => {
    const rows = client().breakdown([], [], [{ kind: 'fixed', p: { chain_id: 1 }, t: token, now: 500, debt: 500,
      lend: false, collateral: [{ symbol: 'WETH', amt: 1.5, usd: 3000 }] }]);
    expect(rows).toMatchObject([{ symbol: 'WETH', amt: 1.5, usd: 3000 }, { symbol: 'USDC', amt: -500, usd: -500 }]);
  });

  it('reads all Derive subaccounts without signing and counts only their mark-to-market equity', async () => {
    const deriveCall = vi.fn(async (method: string, params: { subaccount_id?: number }) => {
      if (method === 'public/get_subaccounts') return { wallet: owner, subaccount_ids: [7, 8, 9, 7] };
      if (method !== 'public/margin_watch') throw Error('Unexpected request');
      if (params.subaccount_id === 9) throw Error('Timeout');
      return { subaccount_id: params.subaccount_id, subaccount_value: params.subaccount_id === 7 ? '75.125' : '-5',
        positions: [{}], collaterals: [{ amount: '100', asset_name: 'USDC' }] };
    });
    const add = vi.fn(), warn = vi.fn();
    await client({ OPTV: { deriveCall } }).derive(owner, add, warn);
    expect(deriveCall).toHaveBeenCalledTimes(4);
    expect(add.mock.calls.map(([row]) => row.usd).sort()).toEqual([-5, 75.125]);
    expect(add.mock.calls[0][0].detail).toContain('100 USDC');
    expect(warn).toHaveBeenCalledWith('Derive #9');
  });

  it('refuses subaccounts belonging to the wrong address', async () => {
    const add = vi.fn();
    await expect(client({ OPTV: { deriveCall: async () => ({ wallet: address, subaccount_ids: [1] }) } })
      .derive(owner, add, vi.fn())).rejects.toThrow('Wrong wallet');
    expect(add).not.toHaveBeenCalled();
  });

  it.each([['unifiedAccount', 18], ['portfolioMargin', 18], ['default', 38]])('avoids counting shared Hyperliquid margin twice in %s', async (mode, expected) => {
    const info = vi.fn(async ({ type }: { type: string }) => {
      if (type === 'userAbstraction') return mode;
      if (type === 'userVaultEquities') return [{ equity: '2' }];
      if (type === 'spotClearinghouseState') return { balances: [{ token: 0, coin: 'USDC', total: '10', hold: '4' }, { token: 2, coin: 'HYPE', total: '2' }] };
      if (type === 'spotMetaAndAssetCtxs') return [{ universe: [{ tokens: [2, 0] }] }, [{ markPx: '3' }]];
      return { marginSummary: { accountValue: '10' } };
    });
    const add = vi.fn(), warn = vi.fn();
    const dex = { v: 'hl', dex: 'xyz' };
    await client({ HL: { info } }).hyper(owner, add, warn, Promise.resolve({ rows: [dex, dex] }));
    expect(warn).not.toHaveBeenCalled();
    expect(add.mock.calls.reduce((total, [row]) => total + row.usd, 0)).toBe(expected);
  });

  it('uses on-chain balances over indexed duplicates and keeps small, unpriced and same-address cross-chain tokens', () => {
    const receipt = { ...token, address: owner }, liability = { ...token, address: '0x' + 'ee'.repeat(20) };
    const indexed = [token, receipt, liability, { ...token, chainId: 10 }];
    const chains = { 1: { deposits: [{ receipt: owner }], loans: [{ liability: liability.address }],
      tokens: [{ ...token, address: address.toUpperCase(), amt: 0.05, usd: 0.05 }, { ...token, address: zero, usd: null }] } };
    const rows = client().merge(indexed, chains);
    expect(rows.map((t: typeof token) => t.usd)).toEqual([10, 0.05, null]);
    chains[1].tokens[0]!.amt = 0;
    expect(client().merge(indexed, chains)).toHaveLength(2);
  });

  it('follows the index cursor without following untrusted URLs and keeps balances past the first page', async () => {
    const fetch = vi.fn(async (url: string) => Response.json({
      items: [{ chainId: '1', tokenAddress: address, tokenDecimals: 6, tokenQuantity: '125000', tokenPrice: '1', tokenSymbol: 'USDC' }],
      link: url.includes('&next=') ? {} : { next: 'https://example.org', nextToken: 'a+b' },
    }));
    const add = vi.fn();
    await client({ fetch }).discover(owner, add, vi.fn());
    expect(add).toHaveBeenCalledTimes(2);
    expect(add.mock.calls[0][0].usd).toBe(0.125);
    expect(fetch.mock.calls[1]![0]).toMatch(/^https:\/\/api\.routescan\.io\/.*next=a%2Bb$/);
  });

  it('requires matching token decimals and a high-confidence contract price for unpriced funds', async () => {
    const key = 'ethereum:' + address;
    const rows = [{ ...token, usd: null }, { ...token, decimals: 18, usd: null }];
    const fetch = vi.fn(async () => Response.json({ coins: { [key]: { price: 5, decimals: 6, confidence: 0.99 } } }));
    await client({ fetch }).priceMissing(rows);
    expect(rows.map(t => t.usd)).toEqual([50, null]);
  });

  it('includes native assets and rejects unverified symbols for the RPC catalog', () => {
    const base = { ...token, priceUSD: '1' };
    const catalog = walletCatalog({ 1: [base, { ...base, address: zero, symbol: 'ETH' },
      { ...base, address: owner, verificationStatus: 'verified' }, { ...base, chainId: 999, verificationStatus: 'verified' }] });
    expect(catalog[1]?.map(t => t.address)).toEqual([zero, owner]);
  });
});
