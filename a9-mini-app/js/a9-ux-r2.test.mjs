/**
 * A9 小程序体验调整（2026-11-30 第二轮）专属回归
 * 覆盖：命名与三级入口、唯一新人横幅四态、共用库存分组、单张寄售复核、买卡双金额、
 *       合成确认/进度/折叠帮助、按卡种加减与两步锁仓、生产闸未改动。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const JS_DIR = dirname(fileURLToPath(import.meta.url));
const APP_DIR = dirname(JS_DIR);
const ROOT_DIR = dirname(APP_DIR);
const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8');

function setupDom(lang = 'zh-CN') {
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
      querySelector: (sel) => (sel.startsWith('#') ? byId.get(sel.slice(1)) || null : null),
      querySelectorAll: () => [],
    };
    if (id) byId.set(id, el);
    return el;
  };
  makeEl('modal-root');
  globalThis.window = {
    __A9_CONFIG__: { mode: 'demo', network: 'testnet', apiBase: '', liveFundsEnabled: false, lockMode: false },
    location: { href: 'https://app.example.invalid/?mode=demo#/round', origin: 'https://app.example.invalid', pathname: '/', search: '?mode=demo', hash: '#/round' },
    history: { pushState() {}, replaceState() {} },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, scrollTo() {},
  };
  globalThis.document = {
    documentElement: { dataset: { theme: 'light' }, lang },
    body: { dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} },
    addEventListener() {}, removeEventListener() {},
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => (sel.startsWith('#') ? byId.get(sel.slice(1)) || null : null),
    querySelectorAll: () => [],
    createElement: () => makeEl(''),
  };
  return { byId, makeEl };
}

test('r2-1 · 底栏与市场三级入口命名、图标、读屏标签与项目约定一致', () => {
  const i18n = read('a9-mini-app/js/i18n.js');
  assert.match(i18n, /tab_market: '市场'/);
  assert.match(i18n, /tab_market: 'Market'/);
  const router = read('a9-mini-app/js/router.js');
  assert.match(router, /path: '\/market',\s*title: \(\) => L\('市场', 'Market'\)/);
  assert.match(router, /'\/internal\/market':\s*Object\.freeze\(\{ target: '\/market' \}\)/);
  const app = read('a9-mini-app/js/app.js');
  assert.match(app, /key: 'market',\s*path: '\/market',\s*ic: 'navMarket'/);
  assert.doesNotMatch(app, /key: 'market',[^\n]*ic: 'chest'/);
  assert.match(app, /aria-label="\$\{t\(item\.labelKey\)\}"/);
  const html = read('a9-mini-app/index.html');
  assert.match(html, /data-tab-key="market" href="#\/market" aria-label="市场"/);
  const chest = read('a9-mini-app/js/quest/chest-view.js');
  assert.match(chest, /data-chest-tab="mall"[\s\S]{0,260}qIcon\('chest'[\s\S]{0,120}L\('宝箱', 'Chests'\)/);
  assert.match(chest, /data-chest-tab="cards"[\s\S]{0,260}qIcon\('store'[\s\S]{0,120}L\('交易', 'Trade'\)/);
  assert.match(chest, /data-chest-tab="fuse"[\s\S]{0,260}qIcon\('bolt'[\s\S]{0,120}L\('合成', 'Fusion'\)/);
  assert.match(chest, /window\.location\.hash = targetHash/);
  const ui = read('a9-mini-app/js/quest/quest-cards-ui.js');
  assert.match(ui, /data-qc-trade-tab="hall"[\s\S]{0,220}L\('买卡', 'Buy'\)/);
  assert.match(ui, /data-qc-trade-tab="list"[\s\S]{0,220}L\('卖卡', 'Sell'\)/);
  assert.match(ui, /data-qc-trade-tab="orders"[\s\S]{0,220}L\('订单', 'Orders'\)/);
  assert.match(ui, /L\('寄售 1 张', 'List 1 card'\)/);
  const agents = read('AGENTS.md');
  assert.match(agents, /冲关 \/ 金库 \/ 市场 \/ 战队/);
  assert.match(agents, /宝箱 \/ Chests[\s\S]*交易 \/ Trade[\s\S]*合成 \/ Fusion/);
  assert.match(agents, /买卡 \/ Buy[\s\S]*卖卡 \/ Sell[\s\S]*订单 \/ Orders/);
  const readme = read('a9-mini-app/README.md');
  assert.match(readme, /宝箱 \/ Chests[\s\S]*交易 \/ Trade[\s\S]*合成 \/ Fusion/);
  assert.match(readme, /买卡 \/ Buy[\s\S]*卖卡 \/ Sell[\s\S]*订单 \/ Orders/);
});

test('r2-2 · 唯一新人横幅四态按真实资格显示，不依赖会话标记', async () => {
  setupDom();
  const { renderOnboardingBanner } = await import('./quest/onboarding.js');
  for (const [state, marker] of [
    ['loading', '正在核对新人资格'],
    ['unclaimed', '新手福利[\\s\\S]*?参赛需自备 A9 和 GRAM'],
    ['claiming', '领取中'],
    ['claimed', '新人卡已领取'],
    ['error', '资格读取失败'],
  ]) {
    const html = renderOnboardingBanner({ state, reason: state === 'error' ? '资格读取失败' : '' });
    assert.match(html, new RegExp(`data-newbie-state="${state}"`));
    assert.match(html, /id="q-onboard-banner"/);
    assert.match(html, /id="q-ob-open"/);
    assert.match(html, new RegExp(marker));
  }
  const errHtml = renderOnboardingBanner({ state: 'error', reason: '读取失败', nextStep: '请重试' });
  assert.match(errHtml, /id="qc-newbie-retry"/);
  const claimedHtml = renderOnboardingBanner({ state: 'claimed' });
  assert.match(claimedHtml, /id="qc-claimed-goto-vault"/);
  const ui = read('a9-mini-app/js/quest/quest-card-slots.js');
  assert.match(ui, /mineData\.newbieClaimed === true \|\| hasNewbieCards\(\)/);
  assert.doesNotMatch(ui, /hasSeenOnboarding\(\)/);
});

test('r2-3 · 共用库存分组扣除锁定/寄售/核销，保留真实 cardId 并折叠稀有编号', async () => {
  setupDom();
  const { groupQuestCardInventory } = await import('./quest/quest-cards-ui.js');
  const cards = [
    { cardId: 'nb-1', tier: 'T1', sourceKind: 'NEWBIE_FREE', tradable: false, status: 'OWNED', faceValueRaw: '100000000000' },
    { cardId: 'own-1', tier: 'T1', sourceKind: 'CHEST', tradable: true, status: 'OWNED', serialNo: 12 },
    { cardId: 'own-2', tier: 'T1', sourceKind: 'CHEST', tradable: true, status: 'LISTED', serialNo: 13 },
    { cardId: 'own-3', tier: 'T4', sourceKind: 'MARKET', tradable: true, status: 'OWNED', serialNo: 7 },
    { cardId: 'own-4', tier: 'T4', sourceKind: 'MARKET', tradable: true, status: 'OWNED', serialNo: 8 },
    { cardId: 'own-5', tier: 'T5', sourceKind: 'CHEST', tradable: true, status: 'LOCKED_IN_ROUND', serialNo: 9 },
    { cardId: 'own-6', tier: 'T2', sourceKind: 'FUSION', tradable: true, status: 'CONSUMED' },
  ];
  const result = groupQuestCardInventory(cards);
  assert.equal(result.totalCount, 7);
  assert.equal(result.operableCount, 4);
  const keys = result.groups.map((g) => g.key);
  assert.ok(keys.includes('T1|NEWBIE_FREE|B|OWNED'));
  assert.ok(keys.includes('T1|CHEST|T|LISTED'));
  assert.ok(keys.includes('T4|MARKET|T|OWNED'));
  const rare = result.groups.find((g) => g.tier === 'T4');
  assert.equal(rare.count, 2);
  assert.deepEqual(rare.cards.map((c) => c.cardId).sort(), ['own-3', 'own-4']);
  assert.equal(rare.isRare, true);
  const newbie = result.groups.find((g) => g.sourceKind === 'NEWBIE_FREE');
  assert.equal(newbie.canStake, true);
  assert.equal(newbie.canList, false);
  assert.equal(result.groups.find((g) => g.status === 'LISTED').operableCount, 0);
});

test('r2-4 · 单张寄售提交前复验、买卡售价与入场额度分列、订单失败重试', () => {
  const ui = read('a9-mini-app/js/quest/quest-cards-ui.js');
  assert.ok(ui.includes('verifyBeforeSubmit: async () =>'));
  assert.ok(ui.includes('这张卡已寄售、锁定或核销，已取消本次提交。'));
  assert.ok(ui.includes("L('寄售 1 张'"));
  assert.ok(ui.includes("L('售价', 'Price')"));
  assert.ok(ui.includes("L('入场额度', 'Entry quota')"));
  assert.ok(ui.includes('id="qc-order-verify-error"'));
  assert.ok(ui.includes('data-qc-order-role="buyer"') && ui.includes('data-qc-order-role="seller"'));
  assert.ok(ui.includes('retryOnchainPending('));
});

test('r2-5 · 四档合成共用布局，按合格材料计算，确认前展示结果卡与费用', () => {
  const ui = read('a9-mini-app/js/quest/quest-cards-ui.js');
  assert.ok(ui.includes('const eligibleFor = (tier, bound) =>'));
  assert.ok(ui.includes('L(`持有 ${have} 张，本次消耗 ${required} 张`'));
  assert.ok(ui.includes('data-qc-fusion-material="bound"'));
  assert.ok(ui.includes('qc-forge-progress'));
  assert.ok(ui.includes('openFusionConfirm'));
  assert.ok(ui.includes('id="qc-fuse-final"'));
  assert.ok(ui.includes("L('合成费', 'Fusion fee')"));
  assert.match(ui, /formatNanoTokenAmount\(V15_GAS\.A9_JETTON_TRANSFER_NANO, 'GRAM'\)/);
  assert.ok(ui.includes('id="qc-fusion-t4-t5-lock"') && ui.includes('<details'));
  assert.ok(ui.includes('data-qc-recipe="${r.from}"'));
});

test('r2-6 · 锁仓按卡种加减、新人 T1 与可交易 T1 分行、两步核对与上下文复验', () => {
  const ui = read('a9-mini-app/js/quest/quest-card-slots.js');
  assert.ok(ui.includes('data-qc-step-plus=') && ui.includes('data-qc-step-minus='));
  assert.ok(ui.includes('id="qc-tier-steppers"'));
  assert.ok(ui.includes('groupQuestCardInventory(cards)') && ui.includes('stakeGroups(getPickable())'));
  assert.ok(ui.includes('preselectCardId'));
  const stage = read('a9-mini-app/js/quest/stage-view.js');
  assert.ok(stage.includes('id="q-stake-step-1"') && stage.includes('id="q-stake-step-2"'));
  assert.ok(stage.includes('id="q-stake-pane-1"') && stage.includes('id="q-stake-pane-2"'));
  assert.ok(stage.includes('id="q-stake-back"') && stage.includes('id="q-stake-next"'));
  assert.ok(stage.includes('activeStep !== 2 || !canFunds'));
  assert.ok(stage.includes('钱包或轮次已变化，请重新选卡并核对'));
  assert.ok(stage.includes('头矿 6 小时窗口已结束'));
  assert.ok(stage.includes('每轮最多选 ${roundUsage.maxSlots} 张冲关卡') || ui.includes('每轮最多选 ${roundUsage.maxSlots} 张冲关卡'));
});

test('r2-7 · 四道生产总闸与发布边界未被本轮改动触碰', () => {
  const config = read('a9-mini-app/js/config.js');
  assert.ok(config.includes('liveFundsEnabled'));
  const wrangler = read('worker/wrangler.toml');
  assert.match(wrangler, /A9_PRESALE_OPEN\s*=\s*"0"/);
  assert.match(wrangler, /A9_CHEST_OPEN_ENABLED\s*=\s*"0"/);
  assert.match(wrangler, /A9_BROADCAST_ENABLED\s*=\s*"0"/);
  assert.match(read('AGENTS.md'), /未经业主授权不得修改已锁定哈希的 `v17`/);
});
