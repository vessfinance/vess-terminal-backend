// One outbound budget per provider and quota class, shared by refreshes, retries and relays.
// Only reads can wait. A signed payload must either go out now, once, or fail locally.
import { config } from '../config.js';

export class CapacityError extends Error {
  constructor(readonly seconds: number) {
    super('Provider busy. Try again in ' + seconds + 's.');
  }
}

type Waiter = { deadline: number; resolve: () => void; reject: (e: CapacityError) => void };

class Budget {
  private starts: number[] = [];
  private queue: Waiter[] = [];
  private until = 0;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    private max: number,
    private windowMs: number,
  ) {}

  pause(header: string | null) {
    const delay = Number(header) > 0 ? Number(header) * 1000 : Date.parse(header || '') - Date.now();
    this.until = Math.max(this.until, Date.now() + (delay > 0 ? delay : Math.max(this.windowMs, 5000)));
  }

  private wait(now: number) {
    while (this.starts.length && this.starts[0]! <= now - this.windowMs) this.starts.shift();
    const next = this.starts.length >= this.max ? this.starts[0]! + this.windowMs : now;
    return Math.max(next, this.until) - now;
  }

  private drain = () => {
    this.timer = undefined;
    while (this.queue.length) {
      const now = Date.now(),
        delay = this.wait(now),
        first = this.queue[0]!;
      if (now + delay > first.deadline) {
        this.queue.shift()!.reject(new CapacityError(Math.max(1, Math.ceil(delay / 1000))));
      } else if (delay) {
        this.timer = setTimeout(this.drain, delay);
        return;
      } else {
        this.starts.push(now);
        this.queue.shift()!.resolve();
      }
    }
  };

  take(maxWait: number) {
    const now = Date.now(),
      delay = this.wait(now);
    if (delay > maxWait || this.queue.length >= 1200 || (!maxWait && this.queue.length))
      throw new CapacityError(Math.max(1, Math.ceil(delay / 1000)));
    if (!this.queue.length && !delay) {
      this.starts.push(now);
      return;
    }
    return new Promise<void>((resolve, reject) => {
      this.queue.push({ deadline: now + maxWait, resolve, reject });
      if (!this.timer) this.drain();
    });
  }
}

const budgets = new Map<string, Budget>();
function policy(url: URL): [string, number, number] | null {
  const host = url.hostname,
    path = url.pathname;
  // These server-side Hyperliquid metadata calls cost 20 weight each.
  if (host === 'api.hyperliquid.xyz') return [host, 24, 60050];
  if (host === 'tenor-api.tenor.finance') {
    const keyed = !!config.TENOR_API_KEY;
    if (path.startsWith('/v1/quotes')) return ['tenor:quotes', keyed ? 115 : 28, 60050];
    if (path.endsWith('/prepare')) return ['tenor:prepare', keyed ? 115 : 14, 60050];
    // Also stays inside the keyless 150/10s and 1000/min rolling limits.
    return ['tenor:read', keyed ? 19 : 14, 1010];
  }
  if (host === 'api.derive.xyz') {
    // Private requests have independent wallet limits. Never block another wallet on a 429.
    if (path.includes('/private/')) return null;
    if (path.endsWith('/register_deposit_address')) return ['derive:register', 2, 1010];
    return ['derive:public', 4, 1010];
  }
  // Other market feeds have one shared refresh and bounded bursts per origin.
  return [host, 10, 1010];
}

export async function upstreamFetch(url: string, init: RequestInit, timeoutMs: number, maxWait = 12000) {
  const rule = policy(new URL(url));
  let budget: Budget | undefined;
  if (rule) {
    const [key, max, windowMs] = rule;
    budget = budgets.get(key);
    if (!budget) budgets.set(key, (budget = new Budget(max, windowMs)));
    const ready = budget.take(maxWait);
    if (ready) await ready;
  }
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (response.status === 429) budget?.pause(response.headers.get('retry-after'));
  return response;
}
