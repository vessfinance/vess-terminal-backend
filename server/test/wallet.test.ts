import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../../wallet.js', import.meta.url), 'utf8');
const a = '0x' + '11'.repeat(20), b = '0x' + '22'.repeat(20), c = '0x' + '33'.repeat(20);

function provider(users: string[]) {
  const listeners = new Map<string, (users: string[]) => void>();
  return {
    listeners, on: listeners.set.bind(listeners), removeListener: listeners.delete.bind(listeners),
    request: vi.fn(async ({ method }: { method: string }) => {
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') return users;
      throw Object.assign(Error('unsupported'), { code: 4200 });
    }),
  };
}

function boot(legacy = false, storage = new Map<string, string>(), tab = new Map<string, string>()) {
  const first = provider([a]), second = provider([b, c]);
  const nodes = new Map();
  const choices: { textContent: string; onclick: () => Promise<void> }[] = [];
  function $(id: string) {
    if (!nodes.has(id)) nodes.set(id, { showModal() {}, close() {}, classList: { toggle() {} },
      append: (el: typeof choices[number]) => choices.push(el),
      replaceChildren(...parts: unknown[]) {
        if (id === 'walletChoices') choices.length = 0;
        nodes.get(id).textContent = parts.filter(p => typeof p === 'string').join('');
      } });
    return nodes.get(id);
  }
  const store = (entries: Map<string, string>) => ({
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: entries.set.bind(entries), removeItem: entries.delete.bind(entries),
  });
  const window = Object.assign(new EventTarget(), { ethereum: legacy ?
    { providers: [Object.assign(first, { isMetaMask: true }), Object.assign(second, { isRabby: true })] } : first });
  if (!legacy) window.addEventListener('eip6963:requestProvider', () => {
    for (const [name, wallet] of [['First', first], ['Second', second]] as const) {
      window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: { provider: wallet, info: { name, uuid: name } } }));
    }
  });
  const errors = vi.fn(), loadPositions = vi.fn();
  const ui = runInNewContext('let account = null, walletChainId = null, positions = [];\n' + source +
    '\n({connect,disconnect,walletProvider,signer,resume:Wallets.resume,owner:()=>account})', {
    localStorage: store(storage), sessionStorage: store(tab), setTimeout, clearTimeout,
    features:window, window, $, Event, document: { createElement: () => ({ dataset: {} }), body: { dataset: { view: 'portfolio' } } },
    FORK: 0, log: vi.fn(), console: { error: errors }, renderPositions: vi.fn(), loadPositions,
    same: (x: string, y: string) => x === y, ethers: { getAddress: String, isAddress: Boolean,
      BrowserProvider: class { getSigner(address: string) { return address; } } },
  });
  return { ...ui, first, second, window, $, errors, loadPositions, labels: () => choices.map(x => x.textContent),
    click: (label: string) => choices.find(x => x.textContent === label)!.onclick(), cancel: () => $('walletCancel').onclick() };
}

