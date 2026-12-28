import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { config } from '../config.js';
import { swr } from '../lib/cache.js';
import { fetchJson } from '../lib/http.js';
import { rateLimit } from '../lib/rateLimit.js';
import { upstreamFetch } from '../lib/upstream.js';

export const privacy = new Hono();
privacy.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  await next();
});
privacy.get('/', (c) => c.json({ near: !!config.NEAR_INTENTS_JWT }));

// DefiLlama classifies some privacy products by financial activity instead.
const related = new Set([
  'alpend',
  'paradex-perps',
  'paradex-options',
  'paradex-spot',
  'grvt-perps',
  'hibachi',
  'renegade',
  'bungee-dex',
  'bungee-bridge-aggregator',
  'near-intents',
  'silentswap',
  'penumbra-dex',
]);
const listing = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,119}$/),
  name: z.string().trim().min(1).max(120),
  category: z.string().max(64),
  chains: z.array(z.string().max(80)).max(256),
  tvl: z.number().nonnegative().nullish(),
});
const directory = swr(
  'privacy-protocols',
  900_000,
  async () => {
    const feed = await fetchJson<unknown>('https://api.llama.fi/protocols', { retries: 0, timeoutMs: 12000 });
    if (!Array.isArray(feed)) throw Error('Invalid protocol feed');
    const rows = new Map<string, z.infer<typeof listing>>();
    for (const item of feed) {
      if (item?.category !== 'Privacy' && !related.has(item?.slug)) continue;
      const row = listing.safeParse(item);
      if (row.success) rows.set(row.data.slug, row.data);
    }
    const protocols = [...rows.values()];
    if (!protocols.some((p) => p.category === 'Privacy')) throw Error('Empty privacy feed');
    return protocols.sort((a, b) => (b.tvl ?? -1) - (a.tvl ?? -1));
  },
  3600_000,
);

privacy.get('/protocols', rateLimit('privacy-protocols', 20, 60000), async (c) => {
  try {
    const { value, stale, expired, ageMs } = await directory.get();
    if (!expired) return c.json({ protocols: value, stale, ageMs });
  } catch {
    // A failed listing must not take down configured trading routes.
  }
  return c.json({ error: 'Protocol directory unavailable' }, 503);
});

// No wallet or position data is needed for Tacit's Bitcoin bridge and relay health.
privacy.get('/tacit', rateLimit('tacit', 15, 60000), async (c) => {
  try {
    const [relay, bridge] = await Promise.all(
      ['confidential/relay', 'reflection/status'].map((path) =>
        fetchJson<unknown>('https://api.tacit.finance/' + path, { retries: 0 }),
      ),
    );
    const { state, proving, settling } = z
      .object({ state: z.string(), proving: z.boolean(), settling: z.boolean() })
      .parse(relay);
    const { attestedHeight, confirmations } = z
      .object({ network: z.literal('mainnet'), attestedHeight: z.int().positive(), confirmations: z.int().positive() })
      .parse(bridge);
    return c.json({ ready: state === 'ok' && proving && settling, attestedHeight, confirmations });
  } catch {
    return c.json({ error: 'Tacit status unavailable' }, 502);
  }
});

const address = z
  .string()
  .regex(/^0x[0-9a-f]{40}$/i)
  .refine((x) => !/^0x0{40}$/i.test(x));
const asset = z.string().regex(/^nep141:(eth|arb|base)-0x[a-f0-9]{40}\.omft\.near$/);
const destination = z.union([asset, z.literal('1cs_v1:hypercore:hip1:0x6d1e7cde53ba9467b783cb7c530ce054')]);
const request = z
  .strictObject({
    originAsset: asset,
    destinationAsset: destination,
    amount: z.string().regex(/^[1-9]\d{0,37}$/),
    refundTo: address,
    recipient: address,
  })
  .refine((x) => x.refundTo.toLowerCase() !== x.recipient.toLowerCase() && x.originAsset !== x.destinationAsset);
const status = z.strictObject({ depositAddress: address });

