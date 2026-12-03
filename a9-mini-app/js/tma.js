/**
 * A9 Telegram Mini App (TMA) Native SDK Bridge & Multimodal Haptic Engine
 * Works natively inside Telegram WebApp and gracefully falls back in standalone browsers.
 */

const getTg = () => (typeof window !== 'undefined' ? window.Telegram?.WebApp : null);
const readTelegramParams = () => {
  const location = typeof window !== 'undefined' ? window.location : null;
  const query = new URLSearchParams(location?.search);
  const fragment = new URLSearchParams((location?.hash || '').replace(/^#/, ''));
  const get = (key) => query.get(key) || fragment.get(key);
  return {
    withPlatform: Boolean(get('tgWebAppPlatform')),
    rawData: get('tgWebAppData'),
    start: get('tgWebAppStartParam'),
  };
};
const launchParams = readTelegramParams();

export function isTelegramEnvironment() {
  if (typeof window === 'undefined') return false;
  const current = readTelegramParams();
  return Boolean(getTg()?.initData || launchParams.rawData || launchParams.withPlatform || current.rawData
    || current.withPlatform || /Telegram/i.test(globalThis.navigator?.userAgent || ''));
}

const WALLET_RETURN_ROUTES = Object.freeze({
  round: '/round',
  rewards: '/rewards',
  market: '/market',
  market_cards: '/market?tab=cards',
  market_sell: '/market?tab=cards&sub=sell',
  market_orders: '/market?tab=cards&sub=orders',
  market_fuse: '/market?tab=fuse',
  team: '/team',
  records: '/records',
  profile: '/profile',
  rules: '/rules',
});

/** Only known, non-sensitive routes can be embedded in Telegram start parameters. */
export function walletReturnStartParam(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  const [path, query = ''] = raw.split('?');
  if (path === '/market' || path === '/internal/market') {
    const params = new URLSearchParams(query);
    if (params.get('tab') === 'fuse') return 'tonconnect_market_fuse';
    if (params.get('tab') === 'cards') {
      const sub = params.get('sub');
      if (sub === 'sell' || sub === 'orders') return `tonconnect_market_${sub}`;
      return 'tonconnect_market_cards';
    }
    return 'tonconnect_market';
  }
  const route = path === '/vault' || path === '/claim' ? '/rewards' : path;
  const entry = Object.entries(WALLET_RETURN_ROUTES).find(([, value]) => value === route);
  return entry ? `tonconnect_${entry[0]}` : 'tonconnect';
}

export const A9TMA = {
  isTelegram() {
    const tg = getTg();
    return Boolean(tg && tg.initData && tg.initData.length > 0);
  },

  _eventsBound: false,
  _visualViewportBound: false,
  _initializedWebApp: null,

  syncSafeArea() {
    if (typeof document === 'undefined' || !document.documentElement?.style) return;
    const tg = getTg();
    const rootStyle = document.documentElement.style;
    const sides = ['top', 'bottom', 'left', 'right'];
    const applyInsets = (prefix, obj) => {
      for (const side of sides) {
        const prop = `${prefix}-${side}`;
        const raw = obj && typeof obj === 'object' ? obj[side] : undefined;
        const n = (raw !== null && raw !== undefined && raw !== '') ? Number(raw) : NaN;
        if (Number.isFinite(n) && n >= 0) {
          rootStyle.setProperty(prop, `${Math.round(n)}px`);
        } else {
          rootStyle.removeProperty?.(prop);
        }
      }
    };
    try {
      applyInsets('--tg-safe-area-inset', tg?.safeAreaInset);
      applyInsets('--tg-content-safe-area-inset', tg?.contentSafeAreaInset);
      const stableH = Number(tg?.viewportStableHeight);
      if (Number.isFinite(stableH) && stableH > 0) {
        rootStyle.setProperty('--tg-viewport-stable-height', `${Math.round(stableH)}px`);
      } else {
        rootStyle.removeProperty?.('--tg-viewport-stable-height');
      }
    } catch (_) {}
  },

  _kbBlurTimer: null,
  _baseViewportHeight: 0,

  syncKeyboardInset() {
    if (typeof document === 'undefined' || typeof window === 'undefined' || !document.documentElement?.style) return 0;
    try {
      const vv = window.visualViewport;
      const winH = Number(window.innerHeight) || 0;
      const stableH = Number(getTg()?.viewportStableHeight) || 0;
      if (winH > this._baseViewportHeight) this._baseViewportHeight = winH;
      if (stableH > this._baseViewportHeight) this._baseViewportHeight = stableH;

      const active = document.activeElement;
      const tag = String(active?.tagName || '').toUpperCase();
      const inputFocused = Boolean(active && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable === true));

      let kbInset = 0;
      let kbOpen = false;
      const zoomed = Boolean(vv && Number.isFinite(vv.scale) && Math.abs(vv.scale - 1) > 0.05);
      if (!zoomed && vv && Number.isFinite(vv.height) && winH > 0) {
        const kbHeight = Math.round(winH - vv.height);
        const offsetTop = Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
        const insetRaw = Math.max(0, Math.round(winH - vv.height - offsetTop));
        if (kbHeight >= 90 && (inputFocused || document.documentElement.dataset?.kbOpen === 'true')) {
          kbOpen = true;
          kbInset = insetRaw;
        }
      }
      if (!kbOpen && !zoomed && inputFocused && this._baseViewportHeight > 0) {
        const curH = Math.min(winH || this._baseViewportHeight, Number(vv?.height) || this._baseViewportHeight);
        if (this._baseViewportHeight - curH >= 90) {
          kbOpen = true;
        }
      }
      if (!kbOpen && !inputFocused) {
        const freshBase = Math.max(winH, stableH);
        if (freshBase > 0) this._baseViewportHeight = freshBase;
      }

      const root = document.documentElement;
      if (vv && Number.isFinite(vv.height) && vv.height > 0) {
        root.style.setProperty('--wv-vv-height', `${Math.round(vv.height)}px`);
      } else {
        root.style.removeProperty?.('--wv-vv-height');
      }
      if (kbInset > 0) {
        root.style.setProperty('--wv-kb-inset', `${kbInset}px`);
      } else {
        root.style.removeProperty?.('--wv-kb-inset');
      }
      if (kbOpen) {
        if (root.dataset) root.dataset.kbOpen = 'true';
      } else {
        if (root.dataset) delete root.dataset.kbOpen;
      }
      return kbInset;
    } catch (_) {
      return 0;
    }
  },

  ensureFocusedInputVisible() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    try {
      this.syncKeyboardInset();
      const active = document.activeElement;
      if (!active) return;
      const tag = String(active.tagName || '').toUpperCase();
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && active.isContentEditable !== true) return;
      if (typeof active.getBoundingClientRect !== 'function' || typeof active.scrollIntoView !== 'function') return;
      const rect = active.getBoundingClientRect();
      const vvH = Number(window.visualViewport?.height) || Number(getTg()?.viewportHeight) || window.innerHeight || 0;
      if (vvH > 0 && (rect.bottom > vvH - 16 || rect.top < 56)) {
        active.scrollIntoView({ block: 'nearest', behavior: isReducedMotion() ? 'auto' : 'smooth' });
      }
    } catch (_) {}
  },

  init() {
    const tg = getTg();
    this.syncSafeArea();
    this.syncKeyboardInset();
    if (!this._visualViewportBound && typeof window !== 'undefined') {
      this._visualViewportBound = true;
      const onViewportChange = () => this.ensureFocusedInputVisible();
      if (typeof window.visualViewport?.addEventListener === 'function') {
        window.visualViewport.addEventListener('resize', onViewportChange);
        window.visualViewport.addEventListener('scroll', onViewportChange);
      }
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('focusin', () => {
          if (this._kbBlurTimer) {
            clearTimeout(this._kbBlurTimer);
            this._kbBlurTimer = null;
          }
          onViewportChange();
        });
        document.addEventListener('focusout', () => {
          if (this._kbBlurTimer) clearTimeout(this._kbBlurTimer);
          this._kbBlurTimer = setTimeout(() => {
            const el = document.activeElement;
            const t = String(el?.tagName || '').toUpperCase();
            if (el && (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || el.isContentEditable === true)) return;
            this.syncKeyboardInset();
            this._kbBlurTimer = setTimeout(() => {
              this._kbBlurTimer = null;
              this.syncKeyboardInset();
            }, 260);
          }, 80);
        });
      }
    }
    if (!tg || this._initializedWebApp === tg) return;
    this._initializedWebApp = tg;
    try {
      tg.ready();
      tg.expand();
      tg.disableVerticalSwipes?.();
      const theme = document.documentElement.dataset.theme || 'light';
      this.syncTheme(theme);
      this.syncSafeArea();
      if (!this._eventsBound && typeof tg.onEvent === 'function') {
        this._eventsBound = true;
        const onInsetChange = () => this.syncSafeArea();
        tg.onEvent('viewportChanged', (event) => {
          if (event?.isStateStable === false) return;
          this.syncSafeArea();
          this.ensureFocusedInputVisible();
        });
        tg.onEvent('safeAreaChanged', onInsetChange);
        tg.onEvent('contentSafeAreaChanged', onInsetChange);
      }
    } catch (_) {
      // Safe fallback in browser preview
    }
  },

  syncTheme(theme) {
    const isDark = theme === 'dark';
    // B1：与 tokens.css 画布/底栏单源真值对齐（浅 #F4F5F8 / 暗 #121318）
    const bg = isDark ? '#121318' : '#F4F5F8';
    const bottomBg = isDark ? '#1A1D24' : '#FFFFFF';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', bg);
    const tg = getTg();
    if (!tg) return;
    try {
      tg.setHeaderColor?.(bg);
      tg.setBackgroundColor?.(bg);
      if (typeof tg.setBottomBarColor === 'function') {
        tg.setBottomBarColor(bottomBg);
      }
    } catch (_) {}
  },

  /** 交易签名/链上确认中开启防误关确认，完结后自动解除。 */
  setClosingConfirmation(enabled) {
    const tg = getTg();
    if (!tg) return;
    try {
      if (enabled) tg.enableClosingConfirmation?.();
      else tg.disableClosingConfirmation?.();
    } catch (_) {}
  },

  /** 原始 initData（服务端验签用）。非 Telegram 环境返回空串，绝不伪造。 */
  getRawInitData() {
    return this.isTelegram() ? String(getTg().initData) : '';
  },

  /** 仅在真实 Telegram WebApp 环境中返回真实用户，绝不伪造默认 ID */
  getRealTelegramUser() {
    if (!this.isTelegram()) return null;
    const u = getTg()?.initDataUnsafe?.user;
    if (!u?.id) return null;
    return {
      id: String(u.id),
      username: u.username ? `@${u.username}` : (u.first_name || `tg_${u.id}`),
      firstName: u.first_name || ''
    };
  },

  getUser() {
    const real = this.getRealTelegramUser();
    if (real) return real;
    // 非真实 Telegram 环境绝不默认伪造用户 ID（演示模式如需样例由 demo-data.js 提供）。
    return null;
  },

  /**
   * 安全解析 Telegram start_param / URL ?startapp=
   * 仅作只读路由导航与推荐归因解析，不触发任何资金动作；
   * 严格过滤非 [a-zA-Z0-9_-] 字符，防止深链 XSS / 路径注入。
   */
  parseStartParam() {
    const tg = getTg();
    const urlParams = new URLSearchParams(window.location.search);
    const current = readTelegramParams();
    const telegramStart = new URLSearchParams(current.rawData || launchParams.rawData || '').get('start_param');
    const rawParam = String(tg?.initDataUnsafe?.start_param || urlParams.get('startapp')
      || current.start || launchParams.start || telegramStart || '').trim().slice(0, 128);
    if (!rawParam) {
      const ref = urlParams.get('ref') || '';
      const scene = urlParams.get('from');
      if (!scene || !/^[a-z0-9]{6}$/i.test(ref)) return null;
      const team = urlParams.get('team') || '';
      const chest = urlParams.get('chest') || '';
      const round = urlParams.get('round') || '';
      if (scene === 'squad' && /^(?:G|T|TM|TEAM)-[a-z0-9-]{1,32}$/i.test(team)) {
        return { type: 'invite', teamId: team, ref, route: '/team?invite=' + encodeURIComponent(team) };
      }
      if (scene === 'assist' && /^[a-z0-9_-]{1,80}$/i.test(chest)) {
        return { type: 'chest', chestId: chest, ref, route: '/internal/market' };
      }
      if (scene === 'round' && /^[1-9][0-9]{0,9}$/.test(round) && Number(round) <= 4294967295) {
        return { type: 'round', roundId: round, ref, route: '/round?dl=round&round=' + round, scrollTarget: 'race' };
      }
      if (scene === 'chest') return { type: 'market', ref, route: '/market' };
      return { type: 'invalid-poster', ref, route: '/round' };
    }
    const sanitizeToken = (v, maxLen = 64) => String(v || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, maxLen);

    const safeRaw = sanitizeToken(rawParam, 64);
    const returnMatch = rawParam.match(/^tonconnect_(market_cards|market_sell|market_orders|market_fuse|round|rewards|market|team|records|profile|rules)(?:-|$)/i);
    if (returnMatch) {
      const route = WALLET_RETURN_ROUTES[returnMatch[1].toLowerCase()];
      return { raw: safeRaw, type: 'wallet-return', route, ref: '', isAttribution: false };
    }
    if (rawParam === 'plaza') return { raw: safeRaw, type: 'plaza', id: '', ref: '', route: '/challenge', scrollTarget: null, isAttribution: false };
    if (rawParam === 'round') return { raw: safeRaw, type: 'round', id: '', ref: '', route: '/round', scrollTarget: null, isAttribution: false };
    if (rawParam === 'claim') return { raw: safeRaw, type: 'claim', id: '', ref: '', route: '/claim', scrollTarget: null, isAttribution: false };
    if (rawParam === 'warmup') return { raw: safeRaw, type: 'warmup', id: '', ref: '', route: '/warmup', scrollTarget: null, isAttribution: false };
    if (rawParam === 'market') return { raw: safeRaw, type: 'market', id: '', ref: '', route: '/internal/market', scrollTarget: null, isAttribution: false };
    if (rawParam === 'profile') return { raw: safeRaw, type: 'profile', id: '', ref: '', route: '/profile', scrollTarget: null, isAttribution: false };
    if (rawParam === 'team') return { raw: safeRaw, type: 'team', id: '', ref: '', route: '/team', scrollTarget: null, isAttribution: false };
    if (rawParam === 'leaderboard') return { raw: safeRaw, type: 'leaderboard', id: '', ref: '', route: '/leaderboard', scrollTarget: null, isAttribution: false };
    if (rawParam === 'rules') return { raw: safeRaw, type: 'rules', id: '', ref: '', route: '/rules', scrollTarget: null, isAttribution: false };

    // 1) invite_<teamId>_<referrerId>、invite_<teamId> 或 invite_<referrerId>（与后端 social-store.mjs / tg-broadcaster.mjs 规则完全一致）
    if (/^(?:invite|i)_/i.test(safeRaw)) {
      const rest = safeRaw.slice(safeRaw.indexOf('_') + 1);
      if (!rest) return null;
      const teamMatch = rest.match(/^((?:G|T|TM|TEAM)-[A-Za-z0-9-]+)_(.+)$/i);
      if (teamMatch) {
        const tid = sanitizeToken(teamMatch[1], 48);
        return {
          raw: safeRaw,
          type: 'invite',
          id: tid,
          teamId: tid,
          ref: sanitizeToken(teamMatch[2], 64),
          route: '/team?invite=' + encodeURIComponent(tid),
          scrollTarget: null,
          isAttribution: true,
        };
      }
      if (/^i_/i.test(safeRaw)) return null;
      const teamOnlyMatch = rest.match(/^((?:G|T|TM|TEAM)-[A-Za-z0-9-]+)$/i);
      if (teamOnlyMatch) {
        const tid = sanitizeToken(teamOnlyMatch[1], 48);
        return {
          raw: safeRaw,
          type: 'invite',
          id: tid,
          teamId: tid,
          ref: '',
          route: '/team?invite=' + encodeURIComponent(tid),
          scrollTarget: null,
          isAttribution: false,
        };
      }
      return {
        raw: safeRaw,
        type: 'invite',
        id: '',
        teamId: '',
        ref: sanitizeToken(rest, 64),
        route: '/team/invite',
        scrollTarget: null,
        isAttribution: true,
      };
    }

    const parts = safeRaw.split('_');
    const type = sanitizeToken(parts[0], 16).toLowerCase();
    if (type === 'warmup') {
      const hasThreeParts = parts.length >= 3 && /^\d{1,6}$/.test(parts[1] || '');
      const isRoundOnly = parts.length === 2 && /^\d{1,4}$/.test(parts[1] || '');
      const targetRound = (hasThreeParts || isRoundOnly) ? parts[1] : '';
      const ref = hasThreeParts
        ? sanitizeToken(parts.slice(2).join('_'), 64)
        : (isRoundOnly ? '' : sanitizeToken(parts.slice(1).join('_'), 64));
      return {
        raw: safeRaw,
        type: 'warmup',
        id: targetRound,
        ref,
        route: targetRound ? `/warmup?round=${encodeURIComponent(targetRound)}` : '/warmup',
        scrollTarget: null,
        isAttribution: Boolean(ref),
      };
    }
    if (type === 'chest') {
      let chestId = '';
      let ref = '';
      if (parts[1] === 'ch' && parts[2]) {
        chestId = sanitizeToken(`ch_${parts[2]}`, 48);
        ref = sanitizeToken(parts.slice(3).join('_'), 64);
      } else {
        chestId = sanitizeToken(parts[1], 48);
        ref = sanitizeToken(parts.slice(2).join('_'), 64);
      }
      return { raw: safeRaw, type: 'chest', id: chestId, ref, route: '/internal/market', scrollTarget: null, chestId, isAttribution: true };
    }
    const id = sanitizeToken(parts[1], 48);
    const ref = sanitizeToken(parts.slice(2).join('_'), 64);
    const parsedRoundId = /^\d{1,6}$/.test(id) ? id : '';

    if (type === 'bet' || type === 'round' || type === 'burn') {
      const qs = new URLSearchParams();
      qs.set('dl', type);
      if (parsedRoundId) qs.set('round', parsedRoundId);
      const scrollTarget = type === 'burn' ? 'burn' : 'race';
      return {
        raw: safeRaw,
        type,
        id,
        roundId: parsedRoundId,
        ref,
        route: `/round?${qs.toString()}`,
        scrollTarget,
        isAttribution: true,
      };
    }
    if (type === 'gallery') return { raw: safeRaw, type, id, ref, route: '/gallery', scrollTarget: null, isAttribution: true };
    if (type === 'proof') {
      const certId = id ? (id.startsWith('A9-STAKE-') ? id : `A9-STAKE-${id}`) : '';
      return { raw: safeRaw, type, id: certId, ref, route: certId ? `/proof/${certId}` : '/proof', scrollTarget: null, isAttribution: true };
    }
    return null;
  },

  getStartRoute() {
    return this.parseStartParam()?.route || null;
  },

  setBackButton(visible, onClick) {
    const tg = getTg();
    if (!tg?.BackButton) return;
    try {
      tg.BackButton.offClick(this._backHandler);
      if (visible && onClick) {
        this._backHandler = onClick;
        tg.BackButton.onClick(onClick);
        tg.BackButton.show();
      } else {
        tg.BackButton.hide();
      }
    } catch (_) {}
  },

  /**
   * Telegram 原生「设置」入口（右上角系统菜单项）。点击行为与头部自定义齿轮图标
   * 完全复用同一个回调（openMoreQuickSheet），两者并存：非 Telegram 环境下齿轮图标
   * 仍可用，SettingsButton 在不支持的客户端里是安全的空操作（optional chaining）。
   */
  setSettingsButton(visible, onClick) {
    const tg = getTg();
    if (!tg?.SettingsButton) return;
    try {
      tg.SettingsButton.offClick(this._settingsHandler);
      if (visible && onClick) {
        this._settingsHandler = onClick;
        tg.SettingsButton.onClick(onClick);
        tg.SettingsButton.show();
      } else {
        tg.SettingsButton.hide();
      }
    } catch (_) {}
  },

  /**
   * 绑定 Telegram 原生 MainButton 为「签名前风控确认」弹层的主要动作（仅限 tx-ux.js
   * 的 openTxRiskConfirmModal 单一共享入口调用，不在各业务页面里分散绑定）。
   * 弹层内原有的 #tx-confirm-ok 按钮保持不变，作为非 Telegram 浏览器环境下的回退；
   * 两者文案与可用状态保持同步，点击任一个都执行同一个回调。
   */
  bindMainButton({ text, onClick, enabled = true } = {}) {
    const tg = getTg();
    if (!tg?.MainButton) return false;
    try {
      tg.MainButton.offClick(this._mainButtonHandler);
      const isDark = document.documentElement?.dataset?.theme === 'dark';
      tg.MainButton.setParams({
        text: String(text || '').slice(0, 64),
        color: isDark ? '#D91424' : '#E60012',
        text_color: '#FFFFFF',
        is_active: Boolean(enabled),
        is_visible: true,
      });
      if (onClick) {
        this._mainButtonHandler = onClick;
        tg.MainButton.onClick(onClick);
      }
      return true;
    } catch (_) {
      return false;
    }
  },

  /** 隐藏并清理 MainButton 的点击绑定；必须在确认弹层的每一个退出路径（确认/取消/关闭/遮罩点击）都调用一次。 */
  hideMainButton() {
    const tg = getTg();
    if (!tg?.MainButton) return;
    try {
      tg.MainButton.offClick(this._mainButtonHandler);
      this._mainButtonHandler = null;
      tg.MainButton.hide();
    } catch (_) {}
  },

  openExternalLink(url) {
    const tg = getTg();
    if (tg?.openLink) {
      try { tg.openLink(url); return; } catch (_) {}
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  },

  shareInvite(link, text) {
    const tg = getTg();
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
    if (tg?.openTelegramLink) {
      tg.openTelegramLink(shareUrl);
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(`${text}\n${link}`).catch(() => {});
    }
  },

  /**
   * 安全封装 Telegram WebApp.shareToStory
   * 仅当传入合法公网 HTTPS 光栅图 URL（PNG/JPG，严禁 data:/blob:/svg）且原生 API 可用时直发；
   * 否则走降级闭环：保存 9:16 高清 PNG，由调用方同步复制专属深链并弹 Toast 提示。
   */
  shareToStory({ mediaUrl, text, widgetLink, fallbackCanvas, filename = 'A9-Story-9x16.png' } = {}) {
    const tg = getTg();
    const isValidHttpsRaster = typeof mediaUrl === 'string' && /^https:\/\/.+\.(png|jpe?g)(\?.*)?$/i.test(mediaUrl);
    if (isValidHttpsRaster && typeof tg?.shareToStory === 'function') {
      try {
        const params = {};
        if (text) params.text = text;
        if (widgetLink) params.widget_link = { url: widgetLink, name: 'Open A9' };
        tg.shareToStory(mediaUrl, params);
        return { mode: 'native' };
      } catch (_) {
        // 原生调用异常时无缝回退到本地保存 + 复制链接
      }
    }
    if (fallbackCanvas) {
      try {
        const link = document.createElement('a');
        link.download = filename;
        link.href = fallbackCanvas.toDataURL('image/png');
        link.click();
      } catch (_) {}
    }
    return { mode: 'fallback', widgetLink: widgetLink || '' };
  }
};

