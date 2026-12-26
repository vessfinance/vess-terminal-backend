import { afterEach, expect, it, vi } from 'vitest';
import { aave } from '../src/services/rates/aave.js';
import { fluid } from '../src/services/rates/fluid.js';
import { morpho, morphoVaults, vaultRoom } from '../src/services/rates/morpho.js';
import { ptLoops } from '../src/services/rates/pendle.js';
import { ptMarkets, unitOf } from '../src/services/rates/pendleMarkets.js';
import { fixedRates } from '../src/services/rates/tenor.js';
import { hyperliquid } from '../src/services/perps/hyperliquid.js';
import { gmx } from '../src/services/perps/gmx.js';
import { gtrade } from '../src/services/perps/gtrade.js';
import { aster, dydx, lighter } from '../src/services/perps/books.js';
import { deriveChains } from '../src/services/options/venues.js';

afterEach(() => vi.unstubAllGlobals());
const address = '0x' + '11'.repeat(20),
  id = '0x' + 'aa'.repeat(32);
const loan = { address, decimals: 6, symbol: 'USDC', price: '1' },
  collateral = { ...loan, decimals: 18, symbol: 'WETH' };
const chain = { id: 1, network: 'Ethereum' };
const market = {
  marketId: id,
  morphoBlue: { address, chain },
  loanAsset: loan,
  collateralAsset: collateral,
  lltv: '800000000000000000',
  oracle: { address },
  irmAddress: address,
  state: { price: '1' + '0'.repeat(24), liquidityAssetsUsd: 200000, borrowApy: 0.03 },
};
function fixture(reply: (url: string, body: string) => unknown) {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => Response.json(reply(url, String(init.body))));
}
it('normalizes credit protocol rates, collateral and redemption units', async () => {
  const reserve = {
    aToken: { address },
    underlyingToken: loan,
    supplyInfo: {
      apy: { value: '0.02' },
      total: { value: '100' },
      supplyCap: { usd: '200', amount: { value: '200' } },
    },
  };
  fixture((url, body) => {
    if (body.includes('chains {')) return { data: { chains: [{ chainId: 1, name: 'Ethereum' }] } };
    if (body.includes('markets(request'))
      return {
        data: { markets: [{ name: 'Aave', address, chain: { chainId: 1, name: 'Ethereum' }, reserves: [reserve] }] },
      };
    if (body.includes('vaults(first'))
      return {
        data: {
          vaults: {
            items: [
              {
                address,
                name: 'Vault',
                chain,
                asset: loan,
                state: { netApyExcludingRewards: 0.02, netApy: 0.07, totalAssetsUsd: 100 },
                liquidity: { usd: 50 },
              },
            ],
          },
        },
      };
    if (body.includes('markets(first'))
      return {
        data: { markets: { items: [market, { ...market, collateralAsset: { ...collateral, symbol: 'PT-USDC' } }] } },
      };
    if (url.includes('pendle'))
      return { markets: [{ address, pt: '1-' + address, expiry: '2020-01-01', details: { impliedApy: 0.04 } }] };
    if (url.includes('/lending/'))
      return {
        data: [{ asset: loan, address, assetAddress: address, decimals: 6, totalRate: 210, totalAssets: '100000000' }],
      };
    if (url.endsWith('/vaults')) return [];
    if (url.includes('term-structure'))
      return {
        data: [{ status: 'active', maturity_id: id, matures_at: 4e9, lend_rate: '0.05', lend_liquidity: '20000000' }],
      };
    return { data: [{ market_id: id, loan_token: loan, collaterals: [] }] };
  });
  expect((await aave())[0]).toMatchObject({ side: 'lend', rewardAddress: address, apy: 0.02, roomUsd: 100 });
  expect((await morpho())[0]).toMatchObject({ rewardAddress: id, ltv: 0.8, apy: 0.03, tx: { kind: 'morpho' } });
  expect((await morphoVaults())[0]).toMatchObject({ side: 'lend', apy: 0.02, liquidityUsd: 50 });
  expect((await ptLoops())[0]).toMatchObject({ expired: true, fixedApy: 0.04, oraclePx: 1 });
  expect((await fluid())[0]).toMatchObject({ apy: 0.021, tvlUsd: 100 });
  expect((await fixedRates())[0]).toMatchObject({ lendLiq: 20, lendRate: 0.05 });
});
it('lists every loan against every collateral, with prices', async () => {
  const at = (n: number) => '0x' + String(n).repeat(40);
  const reserve = (symbol: string, n: number, usd: string, maxLTV: string) => ({
    aToken: { address: at(n) },
    vToken: { address: at(n) },
    underlyingToken: { symbol, address: at(n), decimals: 18 },
    usdExchangeRate: usd,
    supplyInfo: {
      apy: { value: '0.01' },
      total: { value: '100' },
      maxLTV: { value: maxLTV },
      liquidationThreshold: { value: '0.8' },
      canBeCollateral: true,
      supplyCap: { usd: '0', amount: { value: '0' } },
    },
    borrowInfo: { apy: { value: '0.05' }, borrowingState: 'ENABLED', availableLiquidity: { usd: '1000' } },
  });
  const reserves = [
    reserve('USDC', 1, '1', '0'),
    reserve('GHO', 2, '1', '0'),
    reserve('WETH', 3, '2000', '0.75'),
    reserve('cbBTC', 4, '50000', '0.7'),
    reserve('LINK', 5, '20', '0.5'),
  ];
  fixture((_url, body) =>
    body.includes('chains {')
      ? { data: { chains: [{ chainId: 1, name: 'Ethereum' }] } }
      : { data: { markets: [{ name: 'Aave', address, chain: { chainId: 1, name: 'Ethereum' }, reserves }] } },
  );
  const rows = await aave();
  const loans = rows.filter((r) => !r.side) as { asset: { symbol: string }; collateral: { symbol: string; usd: number } }[];
  expect(loans.map((r) => r.collateral.symbol + '>' + r.asset.symbol)).toEqual([
    'WETH>USDC', 'WETH>GHO', 'WETH>cbBTC', 'cbBTC>USDC', 'cbBTC>GHO', 'cbBTC>WETH', 'LINK>USDC', 'LINK>GHO', 'LINK>WETH', 'LINK>cbBTC',
  ]);
  expect(loans[3].collateral.usd).toBe(50000);
  expect(rows.filter((r) => r.side === 'lend').map((r) => [r.asset.symbol, (r as { tvlUsd: number }).tvlUsd])).toEqual([
    ['USDC', 100], ['GHO', 100], ['WETH', 200000], ['cbBTC', 5000000],
  ]);
});
it('keeps market identifiers and normalizes prices across the six perp venues', async () => {
  const symbol = 'BTC',
    status = 'active';
  fixture((url, body) => {
    if (body.includes('perpDexs')) return [null, { name: 'skip' }, { name: 'xyz' }];
    if (body.includes('allPerpMetas')) return [{ collateralToken: 0 }, { collateralToken: 10 }, { collateralToken: 0 }];
    if (body.includes('metaAndAssetCtxs'))
      return [
        { collateralToken: 0, universe: [{ name: body.includes('xyz') ? 'xyz:BTC' : 'BTC' }] },
        [{ markPx: '70000', funding: '0.00001' }],
      ];
    if (url.endsWith('orderBookDetails'))
      return { order_book_details: [{ market_type: 'perp', market_id: 3, status, symbol, last_trade_price: 70000 }] };
    if (url.endsWith('funding-rates')) return { funding_rates: [{ market_id: 3, exchange: 'lighter', rate: 0.001 }] };
    if (url.includes('perpetualMarkets'))
      return {
        markets: { BTC: { status: 'ACTIVE', ticker: 'BTC-USD', oraclePrice: '70000', nextFundingRate: '0.00001' } },
      };
    if (url.endsWith('exchangeInfo'))
      return {
        symbols: [{ symbol, baseAsset: symbol, status: 'TRADING', quoteAsset: 'USDT', contractType: 'PERPETUAL' }],
      };
    if (url.endsWith('24hr')) return [{ symbol, lastPrice: '70000' }];
    if (url.includes('asterdex')) return [];
    if (url.endsWith('/markets/info'))
      return {
        markets: [
          {
            marketToken: address,
            indexToken: address,
            name: 'BTC/USD',
            isListed: true,
            shortToken: '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
            availableLiquidityShort: '1e31',
            availableLiquidityLong: '2e31',
          },
        ],
      };
    if (url.endsWith('/prices/tickers')) return [{ tokenAddress: address, minPrice: '7e26', maxPrice: '7e26' }];
    if (url.endsWith('/tokens')) return { tokens: [{ address, symbol, decimals: 8 }] };
    if (url.endsWith('/charts')) return { closes: [70000] };
    return {
      tradingState: '0',
      pairs: [{ from: 'BTC', to: 'USD', groupIndex: 0, feeIndex: 0 }],
      groups: [{ name: 'crypto', minLeverage: 1000, maxLeverage: 10000 }],
      pairInfos: { maxLeverages: [] },
      fees: [{}],
      collaterals: [
        {
          collateralIndex: 3,
          pairOis: [],
          fundingFees: { pairParams: [], pairData: [] },
          borrowingFees: { v2: { pairParams: [] } },
        },
      ],
    };
  });
  const hl = await hyperliquid({});
  expect(hl.find((r) => r.dex === 'xyz')).toMatchObject({ a: 120000 });
  const rows = [
    ...hl,
    ...(await lighter({})),
    ...(await aster({})),
    ...(await dydx({})),
    ...(await gmx({})).rows,
    ...(await gtrade()),
  ];
  expect(rows.map((r) => [r.v, r.s, r.px])).toEqual(
    ['hl', 'hl', 'lighter', 'aster', 'dydx', 'gmx', 'gtrade'].map((v) => [v, 'BTC', 70000]),
  );
});
it('publishes Derive contracts ahead of REST prices', async () => {
  const instrument = 'ETH-20300101-1000-C';
  fixture((url) => ({
    result: url.endsWith('universes')
      ? [{ managers: [{ margin_type: 'SM', instruments: ['ETH-OPTION'], manager_id: 1 }] }]
      : url.endsWith('instruments')
        ? {
            instruments: [
              {
                instrument_name: instrument,
                base_asset_address: address,
                option_details: { expiry: 4e9, strike: '1000', option_type: 'C' },
              },
            ],
          }
        : { tickers: { [instrument]: { b: '10', a: '12', I: '1200' } } },
  }));
  const updates = vi.fn();
  const rows = await deriveChains((rows) => updates(rows[0]?.bid));
  expect(updates).toHaveBeenCalledWith(null);
  expect(rows[0]).toMatchObject({ u: 'ETH', k: 1000, bid: 10, ask: 12, idx: 1200 });
});

