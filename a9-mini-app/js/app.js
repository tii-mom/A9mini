import { canShowProvisionalPrice, racePriceChart } from './quest/price-chart.js';
import { finiteOrNull, fmtUsdOrDash } from './quest/quest-ui.js';
import { paintScene } from './game-scenes.js';
import { peekDemoModule } from './demo-loader.js';
/**
 * A9 Telegram Mini App Bootstrapper — Slim Header, Race-Safe Dual-Theme & Quiet Telemetry
 */

import { store } from './store.js';
import { config } from './config.js';
import { loadSnapshot, mapRoundView, sanitizeUserErrorMessage, submitStartAppAttribution, fetchChestById, assistChestById, fetchChestCritFeed, fetchUserPortfolio, rawToA9, getWalletSession, serverNowMs } from './data.js';
import { A9TMA, A9Haptic, isReducedMotion, isTelegramEnvironment } from './tma.js';
import { A9Audio, bindKineticSurfaces, cleanupKineticSurfaces } from './audio.js';
import { matchRoute, resolveRouteAlias, getCachedRouteHandler, loadRouteHandler } from './router.js';
import { areStylesheetsLoaded, ensureStylesheets } from './css-loader.js';
import { escapeHtml, formatNum, formatTimer, showToast, cleanupActiveInteractions, peekHeavyComponents, loadHeavyComponents, syncSlidingSegTabs, openModal, closeModal, openChoiceSheet, openActionSheet } from './components.js';
import { icon } from './icons.js';
import { t, L, LANGUAGES, initAutoLanguage, syncDocumentLang } from './i18n.js';
import { canonicalWalletKey, tonConnect } from './tonconnect.js';
import { shouldDeferRouteRender, pendingTxManager, renderPendingTxBannerHtml, SIGNING_STALE_MS } from './tx-ux.js';
import { deriveRoundUiState } from './round-state.js';
import { buildTickerMessages } from './quest/home-guidance.js';

const headerEl = document.getElementById('app-header');
const tickerEl = document.getElementById('ticker-bar');
const mainEl = document.getElementById('app-main');
const tabbarEl = document.getElementById('app-tabbar');
const simDrawerEl = document.getElementById('sim-drawer');
const desktopNavigation = window.matchMedia?.('(min-width: 960px)');

const TABS = [
  { key: 'round',     path: '/round',           ic: 'navRound', labelKey: 'tab_round' },
  { key: 'rewards',   path: '/rewards',         ic: 'navVault', labelKey: 'tab_vault' },
  { key: 'market',    path: '/market',          ic: 'navMarket', labelKey: 'tab_market' },
  { key: 'team',      path: '/team',            ic: 'navTeam',  labelKey: 'tab_team' }
];

let dataReady = false;
let lastLoadError = null;
let activeSyncCount = 0;
let syncSeq = 0;
let lastDataKey = '';
let pendingDeferredRender = false;
let activeViewTransition = null;
let tickerFeed = [];
let tickerFeedFetchedAt = 0;
let tickerFeedLoading = false;
let tickerFeedSeq = 0;
let tickerMessages = [];
let tickerIndex = 0;
let tickerTimer = null;
let tickerRouteVisible = false;
const scrollMemory = new Map();
const navStack = [];

let signingStaleTimer = null;

function warmVerifiedPortfolio() {
  const session = getWalletSession();
  const address = store.state.user.address;
  if (config.isDemo || !window.__A9_APP_READY_TS || !session || !address || !store.state.user.connected
      || !store.state.user.walletVerified || session.walletKey !== canonicalWalletKey(address)
      || String(session.network) !== String(store.state.user.walletChain)) return;
  const warm = () => {
    if (getWalletSession() !== session || store.state.user.address !== address || !store.state.user.connected
        || !store.state.user.walletVerified || String(store.state.user.walletChain) !== String(session.network)) return;
    void fetchUserPortfolio(address).catch(() => {});
  };
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(warm, { timeout: 2500 });
  else setTimeout(warm, 1200);
}

// A tap on the read-only wallet entry can start downloading the wallet UI
// while the round view finishes mounting. The real wallet sheet owns login.
function prepareWalletForPrimeTap() {
  if (!config.isDemo && !store.state.user.connected) void tonConnect.ensureSdk();
}
if (window.__A9_PRIME_CTA__) prepareWalletForPrimeTap();
else window.addEventListener('a9:wallet-intent', prepareWalletForPrimeTap, { once: true });

// The production first-screen shell can queue a CTA click before hydration.
// Run it once against the real control; never create a second CTA handler.
window.addEventListener('a9:app-ready', () => {
  warmVerifiedPortfolio();
  window.removeEventListener('a9:wallet-intent', prepareWalletForPrimeTap);
  if (!window.__A9_PRIME_CTA__) return;
  window.__A9_PRIME_CTA__ = false;
  requestAnimationFrame(() => {
    const real = document.querySelector('#q-open-stake, #q-stage-connect');
    if (real && !real.disabled) real.click();
  });
}, { once: true });

function syncPendingTxBanner() {
  if (signingStaleTimer) {
    clearTimeout(signingStaleTimer);
    signingStaleTimer = null;
  }
  if (!mainEl) return;
  const existing = mainEl.querySelector('#a9-pending-tx-bar');
  const tx = pendingTxManager.getActive();
  const network = store.state.round?.protocolConfig?.network || config.network || 'mainnet';
  if (!tx) {
    if (existing) existing.remove();
    return;
  }
  const nowMs = Date.now();
  const html = renderPendingTxBannerHtml(tx, network, nowMs);
  if (existing) {
    existing.outerHTML = html;
  } else {
    mainEl.insertAdjacentHTML('afterbegin', html);
  }
  if (tx.status === 'signing') {
    const remainMs = tx.walletDeadlineMs ? tx.walletDeadlineMs - nowMs : SIGNING_STALE_MS - (nowMs - Number(tx.startedAt || 0));
    if (remainMs > 0) {
      signingStaleTimer = setTimeout(() => syncPendingTxBanner(), remainMs + 50);
    }
  }
  const cancelSigningBtn = mainEl.querySelector('#btn-cancel-signing-tx');
  if (cancelSigningBtn) {
    cancelSigningBtn.onclick = () => {
      A9Haptic.light();
      if (pendingTxManager.cancelHangingSigning()) {
        showToast(L('已释放挂起的签名锁；若已在钱包内确认，请先核验链上记录切勿重复付款', 'Signing lock released; verify on-chain first if you already approved in wallet'), 'amber');
      }
    };
  }
  const dismissBtn = mainEl.querySelector('#btn-dismiss-pending-tx');
  if (dismissBtn) {
    dismissBtn.onclick = () => {
      A9Haptic.light();
      pendingTxManager.clear();
    };
  }
}

function flushDeferredRender() {
  if (!pendingDeferredRender || shouldDeferRouteRender(document)) return;
  pendingDeferredRender = false;
  renderCurrentRoute();
}

/** 纯内存页面交互状态记忆（绝不写入 localStorage） */
export const uiMemory = {
  selectedSlotByRound: {},
  ticketFilter: 'all',
  leaderboardTab: 'personal',
  leaderboardRound: 'R3'
};

export function getTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function applyTheme(mode) {
  const next = mode === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  store.update(s => { s.settings.themeMode = next; });
  try { localStorage.removeItem('a9_theme_mode'); } catch (_) {}
  A9TMA.syncTheme(next);
  tonConnect.syncTheme(next);
}

export function applyHapticsPref(enabled) {
  const next = enabled !== false;
  A9Haptic.setEnabled(next);
  store.update(s => { s.settings.hapticsEnabled = next; });
  return next;
}

function syncRunningMotionState() {
  if (isReducedMotion()) {
    cleanupKineticSurfaces();
    if (activeViewTransition) {
      try { activeViewTransition.skipTransition?.(); } catch (_) {}
      activeViewTransition = null;
    }
    try {
      document.querySelectorAll?.('.spark-particle, .flying-coin').forEach((el) => el.remove());
    } catch (_) {}
  } else if (mainEl) {
    bindKineticSurfaces(mainEl);
  }
}

export function applyMotionPref(reduced) {
  const next = Boolean(reduced);
  if (next) document.documentElement.dataset.reducedMotion = 'true';
  else delete document.documentElement.dataset.reducedMotion;
  store.update(s => { s.settings.reducedMotion = next; });
  syncRunningMotionState();
  return next;
}

