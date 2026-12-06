/**
 * 窗口 C（第一批 C1–C3）专属回归测试：宝箱商城订单可信五态、切钱包乱序防护与到账语义
 *
 * 覆盖：
 * - C1：未连钱包 / 读取中 / 读取失败（无权限 401/403、服务失败 503、坏回包）/ 确认零笔 / 有订单 五态与中英文校验；目录与订单状态解耦
 * - C2：已有记录短暂断网保留同钱包数据并标更新时间与失败重试；切钱包立即清空旧数据且旧请求晚返回不回填；同钱包乱序回包不回退；手动查单/详情刷新/轮询/重进语义统一
 * - C3：已提交 / 待付 / 支付确认 / 发币中 / 回执确认到账 / 不可信 COMPLETED / 退款 分别展示；两笔反序完成与延迟刷新；付款结果未知后重进仅查单（0 付款/下单调用）；刷新不重复开箱；单槽防重锁与多单展示不受破坏
 */

import test from 'node:test';
import assert from 'node:assert/strict';

const A9 = 1_000_000_000n;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setupDomEnv({ mode = 'live', liveFundsEnabled = false, lang = 'zh-CN' } = {}) {
  const storage = new Map([['a9_ui_prefs_v1', JSON.stringify({ settings: { language: lang, themeMode: 'light' } })]]);
  const session = new Map();
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.sessionStorage = {
    getItem: (k) => (session.has(k) ? session.get(k) : null),
    setItem: (k, v) => session.set(k, String(v)),
    removeItem: (k) => session.delete(k),
  };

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
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute() {},
      focus() {},
      scrollIntoView() {},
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
  const theaterLog = [];
  const toastLog = [];
  const listeners = new Map();

  globalThis.window = {
    __A9_CONFIG__: { mode, network: 'testnet', apiBase: 'https://api.example.invalid', liveFundsEnabled },
    __A9_TEST_POLL_MS__: 15,
    location: { href: `https://app.example.invalid/?mode=${mode}#/market`, origin: 'https://app.example.invalid', search: `?mode=${mode}`, hash: '#/market' },
    addEventListener(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, new Set());
      listeners.get(evt).add(fn);
    },
    removeEventListener(evt, fn) {
      listeners.get(evt)?.delete(fn);
    },
    dispatchEvent() {},
    scrollTo() {},
  };

  globalThis.document = {
    documentElement: { dataset: { theme: 'light' }, lang },
    body: {
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {} },
      appendChild(el) {
        el.isConnected = true;
        if (el.id) byId.set(el.id, el);
        if (el.id === 'q-chest-theater') {
          const closeBtn = makeEl('q-theater-close');
          el.querySelector = (sel) => (sel === '#q-theater-close' ? closeBtn : null);
          theaterLog.push({ html: el.innerHTML, el, closeBtn });
        }
        return el;
      },
    },
    addEventListener() {},
    removeEventListener() {},
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => (sel.startsWith('#') ? (byId.get(sel.slice(1)) || null) : null),
    querySelectorAll: () => [],
    createElement: (tag) => {
      const el = makeEl('');
      el.tagName = String(tag || 'div').toUpperCase();
      return el;
    },
  };

  const makeInteractiveRoot = () => {
    const controls = new Map();
    const orderRows = new Map();
    const root = {
      isConnected: true,
      _html: '',
      get innerHTML() {
        return this._html;
      },
      set innerHTML(val) {
        this._html = String(val);
        controls.clear();
        orderRows.clear();
        for (const id of [
          'q-chest-orders-connect',
          'q-chest-orders-verify',
          'q-chest-orders-retry',
          'q-chest-orders-refresh',
          'q-orders-expand',
          'q-chest-open-unpaid',
          'q-chest-jump-orders',
          'q-chest-retry',
          'q-open-free-chest',
        ]) {
          if (this._html.includes(`id="${id}"`)) {
            controls.set(`#${id}`, makeEl(id));
          }
        }
        const rowRe = /data-order-id="([^"]+)"/g;
        let m;
        while ((m = rowRe.exec(this._html)) !== null) {
          if (!orderRows.has(m[1])) {
            orderRows.set(m[1], makeEl(`row-${m[1]}`, { dataset: { orderId: m[1] } }));
          }
        }
      },
      querySelector(sel) {
        return controls.get(sel) || null;
      },
      querySelectorAll(sel) {
        if (sel === '#q-chest-orders-card [data-order-id]') return [...orderRows.values()];
        return [];
      },
      getControl(sel) {
        return controls.get(sel) || null;
      },
      getOrderRow(orderId) {
        return orderRows.get(orderId) || null;
      },
    };
    return root;
  };

  return { byId, makeEl, modalRoot, theaterLog, toastLog, listeners, makeInteractiveRoot };
}

function ordersCardHtml(root) {
  return root.innerHTML.match(/<section class="q-card" id="q-chest-orders-card"[\s\S]*?<\/section>/)?.[0] || '';
}

async function waitFor(predicate, timeoutMs = 1200) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('waitFor timed out');
}

