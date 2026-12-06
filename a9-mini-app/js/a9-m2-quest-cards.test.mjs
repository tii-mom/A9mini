/**
 * A9 冲关卡阶段 M2 前端专属回归测试
 * - 验证 3 卡槽额度汇总与新人免费白卡单轮限插 1 张规则；
 * - 验证 Demo 新人白卡、阶梯合成、绑定 T2 和冲关卡交易；
 * - 验证市场的宝箱、交易和合成入口及浏览器回归。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

function setupDemoDom(lang = 'zh-CN') {
  const storage = new Map([['a9_ui_prefs_v1', JSON.stringify({ settings: { language: lang, themeMode: 'light' } })]]);
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const byId = new Map();
  const makeEl = (id = '') => {
    const el = {
      id, value: '', textContent: '', innerHTML: '', className: '', disabled: false, isConnected: true,
      dataset: {}, style: { setProperty() {} },
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {}, focus() {},
      remove() { el.isConnected = false; if (el.id && byId.get(el.id) === el) byId.delete(el.id); },
      querySelector: (sel) => (sel.startsWith('#') ? (byId.get(sel.slice(1)) || null) : null),
      querySelectorAll: () => [],
    };
    if (id) byId.set(id, el);
    return el;
  };
  makeEl('modal-root');
  globalThis.window = {
    __A9_CONFIG__: { mode: 'demo', network: 'testnet', apiBase: '', liveFundsEnabled: false, botHandle: 'A9_TestnetBot' },
    location: { href: 'https://app.example.invalid/?mode=demo#/market?tab=cards', origin: 'https://app.example.invalid', pathname: '/', search: '?mode=demo', hash: '#/market?tab=cards' },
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
}

test('M2 · 3卡槽额度汇总与新人免费白卡单轮限插1张校验', async () => {
  setupDemoDom();
  const { evaluateInsertedQuestCards } = await import('./quest/quest-cards-ui.js');
  const A9 = 1_000_000_000n;
  const okMix = evaluateInsertedQuestCards([
    { cardId: 'c1', tier: 'T1', faceValueRaw: String(100n * A9), sourceKind: 'NEWBIE_FREE' },
    { cardId: 'c2', tier: 'T2', faceValueRaw: String(1_000n * A9), sourceKind: 'CHEST' },
    { cardId: 'c3', tier: 'T3', faceValueRaw: String(10_000n * A9), sourceKind: 'CHEST' },
  ]);
  assert.equal(okMix.valid, true);
  assert.equal(okMix.totalFaceRaw, String(11_100n * A9));
  assert.equal(okMix.newbieCount, 1);

  const badTwoFree = evaluateInsertedQuestCards([
    { cardId: 'nb1', tier: 'T1', faceValueRaw: String(100n * A9), sourceKind: 'NEWBIE_FREE' },
    { cardId: 'nb2', tier: 'T1', faceValueRaw: String(100n * A9), sourceKind: 'NEWBIE_FREE' },
  ]);
  assert.equal(badTwoFree.valid, false);
  assert.equal(badTwoFree.errorCode, 'NEWBIE_SLOT_LIMIT');
});

test('M2 · Demo 冲关卡全闭环：领20张非卖白卡、付费阶梯合成、冲关卡交易挂单与A9购卡', async () => {
  setupDemoDom();
  const {
    demoClaimNewbieQuestCards,
    demoQuestCardsMine,
    demoFuseQuestCards,
    demoQuestCardMarket,
    demoListQuestCard,
    demoBuyQuestCardListing,
  } = await import('./demo-data.js');

  const nb = demoClaimNewbieQuestCards();
  assert.equal(nb.claimed, true);
  assert.equal(nb.count, 20);
  assert.equal(nb.cards.every((c) => !c.tradable && c.fusable), true);

  // 10 tradable T1 -> 1 T2
  const mine1 = demoQuestCardsMine();
  const fusableT1 = mine1.cards.filter((c) => c.tier === 'T1' && c.tradable && c.fusable).slice(0, 10).map((c) => c.cardId);
  assert.equal(fusableT1.length, 10);
  const state = { user: { a9Available: 4 }, settings: { language: 'en-US' } };
  assert.throws(() => demoFuseQuestCards(state, fusableT1), /Insufficient A9/);
  assert.equal(demoQuestCardsMine().cards.length, mine1.cards.length);
  assert.equal(state.user.a9Available, 4);

  state.user.a9Available = 10;
  const fused = demoFuseQuestCards(state, fusableT1);
  assert.equal(fused.outputCard.tier, 'T2');
  assert.equal(fused.burnedCount, 10);
  assert.equal(state.user.a9Available, 5);

  const bound = demoFuseQuestCards(state, nb.cards.slice(0, 10).map((c) => c.cardId));
  assert.equal(bound.outputCard.sourceKind, 'FUSION');
  assert.equal(bound.outputCard.tradable, false);
  assert.equal(bound.outputCard.fusable, false);
  assert.equal(state.user.a9Available, 0);

  // Market list & buy
  const tradableT2 = demoQuestCardsMine().cards.find((c) => c.tier === 'T2' && c.tradable);
  const listed = demoListQuestCard(tradableT2.cardId, '60000000000');
  assert.equal(listed.status, 'OPEN');

  const mkt = demoQuestCardMarket('T4');
  assert.ok(mkt.items.length >= 1);
  assert.equal(mkt.supplyCaps.T5.remaining, 3);
  const bought = demoBuyQuestCardListing(mkt.items[0].listingId);
  assert.equal(bought.listing.status, 'FILLED');
  assert.equal(bought.card.tier, 'T4');
});

test('M3 · 3卡槽超限拦截、拒绝不存在的卡、宝箱三分区路由兼容', async () => {
  setupDemoDom();
  const { evaluateInsertedQuestCards } = await import('./quest/quest-cards-ui.js');
  const A9 = 1_000_000_000n;
  const tooMany = evaluateInsertedQuestCards([
    { cardId: 'a1', tier: 'T2', faceValueRaw: String(1_000n * A9), sourceKind: 'CHEST' },
    { cardId: 'a2', tier: 'T2', faceValueRaw: String(1_000n * A9), sourceKind: 'CHEST' },
    { cardId: 'a3', tier: 'T2', faceValueRaw: String(1_000n * A9), sourceKind: 'CHEST' },
    { cardId: 'a4', tier: 'T2', faceValueRaw: String(1_000n * A9), sourceKind: 'CHEST' },
  ]);
  assert.equal(tooMany.valid, false);
  assert.equal(tooMany.errorCode, 'SLOT_LIMIT_EXCEEDED');

  const { demoFuseQuestCards } = await import('./demo-data.js');
  assert.throws(
    () => demoFuseQuestCards({ user: {} }, ['qc_demo_t3_1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8', 'x9', 'x10', 'x11']),
    /部分冲关卡不存在|不可向上合成/,
  );

  const { renderChestView } = await import('./quest/chest-view.js');
  const makeRoot = () => ({
    innerHTML: '',
    isConnected: true,
    querySelector: () => null,
    querySelectorAll: () => [],
  });

  const rootMall = makeRoot();
  renderChestView(rootMall, () => {}, null, {});
  await new Promise((r) => setTimeout(r, 20));
  assert.match(rootMall.innerHTML, /data-chest-subtab="mall"/);
  assert.match(rootMall.innerHTML, /id="q-mall-head-card"/);
  assert.match(rootMall.innerHTML, /data-chest-tab="cards"/);
  assert.match(rootMall.innerHTML, /data-chest-tab="fuse"/);

  const rootCards = makeRoot();
  renderChestView(rootCards, () => {}, null, { tab: 'cards' });
  await new Promise((r) => setTimeout(r, 20));
  assert.match(rootCards.innerHTML, /data-chest-subtab="cards"/);

  const rootFuse = makeRoot();
  renderChestView(rootFuse, () => {}, null, { tab: 'fuse' });
  await new Promise((r) => setTimeout(r, 20));
  assert.match(rootFuse.innerHTML, /data-chest-subtab="fuse"/);
});

function walkAppFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'output', 'dist', 'build'].includes(entry.name) || entry.name.startsWith('.git')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkAppFiles(full, out);
    else if (/\.(?:js|mjs|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('M3 · 冲关卡交易三子标签、藏品详情弹层与零禁用术语', async () => {
  setupDemoDom();
  const { mountQuestCardMarketPanel } = await import('./quest/quest-cards-ui.js');
  const detailEls = [{ dataset: { qcDetail: 'qcl_demo_4' } }];
  const root = {
    innerHTML: '',
    isConnected: true,
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '[data-qc-detail]' ? detailEls : []),
  };
  mountQuestCardMarketPanel(root, { navigate: () => {} });
  await new Promise((r) => setTimeout(r, 30));

  for (const token of [
    'data-qc-trade-tab="hall"', 'data-qc-trade-tab="list"', 'data-qc-trade-tab="orders"',
    '买卡', '卖卡', '订单',
    'qc-floor-strip', 'qc-cover',
  ]) {
    assert.ok(root.innerHTML.includes(token), `market panel must render ${token}`);
  }
  const uiSrc = readFileSync(new URL('./quest/quest-cards-ui.js', import.meta.url), 'utf8');
  for (const label of ['Buy', 'Sell', 'Orders', 'Quest Card Trade']) {
    assert.ok(uiSrc.includes(label), `Quest Card Trade UI must define ${label}`);
  }
  assert.ok(typeof detailEls[0].onclick === 'function', 'listing card must open detail sheet');
  detailEls[0].onclick();
  assert.match(root.innerHTML, /藏品详情/);
  assert.match(root.innerHTML, /唯一编号/);
  assert.match(root.innerHTML, /96%/);
  assert.match(root.innerHTML, /4%/);
  assert.match(root.innerHTML, /UQCJGnTxROjaSiuY-gXDzeoIhZy8W1_x_74H3SxbggZM0Qyf/);
  assert.match(root.innerHTML, /核对购买 · 18,500 A9/);

  const appDir = fileURLToPath(new URL('..', import.meta.url));
  const bannedZh = new RegExp(String.fromCharCode(0x5361, 0x5e26));
  const bannedEn = new RegExp(String.fromCharCode(0x43, 0x61, 0x72, 0x74, 0x72, 0x69, 0x64, 0x67), 'i');
  for (const file of walkAppFiles(appDir)) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(src, bannedZh, `${file} contains banned Chinese term`);
    assert.doesNotMatch(src, bannedEn, `${file} contains banned English term`);
  }
});

test('M3b · 发行公示与账本入口由宝箱页挂载（发行批次 / 存证状态 / 账本入口）', async () => {
  setupDemoDom();
  const { renderSupplyLedgerEntry } = await import('./quest/quest-cards-ui.js');
  const entry = renderSupplyLedgerEntry('qc-chest-supply', 'qc-chest-supply-open');
  for (const token of [
    '链上发行，数量有限', '查看账本',
    'id="qc-chest-supply"', 'id="qc-chest-supply-open"',
    'aria-label="冲关卡发行"',
  ]) {
    assert.ok(entry.includes(token), `supply ledger entry must render ${token}`);
  }

  const uiSrc = readFileSync(new URL('./quest/quest-cards-ui.js', import.meta.url), 'utf8');
  const chestSrc = readFileSync(new URL('./quest/chest-view.js', import.meta.url), 'utf8');
  assert.ok(
    chestSrc.includes("renderSupplyLedgerEntry('qc-chest-supply', 'qc-chest-supply-open')"),
    'chest view must mount the supply ledger entry'
  );
  assert.ok(
    !uiSrc.includes("renderSupplyLedgerEntry('qc-supply-cap-bar'"),
    'market trade panel must not duplicate the supply ledger entry'
  );
  // 账本弹层：保留发行批次、存证状态与流通快照的关键覆盖
  for (const token of ['已发 / 上限', '剩余直发', '链上存证', '首批上限存证状态', '最近流通快照']) {
    assert.ok(uiSrc.includes(token), `supply ledger sheet must keep ${token}`);
  }
});

test('docs/28 · Live 回执不再提交伪 hash，fuse memo / 409 短重试 / Pass Card 术语契约完整', async () => {
  const jsDir = fileURLToPath(new URL('.', import.meta.url));
  const repoDir = fileURLToPath(new URL('../..', import.meta.url));
  const tonSrc = readFileSync(join(jsDir, 'tonconnect.js'), 'utf8');
  const dataSrc = readFileSync(join(jsDir, 'data.js'), 'utf8');
  const uiSrc = readFileSync(join(jsDir, 'quest', 'quest-cards-ui.js'), 'utf8');
  const engineSrc = readFileSync(join(repoDir, 'worker', 'src', 'quest-card-engine.mjs'), 'utf8');

  // Live 签名只保留 boc 与客户端提示 ID；真实 txHash 由后端链上核验回填。
  assert.ok(tonSrc.includes('_makeClientHintId'), 'tonconnect must expose client hint id helper');
  assert.ok(!tonSrc.includes('_makeLiveTxHash'), 'tonconnect must not generate fake live tx hashes');
  assert.doesNotMatch(tonSrc, /`live_\$\{/, 'tonconnect must not template live_* hashes');
  assert.ok(tonSrc.includes('txHash: null'), 'live receipt must leave txHash empty');
  assert.ok(tonSrc.includes('clientHintId: this._makeClientHintId()'), 'live receipt must mark clientHintId');
  assert.ok(tonSrc.includes('boc: res?.boc || null'), 'live receipt must preserve signed boc');

  // 前端提交合成费 memo；链上 409 短重试；不再把伪 hash 当作入账凭证。
  assert.ok(dataSrc.includes('fuseQuestCards({ cardIds, walletAddress = null, fusionFeeTxHash = null, fusionFeeMemo = null })'));
  assert.ok(dataSrc.includes('fusionFeeMemo'));
  assert.ok(uiSrc.includes('retryOnchainPending'));
  assert.ok(uiSrc.includes('ONCHAIN_TX_PENDING'));
  assert.ok(uiSrc.includes('memo: paymentIntent.memo'));
  assert.ok(uiSrc.includes('confirmCardPaymentIntent(paymentIntent.intentId'));
  assert.ok(!uiSrc.includes('未取得钱包交易哈希'), 'UI must not require client tx hash');
  assert.ok(!uiSrc.includes('未取得合成费交易哈希'), 'UI must not require client fusion fee hash');

  for (const en of [
    'T1 White Pass Card',
    'T2 Red Pass Card',
    'T3 Graphite Pass Card',
    'T4 Molten Gold Pass Card',
    'T5 Phantom Pass Card',
  ]) {
    assert.ok(engineSrc.includes(`en: '${en}'`), `engine must expose ${en}`);
  }
  const bannedEn = new RegExp(String.fromCharCode(0x43, 0x61, 0x72, 0x74, 0x72, 0x69, 0x64, 0x67), 'i');
  assert.doesNotMatch(engineSrc, bannedEn);
});

test('Batch 4 · 订单契约归一化、零内联 onerror (CSP)、动态团队地址与主冲关页插卡核销闭环', async () => {
  setupDemoDom();
  const { normalizeMarketOrder } = await import('./data.js');
  const { resolveTeamWalletAddress } = await import('./quest/quest-cards-ui.js');
  const jsDir = fileURLToPath(new URL('.', import.meta.url));
  const uiSrc = readFileSync(join(jsDir, 'quest', 'quest-cards-ui.js'), 'utf8');
  const stageSrc = readFileSync(join(jsDir, 'quest', 'stage-view.js'), 'utf8');

  // 1) Demo (buy/sell, orderId, expiresAt) 与 Live (buyer/seller, listingId, lockUntil) 统一归一化
  const demoBuy = normalizeMarketOrder({ orderId: 'o1', role: 'buy', expiresAt: 1700000120, status: 'LOCKED' });
  assert.equal(demoBuy.role, 'buyer');
  assert.equal(demoBuy.listingId, 'o1');
  assert.equal(demoBuy.lockUntil, 1700000120);
  const liveSell = normalizeMarketOrder({ listingId: 'l2', role: 'seller', lockUntil: 1700000180, status: 'OPEN', feeBps: 200, paymentSubmitted: 1, reconcileStatus: 'PARTIAL_PAYMENT' });
  assert.equal(liveSell.role, 'seller');
  assert.equal(liveSell.orderId, 'l2');
  assert.equal(liveSell.feeBps, 200);
  assert.equal(liveSell.paymentSubmitted, true);
  assert.equal(liveSell.reconcileStatus, 'PARTIAL_PAYMENT');

  // 2) Demo 模式下 resolveTeamWalletAddress 返回市场下发或演示兜底地址
  assert.equal(resolveTeamWalletAddress({ teamWalletAddress: 'UQ_TEST_TEAM' }), 'UQ_TEST_TEAM');
  assert.ok(resolveTeamWalletAddress(null));

  // 3) 零内联 onerror 属性（严格 CSP 兼容）
  assert.doesNotMatch(uiSrc, /onerror\s*=/i, 'quest-cards-ui.js must not use inline onerror attributes');
  assert.ok(uiSrc.includes('bindCardImageFallbacks'), 'must bind JS image fallback listeners');

  // 4) 「再次核验」按钮与原单恢复逻辑只调用 confirmQuestCardListing，绝不重新唤起签名
  assert.ok(uiSrc.includes('reverifyExistingOrder'));
  assert.ok(uiSrc.includes('data-qc-reverify'));
  assert.ok(uiSrc.includes('paymentSubmitted: true'));

  // 5) stage-view.js 完整接入选卡 -> 预登记 -> 拒签取消 -> 链上确认后核销
  assert.ok(stageSrc.includes('onSlotsChanged'));
  assert.ok(stageSrc.includes('createQuestCardStakeIntent'));
  assert.ok(stageSrc.includes('cancelQuestCardStakeIntent'));
  assert.ok(stageSrc.includes('verifyQuestCardStakeIntent'));
});

const liveFixtureOrigin = 'https://a9-fixture.invalid';
const appPath = fileURLToPath(new URL('../', import.meta.url));

async function createBrowserPage(t) {
  const require = createRequire(import.meta.url);
  let playwright;
  try {
    playwright = require('playwright');
  } catch {
    playwright = require(process.env.A9_PLAYWRIGHT_MODULE || join(homedir(),
      '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
  }
  const browser = await playwright.chromium.launch({ executablePath: process.env.A9_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());
  return browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
}

async function withLiveBrowser(t, run) {
  const page = await createBrowserPage(t);
  page.setDefaultTimeout(4000);
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== liveFixtureOrigin) return route.abort();
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: '<main id="app"></main><div id="modal-root" class="hidden"></div><div id="toast-container"></div>' });
    }
    if (!url.pathname.startsWith('/js/')) return route.abort();
    return route.fulfill({ path: join(appPath, url.pathname), contentType: 'text/javascript' });
  });
  await page.goto(liveFixtureOrigin);
  await page.evaluate(async () => {
    window.__A9_CONFIG__ = { mode: 'live', network: 'testnet', apiBase: location.origin, liveFundsEnabled: true };
    const { store } = await import('/js/store.js');
    const { tonConnect } = await import('/js/tonconnect.js');
    const now = Math.floor(Date.now() / 1000);
    const wallet = '0:' + '1'.repeat(64);
    const { setWalletSession } = await import('/js/data.js');
    setWalletSession({ walletKey: wallet, walletAddress: wallet, network: '-3' });
    const jettonWallet = '0:' + '2'.repeat(64);
    const recipient = '0:' + '3'.repeat(64);
    const raw = '100000000000';
    const card = { cardId: 'c1', tier: 'T1', faceValueRaw: raw, status: 'OWNED', tradable: true };
    const listing = { listingId: 'l1', tier: 'T1', status: 'OPEN', askA9Raw: raw, feeBps: 400 };
    const calls = [];
    const fixture = { store, calls, confirmedStake: false, verifyBuy: false, confirmations: 0 };
    window.fixture = fixture;
    store.update((s) => {
      s.user.connected = true;
      s.user.walletVerified = true;
      s.user.address = wallet;
      Object.assign(s.round, {
        currentRound: 7, rawState: 'STAKING_OPEN', stakeOpenAt: now - 60,
        earlyCloseAt: now + 1000, stakeCloseAt: now + 10000,
        stakingEnabled: true, stale: false, detailStale: false, detailLoading: false,
        protocolConfig: { contracts: { roundController: recipient }, questCards: { stakeEnabled: true, marketEnabled: true } },
      });
    });
    tonConnect.confirmBeforeSign = async () => { fixture.confirmations += 1; return true; };
    tonConnect.sendV15StakeA9 = async (args) => {
      calls.push(['stake-wallet', String(args.queryId), args.expiresAt]);
      fixture.confirmedStake = true;
    };
    tonConnect.sendDualA9MarketTransfer = async (args) => {
      calls.push(['market-wallet', args.memo, args.expiresAt]);
      return {};
    };
    const { pendingTxManager } = await import('/js/tx-ux.js');
    pendingTxManager.pollUntilConfirmed = async ({ checkFn, onConfirmed }) => {
      if ((await checkFn()).confirmed) await onConfirmed();
    };
    const timer = window.setTimeout.bind(window);
    window.setTimeout = (fn, delay, ...args) => timer(fn, delay === 4000 ? 1 : delay, ...args);
    window.fetch = async (input, options) => {
      const path = new URL(input, location.href).pathname;
      const payload = options?.body ? JSON.parse(options.body) : null;
      const ok = (data) => Response.json({ ok: true, data, ts: Date.now() });
      if (path.startsWith('/api/user/')) return ok({
        balanceAvailable: true, ticketsAvailable: true, a9BalanceRaw: fixture.balanceRaw ?? '48200000000000', jettonWallet,
        tickets: fixture.confirmedStake ? [{ roundId: 7, amountRaw: raw }] : [],
      });
      if (path === '/api/cards/mine') return ok({ cards: fixture.cards ?? [card], pendingStakeIntents: fixture.pendingStakeIntents ?? [] });
      if (path === '/api/cards/stake-intent') {
        calls.push(['stake-intent', payload.cardIds, payload.roundId]);
        return ok({ intentId: 'qsi_fixture', requiredStakeA9Raw: raw, stakeQueryId: '555' });
      }
      if (path === '/api/cards/stake-intent/qsi_fixture/signing-prepare') {
        calls.push(['stake-prepare', payload.walletAddress]);
        return ok({ expiresAt: now + 120 });
      }
      if (path === '/api/cards/stake-verify') {
        calls.push(['stake-verify', payload.intentId]);
        return ok({ status: 'VERIFIED' });
      }
      if (path === '/api/market/listings') return ok({ items: [listing], teamWalletAddress: recipient });
      if (path === '/api/market/listings/l1/lock') {
        calls.push(['market-lock']);
        return ok({ listing, dualTransferPlan: {
          memo: 'order-memo',
          sellerTransfer: { to: recipient, a9AmountRaw: '96000000000' },
          teamFeeTransfer: { to: wallet, a9AmountRaw: '4000000000' },
        } });
      }
      if (path === '/api/market/listings/l1/payment-prepare') {
        calls.push(['market-prepare', payload.memo]);
        return ok({ expiresAt: now + 120 });
      }
      if (path === '/api/market/listings/l1/confirm') {
        calls.push(['market-verify', payload.memo]);
        if (fixture.verifyBuy) return ok({ listing: { ...listing, status: 'FILLED' } });
        return Response.json({ ok: false, error: { code: fixture.pendingErrorCode || 'ONCHAIN_TX_PENDING', message: 'Pending' } }, { status: 409 });
      }
      return ok({});
    };
  });
  try {
    await run(page);
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({
      calls: window.fixture?.calls,
      visibleText: document.body.innerText.slice(-1600),
    }));
    throw new Error(JSON.stringify(diagnostic), { cause: error });
  }
}

test('P2-9 Live DOM: new wallet explicitly links raw Telegram initData and then saves notification preference', async (t) => {
  await withLiveBrowser(t, async (page) => {
    await page.evaluate(async () => {
      window.Telegram = { WebApp: { initData: 'signed-initdata-fixture', initDataUnsafe: { user: { id: 999 } } } };
      const previousFetch = window.fetch;
      fixture.linked = false;
      window.fetch = async (input, opts) => {
        const path = new URL(input, location.href).pathname, body = opts?.body ? JSON.parse(opts.body) : null;
        if (path === '/api/me/telegram') { fixture.calls.push(['link-telegram', body]); fixture.linked = true;
          return Response.json({ ok: true, data: { linked: true, tgUserId: '123' } }); }
        if (path === '/api/me/notifications') {
          if (opts?.method === 'POST') fixture.calls.push(['save-notifications', body]);
          return Response.json({ ok: true, data: { tgUserId: fixture.linked ? '123' : null, settlementPush: opts?.method === 'POST' ? body.settlementPush : false } });
        }
        return previousFetch(input, opts);
      };
      const { renderSettingsPage } = await import('/js/pages/system.js');
      renderSettingsPage(document.querySelector('#app'));
    });
    await page.locator('#set-link-telegram').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#set-settlement-push-switch').getAttribute('aria-disabled'), 'true');
    await page.locator('#set-link-telegram').click();
    await page.waitForFunction(() => document.querySelector('#set-settlement-push-switch')?.getAttribute('aria-disabled') === 'false');
    assert.equal(await page.locator('#set-tg-status').innerText(), '已核验');
    await page.locator('#set-settlement-push-switch').press('Enter');
    await page.waitForFunction(() => fixture.calls.some(([kind]) => kind === 'save-notifications'));
    assert.deepEqual(await page.evaluate(() => fixture.calls), [
      ['link-telegram', { initData: 'signed-initdata-fixture' }], ['save-notifications', { settlementPush: true }],
    ]);
  });
});

test('Live DOM · selected cards use the server query ID and no-card or closed gate never sends', async (t) => {
  await withLiveBrowser(t, async (page) => {
    await page.evaluate(async () => {
      const { renderParticipateConfirm } = await import('/js/pages/round_hub.js');
      renderParticipateConfirm(document.querySelector('#app'), (path) => { fixture.legacyDestination = path; });
    });
    assert.equal(await page.locator('#app input').count(), 0);
    await page.locator('#btn-go-card-stake').click();
    assert.equal(await page.evaluate(() => fixture.legacyDestination), '/round?action=stake');
    assert.equal(await page.evaluate(() => fixture.confirmations), 0);
    await page.evaluate(async () => {
      const { renderStageView } = await import('/js/quest/stage-view.js');
      renderStageView(document.querySelector('#app'), () => {});
    });
    await page.locator('#q-open-stake').click();
    await page.waitForFunction(() => document.querySelector('#q-stake-input')?.value === '100');
    assert.equal(await page.locator('#q-stake-submit').isDisabled(), true);
    assert.equal(await page.locator('#q-stake-input').inputValue(), '100');
    assert.equal(await page.locator('#q-stake-input').isEditable(), false);
    assert.equal(await page.locator('#q-stake-slider, [data-q-chip]').count(), 0);
    assert.deepEqual(await page.evaluate(() => fixture.calls), []);
    await page.locator('#q-stake-next').click();
    await page.evaluate(() => { fixture.store.state.round.protocolConfig.questCards.stakeEnabled = false; });
    await page.locator('#q-stake-submit').click();
    await page.waitForFunction(() => fixture.confirmations === 1 && document.querySelector('#q-stake-submit')?.disabled === false);
    assert.deepEqual(await page.evaluate(() => fixture.calls), []);
    await page.evaluate(() => { fixture.store.state.round.protocolConfig.questCards.stakeEnabled = true; });
    await page.locator('#q-stake-submit').click();
    await page.waitForFunction(() => fixture.calls.some(([kind]) => kind === 'stake-verify'));
    const calls = await page.evaluate(() => fixture.calls);
    assert.deepEqual(calls.map(([kind]) => kind), ['stake-intent', 'stake-prepare', 'stake-wallet', 'stake-verify']);
    assert.deepEqual(calls[0], ['stake-intent', ['c1'], 7]);
    assert.equal(calls[2][1], '555');
    assert.ok(Number.isSafeInteger(calls[2][2]));
    assert.deepEqual(calls[3], ['stake-verify', 'qsi_fixture']);
  });
});

test('Live DOM · T1 + T2 with 900 A9 shows the shortfall and removing both cards clears the bill', async (t) => {
  await withLiveBrowser(t, async (page) => {
    await page.evaluate(async () => {
      fixture.balanceRaw = '900000000000';
      fixture.cards = [
        { cardId: 'a', tier: 'T1', faceValueRaw: '100000000000', status: 'OWNED' },
        { cardId: 'b', tier: 'T2', faceValueRaw: '1000000000000', status: 'OWNED' },
      ];
      const { renderStageView } = await import('/js/quest/stage-view.js');
      renderStageView(document.querySelector('#app'), () => {});
    });
    await page.locator('#q-open-stake').click();
    const amount = page.locator('#q-stake-input');
    // Card inventory loads asynchronously before the default T1 selection fills the bill.
    await page.waitForFunction(() => document.querySelector('#q-stake-input')?.value === '100');
    assert.equal(await amount.inputValue(), '100');
    await page.locator('[data-qc-step-plus="T2|TRADABLE|OWNED"]').click();
    assert.equal(await amount.inputValue(), '1,100');
    assert.match(await page.locator('#q-stake-err').innerText(), /200 A9/);
    await page.locator('#q-stake-next').click();
    assert.equal(await page.locator('#q-stake-submit').isDisabled(), true);
    assert.equal(await page.locator('#q-stake-bill-error').isVisible(), true);
    assert.match(await page.locator('#q-stake-bill-error').innerText(), /200 A9/);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'q-stake-step-2');
    await page.locator('#q-stake-back').click();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'q-stake-step-1');
    await page.locator('[data-qc-step-minus="T2|TRADABLE|OWNED"]').click();
    assert.equal(await amount.inputValue(), '100');
    await page.locator('#q-stake-step-1').press('ArrowRight');
    assert.equal(await page.locator('#q-stake-step-2').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#q-stake-bill-error').isVisible(), false);
    await page.locator('#q-stake-step-2').press('Home');
    await page.locator('[data-qc-step-minus="T1|TRADABLE|OWNED"]').click();
    assert.equal(await amount.inputValue(), '');
    assert.equal(await page.locator('#q-stake-submit').isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => fixture.calls), []);
  });
});

test('Live DOM · once-per-round still exposes pending original-order verification without a new signature', async (t) => {
  await withLiveBrowser(t, async (page) => {
    await page.evaluate(async () => {
      fixture.pendingStakeIntents = [{ intentId: 'qsi_fixture', roundId: 7, status: 'PENDING', totalFaceRaw: '100000000000' }];
      fixture.cards = [{ cardId: 'c1', tier: 'T1', faceValueRaw: '100000000000', status: 'LOCKED_IN_ROUND', lockedRoundId: 7, tradable: true }];
      const { renderStageView } = await import('/js/quest/stage-view.js');
      renderStageView(document.querySelector('#app'), () => {});
    });
    await page.getByText('核验本轮原单 · 不重复锁仓', { exact: true }).click();
    await page.locator('[data-qc-stake-reverify="qsi_fixture"]').click();
    await page.waitForFunction(() => fixture.calls.some(([kind]) => kind === 'stake-verify'));
    assert.deepEqual((await page.evaluate(() => fixture.calls)).map(([kind]) => kind), ['stake-verify']);
    assert.equal(await page.evaluate(() => fixture.confirmations), 0);
  });
});

test('Live DOM · interrupted wallet response keeps the original stake order available for verification', async (t) => {
  await withLiveBrowser(t, async (page) => {
    await page.evaluate(async () => {
      const { tonConnect } = await import('/js/tonconnect.js');
      tonConnect.sendV15StakeA9 = async () => {
        fixture.walletAttempts = (fixture.walletAttempts || 0) + 1;
        throw Object.assign(new Error('Wallet response lost'), { code: 'WALLET_TX_FAILED' });
      };
      const { renderStageView } = await import('/js/quest/stage-view.js');
      renderStageView(document.querySelector('#app'), () => {});
    });
    await page.locator('#q-open-stake').click();
    await page.waitForFunction(() => document.querySelector('#q-stake-input')?.value === '100');
    assert.equal(await page.locator('#q-stake-input').inputValue(), '100');
    await page.locator('#q-stake-next').click();
    await page.locator('#q-stake-submit').click();
    await page.locator('#q-stake-reverify-btn').click();
    await page.locator('#q-stake-verified-banner').waitFor();
    assert.equal(await page.evaluate(() => fixture.walletAttempts), 1);
    assert.equal(await page.locator('#q-stake-submit').isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => fixture.calls.map(([operation]) => operation)),
      ['stake-intent', 'stake-prepare', 'stake-verify']);
  });
});

for (const pendingErrorCode of ['ONCHAIN_TX_PENDING', 'ONCHAIN_SCAN_INCOMPLETE']) {
test(`Live DOM · ${pendingErrorCode} keeps the original market order without a second wallet send`, async (t) => {
  await withLiveBrowser(t, async (page) => {
    await page.evaluate(async (code) => {
      fixture.pendingErrorCode = code;
      const { mountQuestCardMarketPanel } = await import('/js/quest/quest-cards-ui.js');
      mountQuestCardMarketPanel(document.querySelector('#app'));
    }, pendingErrorCode);
    await page.locator('[data-qc-detail="l1"]').click();
    await page.locator('#qc-buy-now').click();
    await page.locator('#qc-banner-reverify').waitFor();
    const before = await page.evaluate(() => fixture.calls);
    assert.deepEqual(before.slice(0, 3).map(([kind]) => kind), ['market-lock', 'market-prepare', 'market-wallet']);
    assert.equal(before.filter(([kind]) => kind === 'market-verify').length, 4);
    await page.evaluate(() => { fixture.verifyBuy = true; });
    await page.locator('#qc-banner-reverify').click();
    await page.locator('#qc-banner-reverify').waitFor({ state: 'detached' });
    const after = await page.evaluate(() => fixture.calls);
    assert.deepEqual(after.slice(before.length), [['market-verify', 'order-memo']]);
    assert.equal(after.filter(([kind]) => kind === 'market-wallet').length, 1);
  });
});
}

test('Demo DOM · claim, navigate from Vault to the selected card, confirm and find the record', async (t) => {
  const page = await createBrowserPage(t);
  const origin = 'http://127.0.0.1:8090';
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname.startsWith('/api/')) return route.abort();
    return route.fulfill({ path: join(appPath, url.pathname === '/' ? 'index.html' : url.pathname) });
  });
  await page.goto(origin + '/?mode=demo#/round');
  await page.locator('#qc-btn-claim-newbie').click();
  await page.locator('#qc-claimed-goto-vault').click();
  const details = page.locator('.qc-vault-inventory');
  assert.equal(await details.evaluate(el => el.open), false);
  await details.locator('summary').click();
  const useCard = page.locator('[data-qc-go-stake^="qc_demo_nb_"]').first();
  const cardId = await useCard.getAttribute('data-qc-go-stake');
  await useCard.click();
  const submit = page.locator('#q-stake-submit');
  await page.waitForFunction(() => document.querySelector('#q-stake-input')?.value === '100');
  await page.locator('#q-stake-next').click();
  await submit.click();
  assert.match(await page.locator('#tx-confirm-ok').innerText(), /确认演示操作/);
  assert.equal(await page.locator('#q-sheet-pane-2 a[href*="tonviewer.com"]').count(), 0);
  await page.locator('#tx-confirm-ok').click();
  await page.waitForFunction(async (id) => {
    const { demoQuestCardsMine } = await import('/js/demo-data.js');
    return demoQuestCardsMine().cards.find((card) => card.cardId === id)?.status === 'CONSUMED';
  }, cardId);
  await page.locator('#qc-stage-goto-records').click();
  assert.match(await page.locator('body').innerText(), /100 A9/);
});
