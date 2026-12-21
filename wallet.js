// Each connection starts with a user choice. Keep the chosen EIP-1193 provider local to Vess.
const Wallets = (() => {
  const announced = new Map(), dialog = $('walletDialog');
  let session = null, pending = null, version = 0, page = 'wallets';
  let stopRestore;

  function legacyName(p) {
    if (p.isRabby) return 'Rabby Wallet';
    if (p.isCoinbaseWallet) return 'Coinbase Wallet';
    if (p.isBraveWallet) return 'Brave Wallet';
    if (p.isPhantom) return 'Phantom';
    if (p.isTrust || p.isTrustWallet) return 'Trust Wallet';
    if (p.isOKExWallet || p.isOkxWallet) return 'OKX Wallet';
    if (p.isMetaMask) return 'MetaMask';
    return 'Browser wallet';
  }

  function providers() {
    const list = new Map();
    for (const { provider, name } of announced.values()) list.set(provider, name);
    const injected = window.ethereum;
    const legacy = Array.isArray(injected?.providers) && injected.providers.length ? injected.providers : [injected];
    for (const p of legacy) {
      if (typeof p?.request !== 'function' || list.has(p)) continue;
      const label = legacyName(p);
      // The default injected object is often a second wrapper around an announced wallet.
      if (p === injected && [...list.values()].includes(label)) continue;
      list.set(p, label);
    }
    return [...list];
  }

  function heading(title, message) {
    $('walletBack').hidden = page !== 'accounts';
    $('walletTitle').textContent = title;
    $('walletHint').textContent = message;
    $('walletChoices').replaceChildren();
  }
  function choice(label, action, address = false, icon) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = address ? 'wallet-row num' : page === 'wallets' ? 'wallet-row' : 'wallet-more';
    button.textContent = label;
    if (page === 'wallets' && action !== discover) button.dataset.initial = label[0].toUpperCase();
    // Wallets can announce URL-encoded SVGs as well as base64. Only load them as images.
    if (typeof icon === 'string' && icon.length < 100000 && /^data:image\/(?:png|webp|jpeg|svg\+xml)(?:;[^,]*)?,/i.test(icon)) {
      const img = document.createElement('img');
      img.alt = '';
      img.onerror = () => img.remove();
      img.src = icon;
      button.prepend(img);
    }
    button.onclick = action;
    $('walletChoices').append(button);
  }
  function showWallets(message) {
    page = 'wallets';
    const list = providers();
    heading('Connect wallet', message || (list.length ? '' :
      'No wallets detected. Enable a wallet extension or open Vess in your wallet’s browser.'));
    list.forEach(([provider, name], i) => {
      const duplicate = list.some(([other, label]) => other !== provider && name === label);
      choice(duplicate ? name + ' · ' + (i + 1) : name, () => request(provider, name),false,[...announced.values()].find(x=>x.provider===provider)?.icon);
    });
    if (!list.length) choice('Check again', discover);
  }
  function discover() {
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    showWallets();
  }
  window.addEventListener('eip6963:announceProvider', ({ detail }) => {
    const { info, provider } = detail || {};
    if (typeof provider?.request !== 'function' || !info?.uuid || typeof info.name !== 'string' || !info.name.trim()) return;
    if (announced.has(info.uuid)) return;
    announced.set(info.uuid, { provider, icon:info.icon, rdns:info.rdns, name: info.name.trim().slice(0, 64) });
    if (pending && page === 'wallets') showWallets();
  });
  window.dispatchEvent(new Event('eip6963:requestProvider'));

  function finish() {
    ++version;
    const done = pending;
    pending = null;
    dialog.close();
    done?.resolve();
    if (!session) void resume();
  }
  function open() {
    if (pending) return pending.promise;
    stopRestore?.();
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    pending = { promise, resolve };
    discover();
    dialog.showModal();
    return promise;
  }
  $('walletCancel').onclick = finish;
  $('walletBack').onclick = () => showWallets();
  dialog.oncancel = e => { e.preventDefault(); finish(); };

  const addresses = values => [...new Set(values.filter(ethers.isAddress).map(a => ethers.getAddress(a)))];
  function chooseAccount(provider, name, accounts, manual = false) {
    page = 'accounts';
    heading(name, manual ? 'Switch accounts in your wallet, then refresh this list.' : 'Choose an account');
    for (const address of accounts) choice(address, () => request(provider, name, 'select', address), true);
    choice(manual ? 'Refresh accounts' : 'Choose another account', () => request(provider, name, manual ? 'refresh' : 'permissions'));
  }

  async function request(provider, name, mode = 'connect', selected) {
    if (!pending || page === 'request') return;
    const id = ++version;
    page = 'request';
    heading(name, 'Waiting for your wallet…');
    let owner;
    try {
      let manual = mode === 'refresh';
      if (mode === 'permissions') {
        try { await provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] }); }
        catch (error) {
          if (![4200, -32601].includes(error.code) && !/unsupported|not supported|not implemented|method not found/i.test(error.message)) throw error;
          manual = true;
        }
      }
      if (version !== id) return;
      let accounts = addresses(await provider.request({ method: 'eth_accounts' }));
      if (version !== id) return;
      const alreadyShared = accounts.length > 0;
      if (!alreadyShared && mode === 'connect') {
        accounts = addresses(await provider.request({ method: 'eth_requestAccounts' }));
      }
      if (version !== id) return;
      if (manual || (!selected && (alreadyShared || accounts.length > 1))) return chooseAccount(provider, name, accounts, manual);
      if (!accounts.length || (selected && !accounts.includes(selected))) throw Error('Accounts changed. Select your wallet again.');
      owner = selected || accounts[0];
      if (FORK) await switchChain(1, provider);
      if (version !== id) return;
      bind(provider, accounts);
      remember(provider, owner);
    } catch (error) {
      if (version !== id) return;
      return showWallets(error.code === 4001 ? 'Connection cancelled. Choose a wallet to try again.' :
        error.code === -32002 ? 'A request is already open. Check your wallet.' : error.shortMessage || error.message);
    }
    finish();
    setWalletAccount(owner);
  }

  function unbind() {
    const old = session;
    session = null;
    if (old) for (const [event, listener] of Object.entries(old.handlers)) old.provider.removeListener?.(event, listener);
    return old?.provider;
  }
  function bind(provider, accounts) {
    unbind();
    const current = { provider, accounts, handlers: {} };
    session = current;
    current.handlers = {
      accountsChanged(values) {
        if (session !== current) return;
        const next = addresses(values);
        if (!next.length) return pause();
        const changed = next[0] !== current.accounts[0] || !next.includes(account);
        current.accounts = next;
        if (changed && account !== next[0]) {
          remember(provider, next[0]);
          setWalletAccount(next[0]);
        }
      },
      chainChanged() {
        if (session !== current || !account) return;
        features.walletNetworkChanged?.();
        void loadPositions();
      },
      disconnect() { if (session === current) pause(); },
    };
    for (const [event, listener] of Object.entries(current.handlers)) provider.on?.(event, listener);
  }
  // Announcement UUIDs and the default injected provider can change on reload.
  function walletKey(provider) {
    const entry = [...announced.values()].find(x => x.provider === provider);
    if (entry?.rdns) return 'rdns:' + entry.rdns;
    return entry ? 'name:' + entry.name : 'legacy:' + legacyName(provider);
  }
  function remember(provider, owner) {
    const saved = owner && JSON.stringify({ key: walletKey(provider), owner });
    try {
      if (saved) localStorage.setItem('vess-wallet', saved);
      else localStorage.removeItem('vess-wallet');
    } catch {
      if (saved) {
        try { sessionStorage.setItem('vess-wallet', saved); } catch { /* Storage is optional. */ }
        return;
      }
    }
    try { sessionStorage.removeItem('vess-wallet'); } catch { /* Old tab-only preference. */ }
  }
  function resume() {
    if (FORK || pending || session || account || stopRestore) return;
    let saved;
    try { saved = localStorage.getItem('vess-wallet'); } catch { /* Try tab storage. */ }
    try {
      saved = JSON.parse(saved || sessionStorage.getItem('vess-wallet'));
    } catch { return; }
    if (!saved || !ethers.isAddress(saved.owner)) return;
    const owner = ethers.getAddress(saved.owner);
    const key = saved.key || (saved.rdns && 'rdns:' + saved.rdns);
    if (!key) return;
    const match = () => {
      const matches = providers().filter(([provider]) => walletKey(provider) === key);
      return matches.length === 1 ? matches[0][0] : null;
    };

    // Some extensions inject late or briefly return an empty list while starting.
    const delays = [250, 750, 1500, 3000];
    let timer, candidate, attempt = 0, stopped = false, readId = 0;
    function stop() {
      stopped = true;
      clearTimeout(timer);
      candidate?.removeListener?.('accountsChanged', retry);
      candidate?.removeListener?.('connect', retry);
      window.removeEventListener('eip6963:announceProvider', onInjection);
      window.removeEventListener('ethereum#initialized', onInjection);
      stopRestore = null;
    }
    function onInjection() {
      if (!candidate && match()) {
        clearTimeout(timer);
        void retry();
      }
    }
    async function retry() {
      if (stopped) return;
      const id = ++readId;
      clearTimeout(timer);
      const provider = match();
      if (provider) {
        if (!candidate) {
          attempt = 0;
          candidate = provider;
          candidate.on?.('accountsChanged', retry);
          candidate.on?.('connect', retry);
        }
        let accounts = [];
        try {
          accounts = addresses(await provider.request({ method: 'eth_accounts' }));
        } catch { /* The provider may still be initializing. Never request permission here. */ }
        if (stopped || id !== readId || match() !== provider) return;
        if (accounts.includes(owner)) {
          stop();
          remember(provider, owner);
          bind(provider, accounts);
          setWalletAccount(owner);
          return;
        }
      }
      if (attempt < delays.length) timer = setTimeout(retry, delays[attempt++]);
    }
    stopRestore = stop;
    window.addEventListener('eip6963:announceProvider', onInjection);
    window.addEventListener('ethereum#initialized', onInjection);
    return retry();
  }
  function clear() {
    stopRestore?.();
    const provider = unbind();
    setWalletAccount(null);
    return provider;
  }
  // A lock or dropped connection ends access, but the user can unlock the same wallet later.
  function pause() {
    clear();
    void resume();
  }
  window.addEventListener('storage', event => {
    if (event.key === 'vess-wallet' && event.newValue === null) clear();
  });
  async function disconnect() {
    remember(null, null);
    const provider = clear();
    log('Wallet disconnected.');
    try { await provider?.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] }); }
    catch { /* Vess stays disconnected even if the wallet retains site permissions. */ }
  }
  function provider() {
    if (!session) throw Error('Connect a wallet first.');
    return session.provider;
  }
  return { open, disconnect, provider, resume };
})();

