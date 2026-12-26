// HTTP behaviour that needs no upstream: validation, limits, errors, CORS.
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';

const app = createApp();
type Body = { status?: string; error: { code: string } };
const json = async (r: Response): Promise<Body> => (await r.json()) as Body;
const post = (path: string, body: string, headers: Record<string, string> = {}) =>
  app.request(`/api/tenor?path=${encodeURIComponent(path)}`, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } });

describe('api', () => {
  it('health', async () => {
    const r = await app.request('/health');
    expect(r.status).toBe(200); expect((await json(r)).status).toBe('ok');
  });
  it('unknown routes are JSON 404s', async () => {
    const r = await app.request('/api/nope'); expect(r.status).toBe(404);
    expect((await json(r)).error.code).toBe('NOT_FOUND');
  });
  it('tenor relay refuses paths it does not forward', async () => {
    for (const p of ['/v1/access', '/v2/markets', '/v1/markets/../access', '/v1/accounts/0x12/positions']) {
      const r = await app.request(`/api/tenor?path=${encodeURIComponent(p)}`);
      expect(r.status, p).toBe(400); expect((await json(r)).error.code).toBe('NOT_ALLOWED');
    }
    expect((await post('/v1/access', '{}')).status).toBe(400);
  });
  it('asks Merkl for one valid wallet only', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => { asked.push(url); return Response.json([]); });
    try {
      expect((await app.request('/api/merkl/rewards?owner=0x12/../..')).status).toBe(400);
      expect((await app.request('/api/merkl/rewards')).status).toBe(400);
      const res = await app.request('/api/merkl/rewards?owner=0x' + 'AB'.repeat(20));
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(asked).toEqual(['https://api.merkl.xyz/v4/users/0x' + 'ab'.repeat(20) + '/rewards/summary']);
    } finally { vi.unstubAllGlobals(); }
  });
  it('tenor relay validates JSON and size', async () => {
    expect((await json(await post('/v1/quotes', 'not json'))).error.code).toBe('BAD_JSON');
    expect((await json(await post('/v1/quotes', '[1]'))).error.code).toBe('BAD_JSON');
    expect((await post('/v1/quotes', JSON.stringify({ x: 'a'.repeat(70_000) }))).status).toBe(413);
  });
  it('rate-limits prepares per client', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await post('/v1/lend/prepare', 'x')).status); // bad JSON: never reaches Tenor
    expect(codes.slice(0, 10).every(s => s === 400)).toBe(true);
    expect(codes[10]).toBe(429);
  });
  it('CORS allows configured origins only', async () => {
    const ok = await app.request('/api/rates', { method: 'OPTIONS', headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'GET' } });
    expect(ok.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    const no = await app.request('/api/rates', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' } });
    expect(no.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('venue relays', () => {
  it('only forwards allow-listed Derive methods', async () => {
    const d = await app.request('/api/derive/private/withdraw', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    expect(d.status).toBe(400); expect((await json(d)).error.code).toBe('NOT_ALLOWED');
    const a = await app.request('/api/aevo/withdraw', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    expect(a.status).toBe(404);
    expect((await app.request('/api/aevo/orderbook')).status).toBe(404);
  });
});
