import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const script = (name: string) => readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
const owner = '0x' + '11'.repeat(20);
function snapshot(time: number, ...coins: string[]) {
  return {
    time,
    marginSummary: { accountValue: '500' },
    withdrawable: '375',
    assetPositions: coins.map((coin) => ({ position: { coin, leverage: { value: 2 }, szi: '1' } })),
  };
}

function screen() {
  const nodes = new Map();
  function $(id: string) {
    if (!nodes.has(id)) nodes.set(id, {});
    return nodes.get(id);
  }
  const read = vi.fn(async (dex: string): Promise<unknown> => snapshot(1, dex ? dex + ':SP500' : 'ETH'));
  const orders = vi.fn(async (): Promise<unknown> => [{ coin: 'ETH', oid: 1 }]);
  const gmxPositions = vi.fn(),
    gnsPositions = vi.fn(),
    arbUsdc = vi.fn();
  const ui = runInNewContext(
    script('perps.js') + '\n({ pp, onWs, loadUser, loadPools, hlPositions, renderPositions2 })',
    {
      document: { body: { dataset: { view: 'home' } }, querySelectorAll: () => [], addEventListener() {} },
      gmxPositions,
      gnsPositions,
      arbUsdc,
      VENUES: { gmx: { name: 'GMX' }, gtrade: { name: 'gTrade' } },
      $,
      clearInterval,
      account: owner,
      busy: false,
      esc: String,
      money: String,
      pct: String,
      fetch: () => new Promise(() => {}),
      AbortSignal,
      setTimeout: (fn: () => void) => fn(),
      HL: {
        info: ({ type, dex }: { type: string; dex?: string }) =>
          type === 'clearinghouseState' ? read(dex || '') : orders(),
      },
    },
  );
  ui.pp.userFor = owner;
  ui.pp.agg = { rows: [] };
  return {
    ...ui,
    $,
    read,
    orders,
    gmxPositions,
    gnsPositions,
    arbUsdc,
    draw() {
      ui.renderPositions2();
      return $('ppRows').innerHTML;
    },
  };
}

describe('Hyperliquid position updates', () => {
  it('distinguishes an unread account from a confirmed empty account', async () => {
    const w = screen();
    expect(w.draw()).toContain('Loading positions');
    w.read.mockRejectedValueOnce(Error('timeout'));
    await w.loadUser();
    expect(w.draw()).toContain('Waiting for Hyperliquid');
    w.read.mockResolvedValueOnce(snapshot(2));
    await w.loadUser();
    expect(w.draw()).toContain('No positions open');
    expect(w.$('ppSync').hidden).toBe(true);
  });

  it('keeps the last positions and orders on errors while other dexes keep updating', async () => {
    const w = screen();
    w.pp.agg.rows = [{ v: 'hl', dex: 'xyz' }];
    await w.loadUser();
    w.read.mockImplementation(async (dex: string) => {
      if (dex) throw Error('429');
      return snapshot(2, 'ETH', 'BTC');
    });
    w.orders.mockRejectedValueOnce(Error('offline'));
    w.pp.agg.rows = []; // partial markets response
    await w.loadUser();
    expect(w.draw()).toContain('BTC');
    expect(w.draw()).toContain('SP500');
    expect(w.$('ppSync').textContent).toContain('xyz');
    expect(w.pp.orders).toHaveLength(1);
    w.read.mockImplementation(async (dex: string) => (dex ? snapshot(3) : snapshot(3, 'ETH', 'BTC')));
    w.orders.mockResolvedValue([]);
    await w.loadUser();
    expect(w.draw()).not.toContain('SP500');
    expect(w.pp.orders).toEqual([]);
    expect(w.$('ppSync').hidden).toBe(true);
  });

  it('confirms a disappearance and rejects malformed or older snapshots', async () => {
    const w = screen();
    await w.loadUser();
    w.read.mockResolvedValueOnce(snapshot(2)).mockResolvedValueOnce(snapshot(3, 'ETH'));
    await w.loadUser();
    expect(w.draw()).toContain('ETH');
    for (const invalid of [null, { error: 'busy' }, snapshot(1), { ...snapshot(4), assetPositions: [{}] }]) {
      w.read.mockResolvedValueOnce(invalid);
      await w.loadUser();
      expect(w.draw()).toContain('ETH');
      expect(w.$('ppSync').hidden).toBe(false);
    }
    w.read.mockResolvedValue(snapshot(5));
    await w.loadUser();
    expect(w.draw()).toContain('No positions open');
  });

  it('shares slow polls and ignores a superseded response or a previous session', async () => {
    const w = screen();
    let resolve!: (state: unknown) => void;
    w.read.mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const slow = Promise.all([w.loadUser(false), w.loadUser(false)]);
    await w.loadUser(true);
    expect(w.read).toHaveBeenCalledTimes(2);
    resolve(snapshot(2, 'BTC'));
    await slow;
    expect(w.draw()).not.toContain('BTC');
    const prior = w.loadUser();
    w.pp.sync = null;
    w.pp.dst = {};
    await prior;
    expect(w.hlPositions()).toEqual([]);
  });

  it('rejects HTTP errors even if they contain valid JSON', async () => {
    const hl = runInNewContext(script('hl.js') + '\nwindow.HL', {
      window: { ethers: {} },
      fetch: async () => new Response('[]', { status: 429 }),
    });
    await expect(hl.info({ type: 'frontendOpenOrders' })).rejects.toThrow('429');
  });
});

