// The HTTP app: middleware, routes, errors. Runtime-agnostic (Hono), started by src/index.ts on Node.
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { requestId } from 'hono/request-id';
import { secureHeaders } from 'hono/secure-headers';
import { config } from './config.js';
import { ratesCache } from './services/rates/index.js';
import { perpsCache } from './services/perps/index.js';
import { cacheStatuses, sourceDurations } from './lib/cache.js';
import { errMsg, log } from './lib/log.js';
import { markets } from './routes/markets.js';
import { tenor } from './routes/tenor.js';
import { options } from './routes/options.js';
import { deriveRelay } from './routes/venueRelay.js';
import { compress } from 'hono/compress';

export function createApp() {
  const app = new Hono();
  const anyOrigin = config.corsOrigins.includes('*');

  app.use('*', requestId());
  app.use('*', compress()); // market lists, chains and the legacy page's scripts are large text
  app.use(
    '*',
    secureHeaders({
      crossOriginResourcePolicy: 'cross-origin',
      contentSecurityPolicy: {
        defaultSrc: ["'none'"],
        scriptSrc: ["'self'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: [
          "'self'",
          'data:',
          'https://raw.githubusercontent.com',
          'https://assets.coingecko.com',
          'https://coin-images.coingecko.com',
          'https://static.debank.com',
          'https://li.fi',
        ],
        connectSrc: [
          'https://1rpc.io',
          'https://api.infra.mainnet.somnia.network',
          'https://api.mainnet.abs.xyz',
          'https://api.roninchain.com',
          'https://arbitrum-nova-rpc.publicnode.com',
          'https://evm-rpc.sei-apis.com',
          'https://evm.cronos.org',
          'https://evmrpc.0g.ai',
          'https://mainnet.era.zksync.io',
          'https://mainnet.evm.nodes.onflow.org',
          'https://mainnet.megaeth.com',
          'https://mainnet.unichain.org',
          'https://metis-public.nodies.app',
          'https://node.mainnet.etherlink.com',
          'https://public-en.node.kaia.io',
          'https://public-node.rsk.co',
          'https://rpc.ankr.com',
          'https://rpc.apechain.com',
          'https://rpc.berachain.com',
          'https://rpc.elysium.kinetiq.xyz',
          'https://rpc.frax.com',
          'https://rpc.fuse.io',
          'https://rpc.gnosischain.com',
          'https://rpc.hemi.network',
          'https://rpc.immutable.com',
          'https://rpc.katana.network',
          'https://rpc.mainnet.chain.robinhood.com',
          'https://rpc.morph.network',
          'https://rpc.pharos.xyz',
          'https://rpc.plume.org',
          'https://rpc.scroll.io',
          'https://rpc.soneium.org',
          'https://rpc.soniclabs.com',
          'https://rpc.stable.xyz',
          'https://rpc.telos.net',
          'https://rpc.tempo.xyz',
          'https://rpc.vana.org',
          'https://rpc.viction.xyz',
          'https://sentry.evm-rpc.injective.network',
          'https://worldchain-mainnet.g.alchemy.com',
          "'self'",
          ...(config.NODE_ENV === 'development' ? ['http://127.0.0.1:8545'] : []),
          'https://aggregator-api.kyberswap.com',
          'https://api-v2.pendle.finance',
          'https://api.merkl.xyz',
          'https://api.avax.network',
          'https://api.hyperliquid.xyz',
          'https://api.routescan.io',
          'https://arb1.arbitrum.io',
          'https://arbitrum-one-rpc.publicnode.com',
          'https://optimism-rpc.publicnode.com',
          'https://base-rpc.publicnode.com',
          'https://mantle-rpc.publicnode.com',
          'https://9745.rpc.thirdweb.com',
          'https://arbitrum-api.gmxinfra.io',
          'https://arbitrum.drpc.org',
          'https://arc.drpc.org',
          'https://avalanche.drpc.org',
          'https://backend-pricing.eu.gains.trade',
          'https://base.drpc.org',
          'https://bsc-rpc.publicnode.com',
          'https://bsc.drpc.org',
          'https://celo.drpc.org',
          'https://coins.llama.fi',
          'https://eth.drpc.org',
          'https://ethereum-rpc.publicnode.com',
          'https://fapi.asterdex.com',
          'https://forno.celo.org',
          'https://hyperliquid.drpc.org',
          'https://indexer.dydx.trade',
          'https://ink.drpc.org',
          'https://li.quest',
          'https://linea.drpc.org',
          'https://mainnet.base.org',
          'https://mainnet.optimism.io',
          'https://mainnet.zklighter.elliot.ai',
          'https://mantle.drpc.org',
          'https://monad.drpc.org',
          'https://optimism.drpc.org',
          'https://polygon-bor-rpc.publicnode.com',
          'https://polygon.drpc.org',
          'https://rpc-gel.inkonchain.com',
          'https://rpc.hyperliquid.xyz',
          'https://rpc.linea.build',
          'https://rpc.mantle.xyz',
          'https://rpc.monad.xyz',
          'https://rpc.plasma.to',
          'https://rpc.xlayer.tech',
          'https://v12.rysk.finance',
          'https://xlayer.drpc.org',
          'wss://api.hyperliquid.xyz',
          'wss://v12.rysk.finance',
          'wss://api.derive.xyz',
        ],
      },
    }),
  );
  app.use(
    '/api/*',
    cors({
      origin: anyOrigin ? '*' : config.corsOrigins,
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      allowHeaders: ['content-type', 'x-derivewallet', 'x-derivetimestamp', 'x-derivesignature'],
      exposeHeaders: ['retry-after'],
      maxAge: 600,
    }),
  );
  app.use('*', async (c, next) => {
    // access log
    const t0 = performance.now();
    await next();
    c.header('Server-Timing', 'app;dur=' + (performance.now() - t0).toFixed(1));
    if (c.req.path === '/health' || c.req.path === '/ready') return;
    log.info('request', {
      id: c.get('requestId'),
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      ms: Math.round(performance.now() - t0),
    });
  });

  app.get('/health', (c) =>
    c.json({ status: 'ok', uptimeS: Math.round(process.uptime()), caches: cacheStatuses(), sourceDurations }),
  );
  app.get('/ready', (c) => {
    const ready = ratesCache.ready() && !!perpsCache.peek()?.rows?.length;
    c.header('cache-control', 'no-store');
    return c.json({ ready }, ready ? 200 : 503);
  });
  app.route('/api', markets);
  app.route('/api/tenor', tenor);
  app.route('/api/options', options);
  app.route('/api/derive', deriveRelay);

  app.notFound((c) =>
    c.json({ error: { code: 'NOT_FOUND', message: `${c.req.method} ${c.req.path} not found` } }, 404),
  );
  app.onError((e, c) => {
    log.error('unhandled', {
      id: c.get('requestId'),
      path: c.req.path,
      error: errMsg(e),
      stack: e instanceof Error ? e.stack : undefined,
    });
    return c.json({ error: { code: 'INTERNAL', message: 'Something went wrong. Try again.' } }, 500);
  });
  return app;
}
