// Pendle PT looping: PTs (fixed yield to maturity) usable as Morpho collateral.
// Joins Morpho's PT-collateral markets with Pendle's market data by PT address. Matured PTs are kept (flagged) so
// positions opened before maturity can still be found and closed (Pendle redeems matured PT 1:1).
// oraclePx: Morpho's value of 1 PT in loan-token units (its oracle price is scaled 1e36 × 10^(loanDec − colDec)).
import { fetchJson, gql, mapLimit } from '../../lib/http.js';
import type { PtRow } from '../../types.js';
import { tok } from './common.js';
import { marketTokens, payable, pendleAssets } from './pendleMarkets.js';
import { MORPHO_API, marketParams, type MorphoMarket } from './morpho.js';

const PENDLE = 'https://api-v2.pendle.finance/core/v1';
interface PendleMarket { address: string; pt: string; expiry: string; details?: { impliedApy?: number; aggregatedApy?: number; liquidity?: number } }

export async function ptLoops(): Promise<PtRow[]> {
  const { markets } = await gql<{ markets: { items: MorphoMarket[] } }>(MORPHO_API, `{ markets(first:1000, where:{listed:true}){ items{
    marketId morphoBlue{address chain{id network}} loanAsset{symbol address decimals} collateralAsset{symbol address decimals}
    lltv oracle{address} irmAddress state{borrowApy liquidityAssetsUsd collateralAssetsUsd price} } } }`);
  const pts = markets.items.filter(m => m.collateralAsset?.symbol.startsWith('PT-') && m.oracle && m.state.price);

  const pend: Record<string, PendleMarket> = {};
  await Promise.all([...new Set(pts.map(m => m.morphoBlue.chain.id))].map(async c => {
    try {
      const [a, i] = await Promise.all([fetchJson<{ markets: PendleMarket[] }>(`${PENDLE}/${c}/markets/active`), fetchJson<{ markets: PendleMarket[] }>(`${PENDLE}/${c}/markets/inactive`)]);
      for (const m of [...i.markets, ...a.markets]) pend[`${c}:${m.pt.split('-')[1]!.toLowerCase()}`] = m;
    } catch { /* a chain Pendle doesn't serve */ }
  }));

  const rows: PtRow[] = [];
  for (const m of pts) {
    const c = m.morphoBlue.chain.id, ca = m.collateralAsset!, la = m.loanAsset, p = pend[`${c}:${ca.address.toLowerCase()}`];
    if (!p) continue;
    const lltv = Number(m.lltv) / 1e18;
    rows.push({ side: 'pt', protocol: 'Morpho', chainId: c, chain: m.morphoBlue.chain.network, market: ca.symbol, pendleMarket: p.address,
      expiry: p.expiry, expired: Date.parse(p.expiry) <= Date.now(), fixedApy: p.details?.impliedApy ?? 0, underlyingApy: p.details?.aggregatedApy ?? null,
      pendleLiquidityUsd: p.details?.liquidity ?? 0, apy: m.state.borrowApy, ltv: lltv, lt: lltv,
      liquidityUsd: m.state.liquidityAssetsUsd, collateralUsd: m.state.collateralAssetsUsd ?? 0,
      inputs: [], oraclePx: Number(m.state.price) / 1e36 * 10 ** (ca.decimals - la.decimals), routable: null,
      asset: tok(la), collateral: tok(ca), tx: { kind: 'morpho', morpho: m.morphoBlue.address, marketParams: marketParams(m) } });
  }

  if(pts.length && !Object.keys(pend).length) throw Error('Pendle market data unavailable');
  // A loop needs Pendle to trade loan token ⇄ PT; some markets can't (no route on that chain). The UI hides those.
  // ~1 compute unit per market against Pendle's 200/min, so at most 8 in flight.
  const keys = [...new Set(rows.filter(r => !r.expired).map(r => `${r.chainId}:${r.pendleMarket}`))];
  const toks: Record<string, { tokensIn?: string[]; tokensOut?: string[] }> = {};
  await mapLimit(keys, 8, async k => {
    const [c, mkt] = k.split(':');
    try { toks[k] = await marketTokens(+c!, mkt!); } catch { /* unknown */ }
  });
  for (const r of rows) {
    const t = toks[`${r.chainId}:${r.pendleMarket}`], a = r.asset.address.toLowerCase();
    r.routable = r.expired ? true : t ? !!(t.tokensIn?.includes(a) && t.tokensOut?.includes(a)) : null;
  }
  // The deposit does not have to be the loan token: Pendle takes any of these for the first PT.
  await Promise.all([...new Set(rows.map(r => r.chainId))].map(async c => {
    const assets = await pendleAssets(c).catch(() => null);
    if (assets)
      for (const r of rows) {
        const t = toks[`${r.chainId}:${r.pendleMarket}`];
        if (r.chainId === c && t) r.inputs = payable(assets, (t.tokensIn ?? []).filter(x => t.tokensOut?.includes(x)), 'USD');
      }
  }));
  return rows;
}
