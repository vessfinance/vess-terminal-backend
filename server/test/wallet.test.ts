import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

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

function boot(legacy = false) {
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
  const window = Object.assign(new EventTarget(), { ethereum: legacy ?
    { providers: [Object.assign(first, { isMetaMask: true }), Object.assign(second, { isRabby: true })] } : first });
  if (!legacy) window.addEventListener('eip6963:requestProvider', () => {
    for (const [name, wallet] of [['First', first], ['Second', second]] as const) {
      window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: { provider: wallet, info: { name, uuid: name } } }));
    }
  });
  const errors = vi.fn(), loadPositions = vi.fn();
  const ui = runInNewContext('let account = null, walletChainId = null, positions = [];\n' + source +
    '\n({connect,disconnect,walletProvider,signer,owner:()=>account})', {
    features:window, window, $, Event, document: { createElement: () => ({}), body: { dataset: { view: 'portfolio' } } },
    FORK: 0, log: vi.fn(), console: { error: errors }, renderPositions: vi.fn(), loadPositions,
    same: (x: string, y: string) => x === y, ethers: { getAddress: String, isAddress: Boolean,
      BrowserProvider: class { getSigner(address: string) { return address; } } },
  });
  return { ...ui, first, second, window, $, errors, loadPositions, labels: () => choices.map(x => x.textContent),
    click: (label: string) => choices.find(x => x.textContent === label)!.onclick(), cancel: () => $('walletCancel').onclick() };
}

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
