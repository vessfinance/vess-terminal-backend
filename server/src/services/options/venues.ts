// Option chains from every on-chain options venue Vess shows, normalized to one row per contract per venue.
// Bid/ask come in bulk from Derive (per expiry), Paradex (one summary call) and CallPut (indicative, from its pricing feed).
// Aevo and Hypercall publish marks/IV in bulk but books only per contract, so the frontend fetches those live when a
// contract is opened.
import { fetchJson, mapLimit } from '../../lib/http.js';
import type { OptionRow } from '../../types.js';
import { norm } from '../perps/common.js';

const OPT_ALIAS: Record<string, string> = { XAUT: 'XAU' }; // Derive's gold options settle on Tether Gold
const onorm = (s: string) => OPT_ALIAS[norm(s)] ?? norm(s);
const num = (x: unknown) => { const n = Number(x); return Number.isFinite(n) && x !== '' && x !== null ? n : null; };
const pos = (x: unknown) => { const n = num(x); return n && n > 0 ? n : null; }; // venues send "0" / "" for an empty side
const MON: Record<string, number> = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };

// ---------- Derive (JSON-RPC v3). Each underlying lives in a risk universe with its own manager (subaccount). ----------
const DERIVE = 'https://api.derive.xyz/v3';
// Derive allows 5 public requests/s per IP: every call goes through one queue spaced 250 ms apart
let deriveQ: Promise<unknown> = Promise.resolve();
const paced = <T>(f: () => Promise<T>): Promise<T> => { const p = deriveQ.then(f); deriveQ = p.catch(() => {}).then(() => new Promise(r => setTimeout(r, 250))); return p; };
const derive = <T>(method: string, params: object) => paced(() => fetchJson<{ result?: T; error?: { message: string } }>(`${DERIVE}/${method}`, { body: params, timeoutMs: 15_000 })
  .then(r => { if (!r.result) throw new Error(`derive ${method}: ${r.error?.message ?? 'no result'}`); return r.result; }));

interface DInstrument { instrument_name: string; base_asset_address: string; base_asset_sub_id: string; tick_size: string; amount_step: string; minimum_amount: string; taker_fee_rate: string; base_fee: string; option_details: { expiry: number; strike: string; option_type: 'C' | 'P' } }
interface DTicker { b: string; a: string; B: string; A: string; M: string; I: string; option_pricing?: { i: string; d: string; g: string; t: string; v: string }; stats?: { oi?: string; v?: string } }

export async function deriveChains(): Promise<OptionRow[]> {
  const universes = await derive<{ managers: { manager_id: number; margin_type: string; instruments: string[] }[] }[]>('public/get_risk_universes', {});
  const mgr = new Map<string, number>(); // currency → standard-margin manager id
  for (const u of universes) for (const m of u.managers) if (m.margin_type === 'SM') for (const i of m.instruments) if (i.endsWith('-OPTION')) mgr.set(i.slice(0, -7), m.manager_id);
  const out: OptionRow[] = [];
  await mapLimit([...mgr.keys()], 4, async cur => {
    const { instruments } = await derive<{ instruments: DInstrument[] }>('public/get_all_instruments', { instrument_type: 'option', currency: cur, expired: false, page: 1, page_size: 1000 });
    const byExp = new Map<string, DInstrument[]>();
    for (const i of instruments) { const d = i.instrument_name.split('-')[1]!; (byExp.get(d) ?? byExp.set(d, []).get(d)!).push(i); }
    await mapLimit([...byExp], 4, async ([date, list]) => {
      let tickers: Record<string, DTicker> = {};
      try { tickers = (await derive<{ tickers: Record<string, DTicker> }>('public/get_tickers', { instrument_type: 'option', currency: cur, expiry_date: date })).tickers; } catch { /* keep instruments, no prices */ }
      for (const i of list) {
        const t = tickers[i.instrument_name], o = t?.option_pricing, od = i.option_details;
        out.push({ v: 'derive', id: i.instrument_name, u: onorm(cur), exp: od.expiry, k: +od.strike, t: od.option_type,
          bid: pos(t?.b), ask: pos(t?.a), bidSz: pos(t?.B), askSz: pos(t?.A), mark: num(t?.M), iv: num(o?.i), delta: num(o?.d), gamma: num(o?.g), theta: num(o?.t), vega: num(o?.v),
          oi: num(t?.stats?.oi), idx: num(t?.I),
          x: { asset: i.base_asset_address, subId: i.base_asset_sub_id, tick: +i.tick_size, step: +i.amount_step, min: +i.minimum_amount, takerFee: +i.taker_fee_rate, baseFee: +i.base_fee, mgr: mgr.get(cur)!, cur } });
      }
    });
  });
  return out;
}

// ---------- Aevo ----------
interface AMarket { instrument_id: string; instrument_name: string; underlying_asset: string; option_type: 'call' | 'put'; expiry: string; strike: string; mark_price: string; index_price: string; is_active: boolean; price_step: string; amount_step: string; min_order_value: string; greeks?: { delta: string; gamma: string; theta: string; vega: string; iv: string } }
export async function aevoChains(): Promise<OptionRow[]> {
  const m = await fetchJson<AMarket[]>('https://api.aevo.xyz/markets?instrument_type=OPTION');
  return m.filter(x => x.is_active).map(x => ({ v: 'aevo', id: x.instrument_name, iid: +x.instrument_id, u: norm(x.underlying_asset), exp: Math.round(Number(BigInt(x.expiry) / 1_000_000_000n)),
    k: +x.strike, t: x.option_type === 'call' ? 'C' : 'P', bid: null, ask: null, bidSz: null, askSz: null, mark: num(x.mark_price), iv: num(x.greeks?.iv),
    delta: num(x.greeks?.delta), gamma: num(x.greeks?.gamma), theta: num(x.greeks?.theta), vega: num(x.greeks?.vega), oi: null, idx: num(x.index_price),
    x: { tick: +x.price_step, step: +x.amount_step, minValue: +x.min_order_value } }));
}