function walletProvider() { return Wallets.provider(); }
function connect() { return account ? Promise.resolve() : Wallets.open(); }
function disconnect() { return Wallets.disconnect(); }
async function signer() {
  const owner = account, provider = walletProvider();
  const users = await provider.request({ method: 'eth_accounts' });
  if (!owner || !users.some(a => same(a, owner))) throw Error('Wallet changed. Reconnect before signing.');
  const wallet = await new ethers.BrowserProvider(provider).getSigner(owner);
  if (owner !== account || provider !== walletProvider()) throw Error('Wallet changed. Review the action again.');
  return wallet;
}

let walletRevision = 0;
// Update both wallet indicators before any market, transfer or balance reads.
function renderWalletIdentity(owner) {
  const label = owner && owner.slice(0, 6) + '…' + owner.slice(-4);
  $('connect').textContent = label || 'Connect wallet';
  $('connect').classList.toggle('connected', !!owner);
  $('disconnect').hidden=!owner;
  $('connect').disabled=!!owner;
  $('connect').title = owner ? owner : 'Choose a browser wallet';
  $('walletChain').hidden = true;
  $('hWallet').classList.toggle('on', !!owner);
  $('hWallet').replaceChildren(document.createElement('i'), label || 'No wallet');
  $('hWallet').title = owner || '';
  $('homeView').classList.toggle('has-wallet', !!owner);
  $('activity').hidden = $('hIdeas').hidden = $('hNote').hidden = true;
  $('log').replaceChildren();
  $('hMatches').replaceChildren();
  $('hWelcome').hidden = !!owner;
  $('hPortfolio').hidden = !owner;
  $('hRefresh').hidden = !owner;
  $('hRefresh').disabled = false;
  $('hBalanceState').hidden = false;
  $('hBalanceState').textContent = owner ? 'Checking token balances…' : 'Connect a wallet to view your tokens.';
  for (const id of ['hPortfolio', 'hRewards', 'hState', 'hNote', 'hBalances', 'hTokTotal', 'hExchanges', 'hExchangeTotal', 'hTabs', 'hRows']) {
    $(id).replaceChildren();
  }
}