describe('wallet reload', () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each([false, true])('restores the chosen account until explicit disconnect (legacy %s)', async legacy => {
    const storage = new Map<string, string>();
    const w = boot(legacy, storage);
    const connected = w.connect();
    await w.click(legacy ? 'Rabby Wallet' : 'Second');
    await w.click(c);
    await connected;

    const reload = boot(legacy, storage);
    await reload.resume();
    expect(reload.owner()).toBe(c);
    expect(reload.walletProvider()).toBe(reload.second);
    expect(reload.first.request).not.toHaveBeenCalled();
    expect(reload.second.request.mock.calls).toEqual([[{ method: 'eth_accounts' }]]);
    expect(reload.loadPositions).toHaveBeenCalledOnce();
    await reload.disconnect();
    const next = boot(legacy, storage);
    await next.resume();
    expect(next.owner()).toBeNull();
    expect(next.second.request).not.toHaveBeenCalled();
    next.connect();
    expect(next.labels()).toEqual(legacy ? ['MetaMask', 'Rabby Wallet'] : ['First', 'Second']);
  });

  it('handles a late announcement and an initially locked account without asking for access', async () => {
    vi.useFakeTimers();
    const w = boot(false, new Map([['vess-wallet', JSON.stringify({ rdns: 'test.late', owner: c })]]));
    await w.resume();
    await vi.advanceTimersByTimeAsync(6000);
    const late = provider([c]);
    late.request.mockResolvedValueOnce([]);
    w.window.dispatchEvent(new CustomEvent('eip6963:announceProvider', {
      detail: { provider: late, info: { name: 'Late', uuid: 'new', rdns: 'test.late' } },
    }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(w.owner()).toBe(c);
    expect(w.walletProvider()).toBe(late);
    expect(late.request.mock.calls).toEqual([[{ method: 'eth_accounts' }], [{ method: 'eth_accounts' }]]);
  });

  it('does not substitute another account or request new permissions', async () => {
    vi.useFakeTimers();
    const w = boot(false, new Map([['vess-wallet', JSON.stringify({ key: 'name:Second', owner: a })]]));
    await w.resume();
    await vi.runAllTimersAsync();
    expect(w.owner()).toBeNull();
    expect(w.first.request).not.toHaveBeenCalled();
    expect(w.second.request.mock.calls.every(([call]: [{ method: string }]) => call.method === 'eth_accounts')).toBe(true);
  });

  it('remembers a manual selection even when a previous restore finishes late', async () => {
    const storage = new Map([['vess-wallet', JSON.stringify({ key: 'name:Second', owner: c })]]);
    const w = boot(false, storage);
    let resolve!: (users: string[]) => void;
    w.second.request.mockReturnValueOnce(new Promise<string[]>(r => { resolve = r; }));
    const restoring = w.resume();
    const connected = w.connect();
    await w.click('First');
    await w.click(a);
    await connected;
    resolve([c]);
    await restoring;
    expect(w.owner()).toBe(a);
    expect(JSON.parse(storage.get('vess-wallet')!)).toEqual({ key: 'name:First', owner: a });
  });

  it('keeps listening after the picker closes and ignores a stale account list after unlock', async () => {
    vi.useFakeTimers();
    const w = boot(false, new Map([['vess-wallet', JSON.stringify({ key: 'name:Second', owner: c })]]));
    w.second.request.mockResolvedValue([]);
    await w.resume();
    const picker = w.connect();
    w.cancel();
    await picker;
    await vi.runAllTimersAsync();
    let resolve!: (users: string[]) => void;
    w.second.request.mockReturnValueOnce(new Promise<string[]>(r => { resolve = r; }));
    const old = w.second.listeners.get('connect')();
    w.second.request.mockResolvedValue([c]);
    await w.second.listeners.get('accountsChanged')([c]);
    resolve([]);
    await old;
    expect(w.owner()).toBe(c);
    w.window.dispatchEvent(Object.assign(new Event('storage'), { key: 'vess-wallet', newValue: null }));
    expect(w.owner()).toBeNull();
    expect(w.second.listeners.size).toBe(0);
  });

  it('migrates the tab preference and reconnects after unlock without prompting or switching accounts', async () => {
    vi.useFakeTimers();
    const storage = new Map<string, string>();
    const tab = new Map([['vess-wallet', JSON.stringify({ key: 'name:Second', owner: c })]]);
    const w = boot(false, storage, tab);
    await w.resume();
    expect(tab.size).toBe(0);
    expect(storage.has('vess-wallet')).toBe(true);
    w.second.request.mockResolvedValue([]);
    w.second.listeners.get('accountsChanged')([]);
    await vi.runAllTimersAsync();
    expect(w.owner()).toBeNull();
    w.second.request.mockResolvedValue([b]);
    await w.second.listeners.get('accountsChanged')([b]);
    expect(w.owner()).toBeNull();
    w.second.request.mockResolvedValue([b, c]);
    await w.second.listeners.get('accountsChanged')([b, c]);
    expect(w.owner()).toBe(c);
    expect(w.second.request.mock.calls.every(([call]: [{ method: string }]) => call.method === 'eth_accounts')).toBe(true);
    w.second.request.mockResolvedValue([]);
    w.second.listeners.get('disconnect')();
    await w.disconnect();
    await vi.runAllTimersAsync();
    expect(storage.size).toBe(0);
    expect(w.second.listeners.size).toBe(0);
    expect(w.owner()).toBeNull();
  });
});

describe('browser wallet selection', () => {
  it('keeps Portfolio in sync through account changes even if restoring a transfer fails', async () => {
    const w = boot();
    const failure = Error('Unreadable saved transfer');
    w.window.restoreFunding = () => { throw failure; };
    w.window.renderHome = vi.fn();
    const done = w.connect();
    await w.click('First');
    await w.click(a);
    await done;
    expect(w.errors).toHaveBeenCalledWith(expect.any(String), failure);
    expect(w.$('connect').textContent).toBe('0x1111…1111');
    expect(w.$('hWallet').textContent).toBe(w.$('connect').textContent);
    expect(w.$('hWelcome').hidden).toBe(true);
    expect(w.$('hPortfolio').hidden).toBe(false);
    expect(w.$('hBalanceState').textContent).toContain('Checking');
    expect(w.window.renderHome).toHaveBeenCalledOnce();
    expect(w.loadPositions).toHaveBeenCalledOnce();

    w.$('hBalances').textContent = '99 USDC';
    w.$('log').textContent = 'Swap USDC';
    w.$('activity').hidden = false;
    w.$('hIdeas').hidden = false;
    w.first.listeners.get('accountsChanged')([b]);
    expect(w.$('hWallet').textContent).toBe('0x2222…2222');
    expect(w.$('hBalances').textContent).toBe('');
    expect(w.$('log').textContent).toBe('');
    expect(w.$('activity').hidden).toBe(true);
    expect(w.$('hIdeas').hidden).toBe(true);
    await w.disconnect();
    expect(w.$('hWallet').textContent).toBe('No wallet');
    expect(w.$('hWelcome').hidden).toBe(false);
    expect(w.$('hPortfolio').hidden).toBe(true);
    expect(w.window.renderHome).toHaveBeenCalledTimes(3);
  });

  it('reopens all providers after disconnect and signs with the selected account, even when it is second', async () => {
    const w = boot();
    expect(w.first.request).not.toHaveBeenCalled();
    const first = w.connect();
    expect(w.labels()).toEqual(['First', 'Second']);
    await w.click('First');
    expect(w.owner()).toBeNull();
    await w.click(a);
    await first;
    const old = w.first.listeners.get('accountsChanged');
    await w.disconnect();
    old([a]);
    expect(w.owner()).toBeNull();
    const second = w.connect();
    expect(w.labels()).toEqual(['First', 'Second']);
    await w.click('Second');
    await w.click(c);
    await second;
    old([a]);
    expect(w.walletProvider()).toBe(w.second);
    expect(await w.signer()).toBe(c);
    w.second.listeners.get('accountsChanged')([b]);
    expect(w.owner()).toBe(b);
    w.second.listeners.get('accountsChanged')([]);
    expect(w.owner()).toBeNull();
  });

  it('supports legacy provider lists and account refresh when the permission picker is unsupported', async () => {
    const w = boot(true);
    const done = w.connect();
    expect(w.labels()).toEqual(['MetaMask', 'Rabby Wallet']);
    await w.click('Rabby Wallet');
    await w.click('Choose another account');
    expect(w.labels()).toContain('Refresh accounts');
    w.second.request.mockResolvedValue([a]);
    await w.click('Refresh accounts');
    await w.click(a);
    await done;
    expect(w.owner()).toBe(a);
    expect(w.walletProvider()).toBe(w.second);
  });

  it('ignores a late wallet response after cancellation', async () => {
    const w = boot();
    const done = w.connect();
    let resolve!: (users: string[]) => void;
    w.first.request.mockReturnValueOnce(new Promise<string[]>(r => { resolve = r; }));
    const attempt = w.click('First');
    w.cancel();
    await done;
    resolve([a]);
    await attempt;
    expect(w.owner()).toBeNull();
    expect(() => w.walletProvider()).toThrow(/Connect/);
  });
});
