import { z } from 'zod';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { errMsg, log } from '../lib/log.js';
import { rateLimit } from '../lib/rateLimit.js';

async function pass(c: Context, url: string, method: 'POST', fwdHeaders: string[], venue: string) {
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'vess-server' };
  for (const h of fwdHeaders) { const v = c.req.header(h); if (v) headers[h] = v; }
  let body: string | undefined;
  if (method === 'POST') {
    headers['content-type'] = 'application/json';
    try { const j = await c.req.json(); if (!j || typeof j !== 'object') throw 0; body = JSON.stringify(j); }
    catch { return c.json({ error: { code: 'BAD_JSON', message: 'Body must be a JSON object.' } }, 400); }
  }
  try {
    const r = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(20_000) });
    c.header('cache-control', 'no-store');
    return c.body(await r.text(), r.status as 200, { 'content-type': 'application/json' });
  } catch (e) {
    log.warn('venue relay failed', { venue, error: errMsg(e) });
    return c.json({ error: { code: 'UPSTREAM', message: `Could not reach ${venue}.` } }, 502);
  }
}

// Derive JSON-RPC over HTTP: POST /api/derive/<public|private>/<method>
// Withdrawals are owner-signed USDC payouts only. No delegated signer or alternate recipient.
const address = z.string().regex(/^0x[a-fA-F0-9]{40}$/);
const withdrawal = z.strictObject({
  asset_name: z.literal('USDC'), signer: address, recipient: address, force_batch: z.literal(false),
  subaccount_id: z.number().int().positive(), amount_in_underlying: z.string().regex(/^[1-9]\d{0,30}$/),
  nonce: z.string().regex(/^\d{1,20}$/), signature_expiry_sec: z.number().int().positive(),
  max_fee_usd: z.string().regex(/^\d{1,3}(?:\.\d{1,6})?$/), signature: z.string().regex(/^0x[a-fA-F0-9]{130}$/),
});
const DERIVE_METHODS = new Set(['public/get_ticker', 'public/get_tickers', 'public/get_all_instruments', 'public/get_subaccounts', 'public/margin_watch', 'public/register_deposit_address', 'public/get_pending_deposits',
  'private/get_subaccounts', 'private/get_positions', 'private/get_open_orders', 'private/get_collaterals', 'private/get_subaccount', 'private/order', 'private/order_debug',
  'private/cancel', 'private/set_session_key', 'private/set_session_key_debug', 'private/get_trade_history', 'private/get_deposit_history', 'public/withdraw_debug', 'private/get_withdrawal_history']);
export const deriveRelay = new Hono().post('/:scope/:method', bodyLimit({ maxSize: 32 * 1024 }), rateLimit('derive', 120, 60_000), async c => {
  const m = `${c.req.param('scope')}/${c.req.param('method')}`;
  if (m === 'private/withdraw') {
    const { data } = withdrawal.safeParse(await c.req.json().catch(() => null));
    const owner = c.req.header('x-derivewallet')?.toLowerCase();
    if (!data || !owner || data.signer.toLowerCase() !== owner || data.recipient.toLowerCase() !== owner ||
        !c.req.header('x-derivesignature') || !c.req.header('x-derivetimestamp')) {
      return c.json({ error: { code: 'NOT_ALLOWED', message: 'Only signed USDC withdrawals to the owner wallet are supported.' } }, 400);
    }
  } else if (!DERIVE_METHODS.has(m)) return c.json({ error: { code: 'NOT_ALLOWED', message: `${m} isn't relayed` } }, 400);
  return pass(c, `https://api.derive.xyz/v3/${m}`, 'POST', ['x-derivewallet', 'x-derivetimestamp', 'x-derivesignature'], 'Derive');
});
