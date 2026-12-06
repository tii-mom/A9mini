// Window B (Batch 1) — Read-only entry, fault vs unopened distinction, race-safe retry & tab-switch resilience.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const JS_DIR = dirname(fileURLToPath(import.meta.url));
const MINIAPP_DIR = dirname(JS_DIR);
const JS_URL = pathToFileURL(JS_DIR).href.replace(/\/+$/, '');

const SAMPLE_CONFIG = {
  protocolVersion: 'v17',
  network: 'mainnet',
  candleCount: 12,
  minQualifiedCandles: 8,
  token: { symbol: 'A9', decimals: 9 },
  contracts: { stakingEnabled: false },
  poolState: { dataAvailable: true, currentRoundId: 0, poolRemainingRaw: null },
  chestMall: { enabled: true, skus: [] },
};

function setupMockEnv({ href, injectedConfig = {}, lang = 'zh-CN' }) {
  const url = new URL(href);
  const mkStorage = () => {
    const map = new Map();
    return {
      get length() { return map.size; },
      key(i) { return Array.from(map.keys())[i] ?? null; },
      getItem(k) { return map.has(String(k)) ? map.get(String(k)) : null; },
      setItem(k, v) { map.set(String(k), String(v)); },
      removeItem(k) { map.delete(String(k)); },
      clear() { map.clear(); },
      _dump() { return Object.fromEntries(map.entries()); },
    };
  };
  const winListeners = {};
  const docListeners = {};

  class FakeClassList {
    constructor(init = []) { this.set = new Set(init); }
    add(...xs) { xs.forEach(x => x && this.set.add(x)); }
    remove(...xs) { xs.forEach(x => this.set.delete(x)); }
    toggle(x, f) { const on = f === undefined ? !this.set.has(x) : Boolean(f); if (on) this.set.add(x); else this.set.delete(x); return on; }
    contains(x) { return this.set.has(x); }
  }

  class FakeEl {
    constructor(tag = 'div', id = '') {
      this.tagName = String(tag).toUpperCase();
      this.id = id;
      this.className = '';
      this.classList = new FakeClassList();
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.children = [];
      this.parentElement = null;
      this.isConnected = false;
      this._html = '';
      this.textContent = '';
      this.onclick = null;
      this.disabled = false;
    }
    setAttribute(k, v) {
      this.attrs.set(String(k), String(v));
      if (k === 'id') this.id = String(v);
      if (k === 'class') this.className = String(v);
    }
    getAttribute(k) { return this.attrs.has(String(k)) ? this.attrs.get(String(k)) : null; }
    hasAttribute(k) { return this.attrs.has(String(k)); }
    removeAttribute(k) { this.attrs.delete(String(k)); }
    addEventListener() {}
    removeEventListener() {}
    set innerHTML(val) {
      this._html = String(val ?? '');
      this.children = [];
    }
    get innerHTML() {
      const childHtml = this.children.map(c => c.outerHTML).join('');
      return childHtml ? (childHtml + this._html) : this._html;
    }
    get outerHTML() {
      const idAttr = this.id ? ` id="${this.id}"` : '';
      const clsAttr = this.className ? ` class="${this.className}"` : '';
      let extra = '';
      for (const [k, v] of this.attrs.entries()) {
        if (k === 'id' || k === 'class') continue;
        extra += ` ${k}="${v}"`;
      }
      return `<${this.tagName.toLowerCase()}${idAttr}${clsAttr}${extra}>${this.innerHTML}</${this.tagName.toLowerCase()}>`;
    }
    set outerHTML(val) {
      this._html = String(val ?? '');
      this.children = [];
    }
    _setConnected(flag) {
      this.isConnected = flag;
      for (const c of this.children) c._setConnected(flag);
    }
    appendChild(child) {
      if (!child) return child;
      child.parentElement = this;
      child._setConnected(this.isConnected);
      this.children.push(child);
      return child;
    }
    prepend(child) {
      if (!child) return;
      child.parentElement = this;
      child._setConnected(this.isConnected);
      this.children.unshift(child);
    }
    replaceChildren(...nodes) {
      for (const old of this.children) { old.parentElement = null; old._setConnected(false); }
      this.children = [];
      this._html = '';
      for (const n of nodes) this.appendChild(n);
    }
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter(c => c !== this);
        this.parentElement = null;
      }
      this._setConnected(false);
    }
    insertAdjacentHTML(pos, html) {
      const wrap = new FakeEl('div');
      const idMatch = String(html).match(/id="([^"]+)"/);
      if (idMatch) wrap.id = idMatch[1];
      wrap._html = String(html);
      if (pos === 'afterbegin') this.prepend(wrap);
      else this.appendChild(wrap);
    }
    querySelector(sel) {
      const id = sel.startsWith('#') ? sel.slice(1) : null;
      for (const c of this.children) {
        if (id && c.id === id) return c;
        const nested = c.querySelector(sel);
        if (nested) return nested;
      }
      if (id && this._html.includes(`id="${id}"`)) {
        this._virtualBtns ||= new Map();
        if (!this._virtualBtns.has(id)) this._virtualBtns.set(id, new FakeEl('button', id));
        return this._virtualBtns.get(id);
      }
      if (sel === 'button' && this._html.includes('<button')) {
        this._virtualFirstBtn ||= new FakeEl('button');
        return this._virtualFirstBtn;
      }
      return null;
    }
    querySelectorAll() { return []; }
    animate() { return { finished: Promise.resolve() }; }
  }

  const byId = new Map();
  for (const id of ['app-header', 'ticker-bar', 'realm-banner', 'app-main', 'app-tabbar', 'toast-container', 'modal-root', 'sim-drawer']) {
    const el = new FakeEl('div', id);
    el.isConnected = true;
    if (id === 'modal-root' || id === 'sim-drawer' || id === 'ticker-bar') el.classList.add('hidden');
    byId.set(id, el);
  }
  const headEl = new FakeEl('head');
  headEl.isConnected = true;
  const origHeadAppend = headEl.appendChild.bind(headEl);
  headEl.appendChild = (child) => {
    const out = origHeadAppend(child);
    if (child && child.tagName === 'LINK') {
      child.sheet = {};
      queueMicrotask(() => child.onload?.());
    }
    return out;
  };
  const bodyEl = new FakeEl('body');
  bodyEl.isConnected = true;

  globalThis.localStorage = mkStorage();
  globalThis.sessionStorage = mkStorage();
  globalThis.window = {
    location: {
      href: url.href,
      origin: url.origin,
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port,
      pathname: url.pathname,
      search: url.search,
      hash: url.hash,
    },
    history: {
      replaceState(_s, _t, next) {
        if (typeof next === 'string' && next.startsWith('#')) globalThis.window.location.hash = next;
      },
    },
    __A9_CONFIG__: injectedConfig,
    matchMedia: () => ({ matches: false }),
    scrollTo: () => {},
    scrollY: 0,
    innerWidth: 390,
    innerHeight: 844,
    open: () => {},
    addEventListener(type, fn) { (winListeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { winListeners[type] = (winListeners[type] || []).filter(f => f !== fn); },
    dispatchEvent(ev) { (winListeners[ev.type] || []).forEach(fn => fn(ev)); return true; },
  };
  globalThis.document = {
    hidden: false,
    documentElement: { dataset: { theme: 'light' }, lang, classList: new FakeClassList(), style: { setProperty() {}, removeProperty() {} } },
    head: headEl,
    body: bodyEl,
    activeElement: bodyEl,
    getElementById(id) {
      if (byId.has(id)) return byId.get(id);
      return byId.get('app-main').querySelector('#' + id);
    },
    querySelector(sel) {
      if (sel.startsWith('link[href=')) return { dataset: { a9Loaded: '1' } };
      return byId.get('app-main').querySelector(sel);
    },
    querySelectorAll() { return []; },
    addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
    createElement(tag) { return new FakeEl(tag); },
  };
  Object.defineProperty(globalThis, 'navigator', { value: { language: lang }, configurable: true });
  globalThis.requestAnimationFrame = () => 0;
  globalThis.setInterval = () => 0;
  globalThis.clearInterval = () => {};

  return { byId, mainEl: byId.get('app-main'), headerEl: byId.get('app-header') };
}

test('B1 & B2: Full live read-only lifecycle — config 503, rounds 503, timeout, confirmed unopened, recovery, out-of-order retry, rapid tab switch, lockMode', async () => {
  const { mainEl, headerEl } = setupMockEnv({
    href: 'https://candidate.invalid/?mode=demo&timeout=45#/round',
    injectedConfig: { mode: 'live', lockMode: true, network: 'mainnet', apiBase: 'https://candidate-api.invalid', liveFundsEnabled: false },
  });

  let phase = 'config_503';
  const reqSequence = [];
  let releaseSlowFail = null;
  let onRoundDetailRequest = null;

  globalThis.fetch = (target, init = {}) => {
    const path = String(target).replace(/^https?:\/\/[^/]+/, '');
    reqSequence.push(`${phase}:${path}`);
    if (phase === 'config_503') {
      return Promise.resolve({
        ok: false,
        status: 503,
        async json() {
          return {
            ok: false,
            error: {
              code: 'PRODUCTION_CONFIG_INCOMPLETE',
              message: 'Missing binding A9_DB / ROUND_CONTROLLER at worker/src/api.mjs:123\nError: SQLITE_ERROR',
            },
            ts: Date.now(),
          };
        },
      });
    }
    if (phase === 'rounds_503') {
      if (path.endsWith('/api/config')) {
        return Promise.resolve({ ok: true, status: 200, async json() { return { ok: true, data: SAMPLE_CONFIG, ts: Date.now() }; } });
      }
      return Promise.resolve({
        ok: false,
        status: 503,
        async json() {
          return { ok: false, error: { code: 'D1_ERROR', message: 'D1_DB failed at worker/src/d1-store.mjs:88' }, ts: Date.now() };
        },
      });
    }
    if (phase === 'timeout') {
      return new Promise((_res, rej) => {
        init.signal?.addEventListener?.('abort', () => rej(new Error('Aborted')));
      });
    }
    if (phase === 'unopened') {
      if (path.endsWith('/api/config')) {
        return Promise.resolve({ ok: true, status: 200, async json() { return { ok: true, data: SAMPLE_CONFIG, ts: Date.now() }; } });
      }
      if (path.endsWith('/api/rounds')) {
        return Promise.resolve({ ok: true, status: 200, async json() { return { ok: true, data: [], ts: Date.now() }; } });
      }
    }
    if (phase === 'slow_fail') {
      return new Promise((res) => {
        releaseSlowFail = () => res({
          ok: false,
          status: 503,
          async json() { return { ok: false, error: { code: 'PRODUCTION_CONFIG_INCOMPLETE', message: 'D1_DB down' } }; },
        });
      });
    }
    if (phase === 'recover') {
      if (path.endsWith('/api/config')) {
        return Promise.resolve({ ok: true, status: 200, async json() { return { ok: true, data: SAMPLE_CONFIG, ts: Date.now() }; } });
      }
      if (path.endsWith('/api/rounds')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          async json() {
            return {
              ok: true,
              data: [{ roundId: 4, state: 'STAKING_OPEN', targetPriceUsdE8: '210000', priceUsdE8: '150000', priceValid: true }],
              ts: Date.now(),
            };
          },
        });
      }
      if (path.endsWith('/api/rounds/4')) {
        return Promise.resolve(onRoundDetailRequest?.()).then(() => ({
          ok: true,
          status: 200,
          async json() {
            return {
              ok: true,
              data: {
                roundId: 4,
                state: 'STAKING_OPEN',
                targetPriceUsdE8: '210000',
                priceUsdE8: '150000',
                priceValid: true,
                rewardBudgetRaw: '700000000000000000',
                totalAcceptedStakeRaw: '1000000000000000',
                stakerCount: 19,
                candles: [],
              },
              ts: Date.now(),
            };
          },
        }));
      }
    }
    return Promise.reject(new Error('network offline'));
  };

  const { config } = await import(`${JS_URL}/config.js`);
  const { store } = await import(`${JS_URL}/store.js`);
  const {
    mapRoundView,
    sanitizeUserErrorMessage,
    requestPromoClaimIntent,
    requestPresaleIntent,
    requestChestPurchaseIntent,
    openChestById,
    openAllChests,
    setWalletSession,
    fetchUserPortfolio,
  } = await import(`${JS_URL}/data.js`);
  const app = await import(`${JS_URL}/app.js`);

  for (const [dataAvailable, currentRoundId, expected] of [
    [true, 0, true], [true, '0', true], [false, null, false],
    [true, null, false], [false, 0, false], [true, 5, false],
  ]) {
    const view = mapRoundView({ source: 'api', rounds: [], detail: null,
      config: { poolState: { dataAvailable, currentRoundId } } });
    assert.equal(view.confirmedUnopened, expected);
    assert.equal(view.roundAvailability, expected ? 'unopened' : 'unavailable');
  }
  // B2-3: lockMode=true with ?mode=demo stays live and blocks fund APIs
  assert.equal(config.mode, 'live');
  assert.equal(config.isDemo, false);
  assert.equal(config.lockMode, true);
  assert.equal(config.liveFundsEnabled, false);
  assert.equal(store.fundsEnabled, false);
  const reqCountBeforeFundChecks = reqSequence.length;
  for (const fn of [
    () => requestPromoClaimIntent('0:' + '11'.repeat(32)),
    () => requestPresaleIntent('0:' + '11'.repeat(32), 5),
    () => requestChestPurchaseIntent({ walletAddress: '0:' + '11'.repeat(32), skuId: 'chest_bronze' }),
    () => openChestById('ch_live_1', null, '0:' + '11'.repeat(32)),
    () => openAllChests({ walletAddress: '0:' + '11'.repeat(32) }),
  ]) {
    await assert.rejects(fn, (err) => err?.code === 'LIVE_FUNDS_DISABLED');
  }
  assert.equal(reqSequence.length, reqCountBeforeFundChecks, 'blocked fund actions must make zero fetch calls');

  // Wait for initial config_503 boot
  await new Promise(r => setTimeout(r, 40));
  assert.ok(headerEl.innerHTML.includes('轮次暂不可用'));
  assert.equal(headerEl.innerHTML.includes('尚未开轮'), false);

  // Verify all 4 tabs under config_503
  for (const tabPath of ['/round', '/rewards', '/market', '/team']) {
    window.location.hash = `#${tabPath}`;
    await app.renderCurrentRoute();
    await new Promise(r => setTimeout(r, 10));
    const html = mainEl.innerHTML;
    assert.ok(html.includes('轮次暂不可用'), `${tabPath} must show 轮次暂不可用`);
    assert.equal(html.includes('尚未开轮'), false, `${tabPath} must NOT show 尚未开轮 on 503`);
    assert.ok(html.includes('href="#/rules"') && html.includes('先看规则'), `${tabPath} must expose 先看规则`);
    assert.ok(html.includes('id="a9-notice-retry"'), `${tabPath} must expose retry button`);
    assert.equal(/PRODUCTION_CONFIG_INCOMPLETE|A9_DB|D1_DB|ROUND_CONTROLLER|worker\/src\/|SQLITE_ERROR/.test(html), false);
  }

  // Verify stack route (/profile -> renderDataError) sanitizes error & hides ?mode=demo
  window.location.hash = '#/profile';
  await app.renderCurrentRoute();
  await new Promise(r => setTimeout(r, 10));
  assert.ok(mainEl.innerHTML.includes('轮次暂不可用'));
  assert.ok(mainEl.innerHTML.includes('href="#/rules"'));
  assert.ok(mainEl.innerHTML.includes('id="data-retry"'));
  assert.equal(mainEl.innerHTML.includes('?mode=demo'), false);
  assert.equal(/PRODUCTION_CONFIG_INCOMPLETE|A9_DB|ROUND_CONTROLLER|SQLITE_ERROR/.test(mainEl.innerHTML), false);

  // Verify offline-readable rules page (#/rules)
  window.location.hash = '#/rules';
  await app.renderCurrentRoute();
  await new Promise(r => setTimeout(r, 10));
  assert.ok(mainEl.innerHTML.includes('离线阅读') && mainEl.innerHTML.includes('通关条件'));
  assert.ok(mainEl.innerHTML.includes('id="guide-retry-sync"'));

  // B1: Rounds 503
  phase = 'rounds_503';
  window.location.hash = '#/round';
  await app.renderCurrentRoute();
  window.dispatchEvent(new Event('a9:force-sync'));
  await new Promise(r => setTimeout(r, 35));
  assert.ok(mainEl.innerHTML.includes('轮次暂不可用'));
  assert.equal(mainEl.innerHTML.includes('尚未开轮'), false);
  assert.equal(/D1_DB|D1_ERROR|d1-store/.test(mainEl.innerHTML), false);

  // B1: Timeout (408)
  phase = 'timeout';
  window.dispatchEvent(new Event('a9:force-sync'));
  await new Promise(r => setTimeout(r, 80));
  assert.ok(mainEl.innerHTML.includes('请求超时'));
  assert.equal(store.state.round.currentRound, null);
  assert.equal(store.state.round.targetPrice, null);
  assert.equal(store.state.round.stakerCount ?? null, null);

  // B1: Server-confirmed unopened (/api/config 200 + /api/rounds [])
  phase = 'unopened';
  window.dispatchEvent(new Event('a9:force-sync'));
  await new Promise(r => setTimeout(r, 35));
  assert.equal(store.state.round.confirmedUnopened, true);
  assert.equal(store.state.round.roundAvailability, 'unopened');
  assert.equal(store.state.round.currentRound, null);
  assert.equal(store.state.round.targetPrice, null);
  assert.equal(store.state.round.twap24h, null);
  assert.equal(store.state.round.livePrice, null);
  assert.equal(store.state.round.rewardBudgetRaw, null);
  assert.equal(store.state.round.totalStakedRaw, null);
  assert.equal(store.state.round.stakerCount, null);
  assert.ok(mainEl.innerHTML.includes('尚未开轮'));
  assert.ok(headerEl.innerHTML.includes('尚未开轮'));

  // B2: Out-of-order retry + rapid tab switching + recovery
  phase = 'slow_fail';
  window.dispatchEvent(new Event('a9:force-sync'));
  await new Promise(r => setTimeout(r, 10));

  window.location.hash = '#/team';
  const pTeam = app.renderCurrentRoute();
  window.location.hash = '#/market';
  const pMarket = app.renderCurrentRoute();
  await Promise.all([pTeam, pMarket]);

  phase = 'recover';
  window.dispatchEvent(new Event('a9:force-sync'));
  await new Promise(r => setTimeout(r, 40));

  const marketHost = mainEl.children.find(c => c.className === 'route-view-host');
  assert.ok(marketHost, 'expected route-view-host for #/market');
  marketHost.dataset.confirmedModule = 'catalog_ok';

  // Now resolve the older slow_fail request — must be ignored!
  releaseSlowFail?.();
  await new Promise(r => setTimeout(r, 30));

  assert.equal(store.state.round.currentRound, 4);
  assert.equal(store.state.round.stale, false);
  assert.equal(document.body.dataset.gameRoute, '/market');
  assert.equal(marketHost.dataset.confirmedModule, 'catalog_ok');
  assert.equal(marketHost.isConnected, true);
  assert.equal(mainEl.innerHTML.includes('data-round-notice="unavailable"'), false);

  let releaseDetail;
  const detailPending = new Promise(resolve => { releaseDetail = resolve; });
  const detailRequested = new Promise(resolve => {
    onRoundDetailRequest = () => { resolve(); return detailPending; };
  });
  window.dispatchEvent(new Event('a9:force-sync'));
  await detailRequested;
  assert.equal(store.state.round.detailLoading, false, 'keep confirmed details during a refresh');
  assert.equal(marketHost.isConnected, true, 'a partial refresh must not replace the active page');
  releaseDetail();
  onRoundDetailRequest = null;
  await new Promise(r => setTimeout(r, 30));
  const refreshedHost = mainEl.children.find(c => c.className === 'route-view-host');

  // Subsequent offline refresh marks stale in-place WITHOUT tearing down #/market DOM
  phase = 'offline_later';
  window.dispatchEvent(new Event('a9:force-sync'));
  await new Promise(r => setTimeout(r, 40));
  assert.equal(store.state.round.stale, true);
  assert.equal(store.state.round.currentRound, 4);
  assert.equal(refreshedHost.isConnected, true, 'stale refresh must update in-place without clearing active tab');
  assert.ok(mainEl.innerHTML.includes('id="a9-stale-banner"'));

  // Direct sanitizer check
  assert.equal(/D1_DB|PRODUCTION_CONFIG/.test(sanitizeUserErrorMessage({ code: 'PRODUCTION_CONFIG_INCOMPLETE', message: 'D1_DB missing', status: 503 })), false);
  // 发币守护离线或热钱包低库存不得误报为“轮次暂不可用”
  const offlineMsg = sanitizeUserErrorMessage({ code: 'PAYOUT_RUNNER_OFFLINE', message: 'runner offline', status: 503 });
  assert.ok(offlineMsg.includes('发币服务'), `unexpected offline msg: ${offlineMsg}`);
  assert.equal(offlineMsg.includes('轮次暂不可用'), false);
  const lowInvMsg = sanitizeUserErrorMessage({ code: 'HOT_WALLET_LOW_INVENTORY', message: 'low inventory', status: 503 });
  assert.ok(lowInvMsg.includes('库存'), `unexpected lowInv msg: ${lowInvMsg}`);
  const cardStockMsg = sanitizeUserErrorMessage({ code: 'CARD_SUPPLY_EXHAUSTED', status: 503 });
  assert.ok(cardStockMsg.includes('卡片库存不足'), `unexpected card stock msg: ${cardStockMsg}`);
  const closedMsg = sanitizeUserErrorMessage({ code: 'PRESALE_DISABLED', message: 'disabled', status: 503 });
  assert.ok(closedMsg.includes('宝箱商城'), `unexpected closed msg: ${closedMsg}`);
  const rateMsg = sanitizeUserErrorMessage({ code: 'RATE_LIMITED', message: 'too many requests', status: 429 });
  assert.ok(rateMsg.includes('频繁'), `unexpected rate msg: ${rateMsg}`);

  const idle = [];
  const portfolioReads = [];
  window.requestIdleCallback = (callback) => { idle.push(callback); };
  window.__A9_APP_READY_TS = 1;
  globalThis.fetch = async (target) => {
    portfolioReads.push(String(target));
    return { status: 200, async json() { return { ok: true, data: { ticketsAvailable: true, tickets: [] }, ts: Date.now() }; } };
  };
  const firstSession = { walletKey: 'wallet-A', network: '-239' };
  setWalletSession(firstSession);
  Object.assign(store.state.user, { connected: true, address: 'wallet-A', walletChain: '-239', walletVerified: true });
  window.dispatchEvent(new Event('a9:app-ready'));
  assert.equal(idle.length, 1);
  setWalletSession({ walletKey: 'wallet-B', network: '-239' });
  Object.assign(store.state.user, { connected: true, address: 'wallet-B', walletChain: '-239', walletVerified: true });
  idle.shift()();
  assert.equal(portfolioReads.filter((url) => url.includes('/api/user/wallet-A')).length, 0, 'a switched wallet must cancel the scheduled prefetch');

  window.dispatchEvent(new Event('a9:app-ready'));
  idle.shift()();
  const portfolio = await fetchUserPortfolio('wallet-B');
  assert.equal(portfolio.ticketsAvailable, true);
  assert.equal(portfolioReads.filter((url) => url.includes('/api/user/wallet-B')).length, 1, 'the Vault must reuse the in-flight prefetch');
});