it('lists the other Derive markets when one has no options yet or does not answer', async () => {
  const option = (cur: string) => ({
    instrument_name: cur + '-20300101-1000-C',
    base_asset_address: address,
    option_details: { expiry: 4e9, strike: '1000', option_type: 'C' },
  });
  let broken = '';
  fixture((url, body) => {
    if (url.endsWith('universes'))
      return {
        result: [
          { managers: [{ margin_type: 'SM', instruments: ['ETH-OPTION', 'ADA-OPTION', 'SOL-OPTION'], manager_id: 1 }] },
        ],
      };
    if (!url.endsWith('instruments')) return { result: { tickers: {} } };
    const { currency } = JSON.parse(body);
    if (currency === 'ADA') return { error: { code: 12001, message: 'Instrument not found' } };
    if (currency === broken) return { error: { code: -32000, message: 'Internal error' } };
    return { result: { instruments: [option(currency)] } };
  });
  const names = async () => (await deriveChains(() => {})).map((r) => r.u).sort();
  expect(await names()).toEqual(['ETH', 'SOL']);
  broken = 'SOL'; // its last contracts stay
  expect(await names()).toEqual(['ETH', 'SOL']);
});
it('asks Tenor again only for markets with offers and a share of the quiet ones', async () => {
  vi.resetModules();
  const { fixedRates } = await import('../src/services/rates/tenor.js');
  const hex = (n: number) => '0x' + n.toString(16).padStart(64, '0');
  const list = Array.from({ length: 20 }, (_, n) => ({ market_id: hex(n), loan_token: loan, collaterals: [] }));
  let asked: string[] = [],
    down = false;
  fixture((url) => {
    if (!url.includes('term-structure')) return { data: url.endsWith('chain_id=1') ? list : [] };
    asked.push(url);
    const live = url.includes(hex(3));
    if (live && down) return 'not an answer';
    return {
      data: [{ status: 'active', maturity_id: id, matures_at: 4e9, lend_rate: live ? '0.05' : null, lend_liquidity: '1' }],
    };
  });
  expect(await fixedRates()).toHaveLength(1);
  expect(asked).toHaveLength(20);
  const quiet = new Set<string>();
  for (let round = 0; round < 5; round++) {
    asked = [];
    down = round === 2; // a market that misses a turn keeps its last rate
    expect(await fixedRates()).toHaveLength(1);
    expect(asked.length).toBeLessThan(6);
    expect(asked.some((url) => url.includes(hex(3)))).toBe(true);
    for (const url of asked) quiet.add(url);
  }
  expect(quiet.size).toBe(20);
});

