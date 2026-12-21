import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

it('keeps the selected vault through rate changes and uses it for both deposit routes', () => {
  const read = (file: string) => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
  const app = read('app.js');
  const market = { chainId: 1, chain: 'Ethereum', protocol: 'Morpho', market: 'RWA', apy: 0.06,
    asset: { symbol: 'USDC', address: 'usdc' }, tx: { kind: 'vault', vault: '0xa' } };
  const core = { ...market, market: 'Core', apy: 0.05, tx: { kind: 'vault', vault: '0xb' } };
  const data = { lend: [market, core] };
  const nodes = new Map();
  function $(id: string) {
    if (!nodes.has(id)) nodes.set(id, { querySelector: $, scrollIntoView() {}, focus() {} });
    return nodes.get(id);
  }
  $('lendAmt').value = '1000';
  const deposit = vi.fn(), openFunding = vi.fn();
  const render = runInNewContext([
    app.slice(app.indexOf('const mkey ='), app.indexOf('const netAt =')),
    read('lend.js').split('async function deposit(')[0], 'renderLend',
  ].join('\n'), {
    $, data, account: null, busy: false, deposit, openFunding, Funding: { lend: (r: unknown) => r },
    document: { body: { dataset: { view: 'lend' } }, querySelectorAll: () => [], addEventListener() {} },
    merklRate: () => '', renderDeposits() {}, pct: String, fmtUsd: String, money: String, esc: String,
  });
  render();
  const panel = $('lendBest'), rows = $('lendRows');
  expect(panel.innerHTML).toContain('RWA');
  expect(rows.innerHTML.match(/<button /g)).toHaveLength(2);
  rows.onclick({ target: { closest: (s: string) => s === 'details' ? null : { dataset: { market: '1' } } } });
  expect(panel.innerHTML).toContain('Core');
  expect(deposit).not.toHaveBeenCalled();
  expect(openFunding).not.toHaveBeenCalled();

  const updated = { ...core, apy: 0.07, roomUsd: 1500 };
  data.lend = [updated, market];
  render();
  expect(panel.innerHTML).toContain('>70<');
  $('.cta').onclick();
  $('.fund-link').onclick();
  expect(deposit).toHaveBeenCalledWith(updated);
  expect(openFunding).toHaveBeenCalledWith(updated, '1000');

  $('lendAmt').value = '2000';
  $('lendAmt').oninput();
  expect(panel.innerHTML).not.toContain('<button');
  $('lendAmt').value = '500';
  $('lendAmt').oninput();
  expect(panel.innerHTML).toContain('Core');
});