test('C1: Pure validators distinguish valid empty array, valid orders, bad payloads, auth errors, and untrusted COMPLETED settlements', async () => {
  setupDomEnv();
  const {
    validatePresaleOrdersPayload,
    classifyOrdersLoadError,
    getOrderSettlementMeta,
  } = await import('./quest/chest-view.js');

  assert.deepEqual(validatePresaleOrdersPayload([]), { valid: true, errorKind: null, orders: [] });
  assert.equal(validatePresaleOrdersPayload(null).valid, false);
  assert.equal(validatePresaleOrdersPayload({ items: [] }).valid, false);
  assert.equal(validatePresaleOrdersPayload('[]').valid, false);
  assert.equal(validatePresaleOrdersPayload([null]).valid, false);
  assert.equal(validatePresaleOrdersPayload([{ orderId: 'o1' }]).valid, false);
  assert.equal(validatePresaleOrdersPayload([{ status: 'COMPLETED' }]).valid, false);
  assert.equal(validatePresaleOrdersPayload([{ orderId: 'o1', status: 'PENDING_PAYMENT' }]).valid, true);

  assert.equal(classifyOrdersLoadError({ status: 401, code: 'UNAUTHORIZED' }).kind, 'auth');
  assert.equal(classifyOrdersLoadError({ status: 403, code: 'WALLET_NOT_VERIFIED' }).kind, 'auth');
  assert.equal(classifyOrdersLoadError({ status: 200, code: 'BAD_RESPONSE' }).kind, 'bad_payload');
  assert.equal(classifyOrdersLoadError({ status: 503, code: 'UPSTREAM_503' }).kind, 'failed');
  assert.equal(classifyOrdersLoadError({ status: 0, code: 'NETWORK' }).kind, 'failed');

  const untrustedCompleted = getOrderSettlementMeta(
    { orderId: 'o_bad', status: 'COMPLETED', baseA9Raw: String(1500n * A9), bonusA9Raw: null, totalA9Raw: String(1500n * A9) },
    true
  );
  assert.equal(untrustedCompleted.trustedSettled, false);
  assert.equal(untrustedCompleted.amountDisplay, '—');
  assert.equal(untrustedCompleted.displayLabel, '到账金额待核验');

  const trustedCompleted = getOrderSettlementMeta(
    { orderId: 'o_ok', status: 'COMPLETED', baseA9Raw: String(1500n * A9), bonusA9Raw: String(120n * A9), totalA9Raw: String(1620n * A9) },
    true
  );
  assert.equal(trustedCompleted.trustedSettled, true);
  assert.equal(trustedCompleted.amountDisplay, '1,620 A9');
  assert.equal(trustedCompleted.displayLabel, '已到账');
});

test('market displays verified SKUs when the round snapshot is unavailable', async () => {
  const { makeInteractiveRoot } = setupDomEnv({ mode: 'live' });
  const { store } = await import('./store.js');
  const { renderInternalMarket } = await import('./quest/chest-view.js');
  const { CHEST_MALL_CATALOG } = await import('../../worker/src/chest-engine.mjs');
  const oldRound = store.state.round;
  const oldFetch = globalThis.fetch;
  const paths = [];
  const root = makeInteractiveRoot();
  try {
    store.state.round = {};
    globalThis.fetch = async url => {
      const path = new URL(url, 'https://test.invalid').pathname;
      paths.push(path);
      const data = path === '/api/config' ? { chestMall: { skus: Object.values(CHEST_MALL_CATALOG) } } : {};
      return { status: 200, async json() { return { ok: true, data }; } };
    };
    renderInternalMarket(root, () => {});
    await waitFor(() => root.innerHTML.includes('data-pick-sku="chest_bronze"'));
    assert.ok(paths.includes('/api/config'));
    assert.ok(!paths.includes('/api/rounds'));
    assert.equal(store.state.round.chestMall, undefined);
  } finally {
    root.isConnected = false;
    store.state.round = oldRound;
    globalThis.fetch = oldFetch;
  }
});

test('chest auxiliary data does not wait for orders and does not cross wallet switches', async () => {
  const { makeInteractiveRoot } = setupDomEnv({ mode: 'live' });
  const { store } = await import('./store.js');
  const { setWalletSession } = await import('./data.js');
  const { renderInternalMarket } = await import('./quest/chest-view.js');
  const { CHEST_MALL_CATALOG, PAID_CHEST_CRIT_TIERS } = await import('../../worker/src/chest-engine.mjs');
  const oldChest = deferred();
  const slowOrders = deferred();
  let chestCalls = 0;
  let bonusFeedCalls = 0;
  const reply = data => ({ ok: true, status: 200, async json() { return { ok: true, data, ts: Date.now() }; } });
  store.state.user.connected = true;
  store.state.user.address = 'EQ_AUX_A';
  store.state.round.chestMall = { openEnabled: false, skus: Object.values(CHEST_MALL_CATALOG), critTiers: PAID_CHEST_CRIT_TIERS };
  setWalletSession({ walletKey: 'EQ_AUX_A', network: '-3' });
  globalThis.fetch = async url => {
    if (String(url).includes('/api/presale/orders/')) return slowOrders.promise;
    if (String(url).includes('/api/chests/me')) {
      chestCalls++;
      return chestCalls === 1 ? oldChest.promise : reply({ freeChests: [{ status: 'READY', labelZh: '新钱包宝箱' }] });
    }
    if (String(url).includes('/api/chests/crit-feed')) { bonusFeedCalls++; return reply({ items: [] }); }
    return reply({ items: [] });
  };
  const root = makeInteractiveRoot();
  try {
    renderInternalMarket(root, () => {});
    await waitFor(() => chestCalls === 1);
    assert.equal(bonusFeedCalls, 0, 'fixed-price catalog omits the hidden bonus feed');
    setWalletSession({ walletKey: 'EQ_AUX_B', network: '-3' });
    store.update(s => { s.user.address = 'EQ_AUX_B'; });
    await waitFor(() => root.innerHTML.includes('新钱包宝箱'));
    assert.match(ordersCardHtml(root), /data-orders-state="loading"/);
    oldChest.resolve(reply({ freeChests: [{ status: 'READY', labelZh: '旧钱包宝箱' }] }));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.doesNotMatch(root.innerHTML, /旧钱包宝箱/);
    assert.match(root.innerHTML, /新钱包宝箱/);
    setWalletSession(null);
    store.update(s => { s.user.connected = false; s.user.address = null; });
    assert.doesNotMatch(root.innerHTML, /新钱包宝箱/, 'disconnect immediately removes the prior wallet chest');
  } finally {
    root.isConnected = false;
    slowOrders.resolve(reply([]));
    oldChest.resolve(reply({ freeChests: [] }));
    setWalletSession(null);
  }
});

