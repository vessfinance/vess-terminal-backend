# vess-terminal-backend

Vess: borrow, lend, leverage, fixed rate, PT loops, perps (6 venues), options (5 venues) and swap/bridge across DeFi, from one page.
Every transaction is built and signed in the user's own wallet; the server never holds keys or funds.

- `server/`: TypeScript backend (Hono, Node 22+): market aggregation (rates, perps, options), Tenor / Derive / Aevo relays. See [server/README.md](server/README.md).
- `index.html` + `*.js`: the current single-page frontend, served by the backend in development (a separate Vite app will replace it).
- [FEATURES.md](FEATURES.md): what the product does.

## Run

```bash
npm i          # installs server/ dependencies
npm run dev    # http://localhost:3000 (page + API, reloads on change)
npm test       # backend tests
```

Config: copy `server/.env.example` to `server/.env` (never commit it). Docker: `docker build -f server/Dockerfile -t vess-server .`
