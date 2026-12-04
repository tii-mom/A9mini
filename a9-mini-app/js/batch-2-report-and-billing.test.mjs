/**
 * A9 第二批本地候选专项回归测试
 * 覆盖：
 * 1. 必交证据 ①：全新无钱包会话打开 ?startapp=round_2（当前第 3 关），点开时段核对判定依据，切换语言/刷新仍停第 2 关，仅点击“查看当前关”进入第 3 关
 * 2. 必交证据 ②：快速连续请求两个历史轮次且第一条晚返回，页面停留在第二条且不覆盖主快照
 * 3. 5 种结果态（7/12、8/12 未结算禁止写已通关、已结算通关、已结算未通关、异常中止）与 4 种异常态（轮号不匹配、不存在、缺采样、失败）
 * 4. 分享链接生成与全新会话回环、取消分享、旧客户端复制、不可用兜底、无私密数据泄露；战队页免持币本轮战报入口（含未知轮待确认）
 * 5. 必交证据 ③：金库首屏三口径（现在可领 / 待解锁 / 已经到账）+ 同一张票据普通领取与 3 折急提（现在多拿 vs 永久销毁）页面/确认层/回执一致 + 部分解锁/满期/回执未知
 * 6. 宝箱账单（0.99 + 0.06 = 1.05 GRAM、钱包发起费与 0.03 GRAM 异常退款扣费分列、复制订单号、未配置客服渠道提示）
 */

import test from 'node:test';
import assert from 'node:assert/strict';

function makeInteractiveDom(mode = 'live', liveFundsEnabled = false) {
  const storage = new Map([['a9_ui_prefs_v1', JSON.stringify({ settings: { language: 'zh-CN', themeMode: 'light' } })]]);
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const byId = new Map();
  const makeEl = (id = '', extra = {}) => {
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
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {},
      focus() {},
      remove() {
        el.isConnected = false;
        if (el.id && byId.get(el.id) === el) byId.delete(el.id);
      },
      querySelector: (sel) => (sel.startsWith('#') ? (byId.get(sel.slice(1)) || null) : null),
      querySelectorAll: () => [],
      ...extra,
    };
    if (id) byId.set(id, el);
    return el;
  };
  const modalRoot = makeEl('modal-root');
  let historyReplaced = null;
  globalThis.window = {
    __A9_CONFIG__: { mode, network: 'testnet', apiBase: 'https://api.example.invalid', liveFundsEnabled, botHandle: 'A9_TestnetBot' },
    location: {
      href: `https://app.example.invalid/?mode=${mode}&startapp=round_2#/round?dl=round&round=2`,
      origin: 'https://app.example.invalid',
      pathname: '/',
      search: `?mode=${mode}&startapp=round_2`,
      hash: '#/round?dl=round&round=2',
    },
    history: {
      pushState(_st, _t, url) {
        historyReplaced = url;
      },
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    scrollTo() {},
  };
  globalThis.document = {
    documentElement: { dataset: { theme: 'light' }, lang: 'zh-CN' },
    body: { dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} },
    addEventListener() {},
    removeEventListener() {},
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => (sel.startsWith('#') ? (byId.get(sel.slice(1)) || null) : null),
    querySelectorAll: () => [],
    createElement: () => makeEl(''),
  };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    clipboard: {
      _lastText: '',
      async writeText(text) { this._lastText = String(text); },
    },
  }});
  return { byId, makeEl, modalRoot, getHistoryReplaced: () => historyReplaced };
}