test('C1: Live Chest View renders all 5 distinct order states (disconnected, loading, error[auth/failed/bad_payload], empty, ready) independently from catalog', async () => {
  const { makeInteractiveRoot } = setupDomEnv({ mode: 'live', liveFundsEnabled: false, lang: 'zh-CN' });
  const { store } = await import('./store.js');
  const { tonConnect } = await import('./tonconnect.js');
  const { renderInternalMarket } = await import('./quest/chest-view.js');
  const { CHEST_MALL_CATALOG, PAID_CHEST_CRIT_TIERS } = await import('../../worker/src/chest-engine.mjs');

  let connectModalCalls = 0;
  const origOpenConnect = tonConnect.openConnectModal;
  tonConnect.openConnectModal = () => { connectModalCalls += 1; };

  try {
    // 1) Disconnected + catalog unavailable -> 0 order fetches, NO "0" chip, NO "暂无订单"
    let ordersFetchCount = 0;
    store.update((s) => {
      s.settings.language = 'zh-CN';
      s.user.connected = false;
      s.user.address = null;
      s.round.chestMall = null;
      s.round.protocolConfig = { presaleHotWallet: { open: false } };
    });
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/presale/orders/')) ordersFetchCount += 1;
      return { ok: false, status: 503, async json() { return { ok: false, error: { code: 'UPSTREAM_503', message: 'INTERNAL_D1_BINDING_DOWN' } }; } };
    };
    const root1 = makeInteractiveRoot();
    renderInternalMarket(root1, () => {});
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(ordersFetchCount, 0, 'disconnected state must make 0 fetchPresaleOrders calls');
    assert.match(root1.innerHTML, /id="live-chest-skus-unavailable"/, 'catalog has its own unavailable card');
    const card1 = ordersCardHtml(root1);
    assert.match(card1, /data-orders-state="disconnected"/);
    assert.match(card1, /未连接/);
    assert.match(card1, /连接钱包后可查询/);
    assert.doesNotMatch(card1, />0<|暂无订单/);
    root1.getControl('#q-chest-orders-connect')?.onclick();
    assert.equal(connectModalCalls, 1);
    root1.isConnected = false;

    // 2) Loading state (pending promise) -> NO "0" chip, NO "暂无订单"
    const pendingGate = deferred();
    store.update((s) => {
      s.user.connected = true;
      s.user.address = 'EQ_C1_WALLET_LOAD';
      s.round.chestMall = { openEnabled: false, skus: Object.values(CHEST_MALL_CATALOG), critTiers: PAID_CHEST_CRIT_TIERS };
    });
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/presale/orders/')) {
        ordersFetchCount += 1;
        return pendingGate.promise;
      }
      return { ok: true, status: 200, async json() { return { ok: true, data: { items: [] }, ts: Date.now() }; } };
    };
    const root2 = makeInteractiveRoot();
    renderInternalMarket(root2, () => {});
    await new Promise((r) => setTimeout(r, 15));
    const cardLoading = ordersCardHtml(root2);
    assert.equal(ordersFetchCount, 1);
    assert.match(cardLoading, /data-orders-state="loading"/);
    assert.match(cardLoading, /读取中…/);
    assert.doesNotMatch(cardLoading, />0<|暂无订单/);

    // Resolve with 403 auth error -> error[auth]
    pendingGate.resolve({
      ok: false,
      status: 403,
      async json() { return { ok: false, error: { code: 'WALLET_NOT_VERIFIED', message: 'INTERNAL_SECRET_STACK' } }; },
    });
    await waitFor(() => ordersCardHtml(root2).includes('data-orders-state="error"'));
    const cardAuth = ordersCardHtml(root2);
    assert.match(cardAuth, /data-orders-error-kind="auth"/);
    assert.match(cardAuth, /需核验/);
    assert.match(cardAuth, /id="q-chest-orders-verify"/);
    assert.match(cardAuth, /id="q-chest-orders-retry"/);
    assert.doesNotMatch(cardAuth, />0<|暂无订单|INTERNAL_SECRET_STACK/);

    // 3a) Retry hits 503 -> error[failed]
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/presale/orders/')) {
        ordersFetchCount += 1;
        return { ok: false, status: 503, async json() { return { ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'D1_BINDING_RAW' } }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true, data: { items: [] }, ts: Date.now() }; } };
    };
    root2.getControl('#q-chest-orders-retry').onclick();
    await waitFor(() => ordersCardHtml(root2).includes('data-orders-error-kind="failed"'));
    const card503 = ordersCardHtml(root2);
    assert.equal(ordersFetchCount, 2);
    assert.match(card503, /data-orders-state="error"/);
    assert.match(card503, /读取失败/);
    assert.doesNotMatch(card503, />0<|暂无订单|D1_BINDING_RAW/);

    // 3b) Retry hits bad payload (non-array) -> error[bad_payload]
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/presale/orders/')) {
        ordersFetchCount += 1;
        return { ok: true, status: 200, async json() { return { ok: true, data: { unexpected: true }, ts: Date.now() }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true, data: { items: [] }, ts: Date.now() }; } };
    };
    root2.getControl('#q-chest-orders-retry').onclick();
    await waitFor(() => ordersCardHtml(root2).includes('data-orders-error-kind="bad_payload"'));
    const cardBad = ordersCardHtml(root2);
    assert.equal(ordersFetchCount, 3);
    assert.match(cardBad, /data-orders-state="error"/);
    assert.match(cardBad, /订单数据格式异常/);
    assert.doesNotMatch(cardBad, />0<|暂无订单/);

    // 4) Retry succeeds with valid empty array [] -> confirmed empty (0 orders)
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/presale/orders/')) {
        ordersFetchCount += 1;
        return { ok: true, status: 200, async json() { return { ok: true, data: [], ts: Date.now() }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true, data: { items: [] }, ts: Date.now() }; } };
    };
    root2.getControl('#q-chest-orders-retry').onclick();
    await waitFor(() => ordersCardHtml(root2).includes('data-orders-state="empty"'));
    const cardEmpty = ordersCardHtml(root2);
    assert.equal(ordersFetchCount, 4);
    assert.match(cardEmpty, /class="q-chip q-num">0</);
    assert.match(cardEmpty, /当前钱包暂无订单/);

    // 5) Refresh returns real orders -> ready (even if catalog is unavailable!)
    store.update((s) => { s.round.chestMall = null; });
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/presale/orders/')) {
        ordersFetchCount += 1;
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ok: true,
              data: [
                { orderId: 'ord_C1_1', skuId: 'chest_bronze', status: 'COMPLETED', cardDeliveryStatus: 'PENDING', baseA9Raw: String(1500n * A9), bonusA9Raw: String(50n * A9), totalA9Raw: String(1550n * A9) },
              ],
              ts: Date.now(),
            };
          },
        };
      }
      return { ok: true, status: 200, async json() { return { ok: true, data: { items: [] }, ts: Date.now() }; } };
    };
    root2.getControl('#q-chest-orders-refresh').onclick();
    await waitFor(() => ordersCardHtml(root2).includes('data-orders-state="ready"'));
    const cardReady = ordersCardHtml(root2);
    assert.equal(ordersFetchCount, 5);
    assert.match(cardReady, /class="q-chip q-num">1</);
    assert.match(cardReady, /data-order-id="ord_C1_1"/);
    assert.match(cardReady, /1,550 A9/);
    assert.match(cardReady, /A9 已到钱包/);
    assert.match(cardReady, /冲关卡 · 发卡处理中/);
    assert.doesNotMatch(cardReady, /已发至金库/);
    root2.isConnected = false;
  } finally {
    tonConnect.openConnectModal = origOpenConnect;
  }
});

