// The HTTP app: middleware, routes, errors. Runtime-agnostic (Hono), started by src/index.ts on Node.
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { requestId } from 'hono/request-id';
import { secureHeaders } from 'hono/secure-headers';
import { config } from './config.js';
import { cacheStatuses } from './lib/cache.js';
import { errMsg, log } from './lib/log.js';
import { markets } from './routes/markets.js';
import { tenor } from './routes/tenor.js';
import { options } from './routes/options.js';
import { aevoRelay, deriveRelay } from './routes/venueRelay.js';
import { compress } from 'hono/compress';

export function createApp() {
  const app = new Hono();
  const anyOrigin = config.corsOrigins.includes('*');

  app.use('*', requestId());
  app.use('*', compress()); // market lists, chains and the legacy page's scripts are large text
  app.use('*', secureHeaders({ crossOriginResourcePolicy: 'cross-origin', contentSecurityPolicy: undefined }));
  app.use('/api/*', cors({ origin: anyOrigin ? '*' : config.corsOrigins, allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'], allowHeaders: ['content-type', 'x-derivewallet', 'x-derivetimestamp', 'x-derivesignature', 'aevo-key', 'aevo-secret'], exposeHeaders: ['retry-after'], maxAge: 600 }));
  app.use('*', async (c, next) => { // access log
    const t0 = performance.now();
    await next();
    if (c.req.path === '/health') return;
    log.info('request', { id: c.get('requestId'), method: c.req.method, path: c.req.path, status: c.res.status, ms: Math.round(performance.now() - t0) });
  });

  app.get('/health', c => c.json({ status: 'ok', uptimeS: Math.round(process.uptime()), caches: cacheStatuses() }));
  app.route('/api', markets);
  app.route('/api/tenor', tenor);
  app.route('/api/options', options);
  app.route('/api/derive', deriveRelay);
  app.route('/api/aevo', aevoRelay);

  app.notFound(c => c.json({ error: { code: 'NOT_FOUND', message: `${c.req.method} ${c.req.path} not found` } }, 404));
  app.onError((e, c) => {
    log.error('unhandled', { id: c.get('requestId'), path: c.req.path, error: errMsg(e), stack: e instanceof Error ? e.stack : undefined });
    return c.json({ error: { code: 'INTERNAL', message: 'Something went wrong. Try again.' } }, 500);
  });
  return app;
}