test('B3: index.html static shell exposes rules entry, 4 tabs, conditional SDK, and router preserves all historical deep links', async () => {
  const html = readFileSync(join(MINIAPP_DIR, 'index.html'), 'utf8');
  assert.ok(html.includes('href="#/rules"'), 'index.html must expose #/rules entry');
  assert.ok(html.includes('先看规则'), 'index.html static shell must expose 先看规则');
  for (const tab of ['#/round', '#/rewards', '#/market', '#/team']) {
    assert.ok(html.includes(`href="${tab}"`), `index.html static shell must include ${tab}`);
  }
  assert.match(html, /<script type="module" async src="\.\/js\/web-entry\.js"/);

  const { matchRoute, resolveRouteAlias } = await import(`${JS_URL}/router.js`);
  const expected = {
    '#/internal/market': '/market',
    '#/market': '/market',
    '#/claim': '/rewards',
    '#/rewards': '/rewards',
    '#/warmup': '/round',
    '#/team/invite': '/team/invite',
    '#/risk/audit': '/rules',
    '#/rules': '/rules',
  };
  for (const [hash, targetPath] of Object.entries(expected)) {
    const m = matchRoute(hash);
    assert.equal(m.route.path, targetPath, `${hash} should match ${targetPath}`);
  }
  assert.equal(matchRoute('#/risk/audit').anchor, 'audit');
  assert.equal(resolveRouteAlias('#/risk/audit')?.to, '#/rules#audit');
});