/** 圆形径向主题切换（设置页调用） */
export function toggleTheme(e) {
  const next = getTheme() === 'dark' ? 'light' : 'dark';
  const runSwitch = () => {
    applyTheme(next);
    renderCurrentRoute();
  };

  A9Haptic.light();
  A9Audio.confirm();

  const reduced = isReducedMotion();
  if (document.startViewTransition && !reduced) {
    if (activeViewTransition) {
      try { activeViewTransition.skipTransition?.(); } catch (_) {}
      activeViewTransition = null;
    }
    const x = e?.clientX ?? window.innerWidth * 0.5;
    const y = e?.clientY ?? 120;
    const maxR = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    const transition = document.startViewTransition(runSwitch);
    activeViewTransition = transition;
    transition.ready.then(() => {
      if (activeViewTransition !== transition) return;
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${maxR}px at ${x}px ${y}px)`] },
        { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' }
      );
    }).catch(() => {});
    transition.finished.finally(() => {
      if (activeViewTransition === transition) activeViewTransition = null;
    });
  } else {
    runSwitch();
  }
  return next;
}

export function navigate(path, { replace = false } = {}) {
  const targetHash = `#${path}`;
  if (window.location.hash !== targetHash) {
    if (replace && window.history?.replaceState) {
      window.history.replaceState(null, '', targetHash);
      renderedLocation = window.location.href;
      renderCurrentRoute();
    } else {
      window.location.hash = targetHash;
    }
  } else {
    renderCurrentRoute();
  }
}

function goBack() {
  const currentHash = window.location.hash || '#/round';
  const { route: curRoute } = matchRoute(currentHash);
  A9Haptic.light();
  // 弹出当前页面，回到栈内上一不同基础路径；若无历史栈（如深链/刷新直达）则直返归属主 Tab
  while (navStack.length > 0) {
    const top = navStack[navStack.length - 1];
    if (top.basePath === curRoute.path) {
      navStack.pop();
    } else {
      break;
    }
  }
  const prev = navStack.pop();
  if (prev && prev.fullPath) {
    navigate(prev.fullPath, { replace: true });
    return;
  }
  const fallbackTab = curRoute.tab ? `/${curRoute.tab}` : '/round';
  navigate(fallbackTab, { replace: true });
}

let lastHeaderSig = '';

/** 极简降噪顶栏：左侧品牌/返回标题 + 右侧钱包状态（演示模式留 1 枚控制台图标）；主题与音效收进「设置」 */
function renderHeader(route) {
  const { user, settings } = store.state;
  const isStack = route.shell === 'stack';
  const titleText = typeof route.title === 'function' ? route.title() : route.title;
  const walletLabel = user.connected
    ? (user.shortAddress || (user.address ? (user.address.length > 12 ? `${user.address.slice(0, 4)}...${user.address.slice(-4)}` : user.address) : t('connect_wallet')))
    : t('connect_wallet');

  syncDocumentLang(isStack ? titleText : '');
  A9TMA.setBackButton(isStack, goBack);

  const activeNet = store.state.round?.protocolConfig?.network || config.network || '';
  const modeBadge = config.isDemo
    ? L('演示', 'DEMO')
    : (activeNet === 'testnet'
        ? (!store.fundsEnabled ? L('测试网 · 只读', 'Testnet · Read-only') : L('测试网', 'TESTNET'))
        : (!store.fundsEnabled ? L('只读', 'READ-ONLY') : ''));
  const round = store.state.round;
  const stageLabel = dataReady && round.currentRound != null
    ? L(`第 ${formatNum(round.currentRound)} 关`, `Stage ${formatNum(round.currentRound)}`)
    : (dataReady && round.confirmedUnopened && !round.stale
        ? L('尚未开轮', 'Not open yet')
        : ((!dataReady && lastLoadError) || round.roundAvailability === 'unavailable' ? L('轮次暂不可用', 'Unavailable') : ''));
  const demoBalance = config.isDemo && user.connected ? finiteOrNull(user.a9Available) : null;
  const balanceLabel = demoBalance === null ? walletLabel : demoBalance.toLocaleString('en-US', { maximumFractionDigits: 9 });
  const walletActionLabel = demoBalance === null
    ? walletLabel : L(`钱包 · ${balanceLabel} A9`, `Wallet · ${balanceLabel} A9`);
  const nextSig = `${isStack ? '1' : '0'}|${stageLabel}|${balanceLabel}|${titleText}|${user.connected ? '1' : '0'}|${walletLabel}|${settings?.language || ''}|${activeNet}|${modeBadge}`;
  if (nextSig === lastHeaderSig && headerEl.innerHTML && !headerEl.hasAttribute?.('data-static-shell')) {
    return;
  }
  headerEl.removeAttribute?.('data-static-shell');
  lastHeaderSig = nextSig;

  const leftHtml = `
      ${isStack ? `<button class="icon-btn" id="hdr-back" type="button" aria-label="${L('返回', 'Back')}">${icon('arrowLeft', 16)}</button>` : ''}
      ${!isStack
        ? `<a class="quest-brand" href="#/profile" aria-label="${L('我的', 'My profile')}"><img class="quest-brand-mark" src="./assets/brand/apple-touch-icon.png" width="34" height="34" alt="" /><span class="quest-brand-copy"><b>A9</b>${stageLabel ? `<small>${escapeHtml(stageLabel)}</small>` : ''}</span></a>`
        : `<div class="header-title"><span class="header-title-text">${escapeHtml(titleText)}</span></div>`
      }
  `;
  const ref = new URLSearchParams(window.location.search).get('ref') || '';
  const redpaperQuery = /^[A-Za-z0-9]{6}$/.test(ref) ? `?ref=${ref.toUpperCase()}` : '';
  const rightHtml = `
      ${document.documentElement.dataset.entry === 'official' ? `<a class="web-redpaper-link web-redpaper-header" href="/redpaper/${escapeHtml(redpaperQuery)}">${icon('book', 18)}<span>${L('红皮书', 'Redpaper')}</span></a>` : ''}
      <button class="wallet-pill${user.connected ? '' : ' disconnected'}${demoBalance === null ? '' : ' wallet-pill-balance'}" id="btn-wallet-pill" type="button" aria-label="${escapeHtml(walletActionLabel)}">
        ${modeBadge ? `<span class="header-demo-dot">${escapeHtml(modeBadge)}</span>` : ''}
        ${demoBalance === null ? icon('wallet', 16) : ''}
        ${demoBalance === null
          ? `<span>${escapeHtml(balanceLabel)}</span>`
          : `<span class="wallet-balance-text"><span class="wallet-balance-amount">${escapeHtml(balanceLabel).replaceAll(',', ',<wbr>')}</span><span class="wallet-balance-unit">A9</span></span>`}
      </button>
      <button class="icon-btn" id="btn-header-more" type="button" aria-label="${L('设置', 'Settings')}">${icon('sliders', 16)}</button>
  `;
  const left = headerEl.querySelector('.header-left');
  const right = headerEl.querySelector('.header-right');
  // The desktop navigation lives between these stable containers. Updating the
  // wallet or language must never replace its node, handlers or keyboard focus.
  if (left && right) {
    left.innerHTML = leftHtml;
    right.innerHTML = rightHtml;
  } else {
    headerEl.innerHTML = `<div class="header-left">${leftHtml}</div><div class="header-right">${rightHtml}</div>`;
  }

  const backBtn = headerEl.querySelector('#hdr-back');
  if (backBtn) backBtn.onclick = goBack;

  headerEl.querySelector('#btn-wallet-pill').onclick = () => {
    tonConnect.openConnectModal(renderCurrentRoute);
  };

  const moreBtn = headerEl.querySelector('#btn-header-more');
  if (moreBtn) moreBtn.onclick = openMoreQuickSheet;


}

/** 顶栏「更多」底部快捷面板（精简 3 项：主题 / 语言 / 规则与透明，Demo 重置放危险区） */
function openMoreQuickSheet() {
  const curTheme = getTheme();
  const curLangObj = LANGUAGES.find((l) => l.code === store.state.settings.language) || LANGUAGES[0];
  const items = [
    {
      icon: curTheme === 'dark' ? 'moon' : 'sun',
      tone: 'is-amber',
      label: L('主题', 'Theme'),
      badge: curTheme === 'dark' ? L('石墨暗夜', 'Dark') : L('雪白亮色', 'Light'),
      keepOpen: true,
      onSelect: () => openChoiceSheet({
        title: L('选择界面主题', 'Select Theme'),
        selected: getTheme(),
        options: [
          { value: 'light', icon: 'sun', tone: 'is-amber', label: L('雪白亮色', 'Crisp Light') },
          { value: 'dark', icon: 'moon', tone: 'is-blue', label: L('石墨暗夜', 'Switch Dark') },
        ],
        onSelect: (mode) => {
          if (mode !== getTheme()) {
            applyTheme(mode);
            renderCurrentRoute();
            showToast(mode === 'dark' ? L('已切换石墨暗夜主题', 'Switched to Switch Dark') : L('已切换雪白亮色主题', 'Switched to Crisp Light'));
          }
        },
      }),
    },
    {
      icon: 'globe',
      tone: 'is-blue',
      label: L('语言', 'Language'),
      badge: curLangObj.label,
      keepOpen: true,
      onSelect: () => openChoiceSheet({
        title: L('选择界面语言', 'Select Language'),
        selected: store.state.settings.language,
        options: LANGUAGES.map((l) => ({ value: l.code, icon: 'globe', tone: 'is-blue', label: l.label, sub: l.sub })),
        onSelect: (code) => {
          store.update((s) => { s.settings.language = code; });
          showToast(`${L('已切换语言', 'Language')}: ${code}`);
          renderCurrentRoute();
        },
      }),
    },
    {
      icon: 'book',
      tone: 'is-red',
      label: L('规则与透明', 'Rules & Transparency'),
      sub: L('玩法、费用与链上核验', 'Gameplay, fees and on-chain checks'),
      onSelect: () => navigate('/rules'),
    },
  ];
  if (config.isDemo) items.push({ icon: 'sliders', label: L('演示控制台', 'Demo console'), onSelect: openSimDrawer });
  const dangerItems = config.isDemo
    ? [{
        icon: 'refresh',
        tone: 'is-red',
        label: L('重置本地演示数据', 'Reset Demo Data'),
        sub: L('仅恢复当前沙盒初始状态', 'Restore sandbox defaults only'),
        onSelect: () => {
          A9Haptic.warning();
          store.reset();
          showToast(L('已恢复初始演示数据', 'Demo reset'));
          renderCurrentRoute();
        },
      }]
    : [];
  openActionSheet({
    title: L('快捷菜单', 'Quick Menu'),
    items,
    dangerItems,
  });
}

function renderTicker(show) {
  tickerRouteVisible = Boolean(show);
  if (!tickerRouteVisible) {
    tickerEl.classList.add('hidden');
    if (tickerTimer) {
      clearInterval(tickerTimer);
      tickerTimer = null;
    }
    return;
  }

  const renderCurrentMessage = () => {
    if (!tickerRouteVisible) return;
    const messages = buildTickerMessages({ feed: tickerFeed, round: store.state.round, isDemo: config.isDemo });
    if (!messages.length) {
      tickerEl.classList.add('hidden');
      tickerMessages = [];
      return;
    }
    const signature = messages.join('|');
    if (signature !== tickerMessages.join('|')) {
      tickerMessages = messages;
      tickerIndex = 0;
    }
    const message = tickerMessages[tickerIndex % tickerMessages.length];
    const currentSignature = `${signature}|${tickerIndex}`;
    if (tickerEl.dataset.tickerSignature !== currentSignature) {
      tickerEl.dataset.tickerSignature = currentSignature;
      tickerEl.setAttribute('aria-label', message);
      tickerEl.innerHTML = `<b class="ticker-live-label">${config.isDemo ? L('演示', 'DEMO') : L('动态', 'LIVE')}</b><span class="ticker-live-copy" aria-live="polite">${escapeHtml(message)}</span>`;
    }
    tickerEl.classList.remove('hidden');
    if (tickerMessages.length > 1 && !tickerTimer) {
      tickerTimer = setInterval(() => {
        tickerIndex = (tickerIndex + 1) % tickerMessages.length;
        renderCurrentMessage();
      }, 4800);
    } else if (tickerMessages.length < 2 && tickerTimer) {
      clearInterval(tickerTimer);
      tickerTimer = null;
    }
  };

  renderCurrentMessage();
  if (!tickerFeedLoading && Date.now() - tickerFeedFetchedAt > 45_000) {
    tickerFeedLoading = true;
    const seq = ++tickerFeedSeq;
    fetchChestCritFeed(8).then((items) => {
      if (seq !== tickerFeedSeq) return;
      tickerFeed = Array.isArray(items) ? items : [];
      tickerFeedFetchedAt = Date.now();
    }).catch(() => {
      if (seq !== tickerFeedSeq) return;
      tickerFeed = [];
      tickerFeedFetchedAt = Date.now();
    }).finally(() => {
      if (seq !== tickerFeedSeq) return;
      tickerFeedLoading = false;
      renderTicker(tickerRouteVisible);
    });
  }
}

function renderTabBar(route) {
  const isDesktopBrowser = desktopNavigation?.matches && !isTelegramEnvironment();
  if (route.shell === 'stack' && !isDesktopBrowser) {
    tabbarEl.classList.add('hidden');
    tabbarEl.setAttribute?.('aria-hidden', 'true');
    mainEl.classList.add('no-tabbar');
    return;
  }
  tabbarEl.classList.remove('hidden');
  tabbarEl.removeAttribute?.('aria-hidden');
  mainEl.classList.remove('no-tabbar');
  tabbarEl.setAttribute?.('aria-label', L('主导航', 'Primary navigation'));

  if (tabbarEl.hasAttribute?.('data-static-shell') || !tabbarEl.querySelector('[data-tab-key]')) {
    tabbarEl.removeAttribute?.('data-static-shell');
    tabbarEl.innerHTML = TABS.map(item => `
      <a class="tab-item" data-tab-key="${item.key}" href="#${item.path}" aria-label="${t(item.labelKey)}">
        <span class="tab-ico" aria-hidden="true">${icon(item.ic, 22)}</span>
        <span class="tab-lbl">${t(item.labelKey)}</span>
        ${item.key === 'rewards' ? '<span class="tab-badge hidden" id="vault-tab-badge" aria-hidden="true"></span>' : ''}
      </a>
    `).join('');
  }

  const { user } = store.state;
  const hasPendingClaim = (Number(user?.a9Claimable) || 0) > 0;
  const vaultBadge = tabbarEl.querySelector('#vault-tab-badge');
  if (vaultBadge) vaultBadge.classList.toggle('hidden', !hasPendingClaim);

  const tabMap = new Map(TABS.map((item) => [item.key, item]));
  tabbarEl.querySelectorAll('.tab-item').forEach((btn, idx) => {
    const key = btn.dataset?.tabKey || btn.getAttribute?.('data-tab-key');
    const item = (key && tabMap.get(key)) || TABS[idx];
    if (!item) return;
    const isActive = item.key === route.tab;
    btn.classList.toggle('active', isActive);
    if (isActive) btn.setAttribute?.('aria-current', 'page');
    else btn.removeAttribute?.('aria-current');
    const labelText = t(item.labelKey);
    const lbl = btn.querySelector('.tab-lbl');
    if (lbl && lbl.textContent !== labelText) lbl.textContent = labelText;
    if (!btn.dataset?.prefetchBound) {
      if (btn.dataset) btn.dataset.prefetchBound = '1';
      btn.addEventListener?.('pointerdown', () => {
        const matched = matchRoute(item.path);
        if (matched?.handlerKey && !getCachedRouteHandler(matched.handlerKey)) {
          void loadRouteHandler(matched.handlerKey).catch(() => {});
        }
      }, { passive: true });
    }
    const ariaText = item.key === 'rewards' && hasPendingClaim
      ? L(`${labelText}，有待领取奖励`, `${labelText}, pending rewards`)
      : labelText;
    btn.setAttribute?.('aria-label', ariaText);
  });
}

/** 允许在首屏轮次快照尚未就绪或失败时直接打开的静态 / 独立接口路由。 */
const ROUTES_ALLOW_WITHOUT_SNAPSHOT = new Set([
  '/round', '/team', '/rewards',
  '/market', '/market/history',
  '/internal/market',
  '/warmup',
  '/warmup/rank',
  '/rules',
  '/settings',
  '/records',
  '/risk/matrix',
  '/risk/audit',
  '/gallery',
]);

function formatLastUpdatedHHMM(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return null;
  try {
    const d = new Date(n);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  } catch (_) {
    return null;
  }
}

function renderStaticStatusStripHtml() {
  const u = store.state.user;
  const walletText = u.connected && u.address
    ? (u.shortAddress || (u.address.length > 12 ? `${u.address.slice(0, 4)}…${u.address.slice(-4)}` : u.address))
    : L('未连接', 'Disconnected');
  return `
    <section class="plaza-status-strip" aria-label="${L('我的状态', 'My Status')}">
      <div class="plaza-status-cell">
        <span class="plaza-status-lbl">${L('钱包', 'Wallet')}</span>
        <strong class="plaza-status-val mono">${escapeHtml(walletText)}</strong>
      </div>
      <div class="plaza-status-cell">
        <span class="plaza-status-lbl">${L('本轮已锁仓', 'Round Locked')}</span>
        <strong class="plaza-status-val mono">—</strong>
      </div>
      <a class="plaza-status-cell plaza-status-trigger" href="#/rewards">
        <span class="plaza-status-lbl">${L('可领取', 'Claimable')}</span>
        <strong class="plaza-status-val mono">—</strong>
      </a>
    </section>
  `;
}

function renderStaticIntroCardHtml() {
  if (store.state.settings?.hidePlazaHowToPlay) return '';
  return `
    <section class="card plaza-howto-card">
      <div class="row-between" style="gap:8px;margin-bottom:4px;">
        <strong class="num-xs" style="color:var(--ink);font-weight:800;">${L('三步玩法', '3-Step Flow')}</strong>
      </div>
      <div class="num-xs text-sec" style="line-height:1.5;">
        ${L('1. 24H 锁仓 A9 → 2. 12H 冲价满 8/12 段 → 3. 达标分奖，未达标自动止损退本。', '1. Lock A9 (24H) → 2. Push 8/12 slots (12H) → 3. Split pool on pass, or auto stop-loss refund.')}
      </div>
    </section>
  `;
}

function renderStaticQuickGatesHtml() {
  return `
    <section class="plaza-activity-zone" aria-label="${L('精选活动', 'Featured Activity')}">
      <a class="card plaza-mall-card" href="#/market">
        <span class="sw-gate-icon is-red" aria-hidden="true">${icon('chest', 22)}</span>
        <div class="plaza-mall-body">
          <div class="row-start" style="gap:6px;flex-wrap:wrap;">
            <strong class="num-sm" style="color:var(--ink);">${L('宝箱商城', 'Chest Mall')}</strong>
            <span class="chip chip-green" style="min-height:18px;font-size:11px;padding:0 6px;">${L('直发钱包', 'Direct Payout')}</span>
          </div>
          <span class="num-xs text-sec">${L('固定 A9 到钱包，保底冲关卡到金库', 'Fixed A9 goes to your wallet. Guaranteed Quest Cards go to your Vault.')}</span>
        </div>
        <span class="sw-menu-arrow" aria-hidden="true">›</span>
      </a>
    </section>
  `;
}

function renderLoading() {
  mainEl.innerHTML = `
    <div class="col-gap anim-page-enter">
      ${renderStaticStatusStripHtml()}
      <section class="card card-hero plaza-round-card nt-boot-skeleton" role="status" aria-busy="true" aria-label="${L('正在加载当前轮次', 'Loading current round')}">
        <div class="row-between" style="gap:8px;">
          <div class="row-start" style="gap:6px;">
            <strong class="num-sm">${L('当前轮次', 'Current Round')}</strong>
            <span class="chip chip-muted" style="min-height:20px;font-size:11px;padding:0 7px;">${L('加载中…', 'Loading…')}</span>
          </div>
          <span class="mono num-sm text-sec">${L('加载中…', 'Loading…')}</span>
        </div>
        <div class="plaza-mini-timeline" role="list" aria-label="${L('轮次四阶段进度', 'Round 4-stage timeline')}">
          <span class="plaza-mini-step" role="listitem"><i></i><b>${L('预热', 'Warm-Up')}</b></span>
          <span class="plaza-mini-step" role="listitem"><i></i><b>${L('锁仓', 'Lock')}</b></span>
          <span class="plaza-mini-step" role="listitem"><i></i><b>${L('冲价', 'Push')}</b></span>
          <span class="plaza-mini-step" role="listitem"><i></i><b>${L('结算', 'Settle')}</b></span>
        </div>
        <p class="plaza-one-line-status">${L('正在同步最新轮次状态…', 'Syncing latest round status…')}</p>
        <div class="nt-skel-card" style="height:42px;"></div>
      </section>
      ${renderStaticIntroCardHtml()}
      ${renderStaticQuickGatesHtml()}
    </div>
  `;
}

function renderDataError(error) {
  const safeMsg = sanitizeUserErrorMessage(error);
  mainEl.innerHTML = `
    <div class="col-gap anim-page-enter">
      ${renderStaticStatusStripHtml()}
      <div class="card card-glow-red data-error-card" role="alert" data-round-notice="unavailable">
        <div class="row-between data-error-header">
          <div class="card-title">${icon('shieldAlert', 16, 'text-red')} ${L('轮次暂不可用', 'Round temporarily unavailable')}</div>
          <span class="chip chip-red">${L('暂不可用', 'Unavailable')}</span>
        </div>
        <div class="text-sec" style="font-size:12px;line-height:1.6;overflow-wrap:anywhere;">${escapeHtml(safeMsg)}</div>
        <div class="row-start" style="gap:8px;margin-top:12px;flex-wrap:wrap;">
          <button class="btn btn-primary" id="data-retry" type="button">${icon('refresh', 16)} ${L('重试', 'Retry')}</button>
          <a class="btn btn-secondary" id="data-rules-link" href="#/rules">${icon('book', 15)} ${L('先看规则', 'Read Rules')}</a>
        </div>
      </div>
      ${renderStaticIntroCardHtml()}
      ${renderStaticQuickGatesHtml()}
      ${config.lockMode ? '' : `
      <div class="card row-between">
        <span class="num-xs text-muted">${L('需要体验完整交互？切换到演示模式', 'Want full interaction? Use demo mode')}</span>
        <a class="num-xs text-green" href="?mode=demo">${L('演示模式', 'Demo')} ›</a>
      </div>
      `}
    </div>
  `;
  const btn = mainEl.querySelector('#data-retry');
  if (btn) {
    btn.onclick = () => {
      lastLoadError = null;
      if (!dataReady) {
        renderLoading();
        syncData({ forceRender: true });
      } else {
        syncData({ forceRender: true });
      }
    };
  }
}

function staleBanner() {
  const r = store.state.round;
  if (!r.stale) return '';
  const hhmm = formatLastUpdatedHHMM(r.fetchedAt);
  const label = hhmm
    ? L(`轮次暂不可用 · 上次更新 ${hhmm}`, `Round unavailable · Last updated ${hhmm}`)
    : L('轮次暂不可用 · 上次更新 待确认', 'Round unavailable · Last updated pending');
  return `
    <div class="card row-between" id="a9-stale-banner" role="status" style="border-color:var(--gold-border);margin-bottom:2px;gap:8px;">
      <span class="row-start num-xs text-sec" style="min-width:0;">${icon('clock', 13, 'text-gold')} ${escapeHtml(label)}</span>
      <span class="row-start" style="gap:6px;flex-shrink:0;">
        <a class="btn btn-secondary btn-sm" href="#/rules">${L('先看规则', 'Read Rules')}</a>
        <button class="btn btn-secondary btn-sm" id="stale-retry" type="button">${L('重试', 'Retry')}</button>
      </span>
    </div>
  `;
}

function syncRoundStatusNoticeInPlace(route) {
  if (!mainEl) return;
  const existing = mainEl.querySelector('#a9-round-status-notice');
  if (existing) existing.remove();
  if (!route || !TABS.some(tab => tab.path === route.path)) return;

  const round = store.state.round;
  let mode = null;
  let copy = '';
  let actionLabel = L('重试', 'Retry');

  if (!dataReady && lastLoadError) {
    mode = 'unavailable';
    const safeReason = sanitizeUserErrorMessage(lastLoadError);
    const title = L('轮次暂不可用', 'Round temporarily unavailable');
    copy = safeReason.startsWith(title) ? safeReason : `${title} · ${safeReason}`;
    actionLabel = L('重试', 'Retry');
  } else if (dataReady && round.confirmedUnopened && !round.stale && round.currentRound == null) {
    mode = 'unopened';
    copy = L('首轮尚未开启。可先看规则或稍后刷新。', 'The first round has yet to open. Read the rules or refresh later.');
    actionLabel = L('刷新', 'Refresh');
  }
  if (!mode && dataReady && round.roundAvailability === 'unavailable') {
    mode = 'unavailable';
    copy = L('轮次暂不可用，请稍后重试或先看规则。', 'Round temporarily unavailable. Retry or read the rules.');
  }
  if (!mode) return;

  const notice = document.createElement('div');
  notice.id = 'a9-round-status-notice';
  notice.className = 'q-notice';
  notice.setAttribute('role', 'status');
  notice.setAttribute('data-round-notice', mode);
  notice.innerHTML = `
    <span class="q-grow">${escapeHtml(copy)}</span>
    <a class="q-btn q-btn-ghost q-btn-sm" href="#/rules" id="a9-notice-rules">${L('先看规则', 'Read Rules')}</a>
    <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="a9-notice-retry">${escapeHtml(actionLabel)}</button>
  `;
  const retry = notice.querySelector('#a9-notice-retry');
  if (retry) retry.onclick = () => syncData({ forceRender: true });
  mainEl.prepend?.(notice);
}

function syncStaleBannerInPlace() {
  if (!mainEl) return;
  const existing = mainEl.querySelector('#a9-stale-banner');
  const html = staleBanner();
  if (!html) {
    if (existing) existing.remove();
    return;
  }
  if (existing) {
    existing.outerHTML = html;
  } else {
    mainEl.insertAdjacentHTML('afterbegin', html);
  }
  const btn = mainEl.querySelector('#stale-retry');
  if (btn) btn.onclick = () => syncData({ forceRender: true });
}

let lastRenderedPath;
let lastFullHash = '';
let renderedLocation = '';
let routeRenderSeq = 0;
const ROUTE_TAB_FOCUS = ['data-chest-tab', 'data-qc-trade-tab', 'data-rec-type'];
export async function renderCurrentRoute({ restoreScroll = false } = {}) {
  renderedLocation = window.location.href;
  const seq = ++routeRenderSeq;
  pendingDeferredRender = false;
  if (lastFullHash) scrollMemory.set(lastFullHash, window.scrollY || 0);
  // 切换路由时收拢残留弹层与模拟抽屉，防止跨页残留遮罩
  const modalRoot = document.getElementById('modal-root');
  if (modalRoot && typeof modalRoot.classList?.contains === 'function' && !modalRoot.classList.contains('hidden')) closeModal();
  if (simDrawerEl && typeof simDrawerEl.classList?.contains === 'function' && !simDrawerEl.classList.contains('hidden')) simDrawerEl.classList.add('hidden');
  cleanupActiveInteractions();
  cleanupKineticSurfaces();
  let currentHash = window.location.hash || '#/round';
  // 仅在解析完成后、加载页面之前对旧路由别名进行规范化（保留 query 与锚点，规范路径不触发重定向，避免自循环）
  const resolvedAlias = resolveRouteAlias(currentHash);
  if (resolvedAlias && resolvedAlias.to !== currentHash) {
    currentHash = resolvedAlias.to;
    try {
      if (window.history?.replaceState) {
        window.history.replaceState(null, '', resolvedAlias.to);
        renderedLocation = window.location.href;
      }
    } catch (_) {}
  }
  const fullPath = currentHash.replace(/^#/, '') || '/round';
  const { route, param, query: rawQuery, anchor } = matchRoute(currentHash);
  const query = anchor ? { ...rawQuery, _anchor: anchor } : rawQuery;
  if (route.shell === 'tab') {
    navStack.length = 0;
    navStack.push({ basePath: route.path, fullPath });
  } else {
    const top = navStack[navStack.length - 1];
    if (top && top.basePath === route.path) {
      top.fullPath = fullPath;
    } else {
      navStack.push({ basePath: route.path, fullPath });
      if (navStack.length > 24) navStack.shift();
    }
  }
  document.body.dataset.gameRoute = route.path;
  paintScene(document.getElementById('realm-banner'), dataReady ? route.path : null);
  renderHeader(route);
  renderTicker(route.ticker);
  renderTabBar(route);

  if (!dataReady && !ROUTES_ALLOW_WITHOUT_SNAPSHOT.has(route.path)) {
    if (lastLoadError) renderDataError(lastLoadError);
    else if (route.path !== '/round' || !mainEl.querySelector('#a9-prime')) renderLoading();
    return;
  }
  // Keep the first-screen control mounted while its real route is loading.
  if (route.path === '/round' && mainEl.querySelector('#a9-prime')) {
    try {
      await loadRouteHandler(route);
      let pointerFinished;
      while (seq === routeRenderSeq && (pointerFinished = window.__A9_PRIME_WAIT_FOR_POINTER__?.())) {
        await pointerFinished;
      }
    } catch (error) {
      if (seq === routeRenderSeq) renderDataError(error);
      return;
    }
    if (seq !== routeRenderSeq) return;
  }
  const prevPath = lastRenderedPath;
  const focused = document.activeElement;
  const focusAttribute = prevPath === route.path && mainEl.contains?.(focused)
    ? ROUTE_TAB_FOCUS.find((attribute) => focused?.hasAttribute?.(attribute))
    : null;
  const focusValue = focusAttribute && focused.getAttribute(focusAttribute);
  const previousRiskDetails = route.path === '/round' && lastFullHash === currentHash
    ? mainEl.querySelector?.('#quest-stage-view .q-how-to[open]')
    : null;
  // 每次路由切换均创建全新子挂载容器，确保旧页面的 root.isConnected 立即变为 false，
  // 彻底根治弱网快切 Tab 异步回调覆写新页面 DOM 与页面内 setInterval 定时器泄漏。
  let renderTarget = mainEl;
  // B3：每个主页面提供语义一级标题（读屏可见、视觉零变化），复用路由已解析的标题。
  const semanticTitle = typeof route.title === 'function' ? route.title() : route.title;
  if (typeof document.createElement === 'function' && typeof mainEl.replaceChildren === 'function') {
    const viewHost = document.createElement('div');
    viewHost.className = 'route-view-host';
    viewHost.setAttribute?.('role', 'region');
    viewHost.setAttribute?.('aria-level', '1');
    viewHost.setAttribute?.('aria-label', semanticTitle || '');
    mainEl.replaceChildren(viewHost);
    renderTarget = viewHost;
  } else if (typeof document.createElement === 'function' && typeof mainEl.appendChild === 'function') {
    const viewHost = document.createElement('div');
    viewHost.className = 'route-view-host';
    viewHost.setAttribute?.('role', 'region');
    viewHost.setAttribute?.('aria-level', '1');
    viewHost.setAttribute?.('aria-label', semanticTitle || '');
    mainEl.innerHTML = '';
    mainEl.appendChild(viewHost);
    renderTarget = viewHost;
  }
  if (renderTarget !== mainEl) {
    syncRoundStatusNoticeInPlace(route);
  }
  try {
    const cachedRender = getCachedRouteHandler(route);
    const isQuestTab = route.shell === 'tab';
    const stylesReady = isQuestTab || areStylesheetsLoaded(route.styles);
    if (isQuestTab && !areStylesheetsLoaded(route.styles)) {
      // Quest 主 Tab 已由首屏同步加载的 tokens/components/quest.css 完整驱动，后台静默预热旧样式，零阻塞渲染
      ensureStylesheets(route.styles).catch(() => {});
    }
    if (cachedRender && stylesReady) {
      cachedRender(renderTarget, navigate, param, query);
    } else {
      renderTarget.setAttribute?.('aria-busy', 'true');
      renderTarget.innerHTML = isQuestTab
        ? `<div class="nt-boot-skeleton" role="status" aria-label="${L('正在加载页面', 'Loading page')}"><div class="nt-skel-card nt-skel-hero"></div><div class="nt-skel-grid"><i></i><i></i><i></i><i></i></div><div class="nt-skel-card"></div></div>`
        : `<div class="nt-boot-skeleton" role="status" aria-label="${L('正在加载页面', 'Loading page')}"><div class="nt-skel-card nt-skel-hero"></div><div class="nt-skel-card"></div></div>`;
      const stylesPromise = isQuestTab ? Promise.resolve() : ensureStylesheets(route.styles);
      // 防止路由脚本先失败时样式 Promise 产生未处理的 rejection
      stylesPromise.catch(() => {});
      const render = await loadRouteHandler(route);
      await stylesPromise;
      if (seq !== routeRenderSeq) return;
      renderTarget.removeAttribute?.('aria-busy');
      renderTarget.innerHTML = '';
      render(renderTarget, navigate, param, query);
    }
  } catch (error) {
    if (seq === routeRenderSeq) renderDataError(error);
    return;
  }
  if (seq !== routeRenderSeq) return;
  if (focusAttribute && document.activeElement === document.body) {
    const replacement = Array.from(renderTarget.querySelectorAll(`[${focusAttribute}]`))
      .find((element) => element.getAttribute(focusAttribute) === focusValue);
    replacement?.focus({ preventScroll: true });
  }
  if (previousRiskDetails?.dataset?.roundId) {
    const riskDetails = renderTarget.querySelector('#quest-stage-view .q-how-to');
    if (riskDetails?.dataset?.roundId === previousRiskDetails.dataset.roundId) riskDetails.open = true;
  }
  if (prevPath && route.path !== prevPath) {
    if (route.shell === 'stack') A9Audio.pageTurn();
    if (!isReducedMotion()) {
      renderTarget.animate?.([{opacity:0.7, transform:'translateY(5px)'},{opacity:1, transform:'none'}],{duration:180,easing:'ease-out'});
    }
  }
  const sameLocation = lastFullHash === currentHash;
  lastRenderedPath = route.path;
  lastFullHash = currentHash;
  bindKineticSurfaces(renderTarget);
  requestAnimationFrame(() => syncSlidingSegTabs(renderTarget));

  if (renderTarget !== mainEl) {
    syncRoundStatusNoticeInPlace(route);
  }
  syncStaleBannerInPlace();
  syncPendingTxBanner();
  const hasHashAnchor = Boolean(String(currentHash || '').split('#')[2]);
  if (!hasHashAnchor) {
    const restoredY = restoreScroll || sameLocation ? (scrollMemory.get(currentHash) || 0) : 0;
    window.scrollTo({ top: restoredY, behavior: 'instant' });
  }

  // 触发页面首屏就绪事件（性能测量用）：关键 DOM + 样式 + 数据状态实际可用
  if (typeof window !== 'undefined' && !window.__A9_APP_READY_TS && dataReady) {
    requestAnimationFrame(() => {
      if (!window.__A9_APP_READY_TS && seq === routeRenderSeq && renderTarget.isConnected && !mainEl.querySelector('.nt-boot-skeleton')) {
        window.__A9_APP_READY_TS = performance.now() + performance.timeOrigin;
        window.dispatchEvent(new Event('a9:app-ready'));
        // 首屏就绪后利用浏览器空闲时间静默预加载其余 3 个主 Tab 模块，实现零延迟切 Tab
        const warmTabs = () => {
          for (const tab of TABS) {
            const target = matchRoute(`#${tab.path}`).route;
            if (target && !getCachedRouteHandler(target)) {
              loadRouteHandler(target).catch(() => {});
            }
          }
        };
        if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(warmTabs, { timeout: 2500 });
        else setTimeout(warmTabs, 1200);
      }
    });
  }
}

function applySnapshotToStore(snapshot, { forceRender = false } = {}) {
  const view = mapRoundView(snapshot);
  const key = [
    view.rawState,
    view.currentRound,
    view.confirmedUnopened,
    view.roundAvailability,
    view.qualifiedCandles,
    view.candlesSeen,
    view.source,
    view.stale,
    view.detailLoading,
    view.detailStale,
    view.result,
    view.targetPrice,
    view.twap24h,
    view.priceValid,
    view.successCount,
    view.rewardBudgetRaw,
    view.totalStakedRaw,
    view.nextRoundCarryRaw,
    view.stakeOpenAt,
    view.stakeCloseAt,
    view.earlyCloseAt,
    JSON.stringify(view.unlock),
    JSON.stringify(view.candles)
  ].join('|');
  const wasReady = dataReady;
  const changed = key !== lastDataKey;

  store.update(s => { Object.assign(s.round, view); });
  dataReady = true;
  lastLoadError = null;
  lastDataKey = key;

  // 触发数据加载完成事件（性能测量用）
  if (typeof window !== 'undefined' && !window.__A9_DATA_READY_TS) {
    window.__A9_DATA_READY_TS = performance.now() + performance.timeOrigin;
    window.dispatchEvent(new Event('a9:data-ready'));
  }

  // 刷新失败回退到内存 lastGoodSnapshot（stale=true）时，原地更新顶栏与 stale 横幅，绝不重建当前页 DOM 清空已确认模块
  if (wasReady && view.stale) {
    const activeRoute = matchRoute(window.location.hash || '#/round').route;
    renderHeader(activeRoute);
    renderTicker(activeRoute.ticker);
    syncRoundStatusNoticeInPlace(activeRoute);
    syncStaleBannerInPlace();
    return;
  }

  // If staying on observation/proof radar with only slot/count progression, update in-place without full DOM rebuild
  if (!forceRender && !changed && document.getElementById('a9-radar-grid')) {
    const heavy = peekHeavyComponents();
    if (heavy?.syncRadarInPlace) {
      heavy.syncRadarInPlace(store.state.round);
    } else {
      const expectedSeq = routeRenderSeq;
      loadHeavyComponents().then((m) => {
        if (expectedSeq === routeRenderSeq && document.getElementById('a9-radar-grid')) {
          m?.syncRadarInPlace?.(store.state.round);
        }
      });
    }
    return;
  }

  const viewingHistoricalReport = typeof document !== 'undefined' && document.getElementById('quest-stage-view')?.dataset?.reportMode === 'historical';
  if (viewingHistoricalReport && wasReady && !forceRender) {
    const activeRoute = matchRoute(window.location.hash || '#/round').route;
    renderHeader(activeRoute);
    syncRoundStatusNoticeInPlace(activeRoute);
    syncStaleBannerInPlace();
    return;
  }
  if (forceRender || changed) {
    if (!forceRender && shouldDeferRouteRender(document)) {
      pendingDeferredRender = true;
      const activeRoute = matchRoute(window.location.hash || '#/round').route;
      renderHeader(activeRoute);
      renderTicker(activeRoute.ticker);
      renderTabBar(activeRoute);
    } else {
      renderCurrentRoute();
    }
  } else {
    const activeRoute = matchRoute(window.location.hash || '#/round').route;
    renderHeader(activeRoute);
    syncRoundStatusNoticeInPlace(activeRoute);
    syncStaleBannerInPlace();
  }
}

async function syncData({ forceRender = false } = {}) {
  if (!forceRender && activeSyncCount > 0) {
    return;
  }
  const mySyncSeq = ++syncSeq;
  let renderedPartial = false;
  activeSyncCount += 1;
  try {
    const snapshot = await loadSnapshot({
      fresh: forceRender,
      onPartial: (partialSnapshot) => {
        if (mySyncSeq !== syncSeq) return;
        // Keep a rendered snapshot during refresh. Applying the interim response
        // would replace the page twice and reset its layout while detail loads.
        if (dataReady) return;
        renderedPartial = true;
        applySnapshotToStore(partialSnapshot, { forceRender: !dataReady || forceRender });
      }
    });
    if (mySyncSeq !== syncSeq) return;
    applySnapshotToStore(snapshot, { forceRender: forceRender && !renderedPartial });
  } catch (error) {
    if (mySyncSeq !== syncSeq) return;
    if (!dataReady) {
      lastLoadError = error;
      dataReady = false;
      const activeRoute = matchRoute(window.location.hash || '#/round').route;
      renderHeader(activeRoute);
      if (!ROUTES_ALLOW_WITHOUT_SNAPSHOT.has(activeRoute.path)) {
        renderDataError(error);
      } else if (TABS.some(tab => tab.path === activeRoute.path)) {
        // 原地更新顶部故障条，绝不清空用户在当前页或已确认模块中的内容
        syncRoundStatusNoticeInPlace(activeRoute);
      }
    } else {
      store.update(s => { s.round.stale = true; });
      const activeRoute = matchRoute(window.location.hash || '#/round').route;
      renderHeader(activeRoute);
      renderTicker(activeRoute.ticker);
      syncRoundStatusNoticeInPlace(activeRoute);
      syncStaleBannerInPlace();
      if (shouldDeferRouteRender(document)) {
        pendingDeferredRender = true;
      }
    }
  } finally {
    activeSyncCount = Math.max(0, activeSyncCount - 1);
  }
}

/** Demo-only helper to simulate single slot confirmation / duplicate / batch backfill */
function simulateRadarEvent(type) {
  const r = store.state.round;
  if (!Array.isArray(r.candles) || r.candles.length < 1) return;
  const runSync = (opts) => {
    const heavy = peekHeavyComponents();
    if (heavy?.syncRadarInPlace) {
      heavy.syncRadarInPlace(r, opts);
      return;
    }
    const expectedSeq = routeRenderSeq;
    loadHeavyComponents().then((m) => {
      if (expectedSeq === routeRenderSeq && document.getElementById('a9-radar-grid')) {
        m?.syncRadarInPlace?.(r, opts);
      }
    });
  };
  if (type === 'duplicate') {
    runSync();
    showToast(L('数据没有变化', 'No updates'));
    return;
  }
  if (type === 'batch') {
    const total = r.candles.length || 12;
    const target = Math.max(1, Math.min(total - 2, 10));
    r.candles.forEach(c => {
      if (c.index <= target) {
        c.status = 'closed';
        c.bull = c.index % 4 !== 0;
        c.p = c.bull ? 0.0068 : 0.0049;
      } else if (c.index === target + 1) {
        c.status = 'active';
        c.bull = true;
        c.p = 0.0066;
      } else {
        c.status = 'pending';
        c.p = null;
      }
    });
    r.qualifiedCandles = r.candles.filter(c => c.status === 'closed' && c.bull).length;
    r.candlesSeen = target;
    r.needMore = Math.max(0, (r.minQualifiedCandles || 8) - r.qualifiedCandles);
    runSync({ batch: true });
    showToast(L(`已批量补齐至第 ${target} 段（直接同步）`, `Batch backfilled to slot #${target}`));
    return;
  }
  const activeIdx = r.candles.findIndex(c => c.status === 'active');
  if (activeIdx === -1) return;
  const passed = type === 'pass';
  r.candles[activeIdx].status = 'closed';
  r.candles[activeIdx].bull = passed;
  r.candles[activeIdx].p = passed ? 0.0069 : 0.0048;
  if (activeIdx + 1 < r.candles.length) {
    r.candles[activeIdx + 1].status = 'active';
    r.candles[activeIdx + 1].bull = true;
    r.candles[activeIdx + 1].p = 0.0065;
  }
  r.qualifiedCandles = r.candles.filter(c => c.status === 'closed' && c.bull).length;
  r.candlesSeen = r.candles.filter(c => c.status === 'closed').length;
  r.needMore = Math.max(0, (r.minQualifiedCandles || 8) - r.qualifiedCandles);
  runSync();
}

function openSimDrawer() {
  const closeSimDrawer = () => {
    simDrawerEl.classList.add('hidden');
    flushDeferredRender();
  };
  simDrawerEl.classList.remove('hidden');
  if (!store.demoReady) {
    const failed = Boolean(lastLoadError);
    simDrawerEl.innerHTML = `
      <div class="modal-sheet">
        <div class="sheet-handle"></div>
        <div class="row-between">
          <div class="card-title">${icon('sliders', 16, failed ? 'text-red' : 'text-gold')} ${L('演示控制台暂不可用', 'Demo Console Unavailable')}</div>
          <button class="icon-btn" id="sim-close" aria-label="Close" type="button">${icon('x', 15)}</button>
        </div>
        <div class="text-sec" style="font-size:12px;line-height:1.6;">
          ${failed
            ? escapeHtml(lastLoadError?.message || L('演示数据模块加载失败，阶段、身份与资金模拟操作已锁定，请重试加载。', 'Demo data failed to load. Stage, role, and fund controls are locked; please retry.'))
            : L('演示数据正在加载中，加载完成后自动开放阶段、身份与资金模拟操作。', 'Demo data is loading. Stage, role, and fund controls will unlock once ready.')}
        </div>
        ${failed ? `<button class="btn btn-primary" id="sim-retry-demo" type="button">${icon('refresh', 15)} ${L('重试加载演示数据', 'Retry Loading Demo Data')}</button>` : ''}
      </div>
    `;
    simDrawerEl.onclick = (e) => { if (e.target === simDrawerEl) closeSimDrawer(); };
    simDrawerEl.querySelector('#sim-close').onclick = closeSimDrawer;
    const retryBtn = simDrawerEl.querySelector('#sim-retry-demo');
    if (retryBtn) {
      retryBtn.onclick = () => {
        lastLoadError = null;
        openSimDrawer();
        bootApp();
      };
    }
    return;
  }
  const { round, team, user } = store.state;
  simDrawerEl.innerHTML = `
    <div class="modal-sheet">
      <div class="sheet-handle"></div>
      <div class="row-between">
        <div class="card-title">${icon('sliders', 16, 'text-green')} ${L('演示场景切换', 'Demo Scene Switch')}</div>
        <button class="icon-btn" id="sim-close" aria-label="Close" type="button">${icon('x', 15)}</button>
      </div>
      <div class="caps text-muted">${L('仅演示模式生效 · 数据不会进入真实模式', 'DEMO ONLY · never persisted in live mode')}</div>

      <div class="caps text-muted">${L('轮次阶段', 'Round Stage')}</div>
      <div class="grid-2">
        <button class="quick-btn ${round.stage === 'warmup' ? 'active' : ''}" data-sim-stage="warmup" type="button">${L('1. 开局倒计时', '1. Pre-Round')}</button>
        <button class="quick-btn ${round.stage === 'participation' ? 'active' : ''}" data-sim-stage="participation" type="button">${L('2. 24H 锁仓开放', '2. 24H Lock')}</button>
        <button class="quick-btn ${round.stage === 'observation' ? 'active' : ''}" data-sim-stage="observation" type="button">${L('3. 12H 冲价中', '3. 12H Push')}</button>
        <button class="quick-btn ${round.stage === 'settlement_success' ? 'active' : ''}" data-sim-stage="settlement_success" type="button">${L('4. 通关派奖', '4. Passed')}</button>
        <button class="quick-btn ${round.stage === 'settlement_burn' ? 'active' : ''}" data-sim-stage="settlement_burn" type="button">${L('5. 未通关 · 自动止损', '5. Auto Stop-Loss')}</button>
        <button class="quick-btn ${round.stage === 'halted' ? 'active' : ''}" data-sim-stage="halted" type="button">${L('6. 异常中止 · 退回本金', '6. Aborted · Refund')}</button>
      </div>

      <div class="caps text-muted">${L('12H 冲价时段状态演练', '12H Push Slot Simulation')}</div>
      <div class="grid-2">
        <button class="quick-btn" data-sim-radar="pass" type="button">${L('当前段确认 · 达标', 'Confirm Slot · Met')}</button>
        <button class="quick-btn" data-sim-radar="miss" type="button">${L('当前段确认 · 未达标', 'Confirm Slot · Miss')}</button>
        <button class="quick-btn" data-sim-radar="duplicate" type="button">${L('重复推送相同数据', 'Duplicate Payload')}</button>
        <button class="quick-btn" data-sim-radar="batch" type="button">${L('批量补齐历史时段', 'Batch Backfill')}</button>
      </div>

      <div class="caps text-muted">${L('我的视图', 'Me View')}</div>
      <div class="grid-2">
        <button class="quick-btn ${user.profileMode !== 'empty' ? 'active' : ''}" data-sim-profile-mode="active" type="button">${L('持仓', 'Active Vault')}</button>
        <button class="quick-btn ${user.profileMode === 'empty' ? 'active' : ''}" data-sim-profile-mode="empty" type="button">${L('空态', 'Empty State')}</button>
      </div>

      <div class="caps text-muted">${L('战队角色', 'Squad Role')}</div>
      <div class="grid-3">
        <button class="quick-btn ${team.role === 'captain' ? 'active' : ''}" data-sim-role="captain" type="button">${L('队长', 'Captain')}</button>
        <button class="quick-btn ${team.role === 'member' ? 'active' : ''}" data-sim-role="member" type="button">${L('成员', 'Member')}</button>
        <button class="quick-btn ${team.role === 'none' ? 'active' : ''}" data-sim-role="none" type="button">${L('大厅', 'Lobby')}</button>
      </div>

      <div class="caps text-muted">${L('快捷直达', 'Jump To')}</div>
      <div class="grid-2">
        <button class="quick-btn" data-sim-nav="/round?stage=warmup" type="button">${icon('flame', 13)} ${L('开局预热', 'Pre-Round')}</button>
        <button class="quick-btn" data-sim-nav="/market" type="button">${icon('swap', 13)} ${L('宝箱商城', 'Chest Mall')}</button>
        <button class="quick-btn" data-sim-nav="/team/invite" type="button">${icon('qr', 13)} ${L('邀友赢奖', 'Invite & Earn')}</button>
        <button class="quick-btn" data-sim-nav="/rewards" type="button">${icon('bolt', 13)} ${L('我的奖励', 'My Rewards')}</button>
        <button class="quick-btn" data-sim-nav="/settings" type="button">${icon('settings', 13)} ${L('设置', 'Settings')}</button>
        <button class="quick-btn" data-sim-nav="/rules" type="button">${icon('book', 13)} ${L('规则与透明', 'Rules & Transparency')}</button>
      </div>
    </div>
  `;

  simDrawerEl.onclick = (e) => { if (e.target === simDrawerEl) closeSimDrawer(); };
  simDrawerEl.querySelector('#sim-close').onclick = closeSimDrawer;

  simDrawerEl.querySelectorAll('[data-sim-stage]').forEach(b => {
    b.onclick = () => {
      const demoMod = peekDemoModule();
      if (demoMod) {
        store.update(s => {
          demoMod.setDemoRoundStage(s.round, b.dataset.simStage);
        });
      }
      simDrawerEl.classList.add('hidden');
      navigate('/round');
    };
  });
  simDrawerEl.querySelectorAll('[data-sim-radar]').forEach(b => {
    b.onclick = () => {
      simDrawerEl.classList.add('hidden');
      if (store.state.round.stage !== 'observation' || window.location.hash !== '#/round') {
        store.update(s => { s.round.stage = 'observation'; });
        navigate('/round');
      }
      setTimeout(() => simulateRadarEvent(b.dataset.simRadar), 40);
    };
  });
  simDrawerEl.querySelectorAll('[data-sim-profile-mode]').forEach(b => {
    b.onclick = () => {
      store.update(s => { s.user.profileMode = b.dataset.simProfileMode; });
      simDrawerEl.classList.add('hidden');
      renderCurrentRoute();
    };
  });
  simDrawerEl.querySelectorAll('[data-sim-role]').forEach(b => {
    b.onclick = () => {
      store.update(s => { s.team.role = b.dataset.simRole; });
      simDrawerEl.classList.add('hidden');
      navigate('/team');
    };
  });
  simDrawerEl.querySelectorAll('[data-sim-nav]').forEach(b => {
    b.onclick = () => {
      simDrawerEl.classList.add('hidden');
      navigate(b.dataset.simNav);
    };
  });
}

document.addEventListener('click', (e) => {
  const target = e.target.closest('[data-nav]');
  if (target) {
    if (target.classList.contains('tab-item')) {
      A9Haptic.light();
      A9Audio.tab();
    }
    navigate(target.dataset.nav);
  }
  if (e.target.closest('.seg-tab')) {
    requestAnimationFrame(() => syncSlidingSegTabs(document));
  }
});

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented) return;
  if (e.key === 'Escape' && simDrawerEl && !simDrawerEl.classList.contains('hidden')) {
    simDrawerEl.classList.add('hidden');
    flushDeferredRender();
    return;
  }
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const navTarget = e.target?.closest?.('[data-nav]:not(button):not(a)');
  if (navTarget) {
    e.preventDefault();
    navigate(navTarget.dataset.nav);
    return;
  }
  const btnTarget = e.target?.closest?.('[role="button"][tabindex="0"]');
  if (!btnTarget || btnTarget.tagName === 'BUTTON' || btnTarget.tagName === 'A' || btnTarget.tagName === 'INPUT' || btnTarget.tagName === 'TEXTAREA') return;
  e.preventDefault();
  btnTarget.click();
});

