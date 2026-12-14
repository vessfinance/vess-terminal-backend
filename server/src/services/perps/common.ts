// Symbol normalization and categories shared by every venue, so the same asset groups together across venues.
import { fetchJson } from '../../lib/http.js';
import type { PerpCategory } from '../../types.js';

export const HOURS_PER_YEAR = 8760;

const COMMOD = new Set(['XAU', 'XAG', 'XPT', 'XPD', 'CL', 'WTI', 'BRENT', 'OIL', 'USOIL', 'NATGAS', 'NG', 'COPPER', 'HG', 'URANIUM', 'CORN', 'WHEAT', 'SOYBEAN', 'COFFEE', 'COCOA', 'SUGAR', 'PAXG', 'XAUT']);
const INDEX = new Set(['XYZ100', 'US500', 'SPX', 'SPY', 'NDX', 'QQQ', 'US30', 'DJI', 'NAS100', 'DAX', 'NIKKEI', 'JP225', 'HSI', 'FTSE', 'UK100', 'VIX', 'BVIV', 'TOTAL2', 'OTHERS', 'BTCD', 'USDT.D', 'DXY', 'KR200', 'IWM', 'SMALL2000']);
const ALIAS: Record<string, string> = { GOLD: 'XAU', SILVER: 'XAG', PLATINUM: 'XPT', PALLADIUM: 'XPD', USOIL: 'CL', WTI: 'CL', SP500: 'US500' };

/** kPEPE, 1000PEPE, 1MBABYDOGE → PEPE / BABYDOGE; GOLD → XAU. Case matters for the "k" prefix (KAITO stays KAITO). */
export function norm(s: string): string {
  const u = s.replace(/^k(?=[A-Z])/, '').toUpperCase().replace(/^(1000000|1000|1M)(?=[A-Z])/, '');
  return ALIAS[u] ?? u;
}

/** Asset → category learned from gTrade's pair groups (it labels most TradFi names). */
export type Categories = Record<string, PerpCategory>;

export function catOfGroup(g: string): PerpCategory {
  if (g === 'crypto' || g === 'altcoins' || g === 'crypto-degen') return 'crypto';
  if (g === 'indices') return 'indices';
  return g.startsWith('forex') ? 'fx' : g.startsWith('stocks') ? 'equities' : g.startsWith('commodities') ? 'commodities' : 'crypto';
}

/** Category for a crypto-native venue: gTrade's label if it has one, else commodities list, else crypto. */
export const cryptoVenueCat = (s: string, cats: Categories): PerpCategory => s === 'US500' ? 'indices' : cats[s] ?? (COMMOD.has(s) ? 'commodities' : 'crypto');

/** Category for a Hyperliquid HIP-3 (builder) dex: those list TradFi, so unknown names default to equities. */
export const tradfiCat = (s: string, cats: Categories): PerpCategory => cats[s] ?? (COMMOD.has(s) ? 'commodities' : INDEX.has(s) ? 'indices' : 'equities');

export const getJson = <T>(url: string, body?: unknown) => fetchJson<T>(url, { body, timeoutMs: 12_000 });
