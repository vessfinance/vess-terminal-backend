import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { config } from '../config.js';

// One module scope for the UI. Only the public entry points below are routable.
const sources = [
  'runtime',
  'contracts',
  'safety',
  'transactions',
  'sessions',
  'lev',
  'repay-code',
  'repay',
  'app',
  'wallet',
  'lend',
  'hl',
  'venues',
  'perps',
  'swap',
  'funding',
  'pt',
  'fixed',
  'optvenues',
  'rysk',
  'options',
  'withdraw',
  'merkl',
  'portfolio',
  'home',
  'bootstrap',
];
export function frontend(root: string) {
  const app = new Hono();
  function asset(url: string, type: string, files: string[]) {
    function build() {
      const content =
        files.length === 1
          ? readFileSync(files[0]!)
          : Buffer.from(files.map((file) => readFileSync(file, 'utf8')).join('\n;\n'));
      const etag = 'W/"' + createHash('sha256').update(content).digest('hex') + '"';
      const modified = new Date(Math.max(...files.map((file) => statSync(file).mtimeMs))).toUTCString();
      return { content, etag, modified };
    }
    const cached = config.NODE_ENV === 'production' ? build() : null;
    app.get(url, (c) => {
      const { content, etag, modified } = cached ?? build();
      c.header('Cache-Control', 'public, no-cache');
      c.header('ETag', etag);
      c.header('Last-Modified', modified);
      c.header('Vary', 'Accept-Encoding');
      const tag = c.req.header('if-none-match');
      if (tag ? tag.split(/,\s*/).includes(etag) : c.req.header('if-modified-since') === modified)
        return c.body(null, 304);
      c.header('Content-Type', type);
      return c.body(new Uint8Array(content));
    });
  }
  for (const url of ['/', '/index.html']) asset(url, 'text/html; charset=utf-8', [join(root, 'index.html')]);
  asset('/app.css', 'text/css; charset=utf-8', [join(root, 'app.css')]);
  for (const name of ['coin-usdc.png', 'coin-eth.png', 'coin-fluid.png', 'vess-logo.jpg'])
    asset('/' + name, name.endsWith('jpg') ? 'image/jpeg' : 'image/png', [join(root, name)]);
  const js = 'text/javascript; charset=utf-8';
  for (const [name, path] of Object.entries({
    'ethers.js': 'ethers/dist/ethers.umd.min.js',
    'charts.js': 'lightweight-charts/dist/lightweight-charts.standalone.production.js',
  })) {
    const vendor = join(process.cwd(), 'vendor', name);
    asset('/' + name, js, [existsSync(vendor) ? vendor : join(process.cwd(), 'node_modules', path)]);
  }
  asset(
    '/vess.js',
    js,
    sources.map((name) => join(root, name + '.js')),
  );
  return app;
}
