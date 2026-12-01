// A9 官网应用外壳：路由、数据装配、事件委托、倒计时与轮询。
//
// 设计约束：
// - `/` 默认进入冲关；主导航固定为 冲关 / 金库 / 市场 / 战队 + 帮助。
// - 历史深链全部保留（见 LEGACY_HASH），刷新、前进、返回都能恢复正确位置。
// - 实时功能区失败时只显示真实空态/异常态，绝不回填样例数据；上次成功结果保留但标记过期。
// - 资金动作在生产完全不触发请求：按钮带明确关闭原因，点击只提示，不创建订单、不弹签名。
import {
  site, store, messageFor, loadConfig, loadRounds, loadRoundDetail, loadMe,
  loadPortfolio, loadCards, loadListings, loadMarketOrders, loadPresaleOrders,
  loadTeam, clearPrivateState, api,
} from './api.js';
import { walletState, connect, disconnect, logoutAll, onWalletChange, restore, expectedChainId } from './wallet.js';
import { setLang, getLang, t } from './i18n.js';
import { escapeHtml, shortAddress } from './format.js';
import { toast, openModal, closeModal, isModalOpen, bindTablist, $, $$ } from './ui.js';
import { renderQuest, renderRoundModal } from './views/quest.js';
import { renderVault } from './views/vault.js';
import { renderMarket } from './views/market.js';
import { renderSquad } from './views/squad.js';
import { renderHelp } from './views/help.js';

const SECTIONS = ['quest', 'vault', 'market', 'squad'];
const TITLES = {
  quest: ['冲关', 'Quest'], vault: ['金库', 'Vault'], market: ['市场', 'Market'],
  squad: ['战队', 'Squad'], help: ['规则与帮助', 'Rules & help'],
};

/** 历史 hash / 深链 -> 现役路由。命中后把地址栏替换成新路由，保证刷新与返回一致。 */
const LEGACY_HASH = new Map([
  ['#observatory', '#/quest'], ['#unlock', '#/help'], ['#allocation', '#/help'],
  ['#ecosystem', '#/help'], ['#sandbox', '#/help'], ['#top', '#/quest'],
  ['#/internal/market', '#/market'], ['#/market?tab=cards', '#/market?tab=trade&sub=buy'],
  ['#/market?tab=fuse', '#/market?tab=fusion'], ['#/claim', '#/vault'], ['#/rewards', '#/vault'],
  ['#/warmup', '#/quest'], ['#/risk/audit', '#/quest'], ['#/team/invite', '#/squad'],
  ['#war', '#/quest'], ['#floor', '#/quest'], ['#ladder', '#/quest'], ['#supply', '#/help'],
  ['#cmd', '#/help'],
]);

const state = {
  route: { name: 'quest', tab: null, sub: null },
  inviteCode: null,
  loading: false,
  controller: null,
  tickTimer: null,
  pollTimer: null,
  lastRendered: '',
  error: null,
};