it('reads the room left in a vault from its supply queue', () => {
  const at = (supplyQueueIndex: number | null, supplyCapUsd: number | null, supplyAssetsUsd: number | null) => ({
    supplyQueueIndex, supplyCapUsd, supplyAssetsUsd,
  });
  expect(vaultRoom([at(0, 100, 40), at(1, 50, 80), at(null, 1000, 0)])).toBe(60);
  expect(vaultRoom([at(null, 1000, 0)])).toBe(0); // nothing in the queue: closed to deposits
  expect(vaultRoom([at(0, null, 5)])).toBeNull();
  expect(vaultRoom(undefined)).toBeNull();
});

it('lists PTs that pay out in dollars or ETH with the tokens that buy them', async () => {
  const at = (n: string) => '0x' + n.repeat(40), soon = new Date(Date.now() + 182.5 * 86400_000).toISOString();
  const pt = (n: string, name: string, expiry = soon) => ({ name, address: at(n), pt: '1-' + at(n), expiry, details: { impliedApy: 0.1, liquidity: 5e5 } });
  const asset = (n: string, symbol: string, usd: number, decimals = 18) => ({ address: at(n), symbol, decimals, price: { usd } });
  fixture(url => {
    if (!url.includes('/1/')) return { markets: [], assets: [] };
    if (url.endsWith('/assets/all')) return [asset('a', 'USDC', 1, 6), asset('b', 'WETH', 2000), asset('c', 'USDT', 1, 6), asset('1', 'PT-siUSD', 0.953),
      asset('2', 'PT-NVDA', 140), asset('3', 'PT-stETH', 1907), asset('4', 'PT-old', 1)];
    if (url.endsWith('/markets/active')) return { markets: [pt('1', 'siUSD'), pt('2', 'NVDA'), pt('3', 'wstETH')] };
    if (url.endsWith('/markets/inactive')) return { markets: [pt('4', 'old', new Date(Date.now() - 86400_000).toISOString()), pt('5', 'ancient', '2024-01-01')] };
    return { tokensIn: [at('a'), at('b')], tokensOut: [at('a'), at('b'), at('c')] };
  });
  const rows = await ptMarkets();
  expect(rows.map(r => [r.name, r.unit, r.expired, r.inputs.map(t => t.symbol).join()]).sort()).toEqual([
    ['old', 'USD', true, 'USDC,USDT'], ['siUSD', 'USD', false, 'USDC'], ['wstETH', 'ETH', false, 'WETH'],
  ]);
  expect(unitOf(0.7, 0.05, 0.5, 2000)).toBeNull();
});