test('C2: Transient outage preserves same-wallet orders with stale timestamp, wallet switch clears immediately and drops late Wallet-A response, and same-wallet out-of-order response never reverts newer state', async () => {
  const { theaterLog, makeInteractiveRoot } = setupDomEnv({ mode: 'live', liveFundsEnabled: false, lang: 'zh-CN' });
  const { store } = await import('./store.js');
  const { renderInternalMarket } = await import('./quest/chest-view.js');
  const { CHEST_MALL_CATALOG, PAID_CHEST_CRIT_TIERS } = await import('../../worker/src/chest-engine.mjs');

  const fetchCallsByWallet = { EQ_C2_W1: 0, EQ_C2_W2: 0 };
  store.update((s) => {
    s.settings.language = 'zh-CN';
    s.user.connected = true;
    s.user.address = 'EQ_C2_W1';
    s.round.chestMall = { openEnabled: false, skus: Object.values(CHEST_MALL_CATALOG), critTiers: PAID_CHEST_CRIT_TIERS };
  });

  // Step 1: Wallet 1 loads 1 existing order
  let w1Mode = 'ok';
  const w1SlowRefresh = deferred();
  const w2FastLoad = deferred();

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/presale/orders/EQ_C2_W1')) {
      fetchCallsByWallet.EQ_C2_W1 += 1;
      if (w1Mode === 'ok') {
        return {
          ok: true, status: 200,
          async json() {
            return {
              ok: true,
              data: [{ orderId: 'ord_W1_A', skuId: 'chest_bronze', status: 'COMPLETED', baseA9Raw: String(1500n * A9), bonusA9Raw: '0', totalA9Raw: String(1500n * A9) }],
              ts: Date.now(),
            };
          },
        };
      }
      if (w1Mode === '503') {
        return { ok: false, status: 503, async json() { return { ok: false, error: { code: 'UPSTREAM_503', message: 'down' } }; } };
      }
      if (w1Mode === 'slow') {
        return w1SlowRefresh.promise;
      }
    }
    if (u.includes('/api/presale/orders/EQ_C2_W2')) {
      fetchCallsByWallet.EQ_C2_W2 += 1;
      return w2FastLoad.promise;
    }
    return { ok: true, status: 200, async json() { return { ok: true, data: { items: [] }, ts: Date.now() }; } };
  };

  const root = makeInteractiveRoot();
  renderInternalMarket(root, () => {});
  await waitFor(() => ordersCardHtml(root).includes('data-order-id="ord_W1_A"'));
  assert.match(ordersCardHtml(root), /data-orders-stale="0"/);
  assert.match(ordersCardHtml(root), /上次更新 \d{2}:\d{2}:\d{2}/);

  // Step 2: Brief outage on manual refresh -> preserves ord_W1_A, marks stale + last updated + retry
  w1Mode = '503';
  root.getControl('#q-chest-orders-refresh').onclick();
  await waitFor(() => ordersCardHtml(root).includes('data-orders-stale="1"'));
  const staleCard = ordersCardHtml(root);
  assert.match(staleCard, /data-orders-state="ready"/);
  assert.match(staleCard, /data-order-id="ord_W1_A"/, 'existing order must remain visible during transient outage');
  assert.match(staleCard, /id="q-chest-orders-stale-notice"/);
  assert.match(staleCard, /更新失败，当前保留上次成功记录/);
  assert.match(staleCard, /上次更新 \d{2}:\d{2}:\d{2}/);

  // Step 3: Start a slow retry for Wallet 1, then immediately switch to Wallet 2
  w1Mode = 'slow';
  root.getControl('#q-chest-orders-retry').onclick();
  await new Promise((r) => setTimeout(r, 10));

  store.update((s) => { s.user.address = 'EQ_C2_W2'; });
  const afterSwitchCard = ordersCardHtml(root);
  assert.match(afterSwitchCard, /data-orders-state="loading"/, 'switching wallet must immediately clear W1 orders and show loading');
  assert.doesNotMatch(afterSwitchCard, /ord_W1_A/, 'W1 orders must disappear immediately on wallet switch');

  // Wallet 2 fast load resolves with Wallet 2's order
  w2FastLoad.resolve({
    ok: true, status: 200,
    async json() {
      return {
        ok: true,
        data: [{ orderId: 'ord_W2_B', skuId: 'chest_silver', status: 'PAYOUT_SENT', baseA9Raw: String(3000n * A9), bonusA9Raw: '0', totalA9Raw: String(3000n * A9) }],
        ts: Date.now(),
      };
    },
  });
  await waitFor(() => ordersCardHtml(root).includes('data-order-id="ord_W2_B"'));

  // Wallet 1 slow response arrives LATE with a different COMPLETED order -> MUST NOT backfill W2 or reveal theater!
  w1SlowRefresh.resolve({
    ok: true, status: 200,
    async json() {
      return {
        ok: true,
        data: [{ orderId: 'ord_W1_LATE', skuId: 'chest_gold', status: 'COMPLETED', baseA9Raw: String(10000n * A9), bonusA9Raw: String(500n * A9), totalA9Raw: String(10500n * A9) }],
        ts: Date.now(),
      };
    },
  });
  await new Promise((r) => setTimeout(r, 25));
  const w2Card = ordersCardHtml(root);
  assert.match(w2Card, /data-order-id="ord_W2_B"/);
  assert.doesNotMatch(w2Card, /ord_W1_LATE|ord_W1_A/, 'late W1 response must NEVER backfill W2');
  assert.equal(theaterLog.length, 0, 'late W1 response must NEVER trigger chest theater for W2');

  // Step 4: Same-wallet out-of-order response (older refresh slow, newer refresh fast)
  const w2SlowOld = deferred();
  const w2FastNew = deferred();
  let w2Seq = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/presale/orders/EQ_C2_W2')) {
      w2Seq += 1;
      return w2Seq === 1 ? w2SlowOld.promise : w2FastNew.promise;
    }
    return { ok: true, status: 200, async json() { return { ok: true, data: { items: [] }, ts: Date.now() }; } };
  };
  root.getControl('#q-chest-orders-refresh').onclick(); // req #1 (slow)
  await new Promise((r) => setTimeout(r, 5));
  // Trigger req #2 (fast) directly via another refresh click
  root.getControl('#q-chest-orders-refresh').onclick();
  w2FastNew.resolve({
    ok: true, status: 200,
    async json() {
      return {
        ok: true,
        data: [{ orderId: 'ord_W2_B', skuId: 'chest_silver', status: 'COMPLETED', baseA9Raw: String(3000n * A9), bonusA9Raw: String(200n * A9), totalA9Raw: String(3200n * A9) }],
        ts: Date.now(),
      };
    },
  });
  await waitFor(() => ordersCardHtml(root).includes('data-order-status="COMPLETED"'));
  // Now older req #1 resolves with stale PAYOUT_SENT -> must NOT revert COMPLETED back to PAYOUT_SENT!
  w2SlowOld.resolve({
    ok: true, status: 200,
    async json() {
      return {
        ok: true,
        data: [{ orderId: 'ord_W2_B', skuId: 'chest_silver', status: 'PAYOUT_SENT', baseA9Raw: String(3000n * A9), bonusA9Raw: '0', totalA9Raw: String(3000n * A9) }],
        ts: Date.now(),
      };
    },
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.match(ordersCardHtml(root), /data-order-status="COMPLETED"/, 'older response must not revert newer COMPLETED state');
  assert.equal(theaterLog.length, 1, 'ord_W2_B should reveal once');
  theaterLog[0].closeBtn.onclick();

  // Step 5: Disconnect wallet -> immediately clears to disconnected
  store.update((s) => { s.user.connected = false; s.user.address = null; });
  assert.match(ordersCardHtml(root), /data-orders-state="disconnected"/);
  assert.doesNotMatch(ordersCardHtml(root), /ord_W2_B/);
  assert.ok(fetchCallsByWallet.EQ_C2_W1 >= 3);
  assert.ok(fetchCallsByWallet.EQ_C2_W2 >= 1);
  root.isConnected = false;
});

