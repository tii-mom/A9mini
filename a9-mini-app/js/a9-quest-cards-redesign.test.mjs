/**
 * A9 冲关卡体验改版（三批次）专项回归测试
 * - 第一批：消除资金与卡片歧义（3 个 P0、中英文同步、新人领卡明确文案、读取失败/余额未知/开关关闭原因与下一步）
 * - 第二批：打通领卡到参赛（本轮卡槽已用/剩余、选卡/替换/移除、切钱包/轮次重验、拒签释放、已提交原单核验、Demo 全流程）
 * - 第三批：视觉与移动端适配（安全区覆盖、弹层滚动与底栏避让、暗夜主题、窄屏与长金额、生产总闸与卡开关全关）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const jsDir = fileURLToPath(new URL('.', import.meta.url));
const appDir = fileURLToPath(new URL('..', import.meta.url));
const repoDir = fileURLToPath(new URL('../..', import.meta.url));

function setupDom({ lang = 'zh-CN', mode = 'demo' } = {}) {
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
    __A9_CONFIG__: { mode, network: 'testnet', apiBase: '', liveFundsEnabled: false, botHandle: 'A9_TestnetBot' },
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
}

test('Batch 1 · 消除资金与卡片歧义（3 个 P0 文案、中英文同步、开关关闭与读取失败原因）', async () => {
  setupDom({ lang: 'zh-CN', mode: 'demo' });
  const {
    formatCardSourceLabel,
    formatListingStatusLabel,
    describeCardBlockReason,
    describeCardLoadError,
  } = await import('./quest/quest-cards-ui.js');

  // 1) 来源与状态双语映射（不暴露 CHEST / OPEN 原始枚举）
  assert.equal(formatCardSourceLabel('CHEST'), '宝箱掉落');
  assert.equal(formatCardSourceLabel('NEWBIE_FREE'), '新人免费领取');
  assert.equal(formatListingStatusLabel('OPEN'), '在售');
  assert.equal(formatListingStatusLabel('LOCKED'), '买家锁单支付中');

  // 2) Live 开关关闭原因与下一步
  const fundsClosed = describeCardBlockReason('stakeEnabled', { isDemo: false, fundsEnabled: false, questCardsConfig: { stakeEnabled: false } });
  assert.equal(fundsClosed.blocked, true);
  assert.equal(fundsClosed.code, 'LIVE_FUNDS_CLOSED');
  assert.ok(fundsClosed.reason.length > 0 && fundsClosed.nextStep.length > 0);

  const stakeClosed = describeCardBlockReason('stakeEnabled', { isDemo: false, fundsEnabled: true, questCardsConfig: { stakeEnabled: false } });
  assert.equal(stakeClosed.blocked, true);
  assert.equal(stakeClosed.code, 'CARD_STAKE_CLOSED');
  assert.match(stakeClosed.reason, /参赛通道尚未开启.*暂不可提交锁仓/);
  assert.doesNotMatch(stakeClosed.reason, /A9_CARD_STAKE_ENABLED/);

  const marketClosed = describeCardBlockReason('marketEnabled', { isDemo: false, fundsEnabled: true, questCardsConfig: { marketEnabled: false } });
  assert.equal(marketClosed.blocked, true);
  assert.equal(marketClosed.code, 'CARD_MARKET_CLOSED');

  const fuseClosed = describeCardBlockReason('fuseEnabled', { isDemo: false, fundsEnabled: true, questCardsConfig: { fuseEnabled: false } });
  assert.equal(fuseClosed.blocked, true);
  assert.equal(fuseClosed.code, 'CARD_FUSE_CLOSED');

  // 3) 卡片读取失败原因与可执行下一步
  const authErr = describeCardLoadError({ code: 'AUTH_REQUIRED', message: '401' });
  assert.match(authErr.reason, /验证钱包/);
  assert.match(authErr.nextStep, /重试/);
  const netErr = describeCardLoadError(new Error('Network timeout'));
  assert.match(netErr.reason, /Network timeout/);
  assert.match(netErr.nextStep, /重试读取/);

  // 4) 核对源码中的 3 个 P0 修复与精确新人文案
  const appSrc = readFileSync(join(jsDir, 'app.js'), 'utf8');
  const chestSrc = readFileSync(join(jsDir, 'quest', 'chest-view.js'), 'utf8');
  const cardsUiSrc = readFileSync(join(jsDir, 'quest', 'quest-cards-ui.js'), 'utf8');
  const onboardingSrc = readFileSync(join(jsDir, 'quest', 'onboarding.js'), 'utf8');

  assert.doesNotMatch(appSrc, /A9 付费随机宝箱/, 'app.js 宝箱助力弹窗不得再出现“付费随机宝箱”矛盾文案');
  assert.ok(appSrc.includes('A9 固定宝箱（含保底冲关卡）'));
  assert.ok(appSrc.includes('冲关卡仅提供入场额度，不含 A9 本金'));
  assert.ok(chestSrc.includes('冲关卡不含 A9 本金，仅提供冲关入场额度'));
  assert.ok(cardsUiSrc.includes('20 张 T1，每张提供 100 A9 入场额度，每轮最多使用 1 张新人卡，参赛需自备 A9 和 GRAM') || onboardingSrc.includes('20 张 T1，每张提供 100 A9 入场额度，每轮最多使用 1 张新人卡，参赛需自备 A9 和 GRAM'));
  assert.ok(cardsUiSrc.includes('20 T1 cards, 100 A9 entry quota each, max 1 newbie card per round; bring your own A9 and GRAM to enter') || onboardingSrc.includes('20 T1 cards, 100 A9 entry quota each, max 1 newbie card per round; bring your own A9 and GRAM to enter'));
  assert.ok(!cardsUiSrc.includes('QUEST_CARD_TIER_META[o.tier]?.zh || o.tier'), '订单页不得在英文模式下硬编码中文档位名');
});

test('Batch 2 · 本轮卡槽计数、Demo 全闭环（领卡→金库→选入本轮→核销→流水）与异常恢复契约', async () => {
  setupDom({ lang: 'zh-CN', mode: 'demo' });
  const { computeRoundSlotUsage, evaluateInsertedQuestCards } = await import('./quest/quest-cards-ui.js');
  const { demoClaimNewbieQuestCards, demoQuestCardsMine, demoConsumeStakeCards } = await import('./demo-data.js');

  // 1) 领卡 -> 金库 -> 选入本轮 -> 核销 -> 记录
  const claimed = demoClaimNewbieQuestCards();
  assert.equal(claimed.count, 20);
  const mineBefore = demoQuestCardsMine();
  const usageBefore = computeRoundSlotUsage(mineBefore, 12);
  assert.equal(usageBefore.usedSlots, 0);
  assert.equal(usageBefore.remainingSlots, 3);

  const newbieCard = mineBefore.cards.find((c) => c.sourceKind === 'NEWBIE_FREE' && c.status === 'OWNED');
  assert.ok(newbieCard, '领取后金库应包含 OWNED 状态的新人卡');

  const demoState = { ledger: [] };
  const consumed = demoConsumeStakeCards([newbieCard.cardId], 12, demoState);
  assert.equal(consumed.consumedIds.length, 1);
  assert.equal(consumed.usedSlots, 1);
  assert.equal(consumed.remainingSlots, 2);
  assert.equal(demoState.ledger.length, 1);
  assert.match(demoState.ledger[0].type, /冲关卡参赛/);

  const mineAfter = demoQuestCardsMine();
  const usageAfter = computeRoundSlotUsage(mineAfter, 12);
  assert.equal(usageAfter.usedSlots, 1);
  assert.equal(usageAfter.remainingSlots, 0);
  assert.equal(usageAfter.newbieUsedInRound, 1);
  assert.equal(usageAfter.participated, true);
  assert.throws(() => demoConsumeStakeCards([mineAfter.cards.find((c) => c.status === 'OWNED').cardId], 12, demoState), /每轮只能/);

  // 本轮已用 1 张新人卡后，再插第 2 张新人卡必须被拦
  const secondNewbie = mineAfter.cards.find((c) => c.sourceKind === 'NEWBIE_FREE' && c.status === 'OWNED');
  const reEval = evaluateInsertedQuestCards([secondNewbie], {
    maxSlots: usageAfter.remainingSlots,
    newbieAlreadyUsed: usageAfter.newbieUsedInRound,
  });
  assert.equal(reEval.valid, false);
  assert.equal(reEval.errorCode, 'SLOT_LIMIT_EXCEEDED');

  // 2) 验证 stage-view.js 与 quest-cards-ui.js 关键闭环契约
  const stageSrc = readFileSync(join(jsDir, 'quest', 'stage-view.js'), 'utf8');
  const cardsUiSrc = readFileSync(join(jsDir, 'quest', 'quest-cards-ui.js'), 'utf8');
  assert.ok(stageSrc.includes('qc-stage-slot-summary'), '参赛页须展示本轮已用和剩余卡槽');
  assert.ok(stageSrc.includes('preselectCardId'), '金库选卡跳转须支持 cardId 预选');
  assert.ok(stageSrc.includes('store.subscribe'), '切换钱包或轮次时须重新核验');
  assert.ok(stageSrc.includes('if (createdIntentId && !txSubmitted)'), '用户拒签后须取消未签名预登记释放卡槽');
  assert.ok(stageSrc.includes('renderSubmittedOrderBox'), '交易已提交后须进入原单核验');
  assert.ok(stageSrc.includes('q-stake-refresh-avail'), '余额未知须提供明确原因与刷新余额按钮');
  assert.ok(cardsUiSrc.includes('data-qc-step-minus=') && cardsUiSrc.includes('data-qc-step-plus='), '选卡须支持按卡种加减与移除');
  assert.ok(cardsUiSrc.includes('data-qc-stake-reverify'), '待核验原单须提供再次核验原单入口');
  assert.ok(cardsUiSrc.includes('/round?action=stake&cardId='), '金库须携带 cardId 直达本轮参赛');
});

test('Batch 3 · 视觉安全区覆盖、暗夜主题适配与生产总闸/卡开关全关守护', () => {
  const cssSrc = readFileSync(join(appDir, 'css', 'quest.css'), 'utf8');
  const wranglerSrc = readFileSync(join(repoDir, 'worker', 'wrangler.toml'), 'utf8');
  const runtimeCfgSrc = readFileSync(join(jsDir, 'runtime-config.js'), 'utf8');

  // 1) 固定底部按钮覆盖安全区背景 + 滚动最后一项避让 + 底栏避让
  assert.match(cssSrc, /\.q-sheet-body\s*\{[\s\S]*padding:\s*2px 2px 24px;/);
  assert.match(cssSrc, /\.q-sheet-foot\s*\{[\s\S]*background:\s*var\(--q-surface\);[\s\S]*var\(--wv-safe-bottom,\s*0px\)/);
  assert.match(cssSrc, /\.qc-detail-foot\s*\{[\s\S]*background:\s*var\(--q-surface,\s*#ffffff\);[\s\S]*var\(--wv-safe-bottom,\s*0px\)/);
  assert.match(cssSrc, /\.app-main:not\(\.no-tabbar\)\s*\{[\s\S]*104px \+ var\(--wv-safe-bottom/);

  // 2) 暗夜模式与窄屏适配规则
  assert.ok(cssSrc.includes('[data-theme="dark"] .qc-slot-picker'));
  assert.ok(cssSrc.includes('[data-theme="dark"] .qc-detail-sheet'));
  assert.ok(cssSrc.includes('[data-theme="dark"] .qc-tier-tab.is-active'));
  assert.ok(cssSrc.includes('.qc-stage-slot-strip'));

  // 3) 生产四道总闸与四道卡系统开关保持关闭
  assert.match(runtimeCfgSrc, /liveFundsEnabled:\s*false/);
  assert.match(runtimeCfgSrc, /allowedLiveActions:\s*\[\]/);
  for (const flag of [
    'A9_PRESALE_OPEN = "0"',
    'A9_CHEST_OPEN_ENABLED = "0"',
    'A9_BROADCAST_ENABLED = "0"',
    'A9_CARD_MARKET_ENABLED = "0"',
    'A9_CARD_FUSE_ENABLED = "0"',
    'A9_CARD_OFFICIAL_CAP_ENABLED = "0"',
    'A9_CARD_STAKE_ENABLED = "0"',
  ]) {
    assert.ok(wranglerSrc.includes(flag), `worker/wrangler.toml 必须保持 ${flag}`);
  }
});

test('Demo paid chest credits its fixed amount and delivers identified cards to Vault', async () => {
  const { demoBuyChest, demoQuestCardsMine, demoGetAvailableRaw } = await import('./demo-data.js');
  const state = { user: { tonBalance: 3, a9AvailableRaw: '0' }, market: { records: [] } };
  const first = demoBuyChest(state, 'chest_bronze');
  const second = demoBuyChest(state, 'chest_bronze');
  assert.notEqual(first.orderId, second.orderId);
  assert.equal(demoGetAvailableRaw(state.user), 3000n * 1000000000n);
  for (const order of state.market.records) {
    assert.equal(order.cardDeliveryStatus, 'DONE');
    const cards = demoQuestCardsMine().cards.filter((card) => card.sourceRef === order.id);
    assert.equal(cards.filter((card) => card.tier === 'T1').length, 2);
    assert.ok(cards.filter((card) => card.tier === 'T2').length >= 1);
    assert.ok(cards.every((card) => card.tradable && card.status === 'OWNED'));
  }
});