function syncLivePriceDomInPlace(r) {
  if (document.getElementById('quest-stage-view')?.dataset?.reportMode === 'historical') return;
  const race = document.getElementById('q-race-plot');
  // Demo ticks update the displayed quote without restoring the retired chart.
  if (race && r.rawState === 'STAKING_OPEN' && !race.querySelector('[data-race-point]')) {
    race.innerHTML = racePriceChart(r, config.isDemo, null, { quotesOnly: true });
  }
  const live = finiteOrNull(r.livePrice ?? r.twap24h);
  const target = finiteOrNull(r.targetPrice);
  const validLive = canShowProvisionalPrice(r) && live !== null && live > 0 ? live : null;
  const validTarget = target !== null && target > 0 ? target : null;
  const liveText = fmtUsdOrDash(validLive);
  const deltaPct = (validLive !== null && validTarget !== null) ? (((validLive - validTarget) / validTarget) * 100) : null;
  const isAbove = deltaPct !== null && deltaPct >= 0;
  const deltaText = deltaPct === null
    ? L('价格待同步', 'Syncing price')
    : isAbove
      ? L(`已站上目标价 +${deltaPct.toFixed(1)}%`, `Above target +${deltaPct.toFixed(1)}%`)
      : L(`距目标价差 ${deltaPct.toFixed(1)}%`, `Below target ${deltaPct.toFixed(1)}%`);

  const liveEl = document.getElementById('round-live-price');
  if (liveEl) liveEl.textContent = liveText;
  const deltaEl = document.getElementById('round-target-delta');
  if (deltaEl) {
    deltaEl.textContent = deltaText;
    deltaEl.className = `chip ${deltaPct === null ? 'chip-muted' : (isAbove ? 'chip-green' : 'chip-red')} mono`;
  }
  const pulseEl = document.getElementById('round-live-pulse');
  if (pulseEl) {
    pulseEl.className = `sw-pulse-dot ${deltaPct === null ? '' : (isAbove ? 'is-up' : 'is-down')}`;
  }
  const rulerFill = document.getElementById('round-price-ruler-fill');
  if (rulerFill && validLive !== null && validTarget !== null) {
    const minB = validTarget * 0.75;
    const maxB = validTarget * 1.15;
    const pct = Math.max(8, Math.min(100, Math.round((((validLive - minB) / (maxB - minB)) * 100) * 10) / 10));
    rulerFill.style.width = `${pct}%`;
    rulerFill.classList.toggle('is-up', isAbove);
  }
  const actionHint = document.getElementById('round-price-action-hint');
  const liveUiStage = deriveRoundUiState({ detail: r, user: store.state.user, serverNowMs: serverNowMs() }).stage;
  if (actionHint && deltaPct !== null && liveUiStage === 'charge') {
    actionHint.textContent = isAbove
      ? L('当前参考价高于目标，待时段结束后按 1H 判定均价确认', 'Current reference price is above target; confirmed by 1H average at slot close')
      : L('当前参考价低于目标，待时段结束后按 1H 判定均价确认', 'Current reference price is below target; confirmed by 1H average at slot close');
    actionHint.className = `num-xs ${isAbove ? 'text-green' : 'text-red'}`;
  }
  const plazaLive = document.getElementById('plaza-live-price');
  if (plazaLive) plazaLive.textContent = liveText;
  const plazaDelta = document.getElementById('plaza-target-delta');
  if (plazaDelta) {
    plazaDelta.textContent = deltaPct === null
      ? L('价格待同步', 'Syncing price')
      : isAbove
        ? L(`高于目标 +${deltaPct.toFixed(1)}%`, `Above +${deltaPct.toFixed(1)}%`)
        : L(`距目标 ${deltaPct.toFixed(1)}%`, `Gap ${deltaPct.toFixed(1)}%`);
    plazaDelta.className = `chip ${deltaPct === null ? 'chip-muted' : (isAbove ? 'chip-green' : 'chip-red')} mono`;
  }
  const teamLive = document.getElementById('team-battle-price');
  if (teamLive) teamLive.textContent = liveText;
  const teamDelta = document.getElementById('team-battle-delta');
  if (teamDelta) {
    teamDelta.textContent = deltaPct === null ? '—' : `${isAbove ? '+' : ''}${deltaPct.toFixed(1)}%`;
    teamDelta.className = `chip ${deltaPct === null ? 'chip-muted' : (isAbove ? 'chip-green' : 'chip-red')} mono`;
  }
}

