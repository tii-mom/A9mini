/**
 * Window A 专属回归测试（A1 混合仓位同屏一致 / A2 首次锁仓 100 A9 与 321 A9 跨界重确认 / A3 只读权限与新人说明 / A4 首屏结构顺序）
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const JS_DIR = dirname(fileURLToPath(import.meta.url));
const A9 = 1_000_000_000n;

function setupDom(mode = 'live', liveFundsEnabled = false, lang = 'zh-CN') {
  const storage = new Map([['a9_ui_prefs_v1', JSON.stringify({ settings: { language: lang, themeMode: 'light' } })]]);
  const ss = new Map();
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.sessionStorage = {
    getItem: (k) => (ss.has(k) ? ss.get(k) : null),
    setItem: (k, v) => ss.set(k, String(v)),
    removeItem: (k) => ss.delete(k),
  };

  const byId = new Map();
  const makeEl = (id = '', extra = {}) => {
    const classes = new Set();
    const el = {
      id,
      value: '',
      textContent: '',
      innerHTML: '',
      className: '',
      disabled: false,
      isConnected: true,
      dataset: {},
      style: { setProperty() {} },
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      setAttribute() {},
      focus() {},
      remove() {
        el.isConnected = false;
        if (el.id && byId.get(el.id) === el) byId.delete(el.id);
      },
      querySelector: (s) => (s.startsWith('#') ? byId.get(s.slice(1)) || null : null),
      querySelectorAll: () => [],
      ...extra,
    };
    if (id) byId.set(id, el);
    return el;
  };
  makeEl('modal-root');

  globalThis.window = {
    __A9_CONFIG__: { mode, network: 'testnet', apiBase: 'https://api.example.invalid', liveFundsEnabled },
    location: { href: `https://app.example.invalid/?mode=${mode}`, origin: 'https://app.example.invalid', search: `?mode=${mode}`, hash: '#/round' },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    scrollTo() {},
  };
  globalThis.document = {
    documentElement: { dataset: { theme: 'light' }, lang },
    body: { dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} },
    addEventListener() {},
    removeEventListener() {},
    getElementById: (id) => byId.get(id) || null,
    querySelector: (s) => (s.startsWith('#') ? byId.get(s.slice(1)) || null : null),
    querySelectorAll: () => [],
    createElement: () => makeEl(''),
  };
  globalThis.fetch = async () => ({ ok: true, status: 200, async json() { return { ok: true, data: {}, ts: Date.now() }; } });
  return { byId, makeEl, ss };
}

function makeRoot(queryMap = {}) {
  return {
    isConnected: true,
    innerHTML: '',
    querySelector: (sel) => queryMap[sel] || null,
    querySelectorAll: () => [],
  };
}

test('A1: Hero card, position card, stake bill, and final confirm match identically across mixed (100+100 -> 185/15), pure First-6H, pure Standard, legacy, incomplete, and zero positions', async () => {
  const { byId, makeEl } = setupDom('live', false, 'zh-CN');
  const { store } = await import('./store.js');
  const { tonConnect } = await import('./tonconnect.js');
  const { renderStageView } = await import('./quest/stage-view.js');
  const origConfirm = tonConnect.confirmBeforeSign;
  const origFundsDesc = Object.getOwnPropertyDescriptor(store, 'fundsEnabled');

  try {
    Object.defineProperty(store, 'fundsEnabled', { get: () => true, configurable: true });
    const nowSec = Math.floor(Date.now() / 1000);
    store.update((s) => {
      s.settings.language = 'zh-CN';
      s.user.connected = true;
      s.user.address = 'EQ_A1_USER';
      s.round.currentRound = 5;
      s.round.rawState = 'STAKING_OPEN';
      s.round.stakeOpenAt = nowSec - 25000;
      s.round.earlyCloseAt = nowSec - 3400;
      s.round.stakeCloseAt = nowSec + 50000;
      s.round.inFirst6h = false;
      s.round.rewardBudgetRaw = String(2000n * A9);
      s.round.totalStakedRaw = String(1000n * A9);
      s.round.stakingEnabled = true;
      s.round.stale = false;
      s.round.detailStale = false;
      s.round.detailLoading = false;
      s.round.protocolConfig = { contracts: { roundController: 'EQ_RC_A1' } };
    });

    const cases = [
      {
        name: 'mixed 100 early + 100 standard',
        ticket: { ticketAddress: 'EQ_MIX', roundId: 5, amountRaw: String(200n * A9), earlyAmountRaw: String(100n * A9), lateAmountRaw: String(100n * A9), canEarlyExit: true, exited: false },
        expectRefund: '退 185 A9',
        expectBurn: '15 A9',
        expectPhaseNote: true,
      },
      {
        name: 'pure First-6H 200',
        ticket: { ticketAddress: 'EQ_EARLY', roundId: 5, amountRaw: String(200n * A9), earlyAmountRaw: String(200n * A9), lateAmountRaw: '0', canEarlyExit: true, exited: false },
        expectRefund: '退 190 A9',
        expectBurn: '10 A9',
        expectPhaseNote: true,
      },
      {
        name: 'pure Standard 200',
        ticket: { ticketAddress: 'EQ_STD', roundId: 5, amountRaw: String(200n * A9), earlyAmountRaw: '0', lateAmountRaw: String(200n * A9), canEarlyExit: true, exited: false },
        expectRefund: '退 180 A9',
        expectBurn: '20 A9',
        expectPhaseNote: false,
      },
      {
        name: 'legacy ticket without split fields',
        ticket: { ticketAddress: 'EQ_LEG', roundId: 5, amountRaw: String(200n * A9), canEarlyExit: true, exited: false },
        expectRefund: '退 180 A9',
        expectBurn: '20 A9',
        expectSplitAttr: 'data-split-source="legacy_standard"',
      },
      {
        name: 'incomplete split fields',
        ticket: { ticketAddress: 'EQ_INC', roundId: 5, amountRaw: String(200n * A9), earlyAmountRaw: String(100n * A9), canEarlyExit: true, exited: false },
        expectRefund: '退 95 A9',
        expectBurn: '5 A9',
        expectSplitAttr: 'data-split-source="incomplete"',
      },
    ];

    for (const c of cases) {
      globalThis.fetch = async (url) => ({
        ok: true,
        status: 200,
        async json() {
          if (String(url).includes('/api/user/')) {
            return { ok: true, data: { ticketsAvailable: true, a9BalanceRaw: String(50000n * A9), jettonWallet: 'EQ_JW_A1', tickets: [c.ticket] }, ts: Date.now() };
          }
          return { ok: true, data: {}, ts: Date.now() };
        },
      });
      const root = makeRoot();
      renderStageView(root, () => {});
      await new Promise((r) => setTimeout(r, 20));

      const heroSection = root.innerHTML.match(/<section class="q-hero[\s\S]*?<\/section>/)?.[0] || '';
      const posSection = root.innerHTML.match(/<section class="q-card" id="q-my-pos-card"[\s\S]*?<\/section>/)?.[0] || '';
      assert.ok(heroSection.includes(c.expectRefund), `${c.name}: hero must include ${c.expectRefund}`);
      assert.ok(heroSection.includes(c.expectBurn), `${c.name}: hero must include ${c.expectBurn}`);
      assert.ok(posSection.includes(c.expectRefund), `${c.name}: position card must include ${c.expectRefund}`);
      assert.ok(posSection.includes(c.expectBurn), `${c.name}: position card must include ${c.expectBurn}`);
      assert.ok(heroSection.includes('头矿已结束 · 本次锁入未达标退 90%'), `${c.name}: hero label clarifies new lock is 90%`);
      if (c.expectPhaseNote) assert.ok(posSection.includes('id="q-my-pos-phase-note"'), `${c.name}: should explain existing First-6H keeps 5% while new is 10%`);
      if (c.expectSplitAttr) assert.ok(posSection.includes(c.expectSplitAttr), `${c.name}: should mark ${c.expectSplitAttr}`);
      root.isConnected = false;
    }

    // Mixed position (100 early + 100 standard) + adding 100 standard -> stake bill & final confirm show Existing / New / Combined
    const mixedTicket = cases[0].ticket;
    globalThis.fetch = async (url) => ({
      ok: true,
      status: 200,
      async json() {
        if (String(url).includes('/api/user/')) {
          return { ok: true, data: { ticketsAvailable: true, a9BalanceRaw: String(50000n * A9), jettonWallet: 'EQ_JW_A1', tickets: [mixedTicket] }, ts: Date.now() };
        }
        return { ok: true, data: {}, ts: Date.now() };
      },
    });
    const openBtn = makeEl('q-open-stake');
    const inp = makeEl('q-stake-input', { value: '100' });
    const submitBtn = makeEl('q-stake-submit');
    const breakdownEl = makeEl('q-stake-breakdown');
    const loseValEl = makeEl('q-oc-lose-val');
    const loseSubEl = makeEl('q-oc-lose-sub');
    let confirmSpec = null;
    tonConnect.confirmBeforeSign = async (spec) => { confirmSpec = spec; return false; };

    const mixRoot = makeRoot({ '#q-open-stake': openBtn });
    renderStageView(mixRoot, () => {});
    await new Promise((r) => setTimeout(r, 20));
    openBtn.onclick();
    inp.value = '100';
    inp.oninput();

    assert.match(breakdownEl.innerHTML, /已有仓位[\s\S]*200 A9[\s\S]*退 185 A9 \/ 销毁 15 A9/);
    assert.match(breakdownEl.innerHTML, /本次新增（普通 10%）[\s\S]*100 A9[\s\S]*退 90 A9 \/ 销毁 10 A9/);
    assert.match(breakdownEl.innerHTML, /追加后合计[\s\S]*300 A9[\s\S]*退 275 A9 \/ 销毁 25 A9/);
    assert.equal(loseValEl.textContent, '退 275 A9');
    assert.equal(loseSubEl.textContent, '止损销毁 25 A9');

    await submitBtn.onclick();
    assert.ok(confirmSpec, 'confirmBeforeSign must be invoked');
    assert.equal(confirmSpec.principalText, '100 A9');
    assert.match(confirmSpec.note, /已有 200 A9（未通关退 185 A9 \/ 销毁 15 A9）/);
    assert.match(confirmSpec.note, /本次新增 100 A9（普通 10% 止损，未通关退 90 A9 \/ 销毁 10 A9）/);
    assert.match(confirmSpec.note, /合计 300 A9（未通关退 275 A9 \/ 销毁 25 A9/);
    mixRoot.isConnected = false;

    // Zero position: hero shows 100 A9 example (90 / 10 in Standard phase)
    globalThis.fetch = async (url) => ({
      ok: true,
      status: 200,
      async json() {
        if (String(url).includes('/api/user/')) return { ok: true, data: { ticketsAvailable: true, a9BalanceRaw: String(48200n * A9), jettonWallet: 'EQ_JW_A1', tickets: [] }, ts: Date.now() };
        return { ok: true, data: {}, ts: Date.now() };
      },
    });
    const zeroRoot = makeRoot();
    renderStageView(zeroRoot, () => {});
    await new Promise((r) => setTimeout(r, 20));
    const zeroHero = zeroRoot.innerHTML.match(/<section class="q-hero[\s\S]*?<\/section>/)?.[0] || '';
    assert.match(zeroHero, /100 A9 示例/);
    assert.match(zeroHero, /退 90 A9/);
    assert.match(zeroHero, /销毁 10 A9/);
    zeroRoot.isConnected = false;
    void byId;
  } finally {
    tonConnect.confirmBeforeSign = origConfirm;
    if (origFundsDesc) Object.defineProperty(store, 'fundsEnabled', origFundsDesc);
    else delete store.fundsEnabled;
  }
});

test('A2: First lock defaults to 100 A9 (even with 48,200 balance); 321 A9 persists through confirm, cancel-back, and First-6H cutoff with 0 sends before re-confirm, yielding 288.9 / 32.1 A9', async () => {
  const { byId, makeEl } = setupDom('live', false, 'zh-CN');
  const { store } = await import('./store.js');
  const { tonConnect } = await import('./tonconnect.js');
  const { pendingTxManager } = await import('./tx-ux.js');
  const { renderStageView } = await import('./quest/stage-view.js');
  const origConfirm = tonConnect.confirmBeforeSign;
  const origSendStake = tonConnect.sendV15StakeA9;
  const origFundsDesc = Object.getOwnPropertyDescriptor(store, 'fundsEnabled');

  try {
    Object.defineProperty(store, 'fundsEnabled', { get: () => true, configurable: true });
    const nowSec = Math.floor(Date.now() / 1000);
    store.update((s) => {
      s.settings.language = 'zh-CN';
      s.user.connected = true;
      s.user.address = 'EQ_A2_USER';
      s.round.currentRound = 6;
      s.round.rawState = 'STAKING_OPEN';
      s.round.stakeOpenAt = nowSec - 21500;
      s.round.earlyCloseAt = nowSec + 120;
      s.round.stakeCloseAt = nowSec + 60000;
      s.round.inFirst6h = true;
      s.round.rewardBudgetRaw = String(700_000_000n * A9);
      s.round.totalStakedRaw = String(1_000_000n * A9);
      s.round.stakingEnabled = true;
      s.round.stale = false;
      s.round.detailStale = false;
      s.round.detailLoading = false;
      s.round.protocolConfig = { contracts: { roundController: 'EQ_RC_A2' } };
    });

    globalThis.fetch = async (url) => ({
      ok: true,
      status: 200,
      async json() {
        if (String(url).includes('/api/user/')) {
          return { ok: true, data: { ticketsAvailable: true, a9BalanceRaw: String(48200n * A9), jettonWallet: 'EQ_JW_A2', tickets: [] }, ts: Date.now() };
        }
        return { ok: true, data: {}, ts: Date.now() };
      },
    });

    const openBtn = makeEl('q-open-stake');
    const inp = makeEl('q-stake-input', { value: '100' });
    const errEl = makeEl('q-stake-err');
    const submitBtn = makeEl('q-stake-submit');
    const loseValEl = makeEl('q-oc-lose-val');
    const loseSubEl = makeEl('q-oc-lose-sub');
    makeEl('q-stake-phase-badge');

    const root = makeRoot({ '#q-open-stake': openBtn });
    renderStageView(root, () => {});
    await new Promise((r) => setTimeout(r, 20));

    // 1. Default input is 100 (NOT 10,000)
    openBtn.onclick();
    const initModalHtml = byId.get('modal-root').innerHTML;
    assert.match(initModalHtml, /id="q-stake-input"[^>]*value="100"/, 'First lock with 48,200 balance must default to 100 A9');
    assert.equal(loseValEl.textContent, '退 95 A9');
    assert.equal(loseSubEl.textContent, '止损销毁 5 A9');

    // 2. Insufficient balance feedback (50,000 > 48,200)
    inp.value = '50000';
    inp.oninput();
    assert.match(errEl.textContent, /A9 可用余额不足（当前可用 48,200 A9）/);
    assert.equal(submitBtn.disabled, true);

    // 3. User enters 321 A9 -> First-6H preview is 304.95 / 16.05
    inp.value = '321';
    inp.oninput();
    assert.equal(errEl.textContent, '');
    assert.equal(submitBtn.disabled, false);
    assert.equal(loseValEl.textContent, '退 304.95 A9');
    assert.equal(loseSubEl.textContent, '止损销毁 16.05 A9');

    let sendCalls = 0;
    tonConnect.sendV15StakeA9 = async () => { sendCalls += 1; };

    // 4. Cancel from final confirm -> returns to edit keeping 321 A9, 0 sends
    byId.get('modal-root').classList.add('hidden');
    tonConnect.confirmBeforeSign = async (spec) => {
      assert.equal(spec.principalText, '321 A9');
      spec.onDismiss?.('user_cancel');
      return false;
    };
    await submitBtn.onclick();
    assert.equal(sendCalls, 0);
    assert.match(byId.get('modal-root').innerHTML, /id="q-stake-input"[^>]*value="321"/, 'Cancel back to edit must preserve 321 A9');

    // 5. Confirm while First-6H cutoff crosses -> 0 sends, preserves 321 A9, updates bill to 288.9 / 32.1 A9
    tonConnect.confirmBeforeSign = async () => {
      store.state.round.earlyCloseAt = Math.floor(Date.now() / 1000) - 5;
      return true;
    };
    await submitBtn.onclick();
    assert.equal(sendCalls, 0, 'Crossing First-6H cutoff must NOT send before user re-confirms');
    assert.match(byId.get('modal-root').innerHTML, /id="q-stake-input"[^>]*value="321"/, 'Post-cutoff re-quote must preserve 321 A9');
    assert.match(byId.get('modal-root').innerHTML, /id="q-stake-phase-badge">普通 10% 止损/);
    assert.equal(loseValEl.textContent, '退 288.9 A9');
    assert.equal(loseSubEl.textContent, '止损销毁 32.1 A9');

    // 6. User reviews the revised bill. Live signing requires a card intent.
    let secondConfirmSpec = null;
    tonConnect.confirmBeforeSign = async (spec) => { secondConfirmSpec = spec; return true; };
    await submitBtn.onclick();
    assert.equal(sendCalls, 0, 'Reconfirming a manual amount cannot send a transaction');
    assert.equal(secondConfirmSpec.principalText, '321 A9');
    assert.match(secondConfirmSpec.note, /未通关退 288\.9 A9 \/ 销毁 32\.1 A9/);

    pendingTxManager.clear?.();
    root.isConnected = false;
  } finally {
    tonConnect.confirmBeforeSign = origConfirm;
    tonConnect.sendV15StakeA9 = origSendStake;
    if (origFundsDesc) Object.defineProperty(store, 'fundsEnabled', origFundsDesc);
    else delete store.fundsEnabled;
  }
});

test('A3 & A4: Bilingual onboarding/permissions distinguish 95%/90%/85% in A9, live read-only allows rules & 100 A9 bill example, and Hero renders before compact onboarding banner', async () => {
  for (const lang of ['zh-CN', 'en-US']) {
    const { byId, makeEl } = setupDom('live', false, lang);
    const { store } = await import('./store.js');
    const { renderOnboardingBanner, renderOnboardingCard } = await import('./quest/onboarding.js');
    const { renderStageView } = await import('./quest/stage-view.js');
    const nowSec = Math.floor(Date.now() / 1000);

    store.update((s) => {
      s.settings.language = lang;
      s.user.connected = false;
      s.user.address = '';
      s.round.currentRound = 3;
      s.round.rawState = 'STAKING_OPEN';
      s.round.stakeOpenAt = nowSec - 600;
      s.round.earlyCloseAt = nowSec + 18000;
      s.round.stakeCloseAt = nowSec + 80000;
      s.round.inFirst6h = true;
      s.round.rewardBudgetRaw = String(700_000_000n * A9);
      s.round.totalStakedRaw = String(1_000_000n * A9);
    });

    // Check onboarding card copy (all 3 steps) in read-only live mode
    const allStepsHtml = [0, 1, 2].map((i) => renderOnboardingCard(i, { isLive: true, fundsEnabled: false })).join('\n');
    assert.doesNotMatch(allStepsHtml, /保本退|连接钱包后可参与|Connect a Wallet to Join|You can never lose more than that/i);
    assert.match(allStepsHtml, /95 A9/);
    assert.match(allStepsHtml, /90 A9/);
    assert.match(allStepsHtml, /85 A9/);
    assert.match(allStepsHtml, /id="q-ob-bill-example"/);
    assert.match(allStepsHtml, /id="q-ob-rules"/);

    // Check compact banner renders BELOW hero (Hero first for narrow-screen first-fold visibility)
    const billBtn = makeEl('q-open-bill-example');
    const obOpenBtn = makeEl('q-ob-open');
    const root = makeRoot({ '#q-open-bill-example': billBtn, '#q-ob-open': obOpenBtn });
    renderStageView(root, () => {});

    const idxHero = root.innerHTML.indexOf('class="q-hero');
    const idxBanner = root.innerHTML.indexOf('id="q-onboard-banner"');
    assert.ok(idxHero > 0 && idxBanner > idxHero, `${lang}: Hero must render above compact onboarding banner`);
    assert.doesNotMatch(root.innerHTML, /id="q-onboard-card"/, `${lang}: Large 3-step onboarding card must not occupy first screen`);
    assert.doesNotMatch(root.innerHTML, /连接钱包参赛|Connect Wallet to Join/, `${lang}: Live read-only must not promise joining via wallet connect`);

    // Clicking #q-open-bill-example opens 100 A9 read-only bill preview without requiring wallet
    billBtn.onclick();
    const modalHtml = byId.get('modal-root').innerHTML;
    assert.match(modalHtml, /id="q-stake-input"[^>]*value="100"/);
    assert.match(modalHtml, /id="q-stake-submit"[^>]*disabled/);

    // Clicking #q-ob-open opens the 3-step optional guide sheet
    obOpenBtn.onclick();
    assert.match(byId.get('modal-root').innerHTML, /id="q-onboard-card"/);
    assert.ok(renderOnboardingBanner({ isLive: true, fundsEnabled: false }).includes('id="q-onboard-banner"'));
    root.isConnected = false;
  }
});
