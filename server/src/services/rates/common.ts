import type { Token } from '../../types.js';

export const BORROW = /^(USDC|USDT|USDT0|USD₮0)$/; // what users can borrow / lend
export const COLLATERAL = /^(ETH|WETH)$/;         // what users post

// The wider lists behind Earn, Borrow and Multiply. A token must also be active on the venue to show up.
export const EARN = /^(USDC|USDT|USDT0|USD₮0|DAI|USDS|USDe|USDG|PYUSD|GHO|RLUSD|USD1|U|EURC|ETH|WETH|wstETH|weETH|cbETH|WBTC|cbBTC|tBTC|BTCB|WBNB)$/;
export const DOLLARS = /^(USDC|USDT|USDT0|USD₮0|DAI|USDS|PYUSD|GHO|RLUSD|USDG|AUSD|USDe|frxUSD|USD1|U|lisUSD|crvUSD|BOLD)$/;
// What can be borrowed: dollars, euros, ETH, BTC and BNB.
export const LOANS = new RegExp(DOLLARS.source + '|^(EURC|ETH|WETH|WBTC|cbBTC|BTCB|WBNB)$');
// What can back a loan, by what its price follows. A loan in the same kind has no price risk against its collateral.
const KINDS: [Kind, RegExp][] = [
  ['ETH', /^(ETH|WETH|wstETH|weETH|cbETH|rETH|osETH|ETHx|ezETH|rsETH|LsETH|OETH|wOETH|superOETHb|wsuperOETHb|tETH|pufETH|savETH|wBETH)$/],
  ['BTC', /^(WBTC|cbBTC|tBTC|LBTC|cirBTC|BTCB|SolvBTC|xSolvBTC)$/],
  ['USD', /^(USDe|sUSDe|sUSDS|sDAI|syrupUSDC|syrupUSDT|syrupUSDG|sUSDai|siUSD|reUSD|reUSDe|USD3|wsrUSD|savUSD|strUSD|PRIME|PST|v-wmtUSDC|v-wmtUSDT)$/],
  ['BNB', /^(WBNB|slisBNB|asBNB)$/],
  ['other', /^(LINK|AAVE|UNI|XAUt|PAXG|WAVAX|sAVAX|WPOL)$/],
];
export type Kind = 'USD' | 'ETH' | 'BTC' | 'BNB' | 'other';
export const kindOf = (symbol: string): Kind | null =>
  KINDS.find(([, names]) => names.test(symbol))?.[0] ?? (DOLLARS.test(symbol) ? 'USD' : null);
export const BACKING = { test: (symbol: string) => KINDS.some(([, names]) => names.test(symbol)) };
export const priced = (t: Token, usd: number | string | null | undefined): Token =>
  Number(usd) > 0 ? { ...tok(t), usd: Number(usd) } : tok(t);

export const tok = (t: Token): Token => ({ symbol: t.symbol, address: t.address, decimals: t.decimals });
