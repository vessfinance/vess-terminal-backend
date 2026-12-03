// Options venues Vess trades in-app: Derive, Aevo, Paradex, Hypercall. Each needs a one-time setup signed by the user's
// wallet that authorizes a browser-held trading key; after that orders are signed locally (no wallet pop-up per order).
//   Derive    — session key (scope: trade options only) via private/set_session_key. Funds: USDC on Ethereum → deposit address.
//   Aevo      — signing key + API key via /register. Funds: USDC on Ethereum → Aevo's L1 bridge.
//   Paradex   — Stark key derived from a wallet signature (re-derived each visit, kept in memory: it can withdraw).
//               Funds: bridged in Paradex's app (Layerswap/Hyperlane).
//   Hypercall — agent key via /approve-agent. Funds: USDC on HyperEVM → Account contract via its Router.
// CallPut, Rysk, Dream, Enhanced: shown/linked, not traded in-app (see OPT_LINKS).
// Pure signing helpers are exported for Node tests: `node optvenues.js` (needs ethers + starknet).
(function (root) {
const E = root.ethers || require('ethers');
const API = root.location ? '' : (process.env.VESS_API || 'http://localhost:3000'); // our server (relays for Derive and Aevo)

// ---------- Derive ----------
const DERIVE = {
  domain: { name: 'Matching', version: '1.0', chainId: 1, verifyingContract: '0xeB8d770ec18DB98Db922E9D83260A585b9F0DeAD' },
  types: { Action: [{ name: 'subaccountId', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'module', type: 'address' }, { name: 'data', type: 'bytes' },
    { name: 'expiry', type: 'uint256' }, { name: 'owner', type: 'address' }, { name: 'signer', type: 'address' }] },
  TRADE: '0xB8D20c2B7a1Ad2EE33Bc50eF10876eD3035b5e7b', SESSION: '0xe330CF64ff6EbF41699aad344Cb21d78db1D2bb6',
  SCOPE_TRADE_OPTION: 6, // trade:orderbook:option (derive-ts auth/scopes.ts)
};
const e18 = x => E.parseUnits(String(+(+x).toFixed(12)), 18);
const deriveNonce = () => String(BigInt(Date.now()) * 1_000_000n + BigInt(Math.floor(Math.random() * 1e6)));
const deriveOrderData = (x, { price, amount, maxFee, subaccountId, isBid }) => E.AbiCoder.defaultAbiCoder().encode(
  ['address', 'uint256', 'int256', 'int256', 'uint256', 'uint256', 'bool'], [x.asset, BigInt(x.subId), e18(price), e18(amount), e18(maxFee), BigInt(subaccountId), isBid]);
const deriveSessionData = (key, expirySec, scopes, subaccountIds = []) => E.AbiCoder.defaultAbiCoder().encode(
  ['address', 'uint256', 'uint256[]', 'uint256[]'], [E.getAddress(key), expirySec, scopes, subaccountIds]);
/** signer: ethers Signer (wallet or session key Wallet) */
async function deriveSignAction(signer, a) {
  return signer.signTypedData(DERIVE.domain, DERIVE.types, { subaccountId: BigInt(a.subaccountId), nonce: BigInt(a.nonce), module: a.module, data: a.data, expiry: BigInt(a.expiry), owner: a.owner, signer: a.signer });
}
async function deriveHeaders(wallet, signer) { const ts = String(Date.now()); return { 'x-derivewallet': wallet, 'x-derivetimestamp': ts, 'x-derivesignature': await signer.signMessage(ts) }; }
async function deriveCall(method, params, headers = {}) {
  const r = await fetch(`${API}/api/derive/${method}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(params) });
  const j = await r.json().catch(() => ({}));
  if (j.result !== undefined) return j.result;
  const e = j.error || {}; throw new Error(`Derive: ${e.message || r.status}${e.data ? ' (' + (typeof e.data === 'string' ? e.data : JSON.stringify(e.data)) + ')' : ''}`);
}

// ---------- Aevo ----------
const AEVO = {
  domain: { name: 'Aevo Mainnet', version: '1', chainId: 1 },
  REGISTER: { Register: [{ name: 'key', type: 'address' }, { name: 'expiry', type: 'uint256' }] },
  SIGNKEY: { SignKey: [{ name: 'account', type: 'address' }] },
  ORDER: { Order: [{ name: 'maker', type: 'address' }, { name: 'isBuy', type: 'bool' }, { name: 'limitPrice', type: 'uint256' }, { name: 'amount', type: 'uint256' },
    { name: 'salt', type: 'uint256' }, { name: 'instrument', type: 'uint256' }, { name: 'timestamp', type: 'uint256' }] },
  L1_BRIDGE: '0x4082C9647c098a6493fb499EaE63b5ce3259c574', L1_USDC: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', L2_USDC: '0x643aaB1618c600229785A5E06E4b2d13946F7a1A',
};
const e6 = x => BigInt(Math.round(+x * 1e6));
async function aevoRegisterBody(wallet, account, signingKey, expiry, domain = AEVO.domain) {
  return { account, signing_key: signingKey.address, expiry: String(expiry),
    account_signature: await wallet.signTypedData(domain, AEVO.REGISTER, { key: signingKey.address, expiry: BigInt(expiry) }),
    signing_key_signature: await signingKey.signTypedData(domain, AEVO.SIGNKEY, { account }) };
}
async function aevoOrderBody(signingKey, account, { instrument, isBuy, price, amount, ioc }, domain = AEVO.domain) {
  const o = { maker: account, isBuy, limitPrice: e6(price), amount: e6(amount), salt: BigInt(Math.floor(Math.random() * 1e10)), instrument: BigInt(instrument), timestamp: BigInt(Math.floor(Date.now() / 1000)) };
  const signature = await signingKey.signTypedData(domain, AEVO.ORDER, o);
  return { maker: account, is_buy: isBuy, instrument: Number(instrument), limit_price: String(o.limitPrice), amount: String(o.amount), salt: String(o.salt), timestamp: String(o.timestamp),
    signature, time_in_force: ioc ? 'IOC' : 'GTC', post_only: false, reduce_only: false };
}
async function aevoCall(method, path, { creds, body, base = `${API}/api/aevo` } = {}) {
  const headers = { 'content-type': 'application/json' }; if (creds) { headers['aevo-key'] = creds.key; headers['aevo-secret'] = creds.secret; }
  const r = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(`Aevo: ${j.error || r.status}`);
  return j;
}

// ---------- Paradex (Starknet) ----------
const PARADEX = { api: 'https://api.prod.paradex.trade/v1', app: 'https://app.paradex.trade' };
let starknetLib = null;
const starknet = async () => starknetLib ||= (root.location ? await import('https://cdn.jsdelivr.net/npm/starknet@8.6.0/+esm') : require('starknet'));
// Stark key from a wallet signature, byte-for-byte as paradex.js key-derivation.ts (grinding r to avoid modulo bias)
async function paradexGrindKey(seedHex) {
  const { ec } = await starknet(), N = ec.starkCurve.CURVE.n, max = (1n << 256n) - ((1n << 256n) % N);
  const bytes = hex => Uint8Array.from({ length: Math.floor(hex.length / 2) }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  for (let i = 0; i < 100000; i++) {
    let ih = i.toString(16); if (ih.length % 2) ih = '0' + ih;
    const d = BigInt(E.sha256(bytes(seedHex + ih)));
    if (d < max) return '0x' + (d % N).toString(16);
  }
  throw new Error('Paradex: could not derive key');
}
const paradexStarkKeyTypedData = l1ChainId => ({ domain: { name: 'Paradex', chainId: Number(l1ChainId), version: '1' }, types: { Constant: [{ name: 'action', type: 'string' }] }, message: { action: 'STARK Key' } });
const SN_DOMAIN = [{ name: 'name', type: 'felt' }, { name: 'chainId', type: 'felt' }, { name: 'version', type: 'felt' }];
const snTyped = (chain, primaryType, fields, message) => ({ domain: { name: 'Paradex', chainId: chain, version: '1' }, primaryType, types: { StarkNetDomain: SN_DOMAIN, [primaryType]: fields.map(n => ({ name: n, type: 'felt' })) }, message });
async function paradexSign(acct, td) {
  const { typedData, ec } = await starknet(), h = typedData.getMessageHash(td, acct.address), s = ec.starkCurve.sign(h, acct.key);
  return JSON.stringify([s.r.toString(), s.s.toString()]);
}
async function paradexConfig(api = PARADEX.api) {
  const c = await (await fetch(`${api}/system/config`)).json(), { shortString } = await starknet();
  return { ...c, chainHex: E.toBeHex(BigInt(shortString.encodeShortString(c.starknet_chain_id))) };
}
/** walletSign(typedData) → 65-byte hex signature from the user's EVM wallet */
async function paradexAccount(walletSign, cfg, api = PARADEX.api) {
  const td = paradexStarkKeyTypedData(cfg.l1_chain_id), [a, b] = [await walletSign(td), await walletSign(td)];
  if (a !== b) throw new Error('Paradex: your wallet signs non-deterministically, so a Paradex key can\'t be derived from it.');
  const key = await paradexGrindKey(a.slice(2, 66)), { ec } = await starknet(), pub = '0x' + BigInt(ec.starkCurve.getStarkKey(key)).toString(16);
  const r = await (await fetch(`${api}/onboarding?account_signer_type=starknet&public_key=${pub}`)).json();
  if (!r.address) throw new Error('Paradex: could not resolve account address');
  return { key, pub, address: r.address };
}
async function paradexOnboard(acct, ethAddress, cfg, api = PARADEX.api) {
  const sig = await paradexSign(acct, snTyped(cfg.chainHex, 'Constant', ['action'], { action: 'Onboarding' }));
  const r = await fetch(`${api}/onboarding`, { method: 'POST', headers: { 'content-type': 'application/json', 'PARADEX-ETHEREUM-ACCOUNT': ethAddress, 'PARADEX-STARKNET-ACCOUNT': acct.address, 'PARADEX-STARKNET-SIGNATURE': sig }, body: JSON.stringify({ public_key: acct.pub }) });
  if (!r.ok) { const j = await r.json().catch(() => ({})); if (!/ALREADY/i.test(j.error || '')) throw new Error(`Paradex onboarding: ${j.message || j.error || r.status}`); }
}
async function paradexJwt(acct, cfg, api = PARADEX.api) {
  const ts = Math.floor(Date.now() / 1000), exp = ts + 1800;
  const sig = await paradexSign(acct, snTyped(cfg.chainHex, 'Request', ['method', 'path', 'body', 'timestamp', 'expiration'], { method: 'POST', path: '/v1/auth', body: '', timestamp: ts, expiration: exp }));
  const r = await fetch(`${api}/auth`, { method: 'POST', headers: { 'PARADEX-STARKNET-ACCOUNT': acct.address, 'PARADEX-STARKNET-SIGNATURE': sig, 'PARADEX-TIMESTAMP': String(ts), 'PARADEX-SIGNATURE-EXPIRATION': String(exp) } });
  const j = await r.json().catch(() => ({})); if (!j.jwt_token) throw new Error(`Paradex auth: ${j.message || j.error || r.status}`);
  return j.jwt_token;
}
const q8 = x => (BigInt(Math.round(+x * 1e8))).toString(); // 8-decimal quantums (paradex-py chain_size/chain_price)
async function paradexOrderBody(acct, cfg, { market, isBuy, size, price, ioc }) {
  const ts = Date.now(), side = isBuy ? 'BUY' : 'SELL';
  const signature = await paradexSign(acct, snTyped(cfg.chainHex, 'Order', ['timestamp', 'market', 'side', 'orderType', 'size', 'price'],
    { timestamp: String(ts), market, side: isBuy ? '1' : '2', orderType: 'LIMIT', size: q8(size), price: q8(price) }));
  return { market, side, type: 'LIMIT', size: String(size), price: String(price), instruction: ioc ? 'IOC' : 'GTC', signature, signature_timestamp: ts };
}

// ---------- Hypercall (HyperEVM) ----------
const HYPERCALL = {
  api: 'https://api.hypercall.xyz', chainId: 999,
  FACTORY: '0x2CeeAC2E032e4cCb05FF744619BfAb8cC75efE1b', ROUTER: '0xF41FF41B6F007dE851ACc9F43Bd2f597Da741E2D', USDC: '0xb88339CB7199b77E23DB6E890353E22632Ba630f',
  types: {
    ApproveAgent: { ApproveAgent: [{ name: 'agent', type: 'address' }, { name: 'nonce', type: 'uint64' }] },
    PlaceOrder: { PlaceOrder: [{ name: 'wallet', type: 'address' }, { name: 'symbol', type: 'string' }, { name: 'side', type: 'string' }, { name: 'size', type: 'string' }, { name: 'price', type: 'string' },
      { name: 'tif', type: 'string' }, { name: 'route', type: 'string' }, { name: 'clientId', type: 'string' }, { name: 'nonce', type: 'uint64' }] },
  },
};
const hcDomain = (chainId = HYPERCALL.chainId) => ({ name: 'Hypercall', version: '1', chainId, verifyingContract: E.ZeroAddress });
async function hcApproveBody(wallet, agent, chainId) { const nonce = Date.now(); return { agent, nonce, signature: await wallet.signTypedData(hcDomain(chainId), HYPERCALL.types.ApproveAgent, { agent, nonce }) }; }
async function hcOrderBody(agent, wallet, { symbol, isBuy, size, price, ioc }, chainId) {
  const m = { wallet, symbol, side: isBuy ? 'Buy' : 'Sell', size: String(size), price: String(price), tif: ioc ? 'ioc' : 'gtc', route: 'best_execution', clientId: 'vess-' + Date.now().toString(36), nonce: Date.now() };
  const signature = await agent.signTypedData(hcDomain(chainId), HYPERCALL.types.PlaceOrder, m);
  return { wallet, symbol, side: m.side, size: m.size, price: m.price, tif: m.tif, route: m.route, client_id: m.clientId, nonce: m.nonce, signature };
}
async function hcCall(method, path, body, base = HYPERCALL.api) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success === false || j.error) throw new Error(`Hypercall: ${j.message || j.error?.message || j.error || r.status}`);
  if (j.status === 'REJECTED') throw new Error(`Hypercall: ${j.reason || 'order rejected'}`);
  return j.data ?? j.result ?? j;
}

const OPTV = { DERIVE, AEVO, PARADEX, HYPERCALL, deriveOrderData, deriveSessionData, deriveSignAction, deriveHeaders, deriveCall, deriveNonce,
  aevoRegisterBody, aevoOrderBody, aevoCall, paradexGrindKey, paradexStarkKeyTypedData, paradexConfig, paradexAccount, paradexOnboard, paradexJwt, paradexOrderBody, paradexSign, snTyped,
  hcApproveBody, hcOrderBody, hcCall, hcDomain, starknet };
if (typeof module !== 'undefined' && module.exports) module.exports = OPTV; else root.OPTV = OPTV;
})(typeof window !== 'undefined' ? window : globalThis);
