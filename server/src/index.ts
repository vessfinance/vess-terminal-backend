// HTTP server, optional static client, warm-up and graceful shutdown.
import { resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { frontend } from './lib/frontend.js';
import { createApp } from './app.js';
import { config } from './config.js';
import { errMsg, log } from './lib/log.js';
import { perpsCache } from './services/perps/index.js';
import { ratesCache } from './services/rates/index.js';
import { warmOptions } from './services/options/index.js';

const app = createApp();

if (config.STATIC_DIR) app.route('/', frontend(resolve(config.STATIC_DIR)));

const server = serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, (i) =>
  log.info('listening', { port: i.port, env: config.NODE_ENV }),
);

server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EADDRINUSE')
    log.error(
      `Port ${config.PORT} is already in use: another Vess server is probably still running. Stop it with \`lsof -ti tcp:${config.PORT} | xargs kill\`, or start this one on another port with PORT=3001.`,
    );
  else log.error('server error', { error: errMsg(e) });
  process.exit(1);
});

// fill the caches before the first user asks
ratesCache.warm();
perpsCache.warm();
warmOptions();

const refresh = setInterval(
  () => {
    ratesCache.refreshDue();
    perpsCache.read();
  },
  Math.max(250, Math.min(config.RATES_TTL_MS, config.PERPS_TTL_MS) / 4),
).unref();

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  clearInterval(refresh);
  log.info('shutting down', { signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref(); // in-flight requests get 10 s
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => log.error('unhandledRejection', { error: errMsg(e) }));
