import { fetchJson, mapLimit } from '../../lib/http.js';
import type { OptionRow } from '../../types.js';
import { norm } from '../perps/common.js';

const OPT_ALIAS: Record<string, string> = { XAUT: 'XAU' }; // Derive's gold options settle on Tether Gold
const onorm = (s: string) => OPT_ALIAS[norm(s)] ?? norm(s);
const num = (x: unknown) => { const n = Number(x); return Number.isFinite(n) && x !== '' && x !== null ? n : null; };
const pos = (x: unknown) => { const n = num(x); return n && n > 0 ? n : null; }; // venues send "0" / "" for an empty side
// ---------- Derive (JSON-RPC v3). Each underlying lives in a risk universe with its own manager (subaccount). ----------
const DERIVE = 'https://api.derive.xyz/v3';
// Derive allows 5 public requests/s per IP: every call goes through one queue spaced 250 ms apart
let deriveQ: Promise<unknown> = Promise.resolve();
function paced<T>(f: () => Promise<T>): Promise<T> {
  const start = deriveQ;
  deriveQ = start.then(() => new Promise(resolve => setTimeout(resolve, 250)));
  return start.then(f);
}
const derive = <T>(method: string, params: object) => paced(() => fetchJson<{ result?: T; error?: { message: string } }>(`${DERIVE}/${method}`, { body: params, timeoutMs: 15_000 })
  .then(r => { if (!r.result) throw new Error(`derive ${method}: ${r.error?.message ?? 'no result'}`); return r.result; }));

interface DInstrument { instrument_name: string; base_asset_address: string; base_asset_sub_id: string; tick_size: string; amount_step: string; minimum_amount: string; taker_fee_rate: string; base_fee: string; option_details: { expiry: number; strike: string; option_type: 'C' | 'P' } }
interface DTicker { b: string; a: string; B: string; A: string; M: string; I: string; option_pricing?: { i: string; d: string; g: string; t: string; v: string }; stats?: { oi?: string; v?: string } }

export async function deriveChains(publish: (rows: OptionRow[]) => void): Promise<OptionRow[]> {
  const universes = await derive<{ managers: { manager_id: number; margin_type: string; instruments: string[] }[] }[]>('public/get_risk_universes', {});
  const mgr = new Map<string, number>(); // currency → standard-margin manager id
  for (const u of universes) for (const m of u.managers) if (m.margin_type === 'SM') for (const i of m.instruments) if (i.endsWith('-OPTION')) mgr.set(i.slice(0, -7), m.manager_id);
  const out: OptionRow[] = [];
  const currencies = [...mgr.keys()].sort((a, b) => Number(b === 'ETH') - Number(a === 'ETH'));
  await mapLimit(currencies, 4, async cur => {
    const { instruments } = await derive<{ instruments: DInstrument[] }>('public/get_all_instruments', { instrument_type: 'option', currency: cur, expired: false, page: 1, page_size: 1000 });
    const byExp = new Map<string, DInstrument[]>();
    for (const i of instruments) { const d = i.instrument_name.split('-')[1]!; (byExp.get(d) ?? byExp.set(d, []).get(d)!).push(i); }
    const expiries = [...byExp].sort(([a], [b]) => a.localeCompare(b));
    await mapLimit(expiries, 4, async ([date, list]) => {
      let tickers: Record<string, DTicker> = {};
      try { tickers = (await derive<{ tickers: Record<string, DTicker> }>('public/get_tickers', { instrument_type: 'option', currency: cur, expiry_date: date })).tickers; } catch { /* keep instruments, no prices */ }
      for (const i of list) {
        const t = tickers[i.instrument_name], o = t?.option_pricing, od = i.option_details;
        out.push({ v: 'derive', id: i.instrument_name, u: onorm(cur), exp: od.expiry, k: +od.strike, t: od.option_type,
          bid: pos(t?.b), ask: pos(t?.a), bidSz: pos(t?.B), askSz: pos(t?.A), mark: num(t?.M), iv: num(o?.i), delta: num(o?.d), gamma: num(o?.g), theta: num(o?.t), vega: num(o?.v),
          oi: num(t?.stats?.oi), idx: num(t?.I),
          x: { asset: i.base_asset_address, subId: i.base_asset_sub_id, tick: +i.tick_size, step: +i.amount_step, min: +i.minimum_amount, takerFee: +i.taker_fee_rate, baseFee: +i.base_fee, mgr: mgr.get(cur)!, cur } });
      }
      publish(out);
    });
  });
  return out;
}
