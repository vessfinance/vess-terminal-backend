// Outbound HTTP for every upstream: timeout, bounded retries with backoff on network errors / 429 / 5xx, typed errors.
import { CapacityError, upstreamFetch } from './upstream.js';
import { z } from 'zod';
import { config } from '../config.js';

const envelope = z.union([z.array(z.unknown()), z.looseObject({})]);
export class UpstreamError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly url?: string,
  ) {
    super(message);
    this.name = 'UpstreamError';
  }
}

export interface FetchOpts {
  method?: 'GET' | 'POST';
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Retries after the first attempt. Default 2 (all our upstream calls are reads, so retrying is safe). */
  retries?: number;
  schema?: z.ZodType;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const retryable = (status: number) => status === 429 || status >= 500;
const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export async function fetchJson<T>(url: string, opts: FetchOpts = {}): Promise<T> {
  const {
    method = opts.body === undefined ? 'GET' : 'POST',
    body,
    timeoutMs = config.HTTP_TIMEOUT_MS,
    retries = 2,
  } = opts;
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'vess-server', ...opts.headers };
  if (body !== undefined) headers['content-type'] = 'application/json';
  for (let attempt = 0; ; attempt++) {
    const wait = 300 * 2 ** attempt + Math.random() * 200;
    try {
      const r = await upstreamFetch(
        url,
        {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        timeoutMs,
      );
      if (r.ok) {
        const parsed = (opts.schema ?? envelope).safeParse(await r.json());
        if (!parsed.success) throw new UpstreamError(host(url) + ' returned an invalid response', 422, url);
        return parsed.data as T;
      }
      const err = new UpstreamError(`${host(url)} responded ${r.status}`, r.status, url);
      await r.body?.cancel();
      if (!retryable(r.status) || attempt >= retries) throw err;
    } catch (e) {
      if (e instanceof CapacityError) throw e;
      if (e instanceof UpstreamError && (!retryable(e.status ?? 0) || attempt >= retries)) throw e;
      if (!(e instanceof UpstreamError) && attempt >= retries)
        throw new UpstreamError(`${host(url)}: ${e instanceof Error ? e.message : e}`, undefined, url);
    }
    await sleep(wait);
  }
}

export async function gql<T>(url: string, query: string): Promise<T> {
  const j = await fetchJson<{ data?: T; errors?: { message: string }[] }>(url, {
    body: { query },
    schema: z.looseObject({
      data: z.looseObject({}).nullish(),
      errors: z.array(z.object({ message: z.string() })).optional(),
    }),
  });
  if (j.errors?.length) throw new UpstreamError(`${host(url)}: ${j.errors[0]!.message}`, undefined, url);
  if (!j.data) throw new UpstreamError(`${host(url)}: empty response`, undefined, url);
  return j.data;
}

/** Promise.all with at most `limit` calls in flight (keeps us inside upstream rate limits). */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}