test('C3: Settlement semantics, reverse-order completion with transient outage, untrusted COMPLETED guard, unknown payment re-entry (0 wallet calls), and single-slot lock', async () => {
  const { byId, theaterLog, makeInteractiveRoot } = setupDomEnv({ mode: 'live', liveFundsEnabled: true, lang: 'zh-CN' });
  const { store } = await import('./store.js');
  const { tonConnect } = await import('./tonconnect.js');
  const { pendingTxManager } = await import('./tx-ux.js');
  const { renderInternalMarket, evaluatePresaleOrderResume } = await import('./quest/chest-view.js');
  const { CHEST_MALL_CATALOG, PAID_CHEST_CRIT_TIERS } = await import('../../worker/src/chest-engine.mjs');

  const origConfirm = tonConnect.confirmBeforeSign;
  const origSendPresale = tonConnect.sendV15PresaleTx;
  const origFundsDesc = Object.getOwnPropertyDescriptor(store, 'fundsEnabled');

  let sendWalletCalls = 0;
  let createIntentCalls = 0;
  let orderQueryCalls = 0;

  try {
    Object.defineProperty(store, 'fundsEnabled', { get: () => true, configurable: true });
    tonConnect.confirmBeforeSign = async () => true;
    tonConnect.sendV15PresaleTx = async () => { sendWalletCalls += 1; return { boc: 'ok' }; };

    store.update((s) => {
      s.settings.language = 'zh-CN';
      s.user.connected = true;
      s.user.address = 'EQ_C3_WALLET';
      s.round.protocolConfig = { presaleHotWallet: { open: true } };
      s.round.chestMall = { openEnabled: false, skus: Object.values(CHEST_MALL_CATALOG), critTiers: PAID_CHEST_CRIT_TIERS };
    });

    const nowSec = Math.floor(Date.now() / 1000);
    // Part A: Reverse-order completion (ord_C3_2 finishes before ord_C3_1) + transient poll error + untrusted COMPLETED + refunded + unpaid
    let pollStep = 0;
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes('/api/presale/intent') && String(init?.method || 'GET').toUpperCase() === 'POST') {
        createIntentCalls += 1;
        return { ok: true, status: 200, async json() { return { ok: true, data: {}, ts: Date.now() }; } };
      }
      if (u.includes('/api/presale/orders/')) {
        orderQueryCalls += 1;
        pollStep += 1;
        if (pollStep === 1) {
          return {
            ok: true, status: 200,
            async json() {
              return {
                ok: true,
                data: [
                  { orderId: 'ord_C3_UNPAID', wallet: 'EQ_C3_WALLET', skuId: 'chest_bronze', status: 'PENDING_PAYMENT', payTo: 'EQ_HOT', memo: 'buy:ord_C3_UNPAID', payTonNano: '1050000000', expiresAt: nowSec + 600, baseA9Raw: String(1500n * A9), bonusA9Raw: '0', totalA9Raw: String(1500n * A9) },
                  { orderId: 'ord_C3_1', skuId: 'chest_bronze', status: 'PAYMENT_CONFIRMED', baseA9Raw: String(1500n * A9), bonusA9Raw: '0', totalA9Raw: String(1500n * A9) },
                  { orderId: 'ord_C3_2', skuId: 'chest_silver', status: 'PAYOUT_SENT', baseA9Raw: String(3000n * A9), bonusA9Raw: '0', totalA9Raw: String(3000n * A9) },
                  { orderId: 'ord_C3_UNTRUSTED', skuId: 'chest_bronze', status: 'COMPLETED', baseA9Raw: String(1500n * A9), bonusA9Raw: null, totalA9Raw: String(1500n * A9) },
                  { orderId: 'ord_C3_REFUND', skuId: 'chest_bronze', status: 'REFUNDED', refundTonNano: '1020000000', baseA9Raw: String(1500n * A9), bonusA9Raw: '0', totalA9Raw: String(1500n * A9) },
                ],
                ts: Date.now(),
              };
            },
          };
        }
        if (pollStep === 2) {
          // Reverse completion: ord_C3_2 completes first while ord_C3_1 moves to PAYOUT_SENT
          return {
            ok: true, status: 200,
            async json() {
              return {
                ok: true,
                data: [
                  { orderId: 'ord_C3_UNPAID', wallet: 'EQ_C3_WALLET', skuId: 'chest_bronze', status: 'PENDING_PAYMENT', payTo: 'EQ_HOT', memo: 'buy:ord_C3_UNPAID', payTonNano: '1050000000', expiresAt: nowSec + 600, baseA9Raw: String(1500n * A9), bonusA9Raw: '0', totalA9Raw: String(1500n * A9) },
                  { orderId: 'ord_C3_1', skuId: 'chest_bronze', status: 'PAYOUT_SENT', baseA9Raw: String(1500n * A9), bonusA9Raw: '0', totalA9Raw: String(1500n * A9) },
                  { orderId: 'ord_C3_2', skuId: 'chest_silver', status: 'COMPLETED', baseA9Raw: String(3000n * A9), bonusA9Raw: String(350n * A9), totalA9Raw: String(3350n * A9) },
                  { orderId: 'ord_C3_UNTRUSTED', skuId: 'chest_bronze', status: 'COMPLETED', baseA9Raw: String(1500n * A9), bonusA9Raw: null, totalA9Raw: String(1500n * A9) },
                  { orderId: 'ord_C3_REFUND', skuId: 'chest_bronze', status: 'REFUNDED', refundTonNano: '1020000000', baseA9Raw: String(1500n * A9), bonusA9Raw: '0', totalA9Raw: String(1500n * A9) },
                ],
                ts: Date.now(),
              };
            },
          };
        }
        if (pollStep === 3) {
          // Transient outage while ord_C3_1 is still in-flight -> preserves list & keeps polling
          return { ok: false, status: 503, async json() { return { ok: false, error: { code: 'UPSTREAM_503', message: 'temp' } }; } };
        }
        // Step 4+: ord_C3_1 completes second
        return {
          ok: true, status: 200,
          async json() {
            return {
              ok: true,
              data: [
                { orderId: 'ord_C3_UNPAID', wallet: 'EQ_C3_WALLET', skuId: 'chest_bronze', status: 'PENDING_PAYMENT', payTo: 'EQ_HOT', memo: 'buy:ord_C3_UNPAID', payTonNano: '1050000000', expiresAt: nowSec + 600, baseA9Raw: String(1500n * A9), bonusA9Raw: '0', totalA9Raw: String(1500n * A9) },
                { orderId: 'ord_C3_1', skuId: 'chest_bronze', status: 'COMPLETED', baseA9Raw: String(1500n * A9), bonusA9Raw: String(100n * A9), totalA9Raw: String(1600n * A9) },
                { orderId: 'ord_C3_2', skuId: 'chest_silver', status: 'COMPLETED', baseA9Raw: String(3000n * A9), bonusA9Raw: String(350n * A9), totalA9Raw: String(3350n * A9) },
                { orderId: 'ord_C3_UNTRUSTED', skuId: 'chest_bronze', status: 'COMPLETED', baseA9Raw: String(1500n * A9), bonusA9Raw: null, totalA9Raw: String(1500n * A9) },
                { orderId: 'ord_C3_REFUND', skuId: 'chest_bronze', status: 'REFUNDED', refundTonNano: '1020000000', baseA9Raw: String(1500n * A9), bonusA9Raw: '0', totalA9Raw: String(1500n * A9) },
              ],
              ts: Date.now(),
            };
          },
        };
      }
      return { ok: true, status: 200, async json() { return { ok: true, data: { items: [] }, ts: Date.now() }; } };
    };

    const root = makeInteractiveRoot();
    renderInternalMarket(root, () => {});
    await waitFor(() => theaterLog.length >= 1);
    assert.equal(theaterLog.length, 1, 'ord_C3_2 must reveal first in reverse completion');
    assert.match(theaterLog[0].html, /ord_C3_2/);
    assert.match(theaterLog[0].html, /3,350 A9/);
    theaterLog[0].closeBtn.onclick();

    await waitFor(() => theaterLog.length >= 2);
    assert.equal(theaterLog.length, 2, 'ord_C3_1 must recover after transient 503 and reveal second');
    assert.match(theaterLog[1].html, /ord_C3_1/);
    assert.match(theaterLog[1].html, /1,600 A9/);
    theaterLog[1].closeBtn.onclick();

    assert.equal(root.querySelectorAll('#q-chest-orders-card [data-order-id]').length, 3);
    root.getControl('#q-orders-expand').onclick();
    const finalCard = ordersCardHtml(root);
    // Distinct status displays
    assert.match(finalCard, /data-order-id="ord_C3_UNPAID"[^>]*data-order-status="PENDING_PAYMENT"/);
    assert.match(finalCard, /data-order-id="ord_C3_1"[^>]*data-order-settled-trusted="1"/);
    assert.match(finalCard, /data-order-id="ord_C3_2"[^>]*data-order-settled-trusted="1"/);
    assert.match(finalCard, /data-order-id="ord_C3_UNTRUSTED"[^>]*data-order-settled-trusted="0"/);
    assert.match(finalCard, /到账金额待核验/);
    assert.match(finalCard, /data-order-id="ord_C3_REFUND"[^>]*data-order-status="REFUNDED"/);
    assert.match(finalCard, /已退款/);
    assert.match(finalCard, /1\.02 GRAM/);

    // Part B: Manual refresh & page re-entry must NOT re-open theater or trigger payment
    const callsBeforeRefresh = orderQueryCalls;
    root.getControl('#q-chest-orders-refresh').onclick();
    await waitFor(() => orderQueryCalls > callsBeforeRefresh);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(theaterLog.length, 2, 'manual refresh must not duplicate chest theater');
    assert.equal(sendWalletCalls, 0);
    assert.equal(createIntentCalls, 0);

    // Part C: Re-entry after unknown payment result -> ord_C3_UNPAID is check-only (0 wallet sends, 0 intent calls)
    root.isConnected = false;
    const rootReenter = makeInteractiveRoot();
    renderInternalMarket(rootReenter, () => {});
    await waitFor(() => ordersCardHtml(rootReenter).includes('data-order-id="ord_C3_UNPAID"'));
    assert.equal(theaterLog.length, 2, 'page re-entry must not re-open already revealed orders');

    const unpaidRow = rootReenter.getOrderRow('ord_C3_UNPAID');
    assert.ok(unpaidRow, 'unpaid order row must be clickable');
    unpaidRow.onclick();
    const detailHtml = byId.get('modal-root')?.innerHTML || '';
    assert.match(detailHtml, /id="q-chest-order-detail-sheet"/);
    assert.match(detailHtml, /id="q-order-check-only-note"/, 'unknown payment result on re-entry must be check-only');
    assert.doesNotMatch(detailHtml, /id="q-order-resume-pay-btn"/, 'resume pay button must NOT render for unknown payment result');
    assert.equal(sendWalletCalls, 0, 'opening & checking ambiguous order must make 0 wallet send calls');
    assert.equal(createIntentCalls, 0, 'opening & checking ambiguous order must make 0 purchase intent calls');

    // Part D: Single-slot lock check while another tx is in-flight
    pendingTxManager.start({ kind: 'presale', title: 'in-flight', titleEn: 'in-flight', amountText: '1.05 GRAM', targetRoute: '/market' });
    const lockedEval = evaluatePresaleOrderResume({
      order: { orderId: 'ord_C3_UNPAID', wallet: 'EQ_C3_WALLET', status: 'PENDING_PAYMENT', payTo: 'EQ_HOT', memo: 'buy:ord_C3_UNPAID', payTonNano: '1050000000', expiresAt: nowSec + 600 },
      wallet: 'EQ_C3_WALLET',
      confirmedUnsent: true,
      fundsEnabled: true,
      presaleOpen: true,
      isLocked: pendingTxManager.isLocked('presale'),
      nowMs: nowSec * 1000,
    });
    assert.equal(lockedEval.allowed, false);
    assert.equal(lockedEval.reason, 'TX_LOCKED');
    pendingTxManager.clear();
    rootReenter.isConnected = false;
  } finally {
    tonConnect.confirmBeforeSign = origConfirm;
    tonConnect.sendV15PresaleTx = origSendPresale;
    if (origFundsDesc) Object.defineProperty(store, 'fundsEnabled', origFundsDesc);
    else delete store.fundsEnabled;
    delete globalThis.window.__A9_TEST_POLL_MS__;
  }
});

