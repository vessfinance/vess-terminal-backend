import { z } from 'zod';

const address = z.string().regex(/^0x[a-f0-9]{40}$/i);
const id = z.string().regex(/^0x[a-f0-9]{64}$/i);
const token = z.looseObject({ symbol: z.string().min(1), address, decimals: z.number().int().min(0).max(36) });
const target = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('aave'),
    pool: address,
    emode: z.number().int().positive().optional(),
    base: z.object({ ltv: z.number(), lt: z.number() }).optional(),
  }),
  z.object({
    kind: z.literal('aave4'),
    spoke: address,
    reserve: z.number().int().min(0),
    back: z.number().int().min(0).optional(),
  }),
  z.object({ kind: z.literal('compound'), comet: address }),
  z.object({ kind: z.literal('vault'), vault: address }),
  z.object({ kind: z.literal('venus'), pool: address, vault: address, back: address.optional() }),
  z.object({ kind: z.literal('euler'), vault: address, back: address }),
  z.object({ kind: z.literal('curve'), vault: address }),
  z.object({ kind: z.literal('liquity'), vault: address, manager: address, rate: z.string().regex(/^\d+$/) }),
  z.object({ kind: z.literal('fluid'), vault: address }),
  z.object({
    kind: z.literal('morpho'),
    morpho: address,
    marketParams: z.object({
      loanToken: address,
      collateralToken: address,
      oracle: address,
      irm: address,
      lltv: z.string().regex(/^\d+$/),
    }),
  }),
]);
const market = z.looseObject({
  chainId: z.number().int().positive(),
  asset: token,
  tx: target,
  apy: z.number(),
  market: z.string(),
  protocol: z.string(),
});
const borrow = market.extend({
  collateral: token,
  ltv: z.number().positive().max(1),
  lt: z.number().positive().max(1),
});
export const coreSchema = z.union([borrow, market.extend({ side: z.literal('lend') })]);
export const ptSchema = borrow.extend({ pendleMarket: address, oraclePx: z.number().positive(), fixedApy: z.number() });
export const ptMarketSchema = z.looseObject({
  chainId: z.number().int().positive(),
  pendleMarket: address,
  pt: token,
  apy: z.number(),
  unit: z.enum(['USD', 'ETH']),
  inputs: z.array(token).min(1),
});
export const fixedSchema = z.looseObject({
  chainId: z.number().int().positive(),
  asset: token,
  marketId: id,
  maturityId: id,
  maturesAt: z.number().int().positive(),
  collaterals: z.array(token),
});
export const perpSchema = z.looseObject({
  v: z.enum(['hl', 'gmx', 'gtrade', 'lighter', 'aster', 'dydx']),
  px: z.number().positive(),
  s: z.string().min(1),
  id: z.union([z.number(), z.string()]),
});

// Isolate malformed records without allowing a broken response to overwrite a good snapshot.
export function validated<T>(schema: z.ZodType, rows: T[]): T[] {
  const valid = rows.filter((row) => schema.safeParse(row).success);
  if (rows.length && !valid.length) throw Error('No valid market rows');
  return valid;
}
