// Order-book venues Vess shows read-only (users trade them on the venue's own app): Lighter, Aster, dYdX.
import type { PerpRow } from '../../types.js';
import { type Categories, cryptoVenueCat, getJson, HOURS_PER_YEAR, norm } from './common.js';

const LIGHTER = 'https://mainnet.zklighter.elliot.ai/api/v1';
interface LMarket { symbol: string; market_id: number; market_type: string; status: string; market_config?: { hidden?: boolean }; last_trade_price: number; daily_price_change: number; daily_quote_token_volume: number; open_interest_usd: string; min_initial_margin_fraction: number;
  taker_fee?: string; is_taker_fee_enabled?: boolean; min_quote_amount?: string }

export async function lighter(cats: Categories): Promise<PerpRow[]> {
  const [{ order_book_details: m }, { funding_rates: f }] = await Promise.all([
    getJson<{ order_book_details: LMarket[] }>(`${LIGHTER}/orderBookDetails`),
    getJson<{ funding_rates: { market_id: number; exchange: string; rate: number }[] }>(`${LIGHTER}/funding-rates`),
  ]);
  const per8h = new Map(f.filter(x => x.exchange === 'lighter').map(x => [x.market_id, x.rate])); // normalized to 8 h
  return m.filter(x => x.market_type === 'perp' && x.status === 'active' && !x.market_config?.hidden).map(x => {
    const s = norm(x.symbol), rate = per8h.get(x.market_id), r = rate == null ? null : rate * 3 * 365;
    return { v: 'lighter', id: x.market_id, s, n: x.symbol, c: cryptoVenueCat(s, cats), px: +x.last_trade_price, ch: +x.daily_price_change / 100,
      takerFee: x.is_taker_fee_enabled === false ? 0 : x.taker_fee ? Number(x.taker_fee) / 100 : null,
      minQuote: Number(x.min_quote_amount) || undefined,
      vol: +x.daily_quote_token_volume, oi: +x.open_interest_usd, fl: r, fs: r === null ? null : -r, lev: Math.round(1e4 / +x.min_initial_margin_fraction) };
  });
}

const ASTER = 'https://fapi.asterdex.com/fapi/v1';
export async function aster(cats: Categories): Promise<PerpRow[]> {
  const [t, p, info, fi] = await Promise.all([
    getJson<{ symbol: string; lastPrice: string; priceChangePercent: string; quoteVolume: string }[]>(`${ASTER}/ticker/24hr`),
    getJson<{ symbol: string; lastFundingRate: string }[]>(`${ASTER}/premiumIndex`),
    getJson<{ symbols: { symbol: string; status: string; contractType: string; quoteAsset: string; baseAsset: string }[] }>(`${ASTER}/exchangeInfo`),
    getJson<{ symbol: string; fundingIntervalHours: number }[]>(`${ASTER}/fundingInfo`).catch(() => []),
  ]);
  const live = new Map(info.symbols.filter(s => s.status === 'TRADING' && s.contractType === 'PERPETUAL' && s.quoteAsset === 'USDT').map(s => [s.symbol, s.baseAsset]));
  const fund = new Map(p.map(x => [x.symbol, +x.lastFundingRate])), hrs = new Map(fi.map(x => [x.symbol, +x.fundingIntervalHours || 8]));
  return t.filter(x => live.has(x.symbol)).map(x => {
    const base = live.get(x.symbol)!, s = norm(base), r = (fund.get(x.symbol) ?? 0) * HOURS_PER_YEAR / (hrs.get(x.symbol) ?? 8);
    return { v: 'aster', id: x.symbol, s, n: base, c: cryptoVenueCat(s, cats), px: +x.lastPrice, ch: +x.priceChangePercent / 100, vol: +x.quoteVolume, oi: null, fl: r, fs: -r, lev: null };
  });
}

interface DMarket { ticker: string; status: string; oraclePrice: string; priceChange24H: string; volume24H: string; openInterest: string; nextFundingRate: string; initialMarginFraction: string }
export async function dydx(cats: Categories): Promise<PerpRow[]> {
  const { markets } = await getJson<{ markets: Record<string, DMarket> }>('https://indexer.dydx.trade/v4/perpetualMarkets');
  return Object.values(markets).filter(m => m.status === 'ACTIVE').map(m => {
    const px = +m.oraclePrice, prev = px - +m.priceChange24H, s = norm(m.ticker.replace(/-USD$/, '')), r = +m.nextFundingRate * HOURS_PER_YEAR; // hourly
    return { v: 'dydx', id: m.ticker, s, n: s, c: cryptoVenueCat(s, cats), px, ch: prev ? +m.priceChange24H / prev : null,
      vol: +m.volume24H, oi: +m.openInterest * px, fl: r, fs: -r, lev: Math.round(1 / +m.initialMarginFraction) };
  });
}
