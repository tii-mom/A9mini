/**
 * A9 小程序改版第一批（A1–A4）专属回归测试
 * - A2: 战报结果统一派生，7/12 未达标结算不得写成「已达 8/12 门槛」；分享/历史/首页同口径
 * - A3: 金库「现在可领」单一展示源，未知/已查零/未连接分流
 * - A4: 订单与旧小票——未查询不显零，退款/处理中无收入标记
 * 使用本地只读夹具与演示模式，不触碰生产开关与真实资金。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

function setupDom(mode = 'live', liveFundsEnabled = false, lang = 'zh-CN') {
  const storage = new Map([['a9_ui_prefs_v1', JSON.stringify({ settings: { language: lang, themeMode: 'light' } })]]);
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const byId = new Map();
  const makeEl = (id = '', extra = {}) => {
    const el = {
      id, value: '', textContent: '', innerHTML: '', className: '', disabled: false, isConnected: true,
      dataset: {}, style: { setProperty() {} },
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {}, focus() {},
      remove() { el.isConnected = false; if (el.id && byId.get(el.id) === el) byId.delete(el.id); },
      querySelector: (sel) => (sel.startsWith('#') ? (byId.get(sel.slice(1)) || null) : null),
      querySelectorAll: () => [],
      ...extra,
    };
    if (id) byId.set(id, el);
    return el;
  };
  makeEl('modal-root');
  globalThis.window = {
    __A9_CONFIG__: { mode, network: 'testnet', apiBase: 'https://api.example.invalid', liveFundsEnabled, botHandle: 'A9_TestnetBot' },
    location: { href: `https://app.example.invalid/?mode=${mode}#/round`, origin: 'https://app.example.invalid', pathname: '/', search: `?mode=${mode}`, hash: '#/round' },
    history: { pushState() {}, replaceState() {} },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, scrollTo() {},
  };
  globalThis.document = {
    documentElement: { dataset: { theme: 'light' }, lang },
    body: { dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} },
    addEventListener() {}, removeEventListener() {},
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => (sel.startsWith('#') ? (byId.get(sel.slice(1)) || null) : null),
    querySelectorAll: () => [],
    createElement: () => makeEl(''),
  };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { _lastText: '', async writeText(t) { this._lastText = String(t); } } } });
  return { byId, makeEl };
}

test('A2 · 战报统一派生：7/12 未达标结算不得写已达门槛，8/12 待结算/暂停/通关/未通关/中止各有口径', async () => {
  setupDom('live', false);
  const { deriveRoundReportStatus, deriveRoundUiState } = await import('./round-state.js');

  const fixture = {
    currentRound: 3, rawState: 'SETTLING_FAILURE', qualifiedCandles: 7, minQualifiedCandles: 8,
    protocolConfig: { candleCount: 12 },
  };
  const r7 = deriveRoundReportStatus(fixture, Date.now());
  assert.equal(r7.stage, 'settling');
  assert.equal(r7.kind, 'settling_unmet');
  assert.equal(r7.qualified, 7);
  assert.equal(r7.threshold, 8);
  assert.equal(r7.thresholdMet, false);
  assert.doesNotMatch(r7.statusText, /已达 8\/12 门槛/);
  assert.match(r7.statusText, /未达 8 格门槛/);
  assert.match(r7.scoreText, /7\/12.*门槛 8 格/);

  const r8 = deriveRoundReportStatus({ ...fixture, qualifiedCandles: 8 }, Date.now());
  assert.equal(r8.kind, 'threshold_met_unsettled');
  assert.equal(r8.thresholdMet, true);
  assert.match(r8.statusText, /已达 8\/12 门槛/);

  const rPause = deriveRoundReportStatus({ ...fixture, rawState: 'ORACLE_PAUSED', qualifiedCandles: 4 }, Date.now());
  assert.equal(rPause.kind, 'paused');
  assert.match(rPause.statusText, /暂停/);

  const rPass = deriveRoundReportStatus({ ...fixture, rawState: 'SUCCEEDED', qualifiedCandles: 9 }, Date.now());
  assert.equal(rPass.kind, 'settled_passed');
  assert.match(rPass.statusText, /通关/);

  const rFail = deriveRoundReportStatus({ ...fixture, rawState: 'FAILED_PERMANENT', qualifiedCandles: 6 }, Date.now());
  assert.equal(rFail.kind, 'settled_failed');

  const rAbort = deriveRoundReportStatus({ ...fixture, rawState: 'TECHNICAL_ABORTED', qualifiedCandles: 3 }, Date.now());
  assert.equal(rAbort.kind, 'aborted');

  // 派生与基础阶段保持一致（三个消费端同口径的基础）
  assert.equal(deriveRoundUiState({ detail: fixture, serverNowMs: Date.now() }).stage, 'settling');
});

test('A2 · 公开分享载荷与统一派生同口径：7/12 结算不写已达门槛、不夹带个人信息', async () => {
  setupDom('live', false);
  const { store } = await import('./store.js');
  const { buildRoundReportSharePayload } = await import('./share.js');
  store.update((s) => {
    s.settings.language = 'zh-CN';
    s.user.connected = true;
    s.user.address = 'EQ_PRIVATE_TEST';
    s.user.a9Available = 123456;
  });
  const view = {
    currentRound: 3, rawState: 'SETTLING_FAILURE', qualifiedCandles: 7, minQualifiedCandles: 8,
    protocolConfig: { candleCount: 12 }, targetPrice: 0.0048, source: 'fixture',
  };
  const payload = buildRoundReportSharePayload(view);
  assert.equal(payload.available, true);
  assert.equal(payload.roundId, 3);
  assert.match(payload.text, /已确认 7\/12 格达标（门槛 8 格）/);
  assert.doesNotMatch(payload.text, /已达 8\/12 门槛/);
  assert.match(payload.text, /未达 8 格门槛/);
  assert.doesNotMatch(payload.text + payload.shareUrl, /EQ_PRIVATE_TEST|123,?456/);
});

test('A3 · 领取资格派生：未连接/待核验/已领/无权限/只读/可领逐项分流，结算页与金库同口径', async () => {
  setupDom('live', false);
  const { deriveTicketClaimEligibility } = await import('./round-state.js');
  const A9 = 1_000_000_000n;
  const ticket = (over = {}) => ({
    ticketAddress: 'EQ_T', roundId: 3, canClaim: true, pending: false, exited: false,
    claimableTotalRaw: String(100n * A9), ...over,
  });
  assert.equal(deriveTicketClaimEligibility(null, { connected: false }).kind, 'connect');
  assert.equal(deriveTicketClaimEligibility(null, { connected: true }).kind, 'no_ticket');
  assert.equal(deriveTicketClaimEligibility(ticket({ pending: true }), { connected: true }).kind, 'pending');
  assert.equal(deriveTicketClaimEligibility(ticket({ exited: true }), { connected: true }).kind, 'receipt');
  assert.equal(deriveTicketClaimEligibility(ticket({ canClaim: false }), { connected: true }).kind, 'detail');
  assert.equal(deriveTicketClaimEligibility(ticket({ claimableTotalRaw: '0' }), { connected: true }).kind, 'detail');
  assert.equal(deriveTicketClaimEligibility(ticket(), { connected: true, fundsEnabled: false }).kind, 'readonly');
  assert.equal(deriveTicketClaimEligibility(ticket(), { connected: true, fundsEnabled: true }).kind, 'claim');
});

test('A4 · 订单状态复用主商城 SSOT：待支付/支付确认/发币中/退款/待复核各有口径，退款与处理中不计收入', async () => {
  const { describePresaleOrderStatus, getOrderSettlementMeta, settledChestAmounts, validatePresaleOrdersPayload } = await import('./quest/chest-view.js');
  const A9 = 1_000_000_000n;
  const mk = (status, over = {}) => ({
    orderId: 'A9-1', status, baseA9Raw: String(100n * A9), bonusA9Raw: '0', totalA9Raw: String(100n * A9), ...over,
  });
  assert.equal(describePresaleOrderStatus(mk('PENDING_PAYMENT')).group, 'unpaid');
  assert.equal(describePresaleOrderStatus(mk('PAYMENT_CONFIRMED')).group, 'payout');
  assert.equal(describePresaleOrderStatus(mk('PAYOUT_SENT')).inFlight, true);
  assert.equal(describePresaleOrderStatus(mk('REFUNDED')).group, 'refund');
  assert.equal(describePresaleOrderStatus(mk('NEEDS_REVIEW')).group, 'review');

  const done = getOrderSettlementMeta(mk('COMPLETED'), true);
  assert.equal(done.trustedSettled, true);
  assert.match(done.amountDisplay, /100 A9/);
  const refund = getOrderSettlementMeta(mk('REFUNDED'), true);
  assert.equal(refund.trustedSettled, false);
  assert.doesNotMatch(refund.amountDisplay, /A9/);
  const pending = getOrderSettlementMeta(mk('PAYOUT_SENT'), true);
  assert.equal(pending.trustedSettled, false);
  const badDone = getOrderSettlementMeta(mk('COMPLETED', { bonusA9Raw: '999' }), true);
  assert.equal(badDone.trustedSettled, false);
  assert.equal(settledChestAmounts(mk('COMPLETED')).totalA9Raw, String(100n * A9));

  const checked = validatePresaleOrdersPayload([]);
  assert.equal(checked.valid, true, '空数组是合法的已查空（0 笔）');
  assert.equal(validatePresaleOrdersPayload(null).valid, false, '坏回包不等于 0 笔');
});

test('A4 · 旧小票未连接/未查询显示「—」而非 0', async () => {
  setupDom('live', false);
  const { store } = await import('./store.js');
  const { renderInternalRecords } = await import('./pages/warmup_market.js');
  store.update((s) => { s.user.connected = false; s.user.address = ''; });
  const root = { isConnected: true, innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  renderInternalRecords(root);
  assert.doesNotMatch(root.innerHTML, /小票总数<\/small>\s*<strong>0<\/strong>/, '未连接不得把小票总数显示成 0');
  assert.match(root.innerHTML, /小票总数<\/small>\s*<strong>—<\/strong>/);
  assert.match(root.innerHTML, /连接并验证 TON 钱包|连接钱包后查看真实小票/);
});

test('A2 退修 · 历史页第 19 关 6/12 结算态不再返回 in_progress 或还差 2 格', async () => {
  setupDom('live', false, 'en-US');
  const { store } = await import('./store.js');
  const { describeRoundOutcomeSummary } = await import('./quest/stage-view.js');
  const prevLang = store.state.settings.language;
  try {
    store.update((s) => { s.settings.language = 'en-US'; });
    const resEn = describeRoundOutcomeSummary('settling', {
      currentRound: 19,
      rawState: 'SETTLING_FAILURE',
      qualifiedCandles: 6,
      minQualifiedCandles: 8,
      protocolConfig: { candleCount: 12 },
    });
    assert.equal(resEn.kind, 'settling_below_threshold');
    assert.doesNotMatch(`${resEn.badge} ${resEn.headline} ${resEn.sub}`, /more needed|还差/i);
    assert.match(`${resEn.badge} ${resEn.headline}`, /below|settling|ended/i);
  } finally {
    store.update((s) => { s.settings.language = prevLang || 'zh-CN'; });
  }
});

test('A3 退修 · 结算页票据四态严格分流：loading / error / partial / verified_empty / found', async () => {
  setupDom('live', false);
  const { deriveRoundTicketQueryState } = await import('./quest/stage-view.js');
  assert.equal(deriveRoundTicketQueryState({ connected: false, isLive: true, roundId: 12 }), 'disconnected');
  assert.equal(deriveRoundTicketQueryState({ connected: true, isLive: true, roundId: 12, portfolio: null, portfolioStatus: 'loading' }), 'loading');
  assert.equal(deriveRoundTicketQueryState({ connected: true, isLive: true, roundId: 12, portfolio: null, portfolioStatus: 'error' }), 'error');
  assert.equal(deriveRoundTicketQueryState({ connected: true, isLive: true, roundId: 12, portfolio: { ticketsAvailable: false }, portfolioStatus: 'ready' }), 'error');
  assert.equal(deriveRoundTicketQueryState({ connected: true, isLive: true, roundId: 12, portfolio: { ticketsAvailable: true, scannedFromRound: 1, scannedToRound: 10 }, portfolioStatus: 'ready' }), 'partial');
  assert.equal(deriveRoundTicketQueryState({ connected: true, isLive: true, roundId: 12, portfolio: { ticketsAvailable: true, partialHistory: true }, portfolioStatus: 'ready' }), 'partial');
  assert.equal(deriveRoundTicketQueryState({ connected: true, isLive: true, roundId: 12, portfolio: { ticketsAvailable: true, scannedFromRound: 10, scannedToRound: 12 }, portfolioStatus: 'ready' }), 'verified_empty');
  assert.equal(deriveRoundTicketQueryState({ connected: true, isLive: true, roundId: 12, ticket: { ticketAddress: 'EQ_1' } }), 'found');
});

test('A4 退修 · 旧小票失败显示错误与重试按钮（不误显暂无）、同钱包保留上次成功记录、切钱包清空', async () => {
  setupDom('live', false, 'zh-CN');
  const { store } = await import('./store.js');
  const { renderInternalRecords } = await import('./pages/warmup_market.js');
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new Error('network down'); };
    store.update((s) => { s.user.connected = true; s.user.address = 'EQ_WALLET_A_TEST'; });
    const root = { isConnected: true, innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
    renderInternalRecords(root);
    await new Promise((r) => setTimeout(r, 25));
    assert.match(root.innerHTML, /data-orders-state="error"/);
    assert.match(root.innerHTML, /id="btn-rcpt-retry"/);
    assert.doesNotMatch(root.innerHTML, /暂无该状态购箱小票/);

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        data: [{
          orderId: 'ORD-9DEC-1',
          statusCode: 'COMPLETED',
          skuId: 'chest_bronze',
          tonNano: '990000000',
          payTonNano: '1050000000',
          baseA9Raw: '1500000000000',
          bonusA9Raw: '123456789',
          totalA9Raw: '1500123456789',
          createdAt: 1732900000,
        }],
      }),
    });
    renderInternalRecords(root);
    await new Promise((r) => setTimeout(r, 25));
    assert.match(root.innerHTML, /ORD-9DEC-1/);
    assert.match(root.innerHTML, /1,500\.123456789 A9/);
    assert.match(root.innerHTML, /上次更新/);

    globalThis.fetch = async () => { throw new Error('transient timeout'); };
    renderInternalRecords(root);
    await new Promise((r) => setTimeout(r, 25));
    assert.match(root.innerHTML, /data-orders-state="stale"/);
    assert.match(root.innerHTML, /ORD-9DEC-1/);
    assert.match(root.innerHTML, /id="btn-rcpt-retry"/);

    store.update((s) => { s.user.connected = true; s.user.address = 'EQ_WALLET_B_TEST'; });
    renderInternalRecords(root);
    await new Promise((r) => setTimeout(r, 25));
    assert.doesNotMatch(root.innerHTML, /ORD-9DEC-1/);
    assert.match(root.innerHTML, /data-orders-state="error"/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