/** 构造与 Worker /api/rounds/:id 完全一致的响应结构（USD_E8 + 0-indexed candleIndex） */
function makeRoundDetailPayload(roundId, overrides = {}) {
  const baseStart = 1_760_000_000;
  const candles = Array.from({ length: 12 }, (_, idx) => ({
    candleIndex: idx,
    qualified: idx % 4 !== 2,
    twapPriceUsdE8: idx % 4 === 2 ? '440000' : '520000',
    coverageBps: 9800,
    periodStart: baseStart + idx * 3600,
    periodEnd: baseStart + (idx + 1) * 3600,
  }));
  return {
    roundId,
    state: 'SUCCEEDED',
    targetLocked: true,
    targetPriceUsdE8: '480000',
    twap24hUsdE8: '331000',
    roundBasePriceUsdE8: '331000',
    priceUsdE8: '520000',
    priceValid: true,
    qualifiedCandles: 9,
    minQualifiedCandles: 8,
    candlesSeen: 12,
    stakeOpenAt: baseStart - 86400,
    earlyCloseAt: baseStart - 64800,
    stakeCloseAt: baseStart,
    observationStart: baseStart,
    observationEndAt: baseStart + 43200,
    settledAt: baseStart + 43800,
    candleHash: `0xround${roundId}_candle_hash_verified_20261129`,
    settlementTxHash: `0xtx_round_${roundId}_settled_proof_abcdef123456`,
    oracleSource: 'multi_source_1h_twap',
    rewardBudgetRaw: '700000000000000000',
    totalAcceptedStakeRaw: '120000000000000',
    candles,
    ...overrides,
  };
}

test('Evidence 1: Fresh wallet-free session opens ?startapp=round_2 while current round is 3, inspects slot, survives lang switch, and only enters Stage 3 on explicit click', async () => {
  const { makeEl, getHistoryReplaced } = makeInteractiveDom('live', false);
  const { A9TMA } = await import('./tma.js');
  const { store } = await import('./store.js');
  const { renderStageView } = await import('./quest/stage-view.js');

  const parsed = A9TMA.parseStartParam();
  assert.equal(parsed.route, '/round?dl=round&round=2');
  assert.equal(parsed.type, 'round');
  assert.equal(parsed.roundId, '2');

  const nowSec = Math.floor(Date.now() / 1000);
  store.update((s) => {
    s.settings.language = 'zh-CN';
    s.user.connected = false;
    s.user.address = '';
    s.round.currentRound = 3;
    s.round.rawState = 'STAKING_OPEN';
    s.round.stakeOpenAt = nowSec - 1000;
    s.round.earlyCloseAt = nowSec + 18000;
    s.round.stakeCloseAt = nowSec + 80000;
    s.round.inFirst6h = true;
    s.round.protocolConfig = { network: 'testnet', botHandle: 'A9_TestnetBot', candleCount: 12 };
  });

  const round2Payload = makeRoundDetailPayload(2);
  globalThis.fetch = async (url) => ({
    ok: true,
    status: 200,
    async json() {
      if (String(url).includes('/api/rounds/2')) return { ok: true, data: round2Payload, ts: Date.now() };
      return { ok: true, data: {}, ts: Date.now() };
    },
  });

  const flagBtns = Array.from({ length: 12 }, (_, i) => ({ dataset: { qFlagIdx: String(i + 1) } }));
  const viewCurBtn = makeEl('q-view-current-round');
  const verifyBtn = makeEl('q-report-verify');
  const proofEvents = [];
  const proofCard = makeEl('q-report-proof-card', {
    focus() { proofEvents.push('focus'); },
    scrollIntoView() { proofEvents.push('scroll'); },
  });
  const root = {
    isConnected: true,
    innerHTML: '',
    querySelector: (sel) => ({ '#q-view-current-round': viewCurBtn, '#q-report-verify': verifyBtn, '#q-report-proof-card': proofCard }[sel] || null),
    querySelectorAll: (sel) => (sel === '[data-q-flag-idx]' ? flagBtns : []),
  };
  const navigated = [];
  renderStageView(root, (path) => navigated.push(path), null, { dl: 'round', round: '2' });
  await new Promise((r) => setTimeout(r, 30));

  assert.match(root.innerHTML, /data-report-mode="historical"/);
  assert.match(root.innerHTML, /data-requested-round="2"/);
  assert.match(root.innerHTML, /data-returned-round="2"/);
  assert.match(root.innerHTML, /data-current-round="3"/);
  assert.match(root.innerHTML, /第 02 关 · 战报/);
  assert.doesNotMatch(root.innerHTML, /q-race-chart-canvas/);
  assert.equal((root.innerHTML.match(/class="q-flag-number"/g) || []).length, 12);
  assert.match(root.innerHTML, /已结算通关/);
  assert.match(root.innerHTML, /id="q-report-score"><strong[^>]*>9<\/strong><span[^>]*> \/ 12<\/span>/);
  assert.match(root.innerHTML, /链上已结算通关/);
  assert.match(root.innerHTML, /0xtx_round_2_settled_proof_abcdef123456/);
  verifyBtn.onclick();
  assert.deepEqual(proofEvents, ['focus', 'scroll']);
  assert.match(root.innerHTML, /数据更新于/);
  assert.match(root.innerHTML, /查看当前关（第 3 关）/);
  assert.doesNotMatch(root.innerHTML, /id="q-open-stake"|锁仓参赛/);
  assert.equal(store.state.round.currentRound, 3);

  // 点开第 1 格（达标）与第 3 格（未达标）核对判定依据
  flagBtns[0].onclick();
  assert.match(root.innerHTML, /id="q-flag-detail"/);
  assert.match(root.innerHTML, /第 1 小时/);
  assert.match(root.innerHTML, /\$0\.005200/);
  assert.match(root.innerHTML, /\$0\.004800/);
  assert.match(root.innerHTML, /已确认 · 达标/);

  flagBtns[2].onclick();
  assert.match(root.innerHTML, /第 3 小时/);
  assert.match(root.innerHTML, /\$0\.004400/);
  assert.match(root.innerHTML, /已确认 · 未达标/);

  // 切换英文并重绘仍停留在第 2 关
  store.update((s) => { s.settings.language = 'en-US'; });
  renderStageView(root, (path) => navigated.push(path), null, { dl: 'round', round: '2' });
  await new Promise((r) => setTimeout(r, 30));
  assert.match(root.innerHTML, /STAGE 02 · REPORT/);
  assert.match(root.innerHTML, /Passed and settled on-chain/);
  assert.match(root.innerHTML, /View Current Stage \(Stage 3\)/);

  // 主动点击“查看当前关”清除 startapp 并进入第 3 关
  viewCurBtn.onclick();
  assert.deepEqual(navigated, ['/round']);
  assert.ok(String(getHistoryReplaced() || '').endsWith('#/round') && !String(getHistoryReplaced() || '').includes('startapp='));

  store.update((s) => { s.settings.language = 'zh-CN'; });
  root.isConnected = false;
});

