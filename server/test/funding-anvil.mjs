// Run from the root with npm run test:anvil.
// Three independent local chains with simulated exchanges, quotes and bridge relayer.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';

const require = createRequire(import.meta.url);
const { ethers } = require('ethers');
const solc = require('solc');
const children = [], providers = [];
async function network(id) {
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const node = spawn('anvil', ['--host', '127.0.0.1', '--port', String(port), '--chain-id', String(id), '--silent'], { stdio: 'ignore' });
  children.push(node);
  const provider = new ethers.JsonRpcProvider('http://127.0.0.1:' + port, id, { staticNetwork: true, cacheTimeout: -1, pollingInterval: 60 });
  providers.push(provider);
  for (let i = 0; i < 80; i++) {
    if (node.exitCode != null) throw Error('Local Anvil node failed to launch');
    try { if (Number(await provider.send('eth_chainId', [])) === id) return provider; } catch {}
    await wait(50);
  }
  throw Error('Anvil did not start');
}

const contracts = `
pragma solidity ^0.8.20;
contract Token {
  mapping(address=>uint) public balanceOf;
  mapping(address=>mapping(address=>uint)) public allowance;
  event Transfer(address indexed from, address indexed to, uint value);
  function decimals() external pure returns(uint8) {return 6;}
  function mint(address to,uint value) external {balanceOf[to]+=value;}
  function approve(address spender,uint value) external returns(bool){ allowance[msg.sender][spender]=value; return true; }
  function transfer(address to,uint value) public returns(bool) { move(msg.sender,to,value); return true; }
  function transferFrom(address from,address to,uint value) external {
    allowance[from][msg.sender]-=value; move(from,to,value);
  }
  function move(address from,address to,uint value) internal {
    balanceOf[from]-=value; balanceOf[to]+=value; emit Transfer(from,to,value);
  }
}
contract Venue {
  event FinalizedWithdrawal(address indexed user, address destination, uint64 usd, uint64 nonce, bytes32 message);
  function pay(Token token, address owner, uint64 amount, uint64 nonce) external {
    token.transfer(owner,amount); emit FinalizedWithdrawal(owner,owner,amount,nonce,0);
  }
}
contract Router {
  event Locked(address user, address recipient, uint value);
  function lock(Token token, address recipient, uint value) external {
    token.transferFrom(msg.sender,address(this),value); emit Locked(msg.sender,recipient,value);
  }
}`;
const build = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Test.sol': { content: contracts } },
  settings: { evmVersion: 'paris', outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode'] } } } })));
const { Token, Router, Venue } = build.contracts['Test.sol'];
async function deploy(artifact, wallet) {
  const contract = await new ethers.ContractFactory(artifact.abi, artifact.evm.bytecode.object, wallet).deploy();
  await contract.waitForDeployment();
  return contract;
}
try {
  const src = await network(8453), dst = await network(1);
  const user = await src.getSigner(0), owner = await user.getAddress();
  const relayer = await dst.getSigner(1), receiver = await (await dst.getSigner(2)).getAddress();
  const token = await deploy(Token, user), router = await deploy(Router, user);
  const usdc = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
  await dst.send('anvil_setCode', [usdc, '0x' + Token.evm.deployedBytecode.object]);
  const out = new ethers.Contract(usdc, Token.abi, relayer);
  const start = 100000000n, input = 25000000n, fee = 100000n;
  await (await token.mint(owner, start)).wait();
  await (await out.mint(await relayer.getAddress(), start)).wait();
  const source = { address: token.target, symbol: 'USDC', decimals: 6, chainId: 8453 };
  const chain = { diamondAddress: router.target, metamask: { rpcUrls: [dst._getConnection().url] } };
  const nodes = new Map();
  function $(id) {
    if (!nodes.has(id)) nodes.set(id, { replaceChildren() {}, close() {}, options: [1], value: '' });
    return nodes.get(id);
  }
  const ethereum = { request: ({ method }) => src.send(method, []) };
  let settlement, confirmed = false, bridged;
  const lifi = async (path, args) => {
    if (path === '/status') {
      if (!settlement) return { status: 'PENDING' };
      assert.equal(args.txHash, settlement.sending.txHash);
      return settlement;
    }
    assert.equal(path, '/quote');
    assert.ok([receiver, owner].includes(args.toAddress));
    return { tool: 'fixture', action: { slippage:0.005, fromAddress: owner, toAddress: args.toAddress, fromChainId: args.fromChain,
      toChainId: args.toChain, fromToken: source, toToken: { address: args.toToken, decimals: 6 }, fromAmount: args.fromAmount },
      estimate: { approvalAddress: router.target, toAmount: String(input - fee), toAmountMin: String(input - fee) },
      transactionRequest: { chainId: 8453, to: router.target, from: owner, value: '0x0',
        data: router.interface.encodeFunctionData('lock', [token.target, args.toAddress, args.fromAmount]) } };
  };
  const cache = new Map();
  const localStorage = { setItem(k, v) { cache.set(k, v); }, getItem(k) { return cache.get(k) ?? null; } };
  const boot = () => runInNewContext(readFileSync(new URL('../../funding.js', import.meta.url), 'utf8') +
    '\n({Funding, fund, fundAction, checkFunding})', {
      $, ethers, features:{}, withRpc:(id,fn)=>fn(id===8453?src:dst), window: { ethereum }, walletProvider: () => ethereum, account: owner, FORK: 0, busy: false, batch: null, sw: { chains: [chain] }, isPool: () => false, selRow: () => null, lifi, LIFI_INTEGRATOR: 'vess',
      localStorage, setTimeout() {}, clearTimeout() {}, isNative: () => false,
      swChain: async id => assert.equal(id, 8453), chainOf: () => chain, signer: async () => user, money: String, esc: String,
      ERC20: Token.abi.filter(i => ['balanceOf', 'approve', 'allowance'].includes(i.name)),
      deriveSession: async () => ({ w: {} }), OPTV: { deriveHeaders: async () => ({}), deriveCall: async method => {
        if (method === 'public/register_deposit_address') return { wallet: owner, manager_id: 1, deposit_address: receiver };
        assert.equal(method, 'private/get_deposit_history');
        return { deposits: confirmed ? [{ wallet: owner, batch_status: 'Settled', l1_tx_hash: bridged.hash, subaccount_id: 7,
          amount: '24.9', fee: '0' }] : [] };
      } },
    });
  const app = boot();
  app.fund.tokens = [source];
  app.fund.dest = app.Funding.derive({ x: { cur: 'ETH', mgr: 1 } });
  $('fundAmt').value = '25';
  $('fundToken').value = '0';
  await app.fundAction();
  assert.ok(app.fund.quote, $('fundStatus').textContent);
  assert.equal(await token.balanceOf(owner), start, 'quoting must move nothing');
  await app.fundAction();
  const job = app.fund.job;
  assert.ok(job?.hash, $('fundStatus').textContent);
  const receipt = await src.waitForTransaction(job.hash, 1, 10000);
  const event = receipt.logs.map(l => router.interface.parseLog(l)).find(x => x?.name === 'Locked');
  assert.equal(event.args.user, owner);
  assert.equal(await token.balanceOf(owner), start - input);
  assert.equal(await token.balanceOf(router.target), input);
  assert.equal(await token.allowance(owner, router.target), 0n);
  assert.equal(await out.balanceOf(receiver), 0n);
  assert.ok(!job.done, 'source receipt alone cannot complete the transfer');
  // Simulated liquidity provider pays only after observing the confirmed source event.
  bridged = await out.transfer(event.args.recipient, event.args.value - fee);
  const destinationReceipt = await bridged.wait();
  assert.ok(app.Funding.receivedTokens(destinationReceipt, job));
  assert.equal(app.Funding.receivedTokens(destinationReceipt, { ...job, receiver: owner }), false);
  assert.equal(app.Funding.receivedTokens(destinationReceipt, { ...job, floor: String(input) }), false);
  const received = await out.balanceOf(receiver);
  assert.equal(received, input - fee);
  assert.equal(await out.balanceOf(owner), 0n);
  settlement = { status: 'DONE', substatus: 'COMPLETED', fromAddress: owner, toAddress: receiver,
    sending: { chainId: 8453, txHash: job.hash }, receiving: { chainId: 1, txHash: bridged.hash, token: { address: usdc }, amount: String(received) } };
  const resumed = boot();
  await wait(20);
  const restored = resumed.fund.job;
  assert.equal(restored.hash, job.hash);
  assert.ok(restored.arrival && !restored.done, 'delivery must not count as a venue credit');
  confirmed = true;
  await resumed.checkFunding();
  assert.equal(restored.done, true, restored.text);
  assert.equal(await token.balanceOf(owner), start - input, 'reload must not send again');
  console.log({ sourceTx: job.hash, destinationTx: bridged.hash, debited: String(input), received: String(received), simulatedCredit: restored.text });
  // Exercise the separate wallet-collateral path with the destination RPC and a real receipt.
  cache.clear();
  settlement = null;
  const walletApp = boot();
  walletApp.fund.tokens = [source];
  walletApp.fund.dest = walletApp.Funding.wallet('Rysk collateral', 1, { address: usdc, symbol: 'USDC', decimals: 6 });
  await walletApp.fundAction();
  assert.ok(walletApp.fund.quote, $('fundStatus').textContent);
  await walletApp.fundAction();
  const walletJob = walletApp.fund.job;
  const sourceReceipt = await src.waitForTransaction(walletJob.hash, 1, 10000);
  const locked = sourceReceipt.logs.map(l => router.interface.parseLog(l)).find(x => x?.name === 'Locked');
  assert.equal(locked.args.recipient, owner);
  const paid = await out.transfer(locked.args.recipient, locked.args.value - fee);
  await paid.wait();
  settlement = { status: 'DONE', substatus: 'COMPLETED', fromAddress: owner, toAddress: owner,
    sending: { chainId: 8453, txHash: walletJob.hash }, receiving: { chainId: 1, txHash: paid.hash, token: { address: usdc }, amount: String(received) } };
  await walletApp.checkFunding();
  assert.equal(walletJob.done, true, walletJob.text);
  assert.equal(await token.balanceOf(owner), start - 2n * input);
  assert.equal(await out.balanceOf(owner), input - fee);
  assert.equal(await out.balanceOf(receiver), input - fee);
  console.log({ walletTransfer: paid.hash, received: String(await out.balanceOf(owner)), receiptVerified: walletJob.done });

  // Exercise withdrawals against isolated venue fixtures, including the separate routed leg to Base.
  const arb = await network(42161);
  const bridge = '0x2df1c51e09aecf9cacb7bc98cb1742757f163df7';
  const vault = '0x2e7df4faf35a1599979c7e764444e112d936ec42';
  const signer = ethers.Wallet.createRandom();
  const HL = require('../../hl.js'), OPTV = require('../../optvenues.js');
  for (const venue of ['hl', 'derive']) {
    const isHL = venue === 'hl', p = isHL ? arb : dst, exchange = isHL ? bridge : vault;
    const payer = await p.getSigner(3), address = signer.address;
    const collateral = isHL ? app.Funding.arb : app.Funding.mainnet;
    const recipient = signer.connect(p);
    await p.send('anvil_setBalance', [address, '0x1000000000000000000']);
    await p.send('anvil_setCode', [exchange, '0x' + Venue.evm.deployedBytecode.object]);
    await p.send('anvil_setCode', [collateral.address, '0x' + Token.evm.deployedBytecode.object]);
    const vaultContract = new ethers.Contract(exchange, Venue.abi, payer);
    const cash = new ethers.Contract(collateral.address, Token.abi, payer);
    await (await cash.mint(exchange, start)).wait();
    const relay = await deploy(Router, payer);
    const nonce = 1234567, net = 24000000n;
    let calls = 0;
    const provider = { request: async ({ method, params }) => {
      if (method === 'eth_signTypedData_v4') return signer.signingKey.sign(HL.userDigest(JSON.parse(params[1]))).serialized;
      if (method === 'eth_accounts') return [address];
      return p.send(method, params || []);
    } };
    const venueHL = { ...HL, info: async ({ type }) => {
      if (type === 'userAbstraction') return 'standard';
      if (type === 'clearinghouseState') return { withdrawable: '100' };
      return [{ delta: { type: 'withdraw', usdc: '24', fee: '1', nonce } }];
    }, exchange: async action => {
      assert.equal(action.type, 'withdraw3');
      assert.equal(action.destination, address.toLowerCase());
      assert.equal(action.amount, '25');
      calls++;
    }};
    const venueDerive = { ...OPTV, deriveCall: async (method, params) => {
      if (method === 'private/get_subaccount') return { subaccount_id: 7, collaterals: [{ asset_name: 'USDC', amount: '100' }] };
      if (method === 'public/withdraw_debug') {
        const data = ethers.AbiCoder.defaultAbiCoder().encode(['address','uint256','address','uint256','bool'],
          [OPTV.DERIVE.USDC_ASSET, ethers.parseEther('1.5'), address, 25000000000000n, false]);
        const action = { data, owner: address, signer: address, subaccountId: 7, module: OPTV.DERIVE.WITHDRAW,
          nonce: params.nonce, expiry: params.signature_expiry_sec };
        const preview = { encoded_data: data, owner: address, expected_signer: address, module: action.module,
          typed_data_hash: ethers.TypedDataEncoder.hash(OPTV.DERIVE.domain, OPTV.DERIVE.types, action) };
        assert.throws(() => OPTV.deriveWithdrawal({ ...params, recipient: receiver }, preview));
        assert.throws(() => OPTV.deriveWithdrawal({ ...params, amount_in_underlying: '25000001' }, preview));
        return preview;
      }
      if (method === 'private/withdraw') {
        assert.equal(params.recipient, address);
        assert.equal(params.amount_in_underlying, '25000000');
        calls++;
        return { op_uuid: 'test-withdrawal' };
      }
      assert.equal(method, 'private/get_withdrawal_history');
      return { withdrawals: [{ operation_id: 'test-withdrawal', asset: 'USDC', wallet: address, recipient: address, erc20_address: usdc,
        amount: '25', fee: '1', batch_status: 'Settled', subaccount_id: 7 }] };
    }};
    const config = { diamondAddress: relay.target, metamask: { rpcUrls: [p._getConnection().url] } };
    const context = { $, ethers, features:{}, withRpc:(id,fn)=>fn(id===8453?src:p), account: address, window: { ethereum: provider }, walletProvider: () => provider, FORK: 0, clearTimeout, setTimeout() {},
      HL: venueHL, OPTV: venueDerive, HL_BRIDGE: bridge, deriveSession: async () => null, signer: async () => recipient,
      swChain: async () => {}, chainOf: id => id === 8453 ? { metamask: { rpcUrls: [src._getConnection().url] } } : config,
      isNative: () => false, sw: { chains: [config] }, ERC20: Token.abi.filter(i => ['balanceOf','approve','allowance'].includes(i.name)),
      localStorage: { getItem: () => null }, chainLabel: String };
    const { Payout, Funding } = runInNewContext(['funding.js','withdraw.js'].map(
      name => readFileSync(new URL('../../' + name, import.meta.url), 'utf8')).join('\n') + '\n({ Payout, Funding })', context);
    const payout = { sub: 7, owner: address, venue, source: Payout.source(venue), input: '25000000',
      fee: isHL ? '1000000' : '1500000', net: isHL ? String(net) : null };
    await Payout.submit(payout, () => {});
    assert.equal(calls, 1);
    assert.equal(await Payout.findPayment(payout, true), null);
    const payment = await vaultContract.pay(cash.target, address, net, nonce);
    await payment.wait();
    assert.equal(await Payout.findPayment(payout, true), payment.hash);
    assert.equal(await cash.balanceOf(address), net);
    const tx = { to: relay.target, from: address, value: '0x0', chainId: collateral.chainId,
      data: relay.interface.encodeFunctionData('lock', [cash.target, address, net]) };
    const expected = String(net - fee);
    const plan = { source: collateral, target: source, receiver: address, owner: address, input: payout.net, minimum: '1', router: relay.target };
    const q = { transactionRequest: tx, estimate: { toAmount: expected, toAmountMin: expected, approvalAddress: relay.target },
      action: { slippage:0.005, fromAddress: address, toAddress: address, fromChainId: collateral.chainId, toChainId: 8453,
        fromAmount: payout.net, fromToken: collateral, toToken: source } };
    const routed = await Funding.execute({ plan, q, at: Date.now() }, () => {});
    await routed.wait();
    assert.equal(await cash.balanceOf(address), 0n);
    const before = await token.balanceOf(address);
    const delivered = await token.transfer(address, net - fee);
    await delivered.wait();
    assert.equal(await token.balanceOf(address) - before, net - fee);
    const proof = await Funding.verify({ kind: 'withdraw', arrival: { hash: delivered.hash }, receiver: address, target: source, floor: expected });
    assert.equal(proof.done, true);
    console.log({ simulatedVenue: venue, payout: payment.hash, finalTx: delivered.hash, received: expected });
  }
} finally {
  providers.forEach(p => p.destroy());
  children.forEach(p => p.kill());
}