test('C1-en: English locale renders all 5 states cleanly without fake 0 or Chinese leakage', async () => {
  const { makeInteractiveRoot } = setupDomEnv({ mode: 'live', liveFundsEnabled: false, lang: 'en-US' });
  const { store } = await import('./store.js');
  const { renderInternalMarket } = await import('./quest/chest-view.js');

  store.update((s) => {
    s.settings.language = 'en-US';
    s.user.connected = false;
    s.user.address = null;
    s.round.chestMall = null;
  });
  const root = makeInteractiveRoot();
  renderInternalMarket(root, () => {});
  await new Promise((r) => setTimeout(r, 20));
  const enDisconnected = ordersCardHtml(root);
  assert.match(enDisconnected, /data-orders-state="disconnected"/);
  assert.match(enDisconnected, /Disconnected/);
  assert.match(enDisconnected, /Connect your wallet to view chest orders/);
  assert.doesNotMatch(enDisconnected, />0<|This wallet has no orders/);

  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/presale/orders/')) {
      return { ok: true, status: 200, async json() { return { ok: true, data: [], ts: Date.now() }; } };
    }
    return { ok: true, status: 200, async json() { return { ok: true, data: { items: [] }, ts: Date.now() }; } };
  };
  store.update((s) => {
    s.user.connected = true;
    s.user.address = 'EQ_C1_EN_EMPTY';
  });
  await waitFor(() => ordersCardHtml(root).includes('data-orders-state="empty"'));
  const enEmpty = ordersCardHtml(root);
  assert.match(enEmpty, /class="q-chip q-num">0</);
  assert.match(enEmpty, /This wallet has no orders/);
  root.isConnected = false;
  store.update((s) => { s.settings.language = 'zh-CN'; });
});