const _loopTimers = { display: null, demo: null, poll: null };
let _loopLifecycleBound = false;
let _syncInFlight = false;
let _pollConsecutiveFailures = 0;

function setManagedInterval(key, fn, ms) {
  if (_loopTimers[key] != null) clearInterval(_loopTimers[key]);
  _loopTimers[key] = setInterval(fn, ms);
}

function clearManagedPollTimer() {
  if (_loopTimers.poll != null) {
    clearTimeout(_loopTimers.poll);
    _loopTimers.poll = null;
  }
}

/** 计算下一次轮询延迟：带 ±15% 随机错峰与连续失败指数退避（封顶 120 秒，不低于 5 秒）。 */
export function computeNextPollDelayMs(basePollMs = 15000, consecutiveFailures = 0, rand = Math.random) {
  const safeBase = Math.max(5000, Number(basePollMs) || 15000);
  const exp = Math.min(Math.max(0, Math.floor(Number(consecutiveFailures) || 0)), 4);
  const backedOff = Math.min(safeBase * (2 ** exp), 120000);
  const jitterFactor = 0.85 + (Math.min(1, Math.max(0, Number(rand()) || 0)) * 0.30);
  return Math.max(5000, Math.round(backedOff * jitterFactor));
}

function clearAllLoops() {
  for (const key of Object.keys(_loopTimers)) {
    if (_loopTimers[key] != null) {
      if (key === 'poll') clearTimeout(_loopTimers[key]);
      else clearInterval(_loopTimers[key]);
      _loopTimers[key] = null;
    }
  }
}