privacy.post('/near/:action', bodyLimit({ maxSize: 2048 }), rateLimit('near-intents', 30, 60000), async (c) => {
  const token = config.NEAR_INTENTS_JWT;
  if (!token) return c.json({ error: 'Confidential quotes disabled' }, 503);
  const action = c.req.param('action');
  const body = await c.req.json().catch(() => null);
  const input = action === 'quote' ? request.safeParse(body) : action === 'status' ? status.safeParse(body) : null;
  if (!input?.success) return c.json({ error: 'Invalid request' }, 400);
  const data = input.data;
  const quote = 'amount' in data;
  const url =
    'https://1click.chaindefuser.com/v0/' + (quote ? 'quote' : 'status?depositAddress=' + data.depositAddress);
  try {
    const res = await upstreamFetch(
      url,
      {
        method: quote ? 'POST' : 'GET',
        redirect: 'error',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: quote
          ? JSON.stringify({
              ...data,
              dry: false,
              confidentiality: 'advanced',
              swapType: 'EXACT_INPUT',
              slippageTolerance: 50,
              depositType: 'ORIGIN_CHAIN',
              refundType: 'ORIGIN_CHAIN',
              recipientType: 'DESTINATION_CHAIN',
              deadline: new Date(Date.now() + 1200000).toISOString(),
            })
          : undefined,
      },
      config.RELAY_TIMEOUT_MS,
      0,
    );
    if (!res.ok) throw Error();
    const result = await res.json();
    if (!quote) {
      // Only return status, never expose other users' quote details through the authenticated relay.
      const { status } = z
        .object({
          status: z.enum([
            'KNOWN_DEPOSIT_TX',
            'PENDING_DEPOSIT',
            'PROCESSING',
            'SUCCESS',
            'INCOMPLETE_DEPOSIT',
            'REFUNDED',
            'FAILED',
          ]),
        })
        .parse(result);
      return c.json({ status });
    }
    const { quoteRequest, quote: q } = z
      .object({
        quoteRequest: z.object({
          confidentiality: z.literal('advanced'),
          swapType: z.literal('EXACT_INPUT'),
          originAsset: asset,
          destinationAsset: destination,
          refundTo: address,
          recipient: address,
          amount: z.string(),
        }),
        quote: z.object({
          depositAddress: address,
          amountIn: z.string(),
          amountOut: z.string(),
          minAmountOut: z.string(),
          deadline: z.string(),
        }),
      })
      .parse(result);
    for (const [name, value] of Object.entries(data)) {
      if (quoteRequest[name as keyof typeof data].toLowerCase() !== value.toLowerCase()) throw Error();
    }
    return c.json({ quoteRequest, quote: q });
  } catch {
    return c.json({ error: 'Confidential route unavailable' }, 502);
  }
});

// Protect does not enable browser CORS. Keep the hash out of Vess request URLs and drop the transaction fields.
privacy.post('/flashbots', bodyLimit({ maxSize: 256 }), rateLimit('protect-status', 20, 60000), async (c) => {
  const input = z
    .strictObject({ hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) })
    .safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: 'Invalid transaction hash' }, 400);
  const hash = input.data.hash.toLowerCase();
  try {
    const res = await upstreamFetch(
      'https://protect.flashbots.net/tx/' + hash,
      { redirect: 'error', cache: 'no-store' },
      config.HTTP_TIMEOUT_MS,
    );
    if (!res.ok) throw Error();
    const result = z
      .object({
        status: z.enum(['PENDING', 'INCLUDED', 'FAILED', 'CANCELLED', 'UNKNOWN']),
        hash: z.string(),
        seenInMempool: z.boolean().optional(),
      })
      .parse(await res.json());
    if (result.hash.toLowerCase() !== hash && !(result.status === 'UNKNOWN' && result.hash === '')) throw Error();
    return c.json({ status: result.status, seenInMempool: result.seenInMempool === true });
  } catch {
    return c.json({ error: 'Protect status unavailable' }, 502);
  }
});