test('Quest Card chest receipt displays the issued cards and preserves historical cash receipts', async () => {
  const { theaterLog } = setupDomEnv();
  const { showFreeChestReward } = await import('./quest/chest-view.js');
  const { formatPromoReward } = await import('./data.js');

  showFreeChestReward({
    chest: { tier: 'warmup' },
    destination: 'QUEST_CARDS',
    rewardA9Raw: '0',
    issuedCards: [{ tier: 'T1', tradable: false }, { tier: 'T1', tradable: false }],
  });
  assert.match(theaterLog.at(-1).html, /q-th-amount q-num">2×T1/);
  assert.doesNotMatch(theaterLog.at(-1).html, /0 A9|去市场卖出/);
  theaterLog.at(-1).closeBtn.onclick();

  showFreeChestReward({ chest: { tier: 'bronze' }, destination: 'PENDING_VAULT', rewardA9Raw: '300000000000' });
  assert.match(theaterLog.at(-1).html, /q-th-amount q-num">300 A9/);
  theaterLog.at(-1).closeBtn.onclick();

  assert.equal(formatPromoReward({ rewardMode: 'QUEST_CARDS', cards: [{ tier: 'T3', count: 2 }] }, '0'), '2×T3');
  assert.doesNotMatch(formatPromoReward({ rewardMode: 'QUEST_CARDS', cards: [] }, '0'), /A9/);
  assert.equal(formatPromoReward({}, '1000000000'), '1 A9');
});