async function refreshWalletView(refresh) {
  try { await refresh(); }
  catch (error) { console.error('Wallet update failed in ' + refresh.name, error); }
}

function setWalletAccount(owner) {
  if (account && account!==owner) features.clearTradingKeys?.(account);
  ++walletRevision;
  account = owner;
  renderWalletIdentity(owner);
  features.renderKeyControls?.();
  walletChainId = null;
  positions = [];
  if (typeof deposits !== 'undefined') deposits = [];
  if (typeof ptS !== 'undefined') { ptS.positions = []; ptS.wallet = []; }
  if (typeof fx !== 'undefined') { fx.positions = []; fx.failed=[]; fx.posFor = null; fx.posBusy = false; }
  if (typeof op !== 'undefined') { op.pos = []; op.posFor = null; }
  if (typeof pp !== 'undefined') Object.assign(pp, { sync: null, st: null, dst: {}, orders: [], fills: [], userFor: null, agentOk: false, approved: 0,
    levSet: {}, unified: false, spotUsdc: 0, fee: 0.00045, pool: { pos: [], pending: [], at: 0, usdc: null } });
  features.resetSwapWallet?.();
  // A failed transfer restore or market renderer must not block the other views.
  for (const refresh of [features.renderHome, features.restoreFunding, features.restoreWithdrawal, renderPositions,
    features.renderDeposits, features.renderSwap, features.renderOptions, features.renderFixed, features.renderPT, features.renderPerps]) {
    if (refresh) void refreshWalletView(refresh);
  }
  if (owner) {
    void loadPositions();
    if (document.body.dataset.view === 'perps') void tick();
  }
}