function runManagedSync() {
  if (_syncInFlight) return Promise.resolve(false);
  _syncInFlight = true;
  return Promise.resolve(syncData())
    .then(() => {
      if (store.state.liveError) _pollConsecutiveFailures = Math.min(_pollConsecutiveFailures + 1, 4);
      else _pollConsecutiveFailures = 0;
      return !store.state.liveError;
    })
    .catch(() => {
      _pollConsecutiveFailures = Math.min(_pollConsecutiveFailures + 1, 4);
      return false;
    })
    .finally(() => {
      _syncInFlight = false;
    });
}

function scheduleNextPoll() {
  if (config.isDemo) return;
  clearManagedPollTimer();
  const delay = computeNextPollDelayMs(config.pollMs, _pollConsecutiveFailures);
  const timer = setTimeout(() => {
    _loopTimers.poll = null;
    if (document.hidden) {
      scheduleNextPoll();
      return;
    }
    runManagedSync().finally(() => {
      scheduleNextPoll();
    });
  }, delay);
  if (typeof timer?.unref === 'function') timer.unref();
  _loopTimers.poll = timer;
}

function restoreLoopsOnPageShow(ev) {
  // 浏览器从 bfcache 恢复（或 pagehide 后重显）时，单例恢复倒计时与轮询，绝不启动重复定时器。
  if (_loopTimers.display == null) startDisplayLoop();
  if (!config.isDemo) {
    if (_loopTimers.poll == null) scheduleNextPoll();
    if (ev?.persisted && !document.hidden) runManagedSync();
  }
}

