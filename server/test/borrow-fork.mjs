// Fork reads are remote. Every write goes to a disposable loopback chain.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { ethers } from 'ethers';
import { testRepay } from './repay-fork.mjs';

const local = process.argv.includes('--local');
const network = { '--arbitrum': 42161, '--base': 8453, '--optimism': 10, '--ethereum': 1 }[process.argv[2]];
const rpc = {
  42161: 'https://arb1.arbitrum.io/rpc',
  8453: 'https://mainnet.base.org',
  10: 'https://mainnet.optimism.io',
}[network];
const probe = createServer();
await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
const fork = spawn(
  'anvil',
  [
    '--silent',
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '--chain-id',
    '31337',
    ...(local ? [] : ['--fork-url', process.env.FORK_RPC_URL || rpc || 'https://ethereum-rpc.publicnode.com']),
  ],
  { stdio: 'ignore' },
);
const provider = new ethers.JsonRpcProvider('http://127.0.0.1:' + port, 31337, {
  staticNetwork: true,
  cacheTimeout: -1,
  pollingInterval: 100,
});
try {
  for (let i = 0; i < 150 && fork.exitCode === null; i++) {
    try {
      if ((await provider.send('eth_chainId', [])) === '0x7a69') break;
    } catch {
      await wait(200);
    }
  }
  assert.equal(fork.exitCode, null, 'Anvil could not start the fork. Check FORK_RPC_URL.');
  assert.equal(await provider.send('eth_chainId', []), '0x7a69');
  assert.match(await provider.send('web3_clientVersion', []), /anvil/i);
  const signer = ethers.Wallet.createRandom().connect(provider),
    owner = signer.address;
  await provider.send('anvil_setBalance', [owner, ethers.toQuantity(ethers.parseEther('5'))]);
  await provider.send('anvil_setBlockTimestampInterval', [1]);
  if (local) await (await import('./repay-anvil.mjs')).testHelper(signer);
  else if (network) await testRepay(signer, network);
  else await testBorrow(signer, owner);
} finally {
  provider.destroy();
  fork.kill();
}

async function testBorrow(signer, owner) {
  const pool = new ethers.Contract(
    '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2',
    [
      'function supply(address,uint256,address,uint16)',
      'function borrow(address,uint256,uint256,uint16,address)',
      'function repay(address,uint256,uint256,address)',
      'function withdraw(address,uint256,address)',
      'function getUserAccountData(address) view returns(uint256 collateral,uint256 debt,uint256,uint256,uint256,uint256)',
    ],
    signer,
  );
  const erc = [
    'function transfer(address,uint256)',
    'function approve(address,uint256)',
    'function deposit() payable',
    'function balanceOf(address) view returns(uint256)',
  ];
  const weth = new ethers.Contract('0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', erc, signer);
  const usdc = new ethers.Contract('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', erc, signer);
  const mine = async (tx) => {
    const sent = await tx;
    try {
      assert.equal((await sent.wait()).status, 1);
    } catch (error) {
      const trace = await provider.send('debug_traceTransaction', [sent.hash, { tracer: 'callTracer' }]);
      console.error('Fork transaction failed', sent.data.slice(0, 10), trace.error, trace.output?.slice(0, 200));
      throw error;
    }
  };
  const gas = { gasLimit: 1500000n };
  const amount = ethers.parseEther('0.1'),
    loan = 10000n;
  // Aave rounds variable debt up. Obtain a small interest buffer from another
  // disposable borrower. No balance overrides on tokens or pool storage.
  const helper = await provider.getSigner(1),
    reserve = await helper.getAddress();
  await mine(weth.connect(helper).deposit({ value: amount }));
  await mine(weth.connect(helper).approve(pool.target, amount));
  await mine(pool.connect(helper).supply(weth.target, amount, reserve, 0, gas));
  await mine(pool.connect(helper).borrow(usdc.target, loan, 2, 0, reserve, gas));
  await mine(usdc.connect(helper).transfer(owner, loan));
  await mine(weth.deposit({ value: amount }));
  await mine(weth.approve(pool.target, amount));
  await mine(pool.supply(weth.target, amount, owner, 0, gas));
  await mine(pool.borrow(usdc.target, loan, 2, 0, owner, gas));
  assert.ok((await pool.getUserAccountData(owner)).debt > 0n);
  assert.ok((await usdc.balanceOf(owner)) >= loan * 2n);
  await mine(usdc.approve(pool.target, loan * 2n));
  await mine(pool.repay(usdc.target, ethers.MaxUint256, 2, owner, gas));
  assert.equal((await pool.getUserAccountData(owner)).debt, 0n);
  await mine(pool.withdraw(weth.target, ethers.MaxUint256, owner, gas));
  assert.ok((await weth.balanceOf(owner)) >= amount - 1n);
  console.log('Aave fork passed. Borrowed and repaid USDC, then withdrew WETH.');
}
