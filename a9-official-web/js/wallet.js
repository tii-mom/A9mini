// 钱包连接与身份验证（ton_proof）。
//
// 关键约束：
// - 只「显示钱包地址」不等于登录成功；必须拿到与本次 challenge 匹配的 ton_proof 并由 Worker 校验通过。
// - 会话只能落在 __Host-a9_session（HttpOnly）里；前端不保存任何 token、余额或订单凭证。
// - 钱包切换、断开、会话过期都会清空私有视图，避免串号。
import { ENDPOINTS } from './shared/contract.mjs';
import { api, clearPrivateState, site, store } from './api.js';
import { t } from './i18n.js';

const SDK_SRC = './js/vendor/tonconnect-ui.min.js';
const SDK_INTEGRITY = 'sha384-ej0rYqvkb978ljOWDi1iAt5spb5B7sRdf1g8Hii30vS72XLjxoCPCmx5seE7s05g';
const WALLETS_LIST = './assets/tonconnect-wallets-v2.json';

const CHAIN_BY_NETWORK = { mainnet: '-239', testnet: '-3' };

export function expectedChainId() {
  return CHAIN_BY_NETWORK[String(store.config?.data?.network || site.network).toLowerCase()] || '-239';
}

const listeners = new Set();

export const walletState = {
  status: 'idle', // idle | connecting | verifying | verified | error
  address: null,
  walletKey: null,
  network: null,
  session: null,
  error: null,
};

function emit() {
  for (const fn of listeners) {
    try { fn(walletState); } catch { /* listeners must not break each other */ }
  }
}

export function onWalletChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setState(patch) {
  Object.assign(walletState, patch);
  emit();
}

function resetPrivate(reason = null) {
  clearPrivateState();
  setState({ session: null, walletKey: null, status: reason ? 'error' : 'idle', error: reason });
}

let sdkPromise = null;

function loadSdk() {
  if (window.TON_CONNECT_UI?.TonConnectUI) return Promise.resolve(window.TON_CONNECT_UI);
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SDK_SRC;
    script.integrity = SDK_INTEGRITY;
    script.crossOrigin = 'anonymous';
    script.onload = () => resolve(window.TON_CONNECT_UI);
    script.onerror = () => { script.remove(); sdkPromise = null; reject(new Error(t('walletSdkFailed'))); };
    document.head.appendChild(script);
  });
  return sdkPromise;
}

let ui = null;
let proofPayload = null;
let proofExpiresAt = 0;
let lastHandled = null;

function currentTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'DARK' : 'LIGHT';
}

async function ensureProofPayload() {
  if (proofPayload && proofExpiresAt - Math.floor(Date.now() / 1000) > 120) return proofPayload;
  const res = await api.post(ENDPOINTS.tonProofPayload, {});
  proofPayload = res.data?.payload || null;
  proofExpiresAt = Number(res.data?.expiresAt || 0);
  if (!proofPayload) throw new Error('missing wallet proof challenge');
  return proofPayload;
}

function ensureUi() {
  if (ui) return ui;
  const global = window.TON_CONNECT_UI;
  if (!global?.TonConnectUI) throw new Error(t('walletSdkFailed'));
  const manifestUrl = new URL('/tonconnect-manifest.json', site.siteOrigin).href;
  const transport = typeof global.TonConnect === 'function'
    ? { connector: new global.TonConnect({ manifestUrl, walletsListSource: new URL(WALLETS_LIST, location.href).href }) }
    : { manifestUrl };
  ui = new global.TonConnectUI({
    ...transport,
    uiPreferences: { theme: currentTheme() },
    actionsConfiguration: { returnStrategy: 'back', twaReturnUrl: 'https://t.me/A9_TonBot' },
  });
  ui.onStatusChange((wallet) => { void handleStatus(wallet); });
  return ui;
}

async function handleStatus(wallet) {
  if (!wallet?.account?.address) {
    if (walletState.status !== 'idle') resetPrivate();
    return;
  }
  const address = wallet.account.address;
  const chain = String(wallet.account.chain || '');
  const proof = wallet.connectItems?.tonProof?.proof;
  const freshProof = Boolean(proof?.payload && proof.payload === proofPayload);

  if (chain && chain !== expectedChainId()) {
    setState({ status: 'error', error: t('walletNetwork'), address, network: chain });
    return;
  }

  // 同一个钱包 + 已有会话：刷新页面后恢复只读身份，不再重复签名。
  const existing = store.me?.data;
  if (!freshProof && existing?.walletKey && address === existing.walletAddress && walletState.status === 'verified') {
    setState({ address, network: chain });
    return;
  }

  if (!freshProof) {
    // 没有本次 challenge 的证明：绝不把「连上了钱包」当成已登录。
    setState({ status: existing ? 'verified' : 'idle', address, network: chain, error: null });
    return;
  }

  setState({ status: 'verifying', address, network: chain, error: null });
  try {
    const res = await api.post(ENDPOINTS.tonProofVerify, {
      address,
      network: chain,
      publicKey: wallet.account.publicKey || null,
      walletStateInit: wallet.account.walletStateInit || null,
      proof,
    });
    proofPayload = null;
    proofExpiresAt = 0;
    lastHandled = address;
    setState({
      status: 'verified',
      address,
      network: chain,
      walletKey: res.data?.walletKey || null,
      session: res.data || null,
      error: null,
    });
  } catch (e) {
    setState({ status: 'error', error: e?.message || t('walletFailed') });
  }
}

export async function connect() {
  if (walletState.status === 'connecting') return;
  setState({ status: 'connecting', error: null });
  try {
    await loadSdk();
    const widget = ensureUi();
    await ensureProofPayload();
    widget.setConnectRequestParameters?.({ state: 'ready', value: { tonProof: proofPayload } });
    await widget.openModal();
  } catch (e) {
    setState({ status: 'error', error: e?.message || t('walletSdkFailed') });
  }
}

export async function disconnect() {
  try { await api.post(ENDPOINTS.logout, {}); } catch { /* already gone */ }
  try { await ui?.disconnect(); } catch { /* ignore */ }
  proofPayload = null;
  resetPrivate();
}

export async function logoutAll() {
  try { await api.post('/api/auth/logout-all', {}); } catch { /* repeat logout is fine */ }
  try { await ui?.disconnect(); } catch { /* ignore */ }
  proofPayload = null;
  resetPrivate();
}

/** 页面初始化时恢复：先用 200 的会话探针判断，避免把 401 当成控制台错误。 */
export async function restore() {
  try {
    const probe = await api.get(ENDPOINTS.authSession, { retries: 1 });
    if (!probe.data?.authenticated) {
      if (walletState.status !== 'idle') resetPrivate();
      return;
    }
    const res = await api.get(ENDPOINTS.me);
    const me = res.data;
    if (!me?.walletKey) return;
    store.me = { data: me, fetchedAt: res.ts, stale: false, previous: null };
    setState({ status: 'verified', address: me.walletAddress, walletKey: me.walletKey, network: me.network, session: me });
  } catch {
    resetPrivate();
  }
}
