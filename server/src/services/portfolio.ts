import { fetchJson } from '../lib/http.js';
import { z } from 'zod';
import { config } from '../config.js';
import { swr } from '../lib/cache.js';

// Only public token metadata is shared. Wallet addresses never enter this cache.
const networks = [1, 10, 56, 137, 143, 196, 999, 5000, 5042, 8453, 9745, 42161, 42220, 43114, 57073, 59144];
type Token = { chainId: number; address: string; symbol: string; decimals: number; priceUSD?: string; verificationStatus?: string; logoURI?: string };
const common = new Set(('ETH WETH stETH wstETH weETH ezETH rETH cbETH rsETH osETH frxETH sfrxETH WBTC BTCB cbBTC tBTC LBTC FBTC BTC ETHx ' +
  'USDC USDC.e USDbC USDT USDT0 USD₮0 USDT.e DAI USDS sUSDS sDAI USDe sUSDe USR USDF PYUSD USDP crvUSD GHO LUSD FRAX ' +
  'USD1 USD0 USDG USDH USDC0 FDUSD BUSD USDD TUSD USDTb USDS.e USDB USDCet0 USDTet0 USDC.b USDT0.e ' +
  'HYPE WHYPE kHYPE wstHYPE LHYPE feUSD USDe0 UETH UBTC USOL WBNB BNB WMATIC WPOL WMON WAVAX CELO cUSD WMNT WOKB WXPL ' +
  'ARB OP AAVE LINK UNI MKR COMP MORPHO PENDLE FLUID CRV LDO ENA GMX GNS RSR ONDO EIGEN SOL WSOL DEXE SKY SYRUP').split(' '));

export function walletCatalog(tokens: Record<string, Token[]>) {
  return Object.fromEntries(networks.map(id => {
    const verified = (tokens[id] || []).filter(t => t.chainId === id && /^0x[0-9a-f]{40}$/i.test(t.address) &&
      Number.isInteger(t.decimals) && t.decimals >= 0 && t.decimals <= 36 && typeof t.symbol === 'string' &&
      (/^0x0{40}$/.test(t.address) || t.verificationStatus === 'verified'));
    // Direct RPC reads complement the index. Bound the cost on chains with thousands of tokens.
    const list = verified.length <= 500 ? verified : verified.filter(t =>
      /^0x0{40}$/.test(t.address) || common.has(t.symbol) || id === 999);
    return [id, list.map(({ address, symbol, decimals, priceUSD, logoURI }) => ({
      address, symbol, decimals, logoURI: typeof logoURI === 'string' && logoURI.length <= 512 ? logoURI : undefined,
      price: Number(priceUSD) > 0 && Number.isFinite(Number(priceUSD)) ? Number(priceUSD) : null,
    }))];
  }));
}

export const portfolioTokens = swr('portfolio-tokens', config.TOKENS_TTL_MS, async () => {
  const {tokens} = await fetchJson<{tokens:Record<string,Token[]>}>('https://li.quest/v1/tokens?chains=' + networks.join(','), {
    timeoutMs:18000, schema:z.object({tokens:z.record(z.string(),z.array(z.looseObject({address:z.string(),symbol:z.string()})))})
  });
  if (!tokens?.[1]?.length) throw Error('Missing token catalog');
  return walletCatalog(tokens);
});
