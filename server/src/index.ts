// Node entry: HTTP server, optional legacy static frontend, cache warm-up, graceful shutdown.
import { resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createApp } from './app.js';
import { config } from './config.js';
import { errMsg, log } from './lib/log.js';
import { perpsCache } from './services/perps/index.js';
import { ratesCache } from './services/rates/index.js';
import { warmOptions } from './services/options/index.js';

const app = createApp();

// Legacy single-page frontend (index.html + feature scripts) until the Vite app replaces it. Only these files are served.
if (config.STATIC_DIR) {
  const root = resolve(config.STATIC_DIR);
  const files = /^\/((index\.html|vess-logo\.jpg|coin-(usdc|fluid|eth)\.png)|((lev|lend|wallet|home|portfolio|hl|perps|swap|pt|fixed|venues|options|optvenues|rysk|funding|withdraw)\.js)|(designs\/[\w-]+\.html))?$/;
  app.get('*', async (c, next) => (files.test(c.req.path) ? serveStatic({ root, rewriteRequestPath: p => (p === '/' ? '/index.html' : p) })(c, next) : next()));
  log.info('serving legacy frontend', { root });
}

const server = serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, i => log.info('listening', { port: i.port, env: config.NODE_ENV }));

server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EADDRINUSE') log.error(`Port ${config.PORT} is already in use: another Vess server is probably still running. Stop it with \`lsof -ti tcp:${config.PORT} | xargs kill\`, or start this one on another port with PORT=3001.`);
  else log.error('server error', { error: errMsg(e) });
  process.exit(1);
});

// fill the caches before the first user asks
ratesCache.warm(); perpsCache.warm(); warmOptions();

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return; stopping = true;
  log.info('shutting down', { signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref(); // in-flight requests get 10 s
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', e => log.error('unhandledRejection', { error: errMsg(e) }));