function bindLoopLifecycle() {
  if (_loopLifecycleBound) return;
  _loopLifecycleBound = true;
  globalThis.window?.addEventListener?.('pagehide', clearAllLoops);
  globalThis.window?.addEventListener?.('pageshow', restoreLoopsOnPageShow);
}

function startDisplayLoop() {
  bindLoopLifecycle();
  setManagedInterval('display', () => {
    if (document.hidden) return;
    const r = store.state.round;
    if (typeof r.countdownSec === 'number' && r.countdownSec > 0) r.countdownSec -= 1;
    if (typeof r.earlyBirdSec === 'number' && r.earlyBirdSec > 0) r.earlyBirdSec -= 1;
    r.activeCandleSec = r.activeCandleEndAt ? Math.max(0, Math.ceil((r.activeCandleEndAt - serverNowMs()) / 1000)) : null;

    const uiState = deriveRoundUiState({ detail: r, user: store.state.user, serverNowMs: serverNowMs() });
    const stakeDeadline = document.getElementById('q-stake-phase-text');
    if (stakeDeadline) {
      const timestamp = Number(r.stakeCloseAt);
      const deadlineMs = timestamp < 1e12 ? timestamp * 1000 : timestamp;
      const secondsLeft = Math.ceil((deadlineMs - serverNowMs()) / 1000);
      stakeDeadline.textContent = secondsLeft > 0
        ? L(`距封盘 ${formatTimer(secondsLeft)} · 封盘后禁进禁出`, `Closes in ${formatTimer(secondsLeft)} · No entry or exit after close`)
        : L('封盘后禁进禁出', 'No entry or exit after close');
    }
    const stageView = document.getElementById('quest-stage-view');
    if (stageView && stageView.dataset.reportMode === 'historical') {
      return;
    }
    if (stageView && stageView.dataset.stage !== uiState.stage) {
      if (shouldDeferRouteRender(document)) pendingDeferredRender = true;
      else renderCurrentRoute();
      return;
    }
    const posCdSec = uiState.countdownMs !== null ? Math.ceil(uiState.countdownMs / 1000) : null;
    const cdText = posCdSec !== null && posCdSec > 0
      ? formatTimer(posCdSec)
      : (r.detailLoading ? L('加载中…', 'Loading…') : uiState.countdownLabel);
    const isUrgent = posCdSec !== null && posCdSec > 0 && posCdSec <= 3600;
    const roundCd = document.getElementById('round-cd');
    if (roundCd) {
      roundCd.textContent = cdText;
      if (roundCd.parentElement?.classList?.contains('sw-price-cd')) {
        roundCd.parentElement.classList.toggle('is-urgent', isUrgent);
      }
    }
    const teamCd = document.getElementById('team-battle-cd');
    if (teamCd) teamCd.textContent = cdText;
    const earlyCd = document.getElementById('early-cd');
    if (earlyCd) earlyCd.textContent = r.earlyBirdSec === null || r.earlyBirdSec === undefined ? L('待确认', 'Pending') : formatTimer(r.earlyBirdSec);
    const earlyWinEl = document.getElementById('early-window-cd');
    const lockCard = document.querySelector('[data-lock-phase]');
    const liveLockPhase = uiState.stage === 'stake' ? (uiState.inFirst6h ? 'first6h' : 'standard') : null;
    if (lockCard && (lockCard.dataset.lockPhase || null) !== liveLockPhase) {
      if (shouldDeferRouteRender(document)) pendingDeferredRender = true;
      else renderCurrentRoute();
      return;
    }
    if (earlyWinEl) {
      earlyWinEl.textContent = uiState.earlyCountdownMs === null
        ? L('待确认', 'Pending') : formatTimer(Math.ceil(uiState.earlyCountdownMs / 1000));
    }
    const candleCd = document.getElementById('active-candle-cd');
    if (candleCd) {
      const hasActive = Array.isArray(r.candles) && r.candles.some(c => c.status === 'active');
      candleCd.textContent = hasActive && r.activeCandleSec > 0 ? `${L('剩余', 'Left')} ${formatTimer(r.activeCandleSec).slice(r.activeCandleSec >= 3600 ? 0 : 3)}` : L('待确认', 'Awaiting confirmation');
    }
    const rawExpAt = Number(store.state.prediction?.pendingExpiresAt);
    if (Number.isFinite(rawExpAt) && rawExpAt > 0) {
      const expAtMs = rawExpAt < 1e12 ? rawExpAt * 1000 : rawExpAt;
      const rem = Math.max(0, Math.floor((expAtMs - serverNowMs()) / 1000));
      document.querySelectorAll('#pred-exp-cd, [data-pred-exp-cd]').forEach((el) => {
        const isVault = el.getAttribute('data-pred-exp-cd') === 'vault';
        const prefix = isVault ? L('作废倒计时', 'Expires') : L('距过期', 'Expires in');
        el.textContent = rem > 0 ? `${prefix} ${formatTimer(rem)}` : L('已过期', 'Expired');
      });
    }
  }, 1000);

  if (!config.isDemo) return;

  setManagedInterval('demo', () => {
    if (document.hidden) return;
    const demoMod = peekDemoModule();
    if (!demoMod) return;
    const r = store.state.round;
    const nextPrice = demoMod.tickDemoPrice(r);

    const sLine = document.getElementById('spark-line');
    const sArea = document.getElementById('spark-area');
    const sDot = document.getElementById('spark-dot');
    const heavy = peekHeavyComponents();
    if (sLine && sArea && sDot && heavy?.buildSparklineSvgPath) {
      const sp = heavy.buildSparklineSvgPath(r.priceHistory);
      sLine.setAttribute('d', sp.line);
      sArea.setAttribute('d', sp.area);
      sDot.setAttribute('cx', sp.last.x);
      sDot.setAttribute('cy', sp.last.y);
    }

    const twapP = document.getElementById('live-twap-val');
    if (twapP) twapP.textContent = fmtUsdOrDash(nextPrice);
    syncLivePriceDomInPlace(r);
  }, 2600);
}