test('Outcome 5 states & historical error states (mismatch, not_found, missing_samples, fetch error) + slot confirm labels', async () => {
  makeInteractiveDom('live', false);
  const { fetchRoundReport } = await import('./data.js');
  const { describeRoundOutcomeSummary, describeCandleSlotDetail } = await import('./quest/stage-view.js');
  const { store } = await import('./store.js');
  store.update((s) => { s.settings.language = 'zh-CN'; });

  const s7 = describeRoundOutcomeSummary('charge', { qualifiedCandles: 7, minQualifiedCandles: 8 });
  assert.equal(s7.kind, 'in_progress');
  assert.match(s7.headline, /还差 1 格达标/);

  const s8Unsettled = describeRoundOutcomeSummary('charge', { qualifiedCandles: 8, minQualifiedCandles: 8 });
  assert.equal(s8Unsettled.kind, 'threshold_met_unsettled');
  assert.doesNotMatch(s8Unsettled.badge + s8Unsettled.headline, /已通关/);

  assert.equal(describeRoundOutcomeSummary('passed', { qualifiedCandles: 9, minQualifiedCandles: 8 }).kind, 'settled_passed');
  const fixtureReport = { qualifiedCandles: 9, minQualifiedCandles: 8, source: 'fixture' };
  assert.match(describeRoundOutcomeSummary('passed', fixtureReport).headline, /模拟结算通关/);
  assert.doesNotMatch(describeRoundOutcomeSummary('charge', fixtureReport).headline, /链上/);
  assert.equal(describeRoundOutcomeSummary('failed', { qualifiedCandles: 6, minQualifiedCandles: 8 }).kind, 'settled_failed');
  assert.equal(describeRoundOutcomeSummary('aborted', { qualifiedCandles: 3, minQualifiedCandles: 8 }).kind, 'aborted');

  assert.equal(describeCandleSlotDetail({ index: 1, status: 'closed', bull: true, p: 0.005 }, 0.0048).confirmLabel, '已确认');
  assert.equal(describeCandleSlotDetail({ index: 2, status: 'active', bull: true, p: 0.005 }, 0.0048).confirmLabel, '暂定');
  assert.equal(describeCandleSlotDetail({ index: 3, status: 'unknown', bull: null, p: null }, 0.0048).confirmLabel, '缺采样');
  assert.equal(describeCandleSlotDetail({ index: 4, status: 'active', bull: null, p: null }, 0.0048, { roundState: 'ORACLE_PAUSED' }).confirmLabel, '暂停');

  globalThis.fetch = async () => ({
    ok: true, status: 200,
    async json() { return { ok: true, data: makeRoundDetailPayload(3), ts: Date.now() }; },
  });
  const mismatch = await fetchRoundReport(2, { currentRoundId: 3 });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.status, 'round_mismatch');
  assert.equal(mismatch.requestedRoundId, 2);
  assert.equal(mismatch.returnedRoundId, 3);

  globalThis.fetch = async () => ({
    ok: false, status: 404,
    async json() { return { ok: false, error: { code: 'NOT_FOUND', message: 'not found' } }; },
  });
  const notFound = await fetchRoundReport(99, { currentRoundId: 3 });
  assert.equal(notFound.ok, false);
  assert.equal(notFound.status, 'not_found');

  // 缺失第 5 格采样（candles 数组少 1 格）
  const partialCandles = makeRoundDetailPayload(2).candles.filter((c) => c.candleIndex !== 4);
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    async json() { return { ok: true, data: makeRoundDetailPayload(2, { candles: partialCandles }), ts: Date.now() }; },
  });
  const missing = await fetchRoundReport(2, { currentRoundId: 3 });
  assert.equal(missing.ok, true);
  assert.equal(missing.status, 'missing_samples');
  assert.equal(missing.hasMissingSamples, true);
  assert.equal(missing.missingSlotCount, 1);

  globalThis.fetch = async () => ({
    ok: false, status: 500,
    async json() { return { ok: false, error: { code: 'INTERNAL_ERROR' } }; },
  });
  const errRes = await fetchRoundReport(2, { currentRoundId: 3 });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.status, 'error');
});

