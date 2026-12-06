/**
 * TON Connect 2.0 接入层
 *
 * 真实模式：SDK / manifest 缺失时给出明确提示与重试入口，绝不伪造钱包或交易结果。
 * 演示模式：保留原有沙盒回退（模拟地址、模拟广播结果），并在界面明确标识为 DEMO。
 * 合约版本交付前，真实模式不开放任何资金写入。
 */

import { store } from './store.js';
import { config } from './config.js';
import { loadDemoModule } from './demo-loader.js';
import { A9Haptic, isTelegramEnvironment, walletReturnStartParam } from './tma.js';
import { escapeHtml, showToast, copyText, openModal, closeModal } from './components.js';
import { icon } from './icons.js';
import { L } from './i18n.js';
import { renderWalletGuideSteps } from './quest/onboarding.js';
import {
  buildV15StakeTx,
  buildV15ClaimTx,
  buildV17EarlyExitTx,
  buildV15PresaleTx,
  buildDualA9MarketTransferTx,
  buildA9FusionFeeTx,
  parseTonAddress,
  formatTonAddress,
} from './v15-tx.js';
import { fetchPresaleOrders, fetchMe, requestTonProofPayload, submitTonProof, logoutWalletSession, setWalletSession, getWalletSession, reviewWalletTransaction } from './data.js';
import { openTxRiskConfirmModal, pendingTxManager } from './tx-ux.js';

const proofFlowEnabled = () => !config.isDemo;
/** 真实模式且生产配置已显式开启实盘资金总闸。 */
const liveFundsReady = () => !config.isDemo && config.liveFundsEnabled === true;

const bridgeConnectionKey = 'ton-connect-storage_bridge-connection';

function securePairingStorage(key) {
  const tg = window.Telegram?.WebApp;
  if (key !== bridgeConnectionKey || !tg?.initData || !tg.isVersionAtLeast?.('9.0')) return null;
  return tg.SecureStorage;
}

function pairingOperation(storage, method, ...args) {
  const key = `a9_pairing_${config.network}_${window.location.host}`.replace(/[^a-zA-Z0-9_-]/g, '_');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Wallet pairing storage unavailable')), 3000);
    storage[method](key, ...args, (error, value) => {
      clearTimeout(timer);
      if (error) reject(new Error('Wallet pairing storage unavailable'));
      else resolve(value);
    });
  });
}

const bridgeStorage = {
  async getItem(key) {
    const local = sessionStorage.getItem(key);
    const secure = securePairingStorage(key);
    if (!secure) return local;
    if (local) {
      await pairingOperation(secure, 'setItem', local);
      sessionStorage.removeItem(key);
      return local;
    }
    return pairingOperation(secure, 'getItem');
  },
  async setItem(key, value) {
    const secure = securePairingStorage(key);
    if (!secure) return sessionStorage.setItem(key, value);
    await pairingOperation(secure, 'setItem', value);
    sessionStorage.removeItem(key);
  },
  async removeItem(key) {
    sessionStorage.removeItem(key);
    const secure = securePairingStorage(key);
    if (secure) await pairingOperation(secure, 'removeItem');
  },
};

const presalePayment = Symbol('presale');

