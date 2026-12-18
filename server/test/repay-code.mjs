// Run node server/test/repay-code.mjs --write after editing Repay.sol.
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import solc from 'solc';
import { keccak256 } from 'ethers';

const content = readFileSync(new URL('../Repay.sol', import.meta.url), 'utf8');
const build = JSON.parse(
  solc.compile(
    JSON.stringify({
      language: 'Solidity',
      sources: { 'Repay.sol': { content } },
      settings: {
        optimizer: { enabled: true },
        viaIR: true,
        evmVersion: 'paris',
        outputSelection: { '*': { Repay: ['evm.bytecode.object', 'evm.deployedBytecode.object'] } },
      },
    }),
  ),
);
assert.ok(build.contracts, JSON.stringify(build.errors));
const { bytecode, deployedBytecode } = build.contracts['Repay.sol'].Repay.evm;
const js = `// Generated from server/Repay.sol by server/test/repay-code.mjs
const REPAY_CODE = '0x${bytecode.object}';
const REPAY_RUNTIME_HASH = '${keccak256('0x' + deployedBytecode.object)}';
`;
const file = new URL('../../repay-code.js', import.meta.url);
if (process.argv.includes('--write')) writeFileSync(file, js);
assert.equal(readFileSync(file, 'utf8'), js, 'Repayment bytecode differs from Repay.sol');