// Scroll-aware header elevation
window.addEventListener('scroll', () => {
  headerEl.classList.toggle('scrolled', window.scrollY > 6);
}, { passive: true });

// Bootstrap — 默认任天堂雪白亮色主题（尊重用户已保存于 a9_ui_prefs_v1 的 Switch 暗夜偏好）
initAutoLanguage();
applyTheme(store.state.settings?.themeMode || 'light');
applyHapticsPref(store.state.settings?.hapticsEnabled !== false);
applyMotionPref(Boolean(store.state.settings?.reducedMotion));
try {
  const motionMql = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  if (motionMql) {
    if (typeof motionMql.addEventListener === 'function') motionMql.addEventListener('change', syncRunningMotionState);
    else if (typeof motionMql.addListener === 'function') motionMql.addListener(syncRunningMotionState);
  }
} catch (_) {}
const setupTelegramUI = () => {
  A9TMA.init();
  A9TMA.setSettingsButton(true, openMoreQuickSheet);
};
setupTelegramUI();
window.addEventListener('a9:telegram-ready', setupTelegramUI, { once: true });

if (config.apiOverrideRejected && config.apiOverrideError) {
  showToast(config.apiOverrideError, 'amber');
}

const startParsed = A9TMA.parseStartParam();
if (startParsed?.type === 'invalid-poster') showToast(L('海报目标无效，请向好友索取新链接。', 'Invalid poster destination. Ask your friend for a new link.'), 'amber');
const rawRef = new URLSearchParams(window.location.search).get('ref') || '';
const inviteCode = /^[A-Za-z0-9]{6}$/.test(rawRef) ? rawRef.toUpperCase() : null;
if (inviteCode || startParsed?.ref) store.setReferrerId(inviteCode || startParsed.ref);

