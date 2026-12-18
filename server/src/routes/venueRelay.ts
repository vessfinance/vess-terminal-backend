import { z } from 'zod';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { config } from '../config.js';
import { relay } from '../lib/relay.js';
import { rateLimit } from '../lib/rateLimit.js';

const methodLimit = new Map<string, ReturnType<typeof rateLimit>>();
// Derive JSON-RPC over HTTP: POST /api/derive/<public|private>/<method>
// Withdrawals are owner-signed USDC payouts only. No delegated signer or alternate recipient.
const address = z.string().regex(/^0x[a-fA-F0-9]{40}$/);
const withdrawal = z.strictObject({
  asset_name: z.literal('USDC'),
  signer: address,
  recipient: address,
  force_batch: z.literal(false),
  subaccount_id: z.number().int().positive(),
  amount_in_underlying: z.string().regex(/^[1-9]\d{0,30}$/),
  nonce: z.string().regex(/^\d{1,20}$/),
  signature_expiry_sec: z.number().int().positive(),
  max_fee_usd: z.string().regex(/^\d{1,3}(?:\.\d{1,6})?$/),
  signature: z.string().regex(/^0x[a-fA-F0-9]{130}$/),
});
const DERIVE_METHODS = new Set([
  'public/get_instrument',
  'public/get_risk_universes',
  'public/execute_quote_debug',
  'private/send_rfq',
  'private/rfq_get_best_quote',
  'private/execute_quote',
  'private/cancel_rfq',
  'public/get_ticker',
  'public/get_tickers',
  'public/get_all_instruments',
  'public/get_subaccounts',
  'public/margin_watch',
  'public/register_deposit_address',
  'public/get_pending_deposits',
  'private/get_subaccounts',
  'private/get_positions',
  'private/get_open_orders',
  'private/get_collaterals',
  'private/get_subaccount',
  'private/order',
  'private/order_debug',
  'private/cancel',
  'private/set_session_key',
  'private/set_session_key_debug',
  'private/get_trade_history',
  'private/get_deposit_history',
  'public/withdraw_debug',
  'private/get_withdrawal_history',
]);
export const deriveRelay = new Hono().post(
  '/:scope/:method',
  bodyLimit({ maxSize: 32 * 1024 }),
  rateLimit('derive', config.DERIVE_RPM, 60_000),
  async (c, next) => {
    const m = `${c.req.param('scope')}/${c.req.param('method')}`;
    if (!DERIVE_METHODS.has(m) && m !== 'private/withdraw')
      return c.json({ error: { code: 'NOT_ALLOWED', message: 'Unknown method' } }, 400);
    if (!methodLimit.has(m))
      methodLimit.set(m, rateLimit(m, m.includes('/get_') ? config.DERIVE_READ_RPM : config.DERIVE_WRITE_RPM, 60_000));
    return methodLimit.get(m)!(c, next);
  },
  async (c) => {
    const m = `${c.req.param('scope')}/${c.req.param('method')}`;
    if (m === 'private/execute_quote' || m === 'private/send_rfq') {
      const body = await c.req.json().catch(() => null);
      const owner = c.req.header('x-derivewallet');
      if (
        !address.safeParse(owner).success ||
        !c.req.header('x-derivesignature') ||
        !c.req.header('x-derivetimestamp') ||
        !Array.isArray(body?.legs) ||
        body.legs.length !== 3 ||
        (m === 'private/execute_quote' &&
          (typeof body.signer !== 'string' ||
            body.signer.toLowerCase() !== owner?.toLowerCase() ||
            body.direction !== 'buy' ||
            body.enable_taker_protection !== true ||
            !/^0x[0-9a-fA-F]{130}$/.test(body.signature)))
      ) {
        return c.json({ error: { code: 'NOT_ALLOWED', message: 'Expected an owner-authorized three-leg RFQ.' } }, 400);
      }
    }
    if (m === 'private/withdraw') {
      const { data } = withdrawal.safeParse(await c.req.json().catch(() => null));
      const owner = c.req.header('x-derivewallet')?.toLowerCase();
      if (
        !data ||
        !owner ||
        data.signer.toLowerCase() !== owner ||
        data.recipient.toLowerCase() !== owner ||
        !c.req.header('x-derivesignature') ||
        !c.req.header('x-derivetimestamp')
      ) {
        return c.json(
          {
            error: { code: 'NOT_ALLOWED', message: 'Only signed USDC withdrawals to the owner wallet are supported.' },
          },
          400,
        );
      }
    }
    const json: unknown = await c.req.json().catch(() => null);
    if (!json || typeof json !== 'object' || Array.isArray(json))
      return c.json({ error: { code: 'BAD_JSON', message: 'Expected an object.' } }, 400);
    const headers: Record<string, string> = {};
    for (const h of ['x-derivewallet', 'x-derivetimestamp', 'x-derivesignature']) {
      const value = c.req.header(h);
      if (value) headers[h] = value;
    }
    return relay(c, 'Derive', 'https://api.derive.xyz/v3/' + m, headers, JSON.stringify(json));
  },
);