// ---------- Paradex: one summary call has every option's book top + greeks. Symbol: ETH-USD-11DEC26-2000-C ----------
interface PSummary { symbol: string; mark_price: string; mark_iv: string; bid: string; bid_size: string; ask: string; ask_size: string; open_interest: string; underlying_price: string; greeks?: { delta: string; gamma: string; vega: string; theta: string } }
const TRADFI_16H = new Set(['US500', 'US100', 'XAU', 'CL', 'META', 'MU', 'NVDA', 'MSTR', 'SPCX', 'ANT']); // expire 16:00 UTC, crypto 08:00
export function paradexExpiry(code: string, u: string): number { // 11DEC26
  const d = +code.slice(0, -5), m = MON[code.slice(-5, -2)]!, y = 2000 + +code.slice(-2);
  return Date.UTC(y, m, d, TRADFI_16H.has(u) ? 16 : 8) / 1000;
}
export async function paradexChains(): Promise<OptionRow[]> {
  const { results } = await fetchJson<{ results: PSummary[] }>('https://api.prod.paradex.trade/v1/markets/summary?market=ALL', { timeoutMs: 20_000 });
  const out: OptionRow[] = [];
  for (const x of results) {
    const p = x.symbol.split('-'); if (p.length !== 5 || (p[4] !== 'C' && p[4] !== 'P')) continue;
    const u = norm(p[0]!);
    out.push({ v: 'paradex', id: x.symbol, u, exp: paradexExpiry(p[2]!, u), k: +p[3]!, t: p[4], bid: pos(x.bid), ask: pos(x.ask), bidSz: pos(x.bid_size), askSz: pos(x.ask_size),
      mark: num(x.mark_price), iv: num(x.mark_iv), delta: num(x.greeks?.delta), gamma: num(x.greeks?.gamma), theta: num(x.greeks?.theta), vega: num(x.greeks?.vega),
      oi: num(x.open_interest), idx: num(x.underlying_price) });
  }
  return out;
}

// ---------- Hypercall (HyperEVM): marks/IV in bulk, book per instrument id ----------
interface HGroup { underlying: string; expiry: number; index_price: string; instruments: { instrument_id: number; id: string; strike: string; option_type: 'call' | 'put'; mark_iv: string; open_interest: string; status: string }[] }
export async function hypercallChains(): Promise<OptionRow[]> {
  const { data } = await fetchJson<{ data: HGroup[] }>('https://api.hypercall.xyz/markets', { timeoutMs: 20_000 });
  return data.flatMap(g => g.instruments.filter(i => !i.status || /^(active|open)$/i.test(i.status)).map((i): OptionRow => ({
    v: 'hypercall', id: i.id, iid: i.instrument_id, u: norm(g.underlying), exp: g.expiry, k: +i.strike, t: i.option_type === 'call' ? 'C' : 'P',
    bid: null, ask: null, bidSz: null, askSz: null, mark: null, iv: num(i.mark_iv), delta: null, gamma: null, theta: null, vega: null, oi: num(i.open_interest), idx: num(g.index_price) })));
}

// ---------- CallPut (Base): pool-priced. Buy = mark × (1 + risk premium for buys), sell = mark × (1 − premium for sells). ----------
interface CPOpt { instrument: string; optionId: string; strikePrice: number; markIv: number; markPrice: number; riskPremiumRateForBuy: number; riskPremiumRateForSell: number; delta: number; gamma: number; vega: number; theta: number; openInterest: string; isOptionAvailable: boolean; expiry: number }
export async function callputChains(): Promise<OptionRow[]> {
  const { data } = await fetchJson<{ data: { market: Record<string, { options: Record<string, { call: CPOpt[]; put: CPOpt[] }> }>; spotIndices?: Record<string, number> } }>('https://app-data-base.s3.ap-southeast-1.amazonaws.com/market-data.json', { timeoutMs: 20_000 });
  const out: OptionRow[] = [];
  for (const [asset, m] of Object.entries(data.market)) for (const sides of Object.values(m.options)) for (const [side, list] of [['C', sides.call], ['P', sides.put]] as const) for (const o of list ?? []) {
    if (!o.isOptionAvailable || !(o.markPrice > 0)) continue;
    out.push({ v: 'callput', id: o.instrument, u: norm(asset), exp: o.expiry, k: o.strikePrice, t: side,
      bid: o.markPrice * (1 - o.riskPremiumRateForSell), ask: o.markPrice * (1 + o.riskPremiumRateForBuy), bidSz: null, askSz: null, mark: o.markPrice, iv: o.markIv,
      delta: o.delta, gamma: o.gamma, theta: o.theta, vega: o.vega, oi: num(o.openInterest), idx: num(data.spotIndices?.[asset]), x: { optionId: o.optionId } });
  }
  return out;
}
