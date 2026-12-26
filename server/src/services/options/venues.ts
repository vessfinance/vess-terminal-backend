import { fetchJson, mapLimit } from '../../lib/http.js';
import { errMsg, log } from '../../lib/log.js';
import type { OptionRow } from '../../types.js';
import { norm } from '../perps/common.js';

const OPT_ALIAS: Record<string, string> = { XAUT: 'XAU' }; // Derive's gold options settle on Tether Gold
const onorm = (s: string) => OPT_ALIAS[norm(s)] ?? norm(s);
const num = (x: unknown) => {
  const n = Number(x);
  return Number.isFinite(n) && x !== '' && x !== null ? n : null;
};
const pos = (x: unknown) => {
  const n = num(x);
  return n && n > 0 ? n : null;
}; // venues send "0" / "" for an empty side
// ---------- Derive (JSON-RPC v3). Each underlying lives in a risk universe with its own manager (subaccount). ----------
const DERIVE = 'https://api.derive.xyz/v3';
const derive = <T>(method: string, params: object) =>
  fetchJson<{ result?: T; error?: { message: string } }>(`${DERIVE}/${method}`, {
    body: params,
    timeoutMs: 15_000,
  }).then((r) => {
    if (!r.result) throw new Error(`derive ${method}: ${r.error?.message ?? 'no result'}`);
    return r.result;
  });

interface DInstrument {
  instrument_name: string;
  base_asset_address: string;
  base_asset_sub_id: string;
  tick_size: string;
  amount_step: string;
  minimum_amount: string;
  taker_fee_rate: string;
  base_fee: string;
  option_details: { expiry: number; strike: string; option_type: 'C' | 'P' };
}
interface DTicker {
  b: string;
  a: string;
  B: string;
  A: string;
  M: string;
  I: string;
  option_pricing?: { i: string; d: string; g: string; t: string; v: string };
  stats?: { oi?: string; v?: string };
}

// The last contracts of each currency, for when only that one fails.
const lastOf = new Map<string, OptionRow[]>();

export async function deriveChains(publish: (rows: OptionRow[]) => void): Promise<OptionRow[]> {
  const universes = await derive<{ managers: { manager_id: number; margin_type: string; instruments: string[] }[] }[]>(
    'public/get_risk_universes',
    {},
  );
  const mgr = new Map<string, number>(); // currency → standard-margin manager id
  for (const u of universes)
    for (const m of u.managers)
      if (m.margin_type === 'SM')
        for (const i of m.instruments) if (i.endsWith('-OPTION')) mgr.set(i.slice(0, -7), m.manager_id);
  const out: OptionRow[] = [];
  const currencies = [...mgr.keys()].sort((a, b) => Number(b === 'ETH') - Number(a === 'ETH'));
  // Publish the instruments immediately. REST expiry snapshots are a fallback for
  // clients without a live subscription, and must not block later currencies.
  let answered = 0,
    firstError: unknown;
  await mapLimit(currencies, 4, async (cur) => {
    const rows: OptionRow[] = [];
    try {
      await instrumentsOf(cur, rows);
      answered++;
      lastOf.set(cur, rows);
    } catch (e) {
      // Derive names a currency before its first option is listed.
      if (/instrument not found/i.test(errMsg(e))) {
        answered++;
        lastOf.delete(cur);
        return;
      }
      firstError ??= e;
      log.warn('derive currency failed', { currency: cur, error: errMsg(e) });
      // The contracts are still right. Their prices are not, until the tickers below or the live stream fill them.
      const got = new Set(rows.map((row) => row.id));
      for (const row of lastOf.get(cur) ?? [])
        if (row.exp * 1000 > Date.now() && !got.has(row.id))
          out.push({ ...row, bid: null, ask: null, bidSz: null, askSz: null, mark: null });
    }
  });
  if (!answered && firstError) throw firstError;

  async function instrumentsOf(cur: string, rows: OptionRow[]) {
    for (let page = 1; page <= 20; page++) {
      const { instruments } = await derive<{ instruments: DInstrument[] }>('public/get_all_instruments', {
        instrument_type: 'option',
        currency: cur,
        expired: false,
        page,
        page_size: 1000,
      });
      for (const i of instruments) {
        const od = i.option_details;
        if (
          !od ||
          !Number.isFinite(od.expiry) ||
          !(+od.strike > 0) ||
          !['C', 'P'].includes(od.option_type) ||
          !/^0x[a-f0-9]{40}$/i.test(i.base_asset_address)
        )
          continue;
        const row: OptionRow = {
          v: 'derive',
          id: i.instrument_name,
          u: onorm(cur),
          exp: od.expiry,
          k: +od.strike,
          t: od.option_type,
          bid: null,
          ask: null,
          bidSz: null,
          askSz: null,
          mark: null,
          iv: null,
          delta: null,
          gamma: null,
          theta: null,
          vega: null,
          oi: null,
          idx: null,
          x: {
            asset: i.base_asset_address,
            subId: i.base_asset_sub_id,
            tick: +i.tick_size,
            step: +i.amount_step,
            min: +i.minimum_amount,
            takerFee: +i.taker_fee_rate,
            baseFee: +i.base_fee,
            mgr: mgr.get(cur)!,
            cur,
          },
        };
        rows.push(row);
        out.push(row);
      }
      publish(out);
      if (instruments.length < 1000) break;
    }
  }
  if (!out.length) throw Error('No valid Derive instruments');
  const expiries = new Map<string, OptionRow[]>();
  for (const row of out) {
    const key = row.id.replace(/^([^-]+)-([^-]+)-.*$/, '$1:$2');
    if (!expiries.has(key)) expiries.set(key, []);
    expiries.get(key)!.push(row);
  }
  await mapLimit([...expiries], 4, async ([key, list]) => {
    const [currency, expiry_date] = key.split(':');
    try {
      const { tickers } = await derive<{ tickers: Record<string, DTicker> }>('public/get_tickers', {
        instrument_type: 'option',
        currency,
        expiry_date,
      });
      for (const row of list) {
        const t = tickers[row.id],
          o = t?.option_pricing;
        Object.assign(row, {
          bid: pos(t?.b),
          ask: pos(t?.a),
          bidSz: pos(t?.B),
          askSz: pos(t?.A),
          mark: num(t?.M),
          iv: num(o?.i),
          delta: num(o?.d),
          gamma: num(o?.g),
          theta: num(o?.t),
          vega: num(o?.v),
          oi: num(t?.stats?.oi),
          idx: num(t?.I),
        });
      }
    } catch {
      /* Unpriced contracts remain eligible for the live stream. */
    }
  });
  return out;
}
