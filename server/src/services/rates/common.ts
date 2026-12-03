import type { Token } from '../../types.js';

export const BORROW = /^(USDC|USDT|USDT0|USD₮0)$/; // what users can borrow / lend
export const COLLATERAL = /^(ETH|WETH)$/;         // what users post

export const tok = (t: Token): Token => ({ symbol: t.symbol, address: t.address, decimals: t.decimals });