it('streams account updates only for the current owner, confirms removals and suppresses redundant polls', async () => {
  const w = screen();
  await w.loadUser();
  w.pp.dst[''] = snapshot(1);
  const send = (user: string, time: number, ...coins: string[]) =>
    w.onWs({
      channel: 'allDexsClearinghouseState',
      data: { user, clearinghouseStates: [['', snapshot(time, ...coins)]] },
    });
  send(owner, 2, 'BTC');
  expect(w.draw()).toContain('BTC');
  send('0x' + '33'.repeat(20), 3, 'SOL');
  send(owner, 1, 'SOL');
  expect(w.draw()).toContain('BTC');
  await w.loadUser(false);
  expect(w.read).toHaveBeenCalledTimes(1);
  send(owner, 3);
  expect(w.draw()).toContain('BTC');
  send(owner, 4);
  expect(w.hlPositions()).toEqual([]);
});

it('retains GMX only when its read fails, while gTrade updates separately', async () => {
  const w = screen();
  w.gmxPositions
    .mockResolvedValueOnce({ pos: [{ v: 'gmx', n: 'BTC' }], pending: [] })
    .mockRejectedValueOnce(Error('timeout'));
  w.gnsPositions
    .mockResolvedValueOnce({ pos: [], pending: [] })
    .mockResolvedValueOnce({ pos: [{ v: 'gtrade', n: 'ETH' }], pending: [] });
  w.arbUsdc.mockResolvedValue(50);
  await w.loadPools(true);
  await w.loadPools(true);
  expect(w.pp.pool.pos).toEqual([
    { v: 'gmx', n: 'BTC' },
    { v: 'gtrade', n: 'ETH' },
  ]);
  expect(w.pp.pool.errors).toEqual(['GMX']);
});

it('recovers from a dropped stream via REST and throttles reconnects even across renders', async () => {
  vi.useFakeTimers();
  try {
    const sockets: Socket[] = [];
    class Socket {
      readyState = 1;
      onclose?: () => void;
      constructor() {
        sockets.push(this);
      }
      send() {}
      close() {
        this.onclose?.();
      }
    }
    const read = vi.fn(async ({ type }: { type: string }) => (type === 'clearinghouseState' ? snapshot(2, 'ETH') : []));
    const document = {
      body: { dataset: { view: 'perps' } },
      visibilityState: 'visible',
      querySelectorAll: () => [],
      addEventListener() {},
    };
    const w = runInNewContext(
      script('perps.js') +
        `
      renderTicket = renderPositions2 = () => {};
      pp.userFor=account;
      pp.markets=[{name:'ETH'}];
      ({pp,loadUser,onWs,wsSync});
    `,
      {
        account: owner,
        document,
        Date,
        WebSocket: Socket,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        AbortSignal,
        $: () => ({}),
        HL: { info: read },
        requestAnimationFrame: () => 1,
      },
    );
    await w.loadUser(false);
    w.wsSync();
    w.onWs({
      channel: 'allDexsClearinghouseState',
      data: { user: owner, clearinghouseStates: [['', snapshot(2, 'ETH')]] },
    });
    w.onWs({
      channel: 'openOrders',
      data: { user: owner, dex: '', orders: [{ coin: 'ETH', oid: 1, limitPx: '3000', sz: '1' }] },
    });
    w.onWs({ channel: 'openOrders', data: { user: '0x' + '22'.repeat(20), dex: '', orders: [] } });
    expect(w.pp.orders).toHaveLength(1);
    sockets[0]!.close();
    for (let i = 0; i < 20; i++) w.wsSync();
    expect(sockets).toHaveLength(1);
    read.mockClear();
    await vi.advanceTimersByTimeAsync(4000);
    await w.loadUser(false);
    expect(sockets).toHaveLength(2);
    expect(read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(9000);
    await w.loadUser(false);
    expect(read).toHaveBeenCalledOnce();
    expect(w.pp.orders).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(18000);
    await w.loadUser(false);
    expect(w.pp.orders).toEqual([]);
    document.visibilityState = 'hidden';
    w.wsSync();
    await vi.advanceTimersByTimeAsync(60000);
    expect(sockets).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});