let hapticsEnabled = true;

function fallbackVib(pattern) {
  try {
    if (!A9TMA.isTelegram() && navigator.vibrate) navigator.vibrate(pattern);
  } catch (_) {}
}

/** 统一减弱动态效果判断：同时尊重系统 prefers-reduced-motion 与应用内偏好开关 */
export function isReducedMotion() {
  try {
    if (typeof document !== 'undefined' && document.documentElement?.dataset?.reducedMotion === 'true') {
      return true;
    }
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
      return true;
    }
  } catch (_) {}
  return false;
}

/**
 * A9 Native Haptic Engine (Telegram HapticFeedback + Web Vibration fallback)
 */
export const A9Haptic = {
  isEnabled() {
    return hapticsEnabled;
  },
  setEnabled(flag) {
    hapticsEnabled = Boolean(flag);
    return hapticsEnabled;
  },
  light()   { if (!hapticsEnabled) return; getTg()?.HapticFeedback?.impactOccurred?.('light');  fallbackVib(8); },
  medium()  { if (!hapticsEnabled) return; getTg()?.HapticFeedback?.impactOccurred?.('medium'); fallbackVib(14); },
  heavy()   { if (!hapticsEnabled) return; getTg()?.HapticFeedback?.impactOccurred?.('heavy');  fallbackVib(22); },
  tick()    { if (!hapticsEnabled) return; getTg()?.HapticFeedback?.selectionChanged?.();       fallbackVib(5); },
  success() { if (!hapticsEnabled) return; getTg()?.HapticFeedback?.notificationOccurred?.('success'); fallbackVib([10, 35, 18]); },
  warning() { if (!hapticsEnabled) return; getTg()?.HapticFeedback?.notificationOccurred?.('warning'); fallbackVib([14, 30, 14]); },
  error()   { if (!hapticsEnabled) return; getTg()?.HapticFeedback?.notificationOccurred?.('error');   fallbackVib([18, 40, 18]); }
};
