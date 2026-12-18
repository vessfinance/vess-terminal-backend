// npm run test:fork -- --arbitrum. Exercise the browser repayment flow with a wallet without batching.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ethers } from 'ethers';

export function repaymentApp(signer, r, overrides = {}) {
  const owner = signer.address;
  const read = (name) => readFileSync(new URL('../../' + name + '.js', import.meta.url), 'utf8');
  const app = read('app');
  const section = (a, b) => app.slice(app.indexOf(a), app.indexOf(b, app.indexOf(a)));
  const data = {},
    positions = [],
    messages = [];
  const wallet = {
    request: async ({ method }) => {
      if (method === 'eth_chainId') return ethers.toQuantity(r.chainId);
      if (method === 'eth_accounts') return [owner];
      throw Error('Method not found');
    },
  };
  const api = runInNewContext(
    [
      read('runtime').split('function reviewAction')[0],
      read('contracts'),
      read('safety'),
      read('lev'),
      read('transactions'),
      read('repay-code'),
      read('repay'),
      section('const MAX =', 'const CHAINS ='),
      section('const send =', '// Make sure'),
      section('const mkey =', 'async function renderLev'),
      section('async function runLev', '// views'),
      '({runLev,lev,POOL,ERC20,REPAY_ASSETS})',
    ].join('\n;\n'),
    {
      ethers,
      account: owner,
      walletRevision: 1,
      FORK: 0,
      walletProvider: () => wallet,
      Date,
      setTimeout,
      clearTimeout,
      log: (msg) => messages.push(msg),
      recordTransaction() {},
      data,
      positions,
      signer: async () => signer,
      switchChain() {},
      render() {},
      renderPositions() {},
      loadPositions() {},
      reviewAction: async () => true,
      ...overrides,
    },
  );
  return { api, messages, positions, data };
}

export async function testRepay(signer, chainId) {
  const owner = signer.address,
    provider = signer.provider;
  const poolAddress =
    {
      1: '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2',
      8453: '0xa238dd80c259a72e81d7e4664a9801593f98d1c5',
    }[chainId] || '0x794a61358d6845594f94dc1db02a252b5b4814ad';
  const r = { chainId, protocol: 'Aave', ltv: 0.8, tx: { kind: 'aave', pool: poolAddress } };
  const { api, messages, positions, data } = repaymentApp(signer, r);
  const [wethAddress, usd] = api.REPAY_ASSETS[chainId];
  r.asset = { address: usd, decimals: 6, symbol: 'USDC' };
  r.collateral = { address: wethAddress, decimals: 18, symbol: 'WETH' };
  const pool = new ethers.Contract(r.tx.pool, api.POOL, signer);
  const weth = new ethers.Contract(r.collateral.address, api.ERC20, signer);
  const col = ethers.parseEther('1'),
    gas = { gasLimit: 2000000n };
  await (await weth.deposit({ value: col })).wait();
  await (await weth.approve(pool.target, col)).wait();
  await (await pool.supply(weth.target, col, owner, 0, gas)).wait();
  const value = (await pool.getUserAccountData(owner)).totalCollateralBase;
  data.ethUsd = Number(value) / 1e8;
  const loan = (value * 6n) / 1000n;
  await (await pool.borrow(r.asset.address, loan, 2, 0, owner, gas)).wait();
  const usdc = new ethers.Contract(r.asset.address, api.ERC20, signer);
  positions.push({ r, col, debt: loan });
  for (const [mode, leverage, count] of [
    ['adjust', 1.5, 2],
    ['adjust', 1, 2],
    ['close', 1, 3],
  ]) {
    const snapshot = await provider.send('evm_snapshot', []);
    const nonce = await signer.getNonce();
    api.lev.L = leverage;
    await api.runLev(r, mode);
    assert.equal((await signer.getNonce()) - nonce, count, messages.join('\n'));
    const after = await pool.getUserAccountData(owner);
    if (leverage === 1) assert.equal(after.totalDebtBase, 0n);
    else assert.ok(after.totalDebtBase > 0n && after.totalDebtBase < value / 4n);
    assert.equal(after.totalCollateralBase === 0n, mode === 'close');
    assert.equal((await weth.balanceOf(owner)) > 0n, mode === 'close');
    assert.equal(await usdc.balanceOf(owner), loan);
    console.log('Aave', chainId, mode, leverage, 'passed with', count, 'transactions.');
    await provider.send('evm_revert', [snapshot]);
  }
}
