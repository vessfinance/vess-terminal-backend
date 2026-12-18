// Real Repay bytecode against local lending pools and a fixed-price swap.
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import solc from 'solc';
import { repaymentApp } from './repay-fork.mjs';

const content = `
pragma solidity 0.8.30;
struct Market {address loan; address collateral; address oracle; address irm; uint256 lltv;}
contract Token {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 n) external {balanceOf[to]+=n;}
    function burn(address from, uint256 n) external {balanceOf[from]-=n;}
    function approve(address to, uint256 n) external returns(bool){allowance[msg.sender][to]=n;return true;}
    function transfer(address to, uint256 n) external returns(bool){balanceOf[msg.sender]-=n;balanceOf[to]+=n;return true;}
    function transferFrom(address from,address to,uint256 n) external returns(bool){
        allowance[from][msg.sender]-=n; balanceOf[from]-=n;balanceOf[to]+=n;return true;
    }
}
contract Lender {
    Token receipt = new Token();
    Token debt = new Token();
    mapping(address => address) public manager;
    function seed(address user) external {receipt.mint(user,3 ether);debt.mint(user,4000e6);}
    function getReserveData(address) external view returns (uint256[15] memory a) {
        a[8]=uint160(address(receipt));a[10]=uint160(address(debt));
    }
    function withdraw(Token col,uint256,address to) external returns(uint256) {
        uint256 n=receipt.balanceOf(msg.sender);receipt.burn(msg.sender,n);col.mint(to,n);return n;
    }
    function repay(Token loan,uint256 amount,uint256,address user) public {
        uint256 n=debt.balanceOf(user); if(amount<n)n=amount;
        loan.transferFrom(msg.sender,address(this),n);debt.burn(user,n);
    }
    function position(bytes32,address user) external view returns(uint256,uint256,uint256){
        return (0,debt.balanceOf(user),receipt.balanceOf(user));
    }
    function setAuthorization(address who,bool) external {manager[msg.sender]=who;}
    function withdrawCollateral(Market calldata m,uint256 amount,address user,address to) external {
        require(msg.sender==manager[user]);receipt.burn(user,amount);Token(m.collateral).mint(to,amount);
    }
    function repay(Market calldata m,uint256 assets,uint256 shares,address user,bytes calldata) external {
        repay(Token(m.loan),assets+shares,2,user);
    }
}
contract Router {
    fallback() external {
        (Token col,Token loan,uint256 amount,uint256 out,address to)=abi.decode(msg.data[4:],(Token,Token,uint256,uint256,address));
        col.transferFrom(msg.sender,address(this),amount);loan.mint(to,out);
    }
}`;

export async function testHelper(signer) {
  const { provider, address: owner } = signer;
  const build = JSON.parse(
    solc.compile(
      JSON.stringify({
        language: 'Solidity',
        sources: { 'Test.sol': { content } },
        settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode'] } } },
      }),
    ),
  );
  const { Token, Lender, Router } = build.contracts['Test.sol'];
  const setCode = (address, code) => provider.send('anvil_setCode', [address, '0x' + code]);
  await setCode(
    '0x4e59b44847b379578588920ca78fbf26c0b4956c',
    '7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3',
  );
  const router = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5';
  await setCode(router, Router.evm.deployedBytecode.object);
  const lender = await new ethers.ContractFactory(Lender.abi, Lender.evm.bytecode.object, signer).deploy();
  await lender.waitForDeployment();
  const usd = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
    weth = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
  for (const addr of [usd, weth]) await setCode(addr, Token.evm.deployedBytecode.object);
  await (await lender.seed(owner)).wait();
  const morpho = '0xbbbbbbbbbb9cc5e90e3b3af64bdaf62c37eeffcb',
    pool = '0xc13e21b648a5ee794902342038ff3adab66be987';
  const plasma = '0x925a2a7214ed92428b5b1b090f80b25700095e12';
  for (const addr of [morpho, pool, plasma]) {
    await setCode(addr, Lender.evm.deployedBytecode.object);
    for (const slot of [0, 1])
      await provider.send('anvil_setStorageAt', [
        addr,
        ethers.toQuantity(slot),
        await provider.getStorage(lender.target, slot),
      ]);
  }
  const marketParams = { loanToken: usd, collateralToken: weth, oracle: owner, irm: owner, lltv: 800000000000000000n };
  for (const tx of [
    { kind: 'morpho', morpho, marketParams },
    { kind: 'aave', pool },
    { kind: 'aave', pool: plasma },
  ]) {
    const r = {
      tx,
      chainId: tx.pool === plasma ? 9745 : 1,
      ltv: 0.8,
      asset: { address: usd, decimals: 6, symbol: 'USDC' },
      collateral: { address: weth, decimals: 18, symbol: 'WETH' },
    };
    if (tx.pool === plasma) {
      r.asset.address = '0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb';
      r.asset.symbol = 'USDT0';
      r.collateral.address = '0x9895d81bb462a195b4922ed7de0e3acd007c32cb';
      for (const token of [r.asset, r.collateral]) await setCode(token.address, Token.evm.deployedBytecode.object);
    }
    for (const [mode, L] of [
      ['adjust', 1.5],
      ['adjust', 1],
      ['close', 1],
    ]) {
      const snap = await provider.send('evm_snapshot', []);
      const nonce = await signer.getNonce();
      const { api, data, positions, messages } = repaymentApp(signer, r, {
        kyberQuote: async (_id, src, dst, amountIn, to) => {
          const min = (amountIn * 1990n) / 10n ** 12n;
          return {
            amountIn,
            min,
            router,
            data:
              '0xe21fd0e9' +
              ethers.AbiCoder.defaultAbiCoder()
                .encode(['address', 'address', 'uint256', 'uint256', 'address'], [src, dst, amountIn, min + 1n, to])
                .slice(2),
          };
        },
      });
      positions.push({ r, col: ethers.parseEther('3'), debt: 4000_000000n });
      data.ethUsd = 2000;
      api.lev.L = L;
      await api.runLev(r, mode);
      assert.equal((await signer.getNonce()) - nonce, 3, messages.join('\n'));
      const [, debt, col] = await lender.position(ethers.ZeroHash, owner);
      assert.equal(debt === 0n, L === 1);
      assert.equal(col === 0n, mode === 'close');
      assert.ok((await new ethers.Contract(r.asset.address, Token.abi, signer).balanceOf(owner)) > 0n);
      const last = await provider.getBlock('latest', true);
      const run = last.prefetchedTransactions[0];
      const before = { to: run.to, data: run.data, blockTag: last.number - 1 };
      await provider.call({ ...before, from: owner });
      await assert.rejects(provider.call({ ...before, from: router }));
      assert.equal(BigInt(await provider.getStorage(run.to, 0)), 0n, 'permission consumed');
      await assert.rejects(provider.call({ to: run.to, from: owner, data: run.data }));
      await provider.send('evm_revert', [snap]);
      console.log(r.chainId, tx.kind, mode, L, 'passed with 3 transactions');
    }
  }
}