export function canonicalWalletKey(addr) {
  const s = String(addr || '').trim();
  if (!s) return '';
  try {
    const p = parseTonAddress(s);
    const hex = Array.from(p.hash, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${p.workchain}:${hex}`;
  } catch (_) {
    return s;
  }
}

export function walletDisplayAddress(address, chain) {
  if (!address) return '';
  // Use the wallet's actual network; unknown or invalid inputs stay unchanged.
  if (chain !== '-3' && chain !== '-239') return String(address);
  try { return formatTonAddress(address, { testnet: chain === '-3' }); }
  catch { return String(address); }
}

export const LIVE_READONLY_REASON = '当前真实模式处于只读验收阶段，资金交易与钱包签名入口暂未开放（支持连接钱包与只读查询）。';

function getLiveReadonlyReason() {
  return L(
    LIVE_READONLY_REASON,
    'Live mode is currently read-only; wallet connection and queries work, while on-chain fund signing is disabled.'
  );
}

const PRODUCTION_BOT_HANDLE = 'A9_TonBot';

/** 归一化 Telegram Bot 句柄；非法输入返回空串。 */
function normalizeBotHandle(raw) {
  const s = String(raw || '').replace(/^@+/, '').trim();
  return /^[A-Za-z0-9_]{5,64}$/.test(s) ? s : '';
}

function isProductionBotHandle(raw) {
  return normalizeBotHandle(raw).toLowerCase() === PRODUCTION_BOT_HANDLE.toLowerCase();
}

/**
 * 钱包回跳（twaReturnUrl）使用的 Bot 句柄：
 * - 依次尝试受信任部署配置注入的句柄、服务端 /api/config 下发的句柄；
 * - 测试网一律拒绝归一化后大小写不敏感的正式 Bot 句柄（无论来自注入还是服务端），
 *   也不允许在缺少有效句柄时回落到正式 Bot；主网保留既有默认行为。
 */
function resolveReturnBotHandle() {
  const networks = [config.network, store.state.round?.protocolConfig?.network]
    .map((network) => String(network || '').trim().toLowerCase());
  const isTestnet = networks.includes('testnet');
  const isMainnet = !isTestnet && networks.includes('mainnet');
  const sources = [
    window.__A9_CONFIG__?.botHandle || window.__A9_CONFIG__?.tgBotHandle,
    store.state.round?.protocolConfig?.botHandle || store.state.round?.protocolConfig?.tgBotHandle,
  ];
  for (const source of sources) {
    const handle = normalizeBotHandle(source);
    if (!handle) continue;
    if (!isMainnet && isProductionBotHandle(handle)) continue;
    return handle;
  }
  return isMainnet ? PRODUCTION_BOT_HANDLE : '';
}

/**
 * 钱包确认后的回跳入口：
 * - 必须带 startapp=tonconnect 才会打开 Bot 的 Main Mini App；裸 https://t.me/<bot>
 *   只会落回 Bot 聊天页（真机验收 F-01）。
 * - 返回 null 表示当前网络没有可信入口（测试网缺句柄 / 句柄非法），调用方必须显式失败，
 *   绝不静默回落到正式 Bot。
 */
export function resolveReturnEntry() {
  if (!isTelegramEnvironment()) return { actions: { returnStrategy: 'back' } };
  const handle = resolveReturnBotHandle();
  if (!handle) return null;
  const startParam = walletReturnStartParam(window.location.hash);
  // External wallets may send HTTPS callbacks to the default browser.
  const platform = String(window.Telegram?.WebApp?.platform || '').toLowerCase();
  const userAgent = String(globalThis.navigator?.userAgent || '');
  const isIOS = platform === 'ios' || /iPhone|iPad|iPod/i.test(userAgent);
  const nativeTelegram = isIOS || platform === 'macos' || platform === 'tdesktop';
  const url = nativeTelegram
    ? `tg://resolve?domain=${handle}&startapp=${startParam}`
    : `https://t.me/${handle}?startapp=${startParam}`;
  // A desktop wallet should return to the existing Mini App window. Opening
  // the bot's resolve URL again can bring its chat to the foreground.
  const returnStrategy = ['macos', 'tdesktop'].includes(platform) ? 'back' : url;
  return { handle, url, actions: { returnStrategy, twaReturnUrl: url } };
}

/** 钱包 App 回跳时 Telegram 透传的 start_param：保留旧有裸 tonconnect，兼容 tonconnect-… / tonconnect_… / tc_ret。 */
const RETURN_START_PARAM_RE = /^(?:tonconnect(?:[-_]|$)|tc_ret(?:_|$))/i;

function createFundsDisabledError(reason = null) {
  const err = new Error(reason || getLiveReadonlyReason());
  err.code = 'LIVE_FUNDS_DISABLED';
  return err;
}

function invalidPaymentIntent() {
  const err = new Error(L('付款信息已变化，请重新获取', 'Payment details changed; refresh the intent'));
  err.code = 'LIVE_INTENT_MISMATCH';
  return err;
}

class A9TonConnect {
  constructor() {
    this.ui = null;
    this.sdkReady = false;
    this.sdkLoading = false;
    this.lastError = null;
    this._onChanged = null;
    this._onSessionChanged = null;
    this._proofPayload = null;
    this._proofExpiresAtSec = 0;
    this._proofRequest = null;
    this.returnEntry = null;
    this.returnEntryError = null;
    this._modalSeq = 0;
    this._walletRevision = 0;
    this._walletStatusTask = Promise.resolve();
  }

  syncTheme(mode) {
    if (!this.ui) return;
    try {
      this.ui.uiOptions = { uiPreferences: { theme: mode === 'dark' ? 'DARK' : 'LIGHT' } };
    } catch (_) {}
  }

  getExpectedNetwork() {
    const raw = String(store.state.round?.protocolConfig?.network || config.network || '').trim().toLowerCase();
    if (raw === 'mainnet' || raw === 'testnet') return raw;
    return null;
  }

  getExpectedChainId() {
    const net = this.getExpectedNetwork();
    if (net === 'mainnet') return '-239';
    if (net === 'testnet') return '-3';
    return null;
  }

  /**
   * 钱包确认回跳入口守卫：测试网缺句柄/句柄非法时阻断唤起钱包，
   * 避免确认后落在 Bot 聊天页或误入正式 Bot。
   */
  assertReturnEntryReady() {
    this.returnEntry = resolveReturnEntry();
    this.returnEntryError = this.returnEntry ? null : 'WALLET_RETURN_ENTRY_MISSING';
    if (config.isDemo || this.returnEntry) {
      if (this.ui && this.returnEntry) this.ui.uiOptions = { actionsConfiguration: this.returnEntry.actions };
      return true;
    }
    const err = new Error(L('测试网钱包回跳入口未配置：请为测试 Bot 配置 Main Mini App 或注入有效 botHandle 后重试', 'Testnet wallet return entry is not configured; configure the test bot Main Mini App or inject a valid botHandle and retry'));
    err.code = 'WALLET_RETURN_ENTRY_MISSING';
    throw err;
  }

  /**
   * 实盘签名前前置守卫：校验实盘总闸、连接态、钱包网络（防错链签名）以及服务端钱包会话。
   */
  async assertWalletReadyForLiveTx() {
    if (config.isDemo) return true;
    if (!liveFundsReady()) {
      throw createFundsDisabledError();
    }
    if (!this.sdkReady || !this.ui || typeof this.ui.sendTransaction !== 'function') {
      const err = new Error(L('TON Connect SDK 尚未就绪，请先刷新或重试加载钱包组件', 'TON Connect SDK is not ready; please refresh and retry'));
      err.code = 'WALLET_SDK_NOT_READY';
      throw err;
    }
    const u = store.state.user;
    if (!u.connected || !u.address) {
      const err = new Error(L('请先连接非托管 TON 钱包后再发起交易签名', 'Please connect a non-custodial TON wallet before signing'));
      err.code = 'WALLET_NOT_CONNECTED';
      throw err;
    }
    const expectedChain = this.getExpectedChainId();
    const walletChain = String(this.ui?.wallet?.account?.chain || u.walletChain || '').trim();
    if (!expectedChain || !walletChain || walletChain !== expectedChain) {
      const wantLabel = expectedChain === '-239'
        ? L('TON 主网 (-239)', 'TON Mainnet (-239)')
        : expectedChain === '-3'
          ? L('TON 测试网 (-3)', 'TON Testnet (-3)')
          : L('已配置协议网络', 'configured protocol network');
      const gotLabel = walletChain || L('未知网络', 'unknown');
      const err = new Error(L(`当前钱包网络 (${gotLabel}) 与协议网络不匹配，请切换至 ${wantLabel} 后重试`, `Wallet network (${gotLabel}) mismatches protocol; switch to ${wantLabel} and retry`));
      err.code = 'WRONG_WALLET_NETWORK';
      throw err;
    }
    const wallet = this.ui.wallet?.account;
    const revision = this._walletRevision;
    if (!getWalletSession()) {
      const err = new Error(L('请重新验证钱包归属', 'Verify your wallet again'));
      err.code = 'WALLET_NOT_VERIFIED';
      throw err;
    }
    const me = await fetchMe({ fresh: true });
    if (!me) {
      this._applyVerifiedSession(null);
      const err = new Error(L('钱包登录已失效，请重新验证', 'Wallet session expired. Verify again.'));
      err.code = 'WALLET_NOT_VERIFIED';
      throw err;
    }
    const currentAccount = this.ui?.wallet?.account || { address: store.state.user.address, chain: store.state.user.walletChain };
    if (revision !== this._walletRevision || !this._sessionMatches(me, wallet || { address: u.address, chain: walletChain }) || !this._sessionMatches(me, currentAccount)) {
      const err = new Error(L('当前钱包和登录会话不一致，请重新验证', 'Connected wallet differs from the verified session'));
      err.code = 'WALLET_MISMATCH';
      throw err;
    }
    return true;
  }

  async ensureSdk() {
    if (config.isDemo || this.sdkReady) return;
    this.sdkLoading = true;
    try {
      if (!window.TON_CONNECT_UI?.TonConnectUI) {
        if (!this.sdkLoad) this.lastError = null;
        this.sdkLoad ||= new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = new URL('./vendor/tonconnect-ui.min.js', import.meta.url).href;
          script.integrity = 'sha384-T5VEeF3nBjiUk8YnIIC6snJ0Ydn/DYAxYNyzsPiMaSanNX+t46puUUl7i+cNa4Fd';
          script.crossOrigin = 'anonymous';
          script.onload = resolve;
          script.onerror = () => { script.remove(); reject(new Error(L('钱包组件加载失败，请检查网络后重试', 'Failed to load wallet component; check network and retry'))); };
          document.head.appendChild(script);
        });
        try { await this.sdkLoad; }
        catch (error) { this.sdkLoad = null; this.lastError = error.message; return; }
      }
      if (!this.sdkReady) this.init();
    } finally {
      this.sdkLoading = false;
    }
  }

  restoreOnStartup(onChanged, onSessionChanged) {
    this._onChanged = onChanged || null;
    this._onSessionChanged = onSessionChanged || null;
    if (config.isDemo) return;
    if (window.TON_CONNECT_UI?.TonConnectUI) { this.init(); return; }
    let session = false;
    try { session = Boolean(sessionStorage.getItem('ton-connect-storage_bridge-connection')); } catch {}
    const startParam = window.Telegram?.WebApp?.initDataUnsafe?.start_param || new URLSearchParams(window.location.search).get('startapp');
    if (
      session ||
      RETURN_START_PARAM_RE.test(startParam || '') ||
      /[?&#](?:tgWebAppStartParam=)?(?:tonconnect|tc|tc_ret|ret|tonConnectReturn)(?:[-_=]|&|$)/i.test(window.location.href)
    ) {
      void this.ensureSdk();
    } else if (isTelegramEnvironment()) {
      const restorePairing = async () => {
        if (!securePairingStorage(bridgeConnectionKey)) return;
        try {
          if (await bridgeStorage.getItem(bridgeConnectionKey)) await this.ensureSdk();
        } catch {
          this.lastError = L('无法读取钱包配对，请重新连接', 'Cannot restore the wallet pairing. Please reconnect.');
        }
      };
      if (window.Telegram?.WebApp) void restorePairing();
      else window.addEventListener?.('a9:telegram-ready', restorePairing, { once: true });
    }
  }

  init() {
    try {
      const globalSDK = window.TON_CONNECT_UI;
      if (globalSDK && globalSDK.TonConnectUI) {
        const manifestUrl = new URL('/tonconnect-manifest.json', window.location.origin).href;
        const isDark = document.documentElement.dataset.theme === 'dark';
        const returnEntry = resolveReturnEntry();
        this.returnEntry = returnEntry;
        this.returnEntryError = returnEntry ? null : 'WALLET_RETURN_ENTRY_MISSING';
        const walletsListSource = new URL('/assets/tonconnect-wallets-v2.json', window.location.origin).href;
        const transport = typeof globalSDK.TonConnect === 'function'
          ? { connector: new globalSDK.TonConnect({ manifestUrl, storage: bridgeStorage, walletsListSource }) }
          : { manifestUrl, walletsListSource };
        this.ui = new globalSDK.TonConnectUI({
          ...transport,
          uiPreferences: { theme: isDark ? 'DARK' : 'LIGHT' },
          actionsConfiguration: returnEntry?.actions || { returnStrategy: 'none' },
        });
        this.sdkReady = true;

        this.ui.onStatusChange((wallet) => {
          const revision = ++this._walletRevision;
          const previous = store.state.user;
          const changed = !wallet?.account || !this._sessionMatches(getWalletSession(), wallet.account);
          if (changed) this._applyVerifiedSession(null);
          const previousWallet = previous.address
            ? { address: previous.address, chain: previous.walletChain }
            : null;
          this._walletStatusTask = this._walletStatusTask
            .catch(() => {})
            .then(() => this._handleWalletStatus(wallet, previousWallet, revision));
          return this._walletStatusTask;
        });
      } else {
        this.lastError = L('钱包组件未加载，请检查网络后重试', 'Wallet component not loaded; please check network and retry');
      }
    } catch (e) {
      this.sdkReady = false;
      this.lastError = e?.message || L('钱包初始化失败，请重试', 'Wallet initialization failed; please retry');
    }
  }

  _sessionMatches(session, account) {
    return Boolean(session?.walletKey && account?.address
      && canonicalWalletKey(account.address) === session.walletKey
      && String(account.chain) === String(session.network)
      && String(account.chain) === this.getExpectedChainId());
  }

  _applyVerifiedSession(session, state = 'unverified') {
    setWalletSession(session);
    store.update(s => {
      s.user.walletVerified = Boolean(session);
      s.user.walletVerificationState = state;
      s.user.serverBoundWallet = session?.walletAddress || null;
      s.user.referralCode = session?.referralCode || null;
    });
  }

  async _handleWalletStatus(wallet, previous, revision) {
    if (revision !== this._walletRevision) return;
    const account = wallet?.account;
    const address = account?.address || null;
    const chain = account?.chain ? String(account.chain) : null;
    const display = address ? walletDisplayAddress(address, chain) : null;
    const changed = previous && (!account || canonicalWalletKey(previous.address) !== canonicalWalletKey(address) || previous.chain !== chain);
    store.update(s => {
      s.user.connected = Boolean(address);
      s.user.address = address;
      s.user.shortAddress = display ? `${display.slice(0, 6)}...${display.slice(-6)}` : null;
      s.user.walletChain = chain;
    });
    try {
      const proof = wallet?.connectItems?.tonProof?.proof;
      const fresh = Boolean(proof?.payload && proof.payload === this._proofPayload);
      if (!address || (changed && !fresh)) await logoutWalletSession();
      if (!address || revision !== this._walletRevision) return;
      if (chain !== this.getExpectedChainId()) {
        if (chain) await logoutWalletSession();
        showToast(L('钱包网络与当前应用不一致，请切换网络后重连', 'Wallet network does not match this app'), 'error');
        return;
      }
      const session = fresh
        ? await submitTonProof({
            address, network: chain, publicKey: account.publicKey, walletStateInit: account.walletStateInit, proof,
          })
        : await fetchMe();
      if (revision !== this._walletRevision) return;
      if (this._sessionMatches(session, account)) {
        this._applyVerifiedSession(session, fresh ? 'fresh_proof' : 'restored_binding');
        this._onSessionChanged?.();
        if (fresh) showToast(L('钱包归属已验证', 'Wallet verified'));
      } else {
        if (session) await logoutWalletSession();
        showToast(L('请在钱包面板验证钱包归属', 'Verify your wallet in the wallet panel'), 'amber');
      }
    } catch (error) {
      if (revision === this._walletRevision) {
        this._applyVerifiedSession(null);
        showToast(L(`钱包验证未完成：${error.message}`, `Wallet verification incomplete: ${error.message}`), 'error');
      }
    } finally {
      if (wallet?.connectItems?.tonProof?.proof?.payload === this._proofPayload) {
        this._proofPayload = null;
        this._proofExpiresAtSec = 0;
      }
      if (revision === this._walletRevision) this._onChanged?.();
    }
  }

  async _prepareProofPayload() {
    if (!this.ui || !proofFlowEnabled() || typeof this.ui.setConnectRequestParameters !== 'function') return false;
    if (this._proofRequest) return this._proofRequest;
    this._proofPayload = null;
    this._proofExpiresAtSec = 0;
    this.ui.setConnectRequestParameters({ state: 'loading' });
    this._proofRequest = (async () => {
      try {
        const res = await requestTonProofPayload();
        if (!res?.payload) throw new Error('Missing wallet proof challenge');
        this._proofPayload = res.payload;
        this._proofExpiresAtSec = Number(res.expiresAt || 0);
        this.ui.setConnectRequestParameters({ state: 'ready', value: { tonProof: res.payload } });
        return true;
      } catch (error) {
        this.lastError = error.message;
        this.ui.setConnectRequestParameters(null);
        return false;
      } finally {
        this._proofRequest = null;
      }
    })();
    return this._proofRequest;
  }

  async _ensureFreshProofPayload() {
    return (this._proofPayload && this._proofExpiresAtSec - Math.floor(Date.now() / 1000) > 120)
      || this._prepareProofPayload();
  }

  /**
   * 构造用户语言钱包弹层内容（零工程状态字，中英双语安全说明，只读提示降级为底部一行灰字）。
   * 打开弹层瞬间即按需加载钱包组件，绝不在普通首屏统一预载。
   */
  openConnectModal(onChanged) {
    A9Haptic.light();
    if (onChanged) this._onChanged = onChanged;
    const seq = ++this._modalSeq;
    const canSandbox = config.isDemo;

    const getShortAddress = (displayAddr, fallbackShort) => {
      if (fallbackShort) return fallbackShort;
      if (!displayAddr) return '—';
      if (displayAddr.length <= 16) return displayAddr;
      return `${displayAddr.slice(0, 6)}...${displayAddr.slice(-6)}`;
    };

    const renderSheet = (stateOverride = null) => {
      const { user } = store.state;
      const displayAddress = walletDisplayAddress(user.address, user.walletChain);
      const shortAddress = getShortAddress(displayAddress, user.shortAddress);
      const networkLabel = user.walletChain === '-3'
        ? L('TON 测试网', 'TON Testnet')
        : user.walletChain === '-239'
          ? L('TON 主网', 'TON Mainnet')
          : L('网络待确认', 'Network pending');

      const isConnected = Boolean(user.connected && user.address);
      const isLoading = stateOverride === 'loading' || (!canSandbox && !isConnected && this.sdkLoading);
      const hasFailed = stateOverride === 'failed' || (!canSandbox && !isConnected && !isLoading && Boolean(this.lastError));

      const verifyChip = !isConnected
        ? ''
        : user.walletVerificationState === 'fresh_proof'
          ? `<span class="chip chip-green">${L('已验证归属', 'Verified')}</span>`
          : user.walletVerificationState === 'restored_binding'
            ? `<span class="chip chip-amber">${L('会话已恢复', 'Session restored')}</span>`
            : `<span class="chip chip-red">${L('待验证归属', 'Unverified')}</span>`;

      const safetyItems = [
        L('不会获取你的私钥或助记词', 'Never accesses your private key or recovery phrase'),
        L('连接时可能请求验证钱包归属', 'May request a signature to verify wallet ownership'),
        L('连接和验签本身不扣费', 'Connecting and verifying ownership cost zero fees'),
        L('每笔交易都需你在钱包中确认', 'Every transaction requires your confirmation in your wallet'),
      ];

      const needsProof = isConnected && proofFlowEnabled() && !user.walletVerified;
      const primaryBtnHtml = isConnected
        ? needsProof ? `<button class="btn btn-primary" id="tc-reverify-wallet" type="button">${L('重新验证归属', 'Verify ownership again')}</button>` : ''
        : isLoading
          ? `<button class="btn btn-primary" id="tc-real-connect" type="button" disabled aria-busy="true"><span class="tc-btn-spinner" aria-hidden="true"></span> ${L('正在加载钱包…', 'Loading wallet…')}</button>`
          : hasFailed
            ? `<button class="btn btn-primary" id="tc-real-connect" type="button">${icon('refresh', 15)} ${L('连接失败，重试', 'Connection failed, retry')}</button>`
            : `<button class="btn btn-primary" id="tc-real-connect" type="button">${icon('wallet', 16)} ${canSandbox ? L('连接钱包（演示）', 'Connect Wallet (Demo)') : L('连接钱包', 'Connect Wallet')}</button>`;

      const footerNote = canSandbox
        ? L('演示模式：本地模拟钱包连接，不会触发真实链上交易。', 'Demo mode: simulated local wallet; no real on-chain transactions.')
        : liveFundsReady()
          ? L('当前支持连接钱包与按授权确认链上交易。', 'Wallet connection and authorized on-chain confirmations enabled.')
          : L('当前为只读模式：仅支持连接钱包与数据查询，暂不开放资金交易。', 'Read-only mode: wallet connection and queries only; fund signing is disabled.');

      const html = `
        <div id="tc-wallet-sheet" data-modal-seq="${seq}" class="col-gap" style="gap:10px;">
          <div class="sheet-handle"></div>
          <div class="row-between">
            <div class="card-title">${icon('wallet', 18, 'text-red')} ${isConnected ? L('我的钱包', 'My Wallet') : L('连接钱包', 'Connect Wallet')}</div>
            ${!canSandbox && isConnected ? verifyChip : ''}
          </div>

          ${isConnected ? `
            <div class="sub-tile col-gap" style="gap:8px;">
              <div class="tc-connected-row">
                <div style="min-width:0;">
                  <div class="num-md mono" style="font-weight:800;white-space:nowrap;">${escapeHtml(shortAddress)}</div>
                  ${!canSandbox ? `<div class="num-xs text-muted" style="margin-top:2px;">${escapeHtml(networkLabel)}</div>` : ''}
                </div>
                <div class="tc-connected-actions">
                  <button class="pill-trigger neutral" id="tc-copy-wallet" type="button">${icon('copy', 12)} ${L('复制', 'Copy')}</button>
                  <button class="pill-trigger neutral" id="tc-disconnect" type="button" style="color:var(--red);">${icon('x', 12)} ${L('断开', 'Disconnect')}</button>
                </div>
              </div>
            </div>
          ` : `
            <div class="sub-tile col-gap" style="gap:4px;">
              <div class="num-sm" style="font-weight:700;color:var(--ink);">
                ${isLoading
                  ? L('正在准备非托管 TON 钱包组件…', 'Preparing non-custodial TON wallet…')
                  : hasFailed
                    ? L('暂时无法连接钱包，请检查网络后重试', 'Unable to connect right now; check network and retry')
                    : L('使用你的非托管 TON 钱包连接 A9', 'Connect your non-custodial TON wallet to A9')}
              </div>
              ${hasFailed && this.lastError ? `<div class="num-xs text-muted">${escapeHtml(this.lastError)}</div>` : ''}
            </div>
          `}

          <ul class="tc-safety-list" aria-label="${L('钱包安全说明', 'Wallet safety notes')}">
            ${safetyItems.map((line) => `<li>${icon('shieldCheck', 14, 'text-green')}<span>${escapeHtml(line)}</span></li>`).join('')}
          </ul>

          <div class="col-gap" style="gap:8px;">
            ${primaryBtnHtml}
            ${isConnected ? `<button class="btn btn-secondary" id="tc-switch-wallet" type="button">${icon('refresh', 15)} ${L('更换钱包', 'Switch Wallet')}</button>` : ''}
            ${isConnected && !canSandbox ? `<button class="btn btn-secondary" id="tc-logout-all" type="button">${L('退出全部会话', 'Log out all sessions')}</button>` : ''}
            <button class="btn btn-secondary" id="tc-close" type="button">${L('关闭', 'Close')}</button>
          </div>

          <details class="tc-wallet-guide">
            <summary>${L('没有钱包？1 分钟入门指南', 'New to wallets? 1-minute guide')}</summary>
            ${renderWalletGuideSteps()}
          </details>
          <p class="tc-readonly-note">${escapeHtml(footerNote)}</p>
        </div>
      `;

      const existingSheet = document.getElementById('tc-wallet-sheet');
      if (existingSheet && Number(existingSheet.dataset.modalSeq) === seq) {
        existingSheet.outerHTML = html.trim();
      } else {
        openModal(html);
      }
      bindEvents();
    };

    const isStillOpen = () => {
      const el = document.getElementById('tc-wallet-sheet');
      return Boolean(el && Number(el.dataset.modalSeq) === seq);
    };

    const launchWithProof = async ({ reconnect = false } = {}) => {
      if (canSandbox) {
        closeModal();
        A9Haptic.success();
        store.update(s => {
          s.user.connected = true;
          s.user.address = 'UQ_9921_A9_TERMINAL_489f';
          s.user.shortAddress = 'UQ...489f';
        });
        showToast(L('[演示模式] 已连接模拟钱包 UQ...489f', '[Demo] Connected simulated wallet UQ...489f'));
        if (onChanged) onChanged();
        return;
      }

      if (!this.sdkReady || !this.ui) {
        this.lastError = null;
        if (isStillOpen()) renderSheet('loading');
        await this.ensureSdk();
        if (!this.sdkReady || !this.ui) {
          this.lastError = this.lastError || L('钱包组件暂不可用，请检查网络后重试', 'Wallet component unavailable; check network and retry');
          if (isStillOpen()) renderSheet('failed');
          else showToast(L('连接失败，请重试', 'Connection failed; please retry'), 'error');
          return;
        }
      }

      try {
        this.assertReturnEntryReady();
      } catch (e) {
        this.lastError = e?.message || L('钱包回跳入口未配置', 'Wallet return entry is not configured');
        if (isStillOpen()) renderSheet('failed');
        showToast(this.lastError, 'error');
        return;
      }

      try {
        if (proofFlowEnabled()) {
          if (reconnect && this.ui.connected) {
            await this.ui.disconnect();
            await this._walletStatusTask;
          }
          const ready = reconnect ? await this._prepareProofPayload() : await this._ensureFreshProofPayload();
          if (!ready) {
            this.lastError = L('获取钱包归属验证信息失败，请重试', 'Failed to prepare ownership verification; please retry');
            if (isStillOpen()) renderSheet('failed');
            showToast(this.lastError, 'error');
            return;
          }
        }
        this.lastError = null;
        closeModal();
        await this.ui.openModal();
      } catch (e) {
        this.lastError = e?.message || L('钱包连接已取消或失败，请重试', 'Wallet connection cancelled or failed; please retry');
        renderSheet('failed');
      }
    };

    const bindEvents = () => {
      const closeBtn = document.getElementById('tc-close');
      if (closeBtn) closeBtn.onclick = () => { A9Haptic.light(); closeModal(); };

      const copyWalletBtn = document.getElementById('tc-copy-wallet');
      if (copyWalletBtn && store.state.user.address) {
        const displayAddr = walletDisplayAddress(store.state.user.address, store.state.user.walletChain);
        copyWalletBtn.onclick = () => copyText(displayAddr, L('已复制钱包地址', 'Wallet address copied'));
      }

      const connectBtn = document.getElementById('tc-real-connect');
      if (connectBtn && !connectBtn.disabled) connectBtn.onclick = () => launchWithProof();

      const reverifyBtn = document.getElementById('tc-reverify-wallet');
      if (reverifyBtn) reverifyBtn.onclick = () => launchWithProof({ reconnect: true });

      const switchBtn = document.getElementById('tc-switch-wallet');
      if (switchBtn) switchBtn.onclick = () => launchWithProof({ reconnect: true });

      const discBtn = document.getElementById('tc-disconnect');
      const logoutAllBtn = document.getElementById('tc-logout-all');
      if (logoutAllBtn) logoutAllBtn.onclick = async () => {
        logoutAllBtn.disabled = true;
        try {
          await logoutWalletSession({ all: true });
          try { await this.ui?.disconnect(); } catch { /* server sessions have already been revoked */ }
          store.update(state => { state.user.connected = false; state.user.address = null; state.user.shortAddress = null; state.user.walletChain = null; });
          closeModal();
          showToast(L('已退出全部会话', 'All sessions logged out'));
        } catch (error) {
          showToast(L('退出未完成，请重试', 'Logout did not complete. Please retry.'), 'error');
        } finally {
          logoutAllBtn.disabled = false;
          this._onChanged?.();
        }
      };
      if (discBtn) {
        discBtn.onclick = async () => {
          try {
            if (!canSandbox) await logoutWalletSession();
          } catch (error) {
            showToast(L('退出未完成，请重试', 'Logout did not complete. Please retry.'), 'error');
            return;
          }
          closeModal();
          try { await this.ui?.disconnect(); await this._walletStatusTask; } catch { /* server logout succeeded */ }
          A9Haptic.warning();
          store.update(s => {
            s.user.connected = false;
            s.user.address = null;
            s.user.shortAddress = null;
            s.user.walletChain = null;
            s.user.walletVerified = false;
            s.user.walletVerificationState = 'unverified';
          });
          showToast(L('已断开钱包连接', 'Wallet disconnected'), 'amber');
          if (onChanged) onChanged();
        };
      }
    };

    // 打开弹层瞬间启动按需加载（首屏绝不提前预载）
    if (!canSandbox && !this.sdkReady) {
      this.lastError = null;
      renderSheet('loading');
      void this.ensureSdk().then(() => {
        if (!isStillOpen()) return;
        renderSheet(this.sdkReady ? 'ready' : 'failed');
      });
    } else {
      renderSheet('ready');
    }
  }

  /** 统一签名前透明化风控确认卡（自动读取当前协议网络并交由 openTxRiskConfirmModal 呈现）。 */
  async confirmBeforeSign(spec = {}) {
    const network = spec.network || store.state.round?.protocolConfig?.network || config.network || 'mainnet';
    return openTxRiskConfirmModal({ ...spec, network, isDemo: config.isDemo });
  }

  /**
   * 统一钱包交易发送入口（硬约束）：
   * - demo 模式：无论真实钱包是否已连接，仅由 demo-data.js 生成模拟回执，绝不弹出真实钱包签名。
   * - live 只读态（liveFundsEnabled=false）：一律抛出 LIVE_FUNDS_DISABLED，绝不调用 ui.sendTransaction。
   * - live 实盘态（liveFundsEnabled=true）：核验 SDK 与已连钱包后调用 TON Connect 2.0 sendTransaction。
   */
  async _dispatch(tx, action = 'demo_tx', paymentId = null) {
    if (config.isDemo) {
      const demo = await loadDemoModule();
      return demo.demoWalletSendResult(action);
    }
    // 实盘签发瞬间复验总闸、SDK、网络、ton_proof 与绑定钱包一致性，消除确认卡停留期间的 TOCTOU 窗口
    await this.assertWalletReadyForLiveTx();
    const kind = action === presalePayment ? 'presale' : null;
    if (!config.allowedLiveActions.includes(kind)) {
      throw Object.assign(new Error(L('当前阶段未开放此签名', 'Signing this action is disabled')), { code: 'LIVE_ACTION_DISABLED' });
    }
    const wallet = store.state.user.address;
    const network = this.getExpectedNetwork();
    if (typeof paymentId !== 'string' || !paymentId) throw invalidPaymentIntent();
    const orders = await fetchPresaleOrders(wallet, { fresh: true });
    const record = Array.isArray(orders) && orders.find(order => order?.orderId === paymentId);
    if (!record || canonicalWalletKey(record.walletAddress) !== canonicalWalletKey(wallet) ||
        record.status !== 'PENDING_PAYMENT' ||
        record.memo !== 'buy:' + paymentId ||
        !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= 0) {
      throw invalidPaymentIntent();
    }
    const { payTo, memo, expiresAt } = record;
    const details = { payTo, memo, expiresAt, network };
    const verified = buildV15PresaleTx({ ...details, tonNano: record.payTonNano });
    const expected = verified.messages[0];
    const requested = tx.messages[0];
    if (tx.messages.length !== 1 || requested.address !== expected.address ||
        requested.amount !== expected.amount || requested.payload !== expected.payload ||
        this.getExpectedNetwork() !== network) {
      throw invalidPaymentIntent();
    }
    await this.assertWalletReadyForLiveTx();
    const expectedChain = this.getExpectedChainId();
    const fromAddr = this.ui?.wallet?.account?.address || store.state.user.address || undefined;
    if (canonicalWalletKey(fromAddr) !== canonicalWalletKey(wallet) ||
        canonicalWalletKey(store.state.user.address) !== canonicalWalletKey(wallet)) {
      throw invalidPaymentIntent();
    }
    const outboundTx = {
      ...verified,
      ...(expectedChain ? { network: expectedChain } : {}),
      ...(fromAddr ? { from: fromAddr } : {}),
    };
    try {
      const res = await this._sendWalletTransaction(outboundTx, kind, null, paymentId);
      return {
        simulated: false,
        boc: res?.boc || null,
        pendingTxId: res.pendingTxId,
        action: 'demo_v15_presale',
      };
    } catch (e) {
      if (['TX_IN_PROGRESS', 'LIVE_ACTION_DISABLED'].includes(e?.code)) throw e;
      const msg = String(e?.message || e || '');
      const UserRejectsError = window.TON_CONNECT_UI?.UserRejectsError;
      const rejected = typeof UserRejectsError === 'function' && e instanceof UserRejectsError;
      const err = new Error(rejected ? L('已在钱包中取消本次签名，未扣款', 'Signature cancelled in wallet; no funds spent') : (msg || L('钱包交易签名失败，请重试', 'Wallet signing failed; please retry')));
      err.code = rejected ? 'USER_REJECTED' : 'WALLET_TX_FAILED';
      throw err;
    }
  }

  /** 生成客户端提示 ID（仅用于本地日志/展示，绝不作为服务端入账凭证）。 */
  _makeClientHintId() {
    const rand = Math.random().toString(16).slice(2, 10).padEnd(8, '0');
    return `client_${Date.now().toString(16)}_${rand}`;
  }

  _ensureExternalWalletOpenMethod() {
    const info = this.ui?.walletInfo;
    if (!info || info.openMethod || !info.universalLink) return;
    const patched = { ...info, openMethod: 'universal-link' };
    this.ui.walletInfo = patched;
    try { this.ui.walletInfoStorage?.setWalletInfo?.(patched); } catch (_) {}
  }

  async _sendWalletTransaction(tx, kind, existingId = null, refId = null) {
    // Synchronous claim before the first await: no second wallet prompt can enter this slot.
    const id = existingId || pendingTxManager.beginSigning({
      kind,
      ...(refId ? { refId } : {}),
      ...(kind === 'presale' ? { targetRoute: '/market' } : {}),
    });
    let signed = false;
    try {
      await this.assertWalletReadyForLiveTx();
      if (!kind || !config.allowedLiveActions.includes(kind)) {
        throw Object.assign(new Error(L('当前阶段未开放此签名', 'Signing this action is disabled')), { code: 'LIVE_ACTION_DISABLED' });
      }
      if ((tx.from && canonicalWalletKey(tx.from) !== canonicalWalletKey(store.state.user.address))
          || (tx.network && tx.network !== this.getExpectedChainId())) throw invalidPaymentIntent();
      this.assertReturnEntryReady();
      this._ensureExternalWalletOpenMethod();
      pendingTxManager.markWalletPrompt(id, tx.validUntil);
      const res = await this.ui.sendTransaction(tx, this.returnEntry.actions);
      pendingTxManager.completeSigning(id);
      signed = true;
      return { ...res, pendingTxId: id };
    } finally {
      if (!signed) pendingTxManager.releaseSigning(id);
    }
  }

  /**
   * 冲关卡交易 / 合成费专用直发通道：
   * - 绝不走 _dispatch 的 presale/promo payment intent 校验与白名单；
   * - 仍复用实盘总闸、SDK、网络、ton_proof 与绑定钱包一致性复验；
   * - 调用方必须先行 confirmBeforeSign，签名前由用户确认 96%/4% 与 memo；
   * - Live 签名成功只保留 boc 与客户端提示 ID；真实 txHash 由后端 TonCenter 链上核验回填，
   *   前端不再伪造 live_* 哈希作为入账凭证。
   */
  async _sendDirectLiveTx(tx, action, liveActionKind = null, review = {}) {
    const expectedChainBeforeAwait = this.getExpectedChainId();
    const selectedChain = store.state.user.walletChain;
    if (selectedChain && String(selectedChain) !== String(expectedChainBeforeAwait)) {
      throw Object.assign(new Error(L('钱包网络与当前应用不一致', 'Wallet network does not match this app')), { code: 'WRONG_WALLET_NETWORK' });
    }
    if (!getWalletSession()?.walletKey) await this.assertWalletReadyForLiveTx();
    if (!liveActionKind || !config.allowedLiveActions.includes(liveActionKind)) {
      throw Object.assign(new Error(L('当前阶段未开放此签名', 'Signing this action is disabled')), { code: 'LIVE_ACTION_DISABLED' });
    }
    const signingId = pendingTxManager.beginSigning({ kind: liveActionKind });
    let handedOff = false;
    try {
      await this.assertWalletReadyForLiveTx();
      const expectedChain = this.getExpectedChainId();
      const wallet = store.state.user.address;
      const fromAddr = this.ui?.wallet?.account?.address || wallet || undefined;
      if (canonicalWalletKey(fromAddr) !== canonicalWalletKey(wallet)) throw invalidPaymentIntent();
      const checkedTx = JSON.parse(JSON.stringify(tx));
      const reviewed = await reviewWalletTransaction({ ...review, action: liveActionKind, transaction: checkedTx });
      if (!reviewed?.intentId) throw new Error(L('交易核验未完成，请刷新后重试', 'Transaction review did not complete; refresh and retry'));
      const outboundTx = {
        ...checkedTx,
        ...(expectedChain ? { network: expectedChain } : {}),
        ...(fromAddr ? { from: fromAddr } : {}),
      };
      const res = await this._sendWalletTransaction(outboundTx, liveActionKind, signingId);
      handedOff = true;
      return {
        simulated: false,
        boc: res?.boc || null,
        pendingTxId: res.pendingTxId,
        txHash: null,
        clientHintId: this._makeClientHintId(),
        action,
      };
    } catch (e) {
      if (['TX_IN_PROGRESS', 'LIVE_ACTION_DISABLED'].includes(e?.code)) throw e;
      const msg = String(e?.message || e || '');
      const UserRejectsError = window.TON_CONNECT_UI?.UserRejectsError;
      const rejected = typeof UserRejectsError === 'function' && e instanceof UserRejectsError;
      const err = new Error(rejected
        ? L('已在钱包中取消本次签名，未扣款', 'Signature cancelled in wallet; no funds spent')
        : (msg || L('钱包交易签名失败，请重试', 'Wallet signing failed; please retry')));
      err.code = rejected ? 'USER_REJECTED' : 'WALLET_TX_FAILED';
      throw err;
    } finally {
      if (!handedOff) pendingTxManager.releaseSigning(signingId);
    }
  }

  /** 冲关卡交易买单：双消息 A9 Jetton Transfer（96% 卖家 / 4% 团队钱包），demo 返回模拟回执。 */
  async sendDualA9MarketTransfer({
    listingId,
    userJettonWallet,
    sellerAddress,
    sellerA9Raw,
    teamWallet,
    teamFeeA9Raw,
    memo,
    userAddress,
    queryId = BigInt(Date.now()),
    network = null,
    expiresAt,
  } = {}) {
    if (config.isDemo) return (await loadDemoModule()).demoWalletSendResult('demo_a9_market_transfer');
    if (!liveFundsReady()) throw createFundsDisabledError();
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0 || !userJettonWallet || !sellerAddress || !sellerA9Raw || !teamWallet || !teamFeeA9Raw || !memo || !userAddress) {
      const err = new Error(L('双消息支付参数不完整，请刷新后重试', 'Incomplete dual-transfer intent; please refresh'));
      err.code = 'BAD_MARKET_TRANSFER_INTENT';
      throw err;
    }
    await this.assertWalletReadyForLiveTx();
    const tx = buildDualA9MarketTransferTx({
      userJettonWallet, sellerAddress, sellerA9Raw, teamWallet, teamFeeA9Raw, memo, userAddress, queryId,
      network: network || this.getExpectedNetwork(), expiresAt,
    });
    return await this._sendDirectLiveTx(tx, 'demo_a9_market_transfer', 'card_market', { refId: listingId, queryId: String(queryId) });
  }

  /** 阶梯合成费：单笔 A9 Jetton Transfer 至团队钱包，demo 返回模拟回执。 */
  async sendA9FusionFeeTransfer({
    intentId,
    userJettonWallet,
    teamWallet,
    fusionFeeA9Raw,
    memo,
    userAddress,
    queryId = BigInt(Date.now()),
    network = null,
    expiresAt = null,
  } = {}) {
    if (config.isDemo) return (await loadDemoModule()).demoWalletSendResult('demo_a9_fusion_fee');
    if (!liveFundsReady()) throw createFundsDisabledError();
    if (!userJettonWallet || !teamWallet || !fusionFeeA9Raw || !memo || !userAddress) {
      const err = new Error(L('合成费支付参数不完整，请刷新后重试', 'Incomplete fusion fee intent; please refresh'));
      err.code = 'BAD_FUSION_FEE_INTENT';
      throw err;
    }
    await this.assertWalletReadyForLiveTx();
    const tx = buildA9FusionFeeTx({
      userJettonWallet, teamWallet, fusionFeeA9Raw, memo, userAddress, queryId,
      network: network || this.getExpectedNetwork(), expiresAt,
    });
    return await this._sendDirectLiveTx(tx, 'demo_a9_fusion_fee', 'card_fuse', { refId: intentId, queryId: String(queryId) });
  }

  /** 官方封顶价购卡费：独立于合成的白名单动作（official_cap），避免开放合成时误放行购卡签名。 */
  async sendA9OfficialCapTransfer({
    intentId,
    userJettonWallet,
    teamWallet,
    amountA9Raw,
    memo,
    userAddress,
    queryId = BigInt(Date.now()),
    network = null,
    expiresAt = null,
  } = {}) {
    if (config.isDemo) return (await loadDemoModule()).demoWalletSendResult('demo_a9_official_cap');
    if (!liveFundsReady()) throw createFundsDisabledError();
    if (!userJettonWallet || !teamWallet || !amountA9Raw || !memo || !userAddress) {
      const err = new Error(L('官方购卡参数不完整，请刷新后重试', 'Incomplete official card purchase intent; please refresh'));
      err.code = 'BAD_OFFICIAL_CAP_INTENT';
      throw err;
    }
    await this.assertWalletReadyForLiveTx();
    const tx = buildA9FusionFeeTx({
      userJettonWallet, teamWallet, fusionFeeA9Raw: amountA9Raw, memo, userAddress, queryId,
      network: network || this.getExpectedNetwork(), expiresAt,
    });
    return await this._sendDirectLiveTx(tx, 'demo_a9_official_cap', 'official_cap', { refId: intentId, queryId: String(queryId) });
  }

  /** 旧版演示质押入口（仅 demo 模式允许；live 模式一律强制走 sendV15StakeA9）。 */
  async sendStakeTransaction(tonAmount, contractAddress = null, payloadBoc = null) {
    if (!config.isDemo) throw createFundsDisabledError();
    const targetAddr = contractAddress || 'EQD_DEMO_A9_POOL';
    const nano = String(Math.round(Number(tonAmount) * 1e9));
    const message = { address: targetAddr, amount: nano };
    if (payloadBoc) message.payload = payloadBoc;
    return await this._dispatch({
      validUntil: Math.floor(Date.now() / 1000) + 300,
      messages: [message]
    }, 'demo_stake');
  }

  /** v17 锁仓 A9 Jetton（demo 返回模拟回执；live 仅在 liveFundsEnabled=true 且 allowedLiveActions 包含 stake 时真实签名）。 */
  async sendV15StakeA9({ intentId, userJettonWallet, roundController, userAddress, amountA9Raw, roundId, queryId = BigInt(Date.now()), protocolVersion = null, expiresAt = null }) {
    if (config.isDemo) return (await loadDemoModule()).demoWalletSendResult('demo_v15_stake');
    if (!liveFundsReady()) throw createFundsDisabledError();
    if (!userJettonWallet || !roundController || !userAddress) {
      const err = new Error(L('缺少 A9 钱包或 RoundController 地址，无法构造锁仓交易', 'Missing A9 wallet or RoundController address'));
      err.code = 'STAKE_PARAMS_MISSING';
      throw err;
    }
    const serverCfg = store.state.round?.protocolConfig || {};
    const resolvedVersion = protocolVersion
      || serverCfg.stakeProtocolVersion
      || serverCfg.protocolVersion
      || config.stakeProtocolVersion
      || 'v17';
    const tx = buildV15StakeTx({
      userJettonWallet, roundController, userAddress, amountA9Raw, roundId, queryId,
      protocolVersion: resolvedVersion, expiresAt,
      network: this.getExpectedNetwork(),
    });
    return await this._sendDirectLiveTx(tx, 'demo_v15_stake', 'stake', { refId: intentId, queryId: String(queryId) });
  }

  /** v17 领取本金/止损退本 + 已解锁奖励，或勾选 3 折急提（普通 0.22 GRAM / 3 折急提 0.34 GRAM，余量全退）。 */
  async sendV15TicketClaim(ticketAddress, queryId = BigInt(Date.now()), { instantDiscount = false, roundId = null } = {}) {
    if (config.isDemo) return (await loadDemoModule()).demoWalletSendResult(instantDiscount ? 'demo_v17_instant_cashout' : 'demo_v15_claim');
    if (!liveFundsReady()) throw createFundsDisabledError();
    const target = ticketAddress || '';
    if (!target) {
      const err = new Error(L('缺少 StakeTicket 凭证地址，无法发起领奖', 'Missing StakeTicket address'));
      err.code = 'TICKET_ADDRESS_MISSING';
      throw err;
    }
    const tx = buildV15ClaimTx(target, queryId, { network: this.getExpectedNetwork(), instantDiscount: Boolean(instantDiscount) });
    return await this._sendDirectLiveTx(tx, instantDiscount ? 'demo_v17_instant_cashout' : 'demo_v15_claim', 'claim', { roundId, queryId: String(queryId), instantDiscount: Boolean(instantDiscount) });
  }

  /** v17 24H 锁仓期提前解押（退 85% 本金 / 扣 15% 销毁，附 0.34 GRAM Gas，余量全退；12H 冲价期合约自动禁止）。 */
  async sendV17TicketEarlyExit(ticketAddress, queryId = BigInt(Date.now()), { roundId = null } = {}) {
    if (config.isDemo) return (await loadDemoModule()).demoWalletSendResult('demo_v17_early_exit');
    if (!liveFundsReady()) throw createFundsDisabledError();
    const target = ticketAddress || '';
    if (!target) {
      const err = new Error(L('缺少 StakeTicket 凭证地址，无法发起提前解押', 'Missing StakeTicket address'));
      err.code = 'TICKET_ADDRESS_MISSING';
      throw err;
    }
    const tx = buildV17EarlyExitTx(target, queryId, { network: this.getExpectedNetwork() });
    return await this._sendDirectLiveTx(tx, 'demo_v17_early_exit', 'early_exit', { roundId, queryId: String(queryId) });
  }

  /** 旧推广 A9 热钱包领币已下线：签名层彻底退役，禁止唤起钱包签名。 */
  async sendV15PromoFee() {
    const err = new Error(L('推广奖励已统一为冲关卡，发放后直接进入金库', 'Promo rewards now issue Quest Cards directly to your Vault'));
    err.code = 'PROMO_A9_RETIRED';
    throw err;
  }

  /** v16 宝箱商城 / A9 固定兑换 GRAM 支付（memo = buy:<orderId>，实付含 0.06 GRAM 发币 Gas）。 */
  async sendV15PresaleTx(order) {
    if (config.isDemo) return (await loadDemoModule()).demoWalletSendResult('demo_v15_presale');
    if (!liveFundsReady()) throw createFundsDisabledError();
    const payNano = order?.payTonNano || order?.tonNano;
    if (!order?.payTo || !order?.memo || !payNano) {
      const err = new Error(L('宝箱商城付款单无效，请重新下单', 'Invalid Chest Mall order; please create a new order'));
      err.code = 'BAD_PRESALE_ORDER';
      throw err;
    }
    return await this._dispatch(buildV15PresaleTx({
      payTo: order.payTo,
      tonNano: payNano,
      memo: order.memo,
      expiresAt: order.expiresAt || null,
      network: this.getExpectedNetwork(),
    }), presalePayment, order.orderId);
  }
}

export const tonConnect = new A9TonConnect();
