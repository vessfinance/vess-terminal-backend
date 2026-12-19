import { afterEach, expect, it, vi } from 'vitest';
import { aave } from '../src/services/rates/aave.js';
import { fluid } from '../src/services/rates/fluid.js';
import { morpho, morphoVaults } from '../src/services/rates/morpho.js';
import { ptLoops } from '../src/services/rates/pendle.js';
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
