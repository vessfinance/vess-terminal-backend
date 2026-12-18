const features = {
  clearTradingKeys,
  renderKeyControls,
  homeDirty,
  renderHome,
  loadPT,
  renderPT,
  renderFixed,
  renderLend,
  renderPerps,
  renderSwap,
  renderOptions,
  resetSwapWallet,
  restoreFunding,
  restoreWithdrawal,
  renderDeposits,
  walletNetworkChanged,
};
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  if (button.dataset.action === 'connect') connect();
  if (button.dataset.action === 'suggest') useSuggested();
  if (button.dataset.action === 'switch')
    switchChain(Number(button.dataset.chain))
      .then(() => loadPositions())
      .catch((e) => log(userError(e), 'bad'));
});
document.addEventListener(
  'error',
  (e) => {
    if (e.target.matches?.('img[data-token-logo]')) e.target.remove();
  },
  true,
);
migrateKeys();
setInterval(()=>{
  for(const [id,key] of tradingKeys) {
    if(key.exp*1000<=Date.now()) {
      tradingKeys.delete(id);
      renderKeyControls();
    }
  }
},60000);
$('revokeHL').onclick = () => revokeKey('hl');
$('revokeDerive').onclick = () => revokeKey('derive');
window.addEventListener('hashchange', setView);
setView();

['asset', 'amount', 'chain'].forEach((id) => ($(id).oninput = render));
$('collateral').oninput = () => {
  colAuto = false;
  render();
};
// poll only while the tab is visible; the CDN copy changes at most once a minute
renderPositions();
const initialRates = load();
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && load());

void Wallets.resume();
for (const group of [$('hTabs'), $('mSeg')]) {
  for (const b of group.querySelectorAll('button')) b.tabIndex = b.classList.contains('on') ? 0 : -1;
  group.addEventListener('keydown', (event) => {
    const items = [...group.querySelectorAll('button')];
    const i = items.indexOf(event.target);
    const to = {
      ArrowRight: i + 1,
      ArrowDown: i + 1,
      ArrowLeft: i - 1,
      ArrowUp: i - 1,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (i < 0 || to === undefined) return;
    event.preventDefault();
    const next = items[(to + items.length) % items.length];
    next.focus();
    next.click();
  });
}
