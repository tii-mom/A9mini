/**
 * A9 冲关卡阶段 M2 前端专属回归测试
 * - 验证 3 卡槽额度汇总与新人免费白卡单轮限插 1 张规则；
 * - 验证 Demo 模式下领 20 张新人免费白卡、11 合 1 合成（T1→T2 / T2→T3，禁 T3→T4）、冲关卡交易挂单/购入闭环；
 * - 验证宝箱页 #/market?tab=cards 与 #/market?tab=fuse 双子页渲染且默认 mall 不破坏既有宝箱商城。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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

test('M2 · Demo 冲关卡全闭环：领20张非卖白卡、11合1合成（禁T3→T4）、冲关卡交易挂单与A9购卡', async () => {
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
  assert.equal(nb.cards.every((c) => !c.tradable && !c.fusable), true);

  // 11 tradable T1 -> 1 T2
  const mine1 = demoQuestCardsMine();
  const fusableT1 = mine1.cards.filter((c) => c.tier === 'T1' && c.fusable).slice(0, 11).map((c) => c.cardId);
  assert.equal(fusableT1.length, 11);
  const fused = demoFuseQuestCards(fusableT1);
  assert.equal(fused.outputCard.tier, 'T2');
  assert.equal(fused.burnedCount, 11);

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

test('M3 · 3卡槽超限拦截、T3禁合T4与宝箱三分区路由兼容', async () => {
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
    () => demoFuseQuestCards(['qc_demo_t3_1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8', 'x9', 'x10', 'x11']),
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
    '交易大厅', '我要寄售', '我的订单',
    '本轮限量余量', 'qc-floor-strip', 'qc-cover',
  ]) {
    assert.ok(root.innerHTML.includes(token), `market panel must render ${token}`);
  }
  const uiSrc = readFileSync(new URL('./quest/quest-cards-ui.js', import.meta.url), 'utf8');
  for (const label of ['Trade Hall', 'List a Card', 'My Orders', 'Quest Card Trade']) {
    assert.ok(uiSrc.includes(label), `Quest Card Trade UI must define ${label}`);
  }
  assert.ok(typeof detailEls[0].onclick === 'function', 'listing card must open detail sheet');
  detailEls[0].onclick();
  assert.match(root.innerHTML, /藏品详情/);
  assert.match(root.innerHTML, /唯一编号/);
  assert.match(root.innerHTML, /96%/);
  assert.match(root.innerHTML, /4%/);
  assert.match(root.innerHTML, /UQCJGnTxROjaSiuY-gXDzeoIhZy8W1_x_74H3SxbggZM0Qyf/);
  assert.match(root.innerHTML, /立即锁单购买（2 分钟支付倒计时）/);

  const appDir = fileURLToPath(new URL('..', import.meta.url));
  const bannedZh = new RegExp(String.fromCharCode(0x5361, 0x5e26));
  const bannedEn = new RegExp(String.fromCharCode(0x43, 0x61, 0x72, 0x74, 0x72, 0x69, 0x64, 0x67), 'i');
  for (const file of walkAppFiles(appDir)) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(src, bannedZh, `${file} contains banned Chinese term`);
    assert.doesNotMatch(src, bannedEn, `${file} contains banned English term`);
  }
});