function parseRoute() {
  const raw = location.hash || '#/quest';
  const legacy = LEGACY_HASH.get(raw);
  if (legacy) {
    history.replaceState(null, '', legacy);
    return parseRoute();
  }
  const [path, queryString] = raw.replace(/^#/, '').split('?');
  const segments = path.split('/').filter(Boolean);
  const name = SECTIONS.includes(segments[0]) ? segments[0] : (segments[0] === 'help' ? 'help' : 'quest');
  const params = new URLSearchParams(queryString || '');
  const search = new URLSearchParams(location.search);
  const rawRef = params.get('ref') || search.get('ref') || null;
  return {
    name,
    tab: params.get('tab') || (name === 'market' ? 'chests' : null),
    sub: params.get('sub') || (name === 'market' ? 'buy' : null),
    // 6 位邀请码统一大写；其它形态视为无效，不透传到任何链接。
    ref: rawRef && /^[a-z0-9]{6}$/i.test(rawRef) ? rawRef.toUpperCase() : null,
  };
}

function routeHash(name, { tab = null, sub = null } = {}) {
  if (name !== 'market') return `#/${name}`;
  const params = new URLSearchParams();
  if (tab) params.set('tab', tab);
  if (sub && tab === 'trade') params.set('sub', sub);
  const qs = params.toString();
  return `#/market${qs ? `?${qs}` : ''}`;
}

function navigate(hash) {
  if (location.hash === hash) return;
  location.hash = hash;
}

/* ------------------------------- 数据装配 ------------------------------- */

async function loadForRoute(route, signal) {
  const verified = walletState.status === 'verified';
  const wallet = walletState.address || store.me?.data?.walletAddress || null;
  await loadConfig({ signal });
  if (route.name === 'quest') {
    await loadRounds({ signal });
    if (verified && wallet) await loadPortfolio(wallet, { signal });
  } else if (route.name === 'vault') {
    if (verified && wallet) {
      await Promise.all([
        loadPortfolio(wallet, { signal }),
        loadCards({ signal }),
        loadPresaleOrders(wallet, { signal }),
      ]);
    }
  } else if (route.name === 'market') {
    await loadListings({ signal });
    if (verified) await Promise.all([loadMarketOrders({ signal }), loadCards({ signal })]);
  } else if (route.name === 'squad') {
    if (verified && wallet) await Promise.all([loadTeam(wallet, { signal }), loadMe({ signal })]);
  }
}

function viewHtml() {
  const ctx = {
    lang: getLang(),
    route: state.route,
    wallet: walletState,
    config: store.config,
    rounds: store.rounds,
    portfolio: store.portfolio,
    cards: store.cards,
    orders: state.route.name === 'vault' ? store.presaleOrders : store.orders,
    listings: store.listings,
    team: store.team,
    me: store.me,
    site,
  };
  switch (state.route.name) {
    case 'vault': return renderVault(ctx);
    case 'market': return renderMarket(ctx);
    case 'squad': return renderSquad(ctx);
    case 'help': return renderHelp(ctx);
    default: return renderQuest(ctx);
  }
}

/** 邀请码只放在 URL 与链接里，不写入任何持久存储；换码时整组链接重算。 */
function applyInviteToLinks() {
  const code = state.inviteCode;
  $$('[data-ref-keep]').forEach((link) => {
    const raw = link.getAttribute('href') || '';
    if (!raw || raw.startsWith('#')) return;
    const url = new URL(raw, location.href);
    if (code) url.searchParams.set('ref', code);
    else url.searchParams.delete('ref');
    link.setAttribute('href', `${url.pathname}${url.search}${url.hash}`);
  });
  const tg = $('[data-ref-telegram]');
  if (tg) {
    const handle = store.config?.data?.botHandle || 'A9_TonBot';
    const url = new URL(`https://t.me/${handle}`);
    if (code) url.searchParams.set('startapp', code);
    tg.setAttribute('href', url.href);
  }
}

function renderShellChrome() {
  const lang = getLang();
  document.title = `A9 · ${lang === 'en' ? TITLES[state.route.name][1] : TITLES[state.route.name][0]}`;
  $$('[data-nav]').forEach((link) => {
    const isActive = link.dataset.nav === state.route.name;
    link.classList.toggle('is-active', isActive);
    if (isActive) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  $$('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  const walletBtn = $('#a9-wallet-btn');
  if (walletBtn) {
    const st = walletState.status;
    const label = st === 'verified'
      ? shortAddress(walletState.address)
      : st === 'connecting' ? t('connecting') : st === 'verifying' ? t('walletPending') : t('connect');
    walletBtn.textContent = label;
    walletBtn.dataset.action = st === 'verified' ? 'open-wallet-menu' : 'connect-wallet';
    walletBtn.classList.toggle('is-verified', st === 'verified');
    walletBtn.setAttribute('aria-label', st === 'verified' ? `${t('connected')} ${walletState.address}` : t('connect'));
  }
  const themeLabel = $('#a9-theme-label');
  if (themeLabel) themeLabel.textContent = document.documentElement.dataset.theme === 'dark' ? t('themeDark') : t('themeLight');
  const langBtn = $('#a9-lang-btn');
  if (langBtn) langBtn.textContent = lang === 'en' ? '中文' : 'EN';
}

function render() {
  const host = $('#a9-view');
  if (!host) return;
  const html = viewHtml();
  if (html !== state.lastRendered) {
    host.innerHTML = html;
    state.lastRendered = html;
    bindTablist(host, '.a9-tabs [role="tab"]', (el) => selectTab(el.dataset.tab));
    bindTablist(host, '.a9-subtabs [role="tab"]', (el) => selectSubTab(el.dataset.sub));
    restartCountdowns();
  }
  renderShellChrome();
}

async function refresh({ silent = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  state.controller?.abort();
  state.controller = new AbortController();
  const { signal } = state.controller;
  if (!silent) {
    const host = $('#a9-view');
    if (host && !store.config) host.innerHTML = `<div class="a9-state is-loading"><span class="a9-spinner"></span><p>${escapeHtml(t('loading'))}</p></div>`;
  }
  try {
    await loadForRoute(state.route, signal);
    if (signal.aborted) return;
    render();
  } catch (e) {
    if (signal.aborted) return;
    state.error = messageFor(e, getLang());
    const host = $('#a9-view');
    if (host && !store.config) {
      host.innerHTML = `<div class="a9-state is-error" role="alert"><p>${escapeHtml(state.error)}</p>
        <button type="button" class="a9-btn a9-btn-ghost" data-action="retry">${escapeHtml(t('retry'))}</button></div>`;
    } else {
      toast(state.error, 'error');
    }
  } finally {
    state.loading = false;
  }
}

/* ------------------------------- 倒计时 ------------------------------- */

function restartCountdowns() {
  clearInterval(state.tickTimer);
  const nodes = $$('[data-countdown]');
  if (!nodes.length) return;
  state.tickTimer = setInterval(() => {
    let expired = false;
    for (const node of nodes) {
      const left = Number(node.dataset.countdown || 0) - 1;
      node.dataset.countdown = String(left);
      if (left <= 0) { expired = true; node.textContent = '00:00:00'; continue; }
      const d = Math.floor(left / 86400);
      const h = Math.floor((left % 86400) / 3600);
      const m = Math.floor((left % 3600) / 60);
      const s = left % 60;
      const pad = (v) => String(v).padStart(2, '0');
      node.textContent = d > 0 ? `${d}D ${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(h)}:${pad(m)}:${pad(s)}`;
    }
    if (expired) { clearInterval(state.tickTimer); void refresh({ silent: true }); }
  }, 1000);
}

/* ------------------------------- 交互 ------------------------------- */

function selectTab(tab) {
  if (!tab) return;
  navigate(routeHash('market', { tab, sub: tab === 'trade' ? (state.route.sub || 'buy') : null }));
}

function selectSubTab(sub) {
  if (!sub) return;
  navigate(routeHash('market', { tab: 'trade', sub }));
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast(t('copied'), 'success');
  } catch {
    const input = $('[data-invite-link]');
    if (input) input.select();
    toast(t('copyFailed'), 'error');
  }
}

function openWalletMenu() {
  const body = `<dl class="a9-kpi-grid">
      <div class="a9-kv"><dt>${escapeHtml(t('connected'))}</dt><dd class="mono">${escapeHtml(walletState.address || '—')}</dd></div>
      <div class="a9-kv"><dt>Network</dt><dd class="mono">${escapeHtml(String(walletState.network || expectedChainId()))}</dd></div>
    </dl>
    <div class="a9-actions">
      <button type="button" class="a9-btn a9-btn-ghost" data-action="logout-all">${escapeHtml(t('logoutAll'))}</button>
      <button type="button" class="a9-btn a9-btn-ghost" data-action="disconnect">${escapeHtml(t('disconnect'))}</button>
    </div>
    <p class="a9-hint">${escapeHtml(t('sessionExpired'))}</p>`;
  openModal(t('connected'), body);
}

async function openRound(roundId) {
  const fromList = Array.isArray(store.rounds?.data) ? store.rounds.data.find((r) => r.roundId === Number(roundId)) : null;
  try {
    const detail = fromList?.candles?.length ? fromList : await loadRoundDetail(roundId);
    openModal(t('roundId', { id: roundId }), renderRoundModal(detail, getLang()));
  } catch (e) {
    toast(messageFor(e, getLang()), 'error');
  }
}

function updateSandbox(button) {
  const board = button.closest('.a9-sandbox-board');
  if (!board) return;
  const pressed = button.getAttribute('aria-pressed') === 'true';
  button.setAttribute('aria-pressed', String(!pressed));
  button.classList.toggle('is-hit', !pressed);
  const hits = $$('[aria-pressed="true"]', board).length;
  const result = board.parentElement.querySelector('[data-sandbox-result]');
  if (result) {
    result.textContent = `${hits} / 12 · ${hits >= 8 ? '通关 PASS · 100% 退本 + 瓜分奖池' : '未达标（自动止损）'}`;
    result.classList.toggle('is-pass', hits >= 8);
  }
}

function handleAction(event) {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const action = target.dataset.action;
  switch (action) {
    case 'connect-wallet': event.preventDefault(); void connect(); break;
    case 'disconnect': closeModal(); void disconnect(); break;
    case 'logout-all': closeModal(); void logoutAll(); break;
    case 'open-wallet-menu': openWalletMenu(); break;
    case 'close-modal': closeModal(); break;
    case 'retry': void refresh(); break;
    case 'retry-vault': case 'retry-orders': case 'retry-market': case 'retry-squad': void refresh({ silent: true }); break;
    case 'open-round': void openRound(target.dataset.round); break;
    case 'market-tab': selectTab(target.dataset.tab); break;
    case 'market-subtab': selectSubTab(target.dataset.sub); break;
    case 'explain-closed': toast(target.dataset.reason || t('actionClosed'), 'info'); break;
    case 'copy-invite': void copyText(target.dataset.copy || ''); break;
    case 'sandbox-toggle': updateSandbox(target); break;
    default: break;
  }
}

function toggleTheme() {
  const root = document.documentElement;
  const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = next === 'dark' ? '#121318' : '#F4F5F8';
  try { localStorage.setItem('a9_official_theme', next); } catch { /* private mode */ }
  renderShellChrome();
}

function toggleLang() {
  const next = getLang() === 'en' ? 'zh' : 'en';
  setLang(next);
  try { localStorage.setItem('a9_official_lang', next); } catch { /* private mode */ }
  state.lastRendered = '';
  render();
}

/* ------------------------------- 启动 ------------------------------- */

function bindChrome() {
  document.addEventListener('click', handleAction);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isModalOpen()) { event.preventDefault(); closeModal(); }
  });
  $('#a9-theme-btn')?.addEventListener('click', toggleTheme);
  $('#a9-lang-btn')?.addEventListener('click', toggleLang);
  window.addEventListener('hashchange', () => {
    const next = parseRoute();
    state.route = { name: next.name, tab: next.tab, sub: next.sub };
    if (next.ref) state.inviteCode = next.ref;
    applyInviteToLinks();
    state.lastRendered = '';
    void refresh();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refresh({ silent: true });
  });
  api.onSessionLost(() => {
    clearPrivateState();
    toast(t('sessionExpired'), 'error');
    state.lastRendered = '';
    render();
  });
  onWalletChange(() => {
    renderShellChrome();
    state.lastRendered = '';
    void refresh({ silent: true });
  });
}

async function boot() {
  try { setLang(localStorage.getItem('a9_official_lang') === 'en' ? 'en' : 'zh'); } catch { setLang('zh'); }
  const parsed = parseRoute();
  state.route = { name: parsed.name, tab: parsed.tab, sub: parsed.sub };
  if (parsed.ref) state.inviteCode = parsed.ref;
  bindChrome();
  applyInviteToLinks();
  await restore();
  await refresh();
  // 轮询只在页面可见时进行，避免后台标签页持续打接口。
  state.pollTimer = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (!['quest', 'vault'].includes(state.route.name)) return;
    void refresh({ silent: true });
  }, 30000);
}

void boot();