if (startParsed?.scrollTarget) {
  store.state.referral.pendingScrollTarget = startParsed.scrollTarget;
}
if (startParsed && (startParsed.type === 'bet' || startParsed.type === 'round' || startParsed.type === 'burn')) {
  store.state.referral.pendingDeepLink = {
    type: startParsed.type,
    roundId: startParsed.roundId || startParsed.id || '',
    scrollTarget: startParsed.scrollTarget || null,
  };
}

const submittedInvites = new Set();
window.addEventListener('a9:wallet-session-changed', () => {
  if (config.isDemo) return;
  syncSeq += 1;
  lastDataKey = '';
  store.clearPrivateData();
  closeModal();
  renderCurrentRoute();
});
tonConnect.restoreOnStartup(renderCurrentRoute, () => {
  const session = getWalletSession();
  warmVerifiedPortfolio();
  const referrerId = startParsed?.ref || store.state.referral.referrerId || null;
  if (config.isDemo || !session || (!inviteCode && !referrerId) || submittedInvites.has(session.walletKey)) return;
  submittedInvites.add(session.walletKey);
  submitStartAppAttribution({
    ref: inviteCode,
    startParam: startParsed?.isAttribution || startParsed?.ref ? startParsed.raw : null,
    referrerId,
  }).then((result) => {
    if (result?.referrerId && getWalletSession()?.walletKey === session.walletKey) store.setReferrerId(result.referrerId);
  }).catch(() => submittedInvites.delete(session.walletKey));
});

/** 单屏宝箱双人同行礼弹窗（startapp=chest_<chestId> 落地闭环，规则与门槛不变） */
async function openChestAssistModal(chestId) {
  if (!chestId) return;
  let chest = null;
  let loadFailed = false;
  try {
    chest = await fetchChestById(chestId);
  } catch (_) {
    chest = null;
    loadFailed = true;
  }
  const hasDetail = Boolean(chest);
  const label = hasDetail ? L(chest.labelZh, chest.labelEn) : L('好友的 A9 宝箱', "Friend's A9 Chest");
  const cur = hasDetail ? Number(chest.currentAssists || 0) : null;
  const req = hasDetail ? Number(chest.requiredAssists || 2) : null;
  const isBoost = chest?.source === 'SHOP_BOOST';
  const connected = Boolean(store.state.user?.connected);

  openModal(`
    <div class="sheet-handle"></div>
    <div class="row-between" style="margin-bottom:8px;">
      <div class="card-title">${icon('bolt', 15, 'text-gold')} ${isBoost ? L('A9 固定宝箱（含保底冲关卡）', 'A9 Fixed Chest (with Quest Cards)') : L('双人同行礼 · 开启 A9 宝箱', 'Co-Op Chest Gift · A9')}</div>
      <button class="icon-btn" id="chest-assist-close" aria-label="Close" type="button">${icon('x', 15)}</button>
    </div>
    <div class="sub-tile" style="margin-bottom:12px;">
      <div class="row-between">
        <strong>${escapeHtml(label)}</strong>
        <span class="chip ${isBoost ? 'chip-green' : 'chip-gold'} mono">${!hasDetail ? L('待核验', 'Pending') : isBoost ? L('固定 A9 到钱包 · 冲关卡到金库', 'A9 to Wallet · Cards to Vault') : `${cur}/${req} ${L('同行', 'co-op')}`}</span>
      </div>
      <div class="num-xs text-sec" style="margin-top:6px;line-height:1.5;">
        ${!hasDetail
          ? L('暂时无法读取宝箱。请重试或连接钱包。', 'Chest details pending verification. Tap retry below or connect your TON wallet.')
          : isBoost
            ? L('六档付费宝箱的固定 A9 直发钱包，保底冲关卡进入金库。冲关卡仅提供入场额度，不含 A9 本金。免费青铜新手箱开出 2 张绑定 T1。', 'Six paid chest tiers deliver fixed A9 to your wallet and guaranteed Quest Cards to Vault. Cards provide entry quota only. A free Bronze Starter Chest grants 2 bound T1 cards.')
            : L(`双向开箱礼：帮好友助力开启【${escapeHtml(label)}】（冲关卡奖励），确认同行后立刻为你发放可秒开的专属青铜新手箱（打开得 2×T1 绑定冲关卡）！`, `Co-op gift: assist [${escapeHtml(label)}] (Quest Card rewards) and instantly unlock your own Starter Bronze Chest (opens to 2×T1 bound Quest Cards)!`)}
      </div>
    </div>
    ${loadFailed ? `<button class="btn btn-secondary" id="btn-retry-chest-detail" type="button" style="margin-bottom:10px;">${L('重试读取宝箱详情', 'Retry Loading Details')}</button>` : ''}
    ${isBoost ? `
      <button class="btn btn-primary" id="btn-chest-go-mall" type="button">${icon('bolt', 15)} ${L('前往宝箱商城', 'Open Chest Mall')}</button>
    ` : `
      <div class="num-xs text-muted" style="margin-bottom:12px;">
        ${L('链上防刷校验：仅需连接链上已激活 TON 钱包（0 扣款），确认同行后将同步记录同行礼资格。', 'On-chain anti-sybil check: active TON wallet required (0 transfer) to confirm your co-op gift.')}
      </div>
      <button class="btn btn-primary" id="btn-do-chest-assist" type="button">
        ${icon(connected ? 'checkCircle' : 'wallet', 15)} ${connected ? L('确认同行礼', 'Confirm Co-Op Gift') : L('连接 TON 钱包 · 领双向开箱礼', 'Connect TON Wallet for Co-Op Gift')}
      </button>
    `}
  `);

  document.getElementById('chest-assist-close').onclick = closeModal;
  const retryBtn = document.getElementById('btn-retry-chest-detail');
  if (retryBtn) retryBtn.onclick = () => openChestAssistModal(chestId);
  const goMallBtn = document.getElementById('btn-chest-go-mall');
  if (goMallBtn) goMallBtn.onclick = () => { A9Haptic.light(); closeModal(); navigate('/market'); };
  const btn = document.getElementById('btn-do-chest-assist');
  if (btn) btn.onclick = async () => {
    if (!store.state.user?.connected) {
      tonConnect.openConnectModal(() => openChestAssistModal(chestId));
      return;
    }
    btn.disabled = true;
    try {
      const res = await assistChestById(chestId, store.state.user.address);
      A9Haptic.success();
      closeModal();
      showToast(res?.helperGrantedStarter
        ? L('同行礼已生效！请前往宝箱商城或我的奖励查看。', 'Co-op gift active! Check Chest Mall or My Rewards.')
        : L('同行确认成功！', 'Co-op confirmed!'));
      navigate('/market');
    } catch (e) {
      A9Haptic.error();
      showToast(e?.message || L('同行确认失败，请确认已连接链上活跃钱包', 'Co-op failed; active wallet required'), 'amber');
      btn.disabled = false;
    }
  };
}

renderCurrentRoute();

function applyLaunchRoute() {
  if (startParsed?.route) window.location.hash = `#${startParsed.route}`;
  else if (!window.location.hash || /^#tgWebApp/i.test(window.location.hash)) window.location.hash = '#/round';
}

// The Telegram SDK still needs to read its launch fragment before the router replaces it.
if (/^#tgWebApp/i.test(window.location.hash) && !window.Telegram?.WebApp && !window.__A9_TELEGRAM_SCRIPT_DONE__) {
  window.addEventListener('a9:telegram-ready', applyLaunchRoute, { once: true });
} else {
  applyLaunchRoute();
}

let lastRuntimeErrAt = 0;
function handleRuntimeError(msg) {
  const now = Date.now();
  if (now - lastRuntimeErrAt < 6000) return;
  lastRuntimeErrAt = now;
  showToast(msg || L('页面遇到临时异常，可稍后重试', 'Temporary error occurred, please retry'), 'amber');
}
window.addEventListener('error', () => handleRuntimeError());
window.addEventListener('unhandledrejection', () => handleRuntimeError());

function renderOnHistoryChange(event) {
  // A deep-link handler may consume its query with replaceState during popstate.
  // The following hashchange still reports the original navigation destination.
  if (event?.type === 'hashchange' && event.newURL === renderedLocation) {
    renderedLocation = window.location.href;
    return;
  }
  if (renderedLocation === window.location.href) return;
  renderCurrentRoute({ restoreScroll: event?.type === 'popstate' });
}
window.addEventListener('popstate', renderOnHistoryChange);
window.addEventListener('hashchange', renderOnHistoryChange);
desktopNavigation?.addEventListener?.('change', () => renderTabBar(matchRoute(window.location.hash).route));
window.addEventListener('a9:location-synced', () => {
  renderedLocation = window.location.href;
});
window.addEventListener('a9:force-sync', () => syncData({ forceRender: true }));
store.subscribe(() => renderHeader(matchRoute(window.location.hash).route));
pendingTxManager.subscribe(() => syncPendingTxBanner());
window.addEventListener('a9:interaction-idle', flushDeferredRender);
document.addEventListener('focusout', () => setTimeout(flushDeferredRender, 0));
let displayLoopStarted = false;
let bootInFlight = false;
async function bootApp() {
  if (bootInFlight) return;
  bootInFlight = true;
  try {
    if (config.isDemo) {
      await store.ensureDemoReady();
    }
    await syncData({ forceRender: true });
    if (startParsed?.type === 'chest' && startParsed?.chestId) {
      openChestAssistModal(startParsed.chestId);
    }
    if (!displayLoopStarted) {
      displayLoopStarted = true;
      startDisplayLoop();
    }
    if (simDrawerEl && !simDrawerEl.classList.contains('hidden')) {
      openSimDrawer();
    }
  } catch (error) {
    lastLoadError = error;
    dataReady = false;
    const activeRoute = matchRoute(window.location.hash || '#/round').route;
    if (!ROUTES_ALLOW_WITHOUT_SNAPSHOT.has(activeRoute.path)) {
      renderDataError(error);
    }
    if (simDrawerEl && !simDrawerEl.classList.contains('hidden')) {
      openSimDrawer();
    }
  } finally {
    bootInFlight = false;
  }
}

bootApp();
if (!config.isDemo) {
  bindLoopLifecycle();
  scheduleNextPoll();
  document.addEventListener?.('visibilitychange', () => {
    if (!document.hidden) {
      if (_loopTimers.display == null) startDisplayLoop();
      runManagedSync().finally(() => scheduleNextPoll());
    }
  });
}