test('Historical report errors show a recovery action and retry recovers the same requested stage', async () => {
  const { makeEl } = makeInteractiveDom('live', false);
  const { store } = await import('./store.js');
  const { renderStageView } = await import('./quest/stage-view.js');
  store.update((s) => { s.settings.language = 'zh-CN'; s.round.currentRound = 3; });
  const retry = makeEl('q-history-retry');
  const root = makeEl('history-test-root');
  const finishRender = () => new Promise(resolve => setTimeout(resolve, 0));
  const showReport = async (response) => {
    globalThis.fetch = async () => response;
    renderStageView(root, () => {}, null, { dl: 'round', round: '99' });
    await finishRender();
  };
  try {
    await showReport({ ok: false, status: 404, json: async () => ({ ok: false, error: { code: 'NOT_FOUND' } }) });
    assert.match(root.innerHTML, /未找到第 99 关战报/);
    assert.doesNotMatch(root.innerHTML, /id="q-history-retry"|链接请求轮号|接口返回轮号|>not_found</);
    assert.match(root.innerHTML, /查看当前关（第 3 关）/);

    await showReport({ ok: false, status: 503, json: async () => ({ ok: false, error: { message: 'service diagnostic' } }) });
    assert.match(root.innerHTML, /第 99 关战报暂不可用/);
    assert.match(root.innerHTML, /id="q-history-retry"/);
    assert.doesNotMatch(root.innerHTML, /service diagnostic/);
    globalThis.fetch = async () => ({
      ok: true, status: 200,
      json: async () => ({ ok: true, data: makeRoundDetailPayload(99), ts: Date.now() }),
    });
    retry.onclick();
    await finishRender();
    assert.match(root.innerHTML, /第 99 关 · 战报/);
    assert.match(root.innerHTML, /链上已结算通关/);
    assert.equal(store.state.round.currentRound, 3);
  } finally {
    root.isConnected = false;
  }
});

test('Evidence 2: Out-of-order responses for two historical rounds keep the second requested round on screen and never mutate current round snapshot', async () => {
  makeInteractiveDom('live', false);
  const { store } = await import('./store.js');
  const { renderStageView } = await import('./quest/stage-view.js');

  store.update((s) => {
    s.settings.language = 'zh-CN';
    s.user.connected = false;
    s.round.currentRound = 3;
    s.round.rawState = 'STAKING_OPEN';
  });

  let resolveRound1 = null;
  let resolveRound2 = null;
  globalThis.fetch = (url) => new Promise((resolve) => {
    const u = String(url);
    if (u.includes('/api/rounds/1')) {
      resolveRound1 = () => resolve({
        ok: true, status: 200,
        async json() { return { ok: true, data: makeRoundDetailPayload(1, { qualifiedCandles: 8 }), ts: Date.now() }; },
      });
    } else if (u.includes('/api/rounds/2')) {
      resolveRound2 = () => resolve({
        ok: true, status: 200,
        async json() { return { ok: true, data: makeRoundDetailPayload(2, { qualifiedCandles: 9 }), ts: Date.now() }; },
      });
    } else {
      resolve({ ok: true, status: 200, async json() { return { ok: true, data: {}, ts: Date.now() }; } });
    }
  });

  const root = { isConnected: true, innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  renderStageView(root, () => {}, null, { dl: 'round', round: '1' });
  renderStageView(root, () => {}, null, { dl: 'round', round: '2' });
  await new Promise((r) => setTimeout(r, 10));

  // 第 2 关先返回
  assert.equal(typeof resolveRound2, 'function');
  resolveRound2();
  await new Promise((r) => setTimeout(r, 20));
  assert.match(root.innerHTML, /data-requested-round="2"/);
  assert.match(root.innerHTML, /第 02 关 · 战报/);
  assert.match(root.innerHTML, /9 \/ 12/);

  // 第 1 关最后返回（乱序晚回包）
  assert.equal(typeof resolveRound1, 'function');
  resolveRound1();
  await new Promise((r) => setTimeout(r, 25));

  // 页面仍停留在第 2 关，主快照 currentRound 仍为 3
  assert.match(root.innerHTML, /data-requested-round="2"/);
  assert.match(root.innerHTML, /第 02 关 · 战报/);
  assert.match(root.innerHTML, /9 \/ 12/);
  assert.doesNotMatch(root.innerHTML, /第 01 关 · 战报/);
  assert.equal(store.state.round.currentRound, 3);
  root.isConnected = false;
});

test('Share link roundtrip, cancel, legacy copy, unavailable fallback, zero private leak; Squad wallet-free report entry', async () => {
  const { byId, makeEl } = makeInteractiveDom('live', false);
  const { store } = await import('./store.js');
  const { buildRoundReportSharePayload, openRoundReportShareSheet } = await import('./share.js');
  const { A9TMA } = await import('./tma.js');
  const { renderTeamView } = await import('./quest/team-view.js');

  store.update((s) => {
    s.settings.language = 'zh-CN';
    s.user.connected = true;
    s.user.address = 'EQ_PRIVATE_WALLET_TEST_999';
    s.user.a9Available = 88888;
    s.round.currentRound = 3;
    s.round.protocolConfig = { network: 'testnet', botHandle: 'A9_TestnetBot' };
  });

  const demoView = {
    currentRound: 2,
    rawState: 'SUCCEEDED',
    qualifiedCandles: 9,
    minQualifiedCandles: 8,
    targetPrice: 0.0048,
    settledAt: 1_760_043_800_000,
    source: 'fixture',
  };
  const payload = buildRoundReportSharePayload(demoView);
  assert.equal(payload.available, true);
  assert.equal(payload.roundId, 2);
  assert.equal(payload.isDemoCard, true);
  assert.match(payload.text, /演示战报/);
  assert.match(payload.text, /数据截至/);
  assert.doesNotMatch(payload.text + payload.shareUrl, /EQ_PRIVATE_WALLET|88,888|88888|票据|订单/);

  // 生成链接在全新会话中解析仍准确回到第 2 关
  const generatedParam = new URL(payload.shareUrl).searchParams.get('startapp');
  globalThis.window.Telegram = { WebApp: { initDataUnsafe: { start_param: generatedParam } } };
  const reparsed = A9TMA.parseStartParam();
  assert.equal(reparsed.route, '/round?dl=round&round=2');
  delete globalThis.window.Telegram;

  const copyBtn = makeEl('q-report-share-copy');
  const cancelBtn = makeEl('q-report-share-cancel');
  let cancelled = false;
  const opened = openRoundReportShareSheet(demoView, { onCancel: () => { cancelled = true; } });
  assert.equal(opened.available, true);
  assert.match(byId.get('modal-root').innerHTML, /id="q-report-share-preview"/);
  assert.match(byId.get('modal-root').innerHTML, /id="q-report-share-demo-badge"/);
  await copyBtn.onclick();
  assert.ok(globalThis.navigator.clipboard._lastText.includes(payload.shareUrl));
  cancelBtn.onclick();
  assert.equal(cancelled, true);

  assert.equal(openRoundReportShareSheet(null).available, false);
  assert.match(byId.get('modal-root').innerHTML, /id="q-report-share-unavailable"/);

  // 战队页免持币本轮战报入口（已知轮 / 未知轮待确认）
  store.update((s) => { s.user.connected = false; s.user.address = ''; s.round.currentRound = 3; });
  const teamRoot1 = { isConnected: true, innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  renderTeamView(teamRoot1, () => {});
  assert.match(teamRoot1.innerHTML, /id="q-team-round-report-card"/);
  assert.match(teamRoot1.innerHTML, /第 3 关/);
  assert.match(teamRoot1.innerHTML, /本轮公开战报/);
  assert.match(teamRoot1.innerHTML, /id="q-team-open-round-report"/);
  teamRoot1.isConnected = false;

  store.update((s) => { s.round.currentRound = null; });
  const teamRoot2 = { isConnected: true, innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  renderTeamView(teamRoot2, () => {});
  assert.match(teamRoot2.innerHTML, /id="q-team-round-report-card"/);
  assert.match(teamRoot2.innerHTML, /待确认/);
  teamRoot2.isConnected = false;
});

test('Evidence 3: Vault 3 buckets + same-ticket Normal Claim vs 30% Instant Cashout side-by-side (Day 0/7/14/unknown) + Chest 0.99+0.06=1.05 billing & order copy', async () => {
  const { byId, makeEl } = makeInteractiveDom('live', true);
  const { store } = await import('./store.js');
  const { tonConnect } = await import('./tonconnect.js');
  const { renderVaultView, buildInstantCashoutQuote } = await import('./quest/vault-view.js');
  const { renderInternalMarket } = await import('./quest/chest-view.js');
  const { computeTicketClaimPreview } = await import('../../worker/src/v15-indexer.mjs');
  const { CHEST_MALL_CATALOG, PAID_CHEST_CRIT_TIERS } = await import('../../worker/src/chest-engine.mjs');
  const origConfirm = tonConnect.confirmBeforeSign;
  const origFundsDesc = Object.getOwnPropertyDescriptor(store, 'fundsEnabled');
  const A9 = 1_000_000_000n;
  const settledAt = 1_700_000_000;
  const roundPassed = {
    status: 2,
    settledAt,
    vestingSeconds: 14 * 86400,
    immediateBps: 2000,
    totalStakeRaw: String(1000n * A9),
    rewardBudgetRaw: String(1000n * A9),
  };
  const baseTicket = {
    ticketAddress: 'EQ_EVIDENCE3_TICKET',
    roundId: 2,
    roundState: 'SUCCEEDED',
    amountRaw: String(1000n * A9),
    principalDone: false,
    immediateClaimed: false,
    lockedClaimedRaw: '0',
    exited: false,
    forfeited: false,
    pending: false,
  };

  try {
    // 同一张票据：Day 0 普通领取 = 1,200 A9（留 800 待解锁）；3 折急提 = 1,440 A9（现在多拿 240 A9 / 永久销毁 560 A9）
    const d0Ticket = { ...baseTicket, ...computeTicketClaimPreview(baseTicket, roundPassed, null, settledAt) };
    const q0 = buildInstantCashoutQuote(d0Ticket);
    assert.equal(q0.valid, true);
    assert.equal(q0.normalClaimRaw, String(1200n * A9));
    assert.equal(q0.instantTotalRaw, String(1440n * A9));
    assert.equal(q0.instantBonusRaw, String(240n * A9));
    assert.equal(q0.instantBurnRaw, String(560n * A9));

    // Day 7 部分解锁：普通领取 = 1,600 A9；3 折急提 = 1,720 A9（现在多拿 120 A9 / 永久销毁 280 A9）
    const d7Ticket = { ...baseTicket, ...computeTicketClaimPreview(baseTicket, roundPassed, null, settledAt + 7 * 86400) };
    const q7 = buildInstantCashoutQuote(d7Ticket);
    assert.equal(q7.normalClaimRaw, String(1600n * A9));
    assert.equal(q7.instantTotalRaw, String(1720n * A9));
    assert.equal(q7.instantBonusRaw, String(120n * A9));
    assert.equal(q7.instantBurnRaw, String(280n * A9));

    // Day 14 满期：禁止急提，引导普通领取
    const d14Ticket = { ...baseTicket, ...computeTicketClaimPreview(baseTicket, roundPassed, null, settledAt + 14 * 86400) };
    assert.equal(buildInstantCashoutQuote(d14Ticket).reason, 'MATURED_USE_NORMAL_CLAIM');

    // 回执未知（历史急提无链上事件）
    const unknownTicket = {
      ...baseTicket,
      ticketAddress: 'EQ_EVIDENCE3_UNKNOWN',
      roundId: 1,
      principalDone: true,
      immediateClaimed: true,
      lockedClaimedRaw: String(800n * A9),
      forfeited: true,
    };
    const unknownFull = { ...unknownTicket, ...computeTicketClaimPreview(unknownTicket, roundPassed, null, settledAt + 3600) };
    assert.equal(unknownFull.historicalCashoutUnknown, true);

    Object.defineProperty(store, 'fundsEnabled', { get: () => true, configurable: true });
    store.update((s) => { s.settings.language = 'zh-CN'; s.user.connected = true; s.user.address = 'EQ_VAULT_EV3'; });
    globalThis.fetch = async (url) => ({
      ok: true, status: 200,
      async json() {
        if (String(url).includes('/api/user/')) {
          return {
            ok: true,
            data: { ticketsAvailable: true, claimableRaw: d0Ticket.claimableTotalRaw, lockedRaw: d0Ticket.lockedRemainingRaw, tickets: [d0Ticket, unknownFull] },
            ts: Date.now(),
          };
        }
        return { ok: true, data: { claimableRaw: '0' }, ts: Date.now() };
      },
    });

    let layer2Spec = null;
    tonConnect.confirmBeforeSign = async (spec) => { layer2Spec = spec; return false; };
    const instantBtn = makeEl('btn-ev3-instant', { dataset: { qTkInstant: d0Ticket.ticketAddress } });
    const confirmL1 = makeEl('q-confirm-instant-burn');
    const vRoot = {
      isConnected: true,
      innerHTML: '',
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === '[data-q-tk-instant]' ? [instantBtn] : []),
    };
    renderVaultView(vRoot, () => {});
    await new Promise((r) => setTimeout(r, 25));

    assert.match(vRoot.innerHTML, /id="q-vault-overview-strip"/);
    assert.match(vRoot.innerHTML, /现在可领/);
    assert.match(vRoot.innerHTML, /待解锁/);
    assert.match(vRoot.innerHTML, /已到账奖金/);
    assert.match(vRoot.innerHTML, /待核验/);

    await instantBtn.onclick();
    await new Promise((r) => setTimeout(r, 15));
    const l1Html = byId.get('modal-root')?.innerHTML || '';
    assert.match(l1Html, /id="q-cashout-extra-now"/);
    assert.match(l1Html, /急提多领（未解锁奖金的 30%）/);
    assert.match(l1Html, /\+240 A9/);
    assert.match(l1Html, /id="q-cashout-burn"/);
    assert.match(l1Html, /永久销毁（未解锁奖金的 70%）/);
    assert.match(l1Html, /560 A9/);
    assert.match(l1Html, /1,440 A9/);

    await confirmL1.onclick();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(layer2Spec);
    assert.match(layer2Spec.principalText, /1,440 A9/);
    assert.match(layer2Spec.note, /现在多拿 \+240 A9/);
    assert.match(layer2Spec.note, /永久销毁 560 A9/);
    vRoot.isConnected = false;

    // 宝箱账单：青铜 0.99 + 0.06 = 1.05 GRAM、钱包发起费与 0.03 GRAM 异常退款扣费分列、复制订单号、客服渠道待配置提示
    store.update((s) => {
      s.round.protocolConfig = { presaleHotWallet: { open: false } };
      s.round.chestMall = { openEnabled: false, skus: Object.values(CHEST_MALL_CATALOG), critTiers: PAID_CHEST_CRIT_TIERS };
    });
    const sampleOrder = {
      orderId: 'ORD-BRONZE-20261129-001',
      skuId: 'chest_bronze',
      status: 'COMPLETED',
      tonNano: '1050000000',
      payTonNano: '1050000000',
      baseA9Raw: '1500000000000',
      bonusA9Raw: '150000000000',
      totalA9Raw: '1650000000000',
      createdAt: 1_760_000_000,
    };
    globalThis.fetch = async (url) => ({
      ok: true, status: 200,
      async json() {
        if (String(url).includes('/api/presale/orders/')) return { ok: true, data: [sampleOrder], ts: Date.now() };
        return { ok: true, data: { items: [] }, ts: Date.now() };
      },
    });
    const skuBtn = makeEl('sku-bronze', { dataset: { pickSku: 'chest_bronze' } });
    const orderBtn = makeEl('ord-detail-1', { dataset: { orderId: sampleOrder.orderId } });
    const copyIdBtn = makeEl('q-order-copy-id');
    const cRoot = {
      isConnected: true,
      innerHTML: '',
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === '[data-pick-sku]' ? [skuBtn] : sel === '#q-chest-orders-card [data-order-id]' ? [orderBtn] : []),
    };
    renderInternalMarket(cRoot, () => {});
    await new Promise((r) => setTimeout(r, 25));

    assert.match(cRoot.innerHTML, /1\.05 <small>GRAM<\/small>/);
    assert.match(cRoot.innerHTML, /data-fixed-a9="1">1,500 A9/);
    assert.doesNotMatch(cRoot.innerHTML, /箱价 0\.99 \+ 配送 0\.06/);

    skuBtn.onclick();
    const buyHtml = byId.get('modal-root')?.innerHTML || '';
    assert.match(buyHtml, /id="q-buy-chest-price">0\.99 GRAM/);
    assert.match(buyHtml, /id="q-buy-delivery-fee">0\.06 GRAM/);
    assert.match(buyHtml, /id="q-buy-total-pay">1\.05 GRAM/);
    assert.match(buyHtml, /链上网络费另计/);
    assert.match(buyHtml, /0\.03 GRAM/);

    orderBtn.onclick();
    const orderHtml = byId.get('modal-root')?.innerHTML || '';
    assert.match(orderHtml, /ORD-BRONZE-20261129-001/);
    assert.match(orderHtml, /id="q-order-copy-id"/);
    assert.match(orderHtml, /id="q-order-support-pending"/);
    await copyIdBtn.onclick();
    assert.equal(globalThis.navigator.clipboard._lastText, 'ORD-BRONZE-20261129-001');
    cRoot.isConnected = false;
  } finally {
    tonConnect.confirmBeforeSign = origConfirm;
    if (origFundsDesc) Object.defineProperty(store, 'fundsEnabled', origFundsDesc);
    else delete store.fundsEnabled;
  }
});
