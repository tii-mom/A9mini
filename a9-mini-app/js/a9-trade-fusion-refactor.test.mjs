/**
 * 交易页「先看卡，再看价」& 合成页「先看成品，再配材料」重构验收测试
 * 覆盖验收标准 1–7 及 P1 阻塞回归：
 * 1. 首屏能买卡（390×844 两列卡架、320×680 单列横卡、售价位于底栏上方、「全部」不画默认行情、1 笔成交仅占一条小票）
 * 2. 三个金额分得清（售价 45 A9 / 入场额度 1,000 A9 / 最近成交 42 A9）
 * 3. 历史价能追到原始记录（同档已确认成交过滤、0/1/2+ 三态、120 笔窗口说明、Demo/Live 标识）
 * 4. 库存和寄售经得住重复操作（100 张同类卡 1 行、双点防重、稀有卡编号可选、提交前复验）
 * 5. 材料不足有路可走（缺料跳转 T1/T2 买卡、返回恢复配方、浏览器返回栈恢复筛选/配方/内容）
 * 6. 合成结果账实相符（Live 余额未知 / 4 A9 / 5 A9 校验、24→14 剩余且成品 +1）
 * 7. 买卡改价锁单复用（45 A9 → 48 A9 拒绝不支付、同意复用同一有效锁单，最多 1 次锁单 1 次钱包调用）
 *
 * 运行单元测试：
 *   node --test a9-mini-app/js/a9-trade-fusion-refactor.test.mjs
 * 运行含双视口截图与交互断言的完整浏览器验收：
 *   A9_CAPTURE_SHOTS=1 A9_CHROMIUM_EXECUTABLE=<chrome> node --test a9-mini-app/js/a9-trade-fusion-refactor.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FUSION_RECIPES } from '../../worker/src/quest-card-engine.mjs';

const APP_DIR = fileURLToPath(new URL('../', import.meta.url));
const ROOT_DIR = fileURLToPath(new URL('../../', import.meta.url));
const ORIGIN = 'https://a9-refactor-fixture.invalid';
const require = createRequire(import.meta.url);

function setupDom(lang = 'zh-CN', mode = 'demo') {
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
    __A9_CONFIG__: { mode, network: 'testnet', apiBase: '', liveFundsEnabled: false, lockMode: false },
    location: { href: `${ORIGIN}/?mode=${mode}#/market?tab=cards`, origin: ORIGIN, pathname: '/', search: `?mode=${mode}`, hash: '#/market?tab=cards' },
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
  return { byId, makeEl };
}

async function waitForCondition(predicate, timeoutMs = 3000, intervalMs = 15) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return Boolean(predicate());
}

test('验收 1 & 3 · 成交散点图三态（0/1/2+）、只取同档已确认成交、120 笔窗口与 Demo 标识', async () => {
  setupDom('zh-CN', 'demo');
  const { renderTradeHistory, getTierConfirmedTrades, getTierMarketSummary } = await import('./quest/trade-history.js');

  const mixedHistory = [
    { listingId: 't2-1', tier: 'T2', askA9Raw: '42000000000', filledAt: 1732900000, status: 'FILLED' },
    { listingId: 't2-open', tier: 'T2', askA9Raw: '45000000000', filledAt: 1732900500, status: 'OPEN' },
    { listingId: 't2-cancel', tier: 'T2', askA9Raw: '39000000000', filledAt: 1732900600, status: 'CANCELLED' },
    { listingId: 't3-1', tier: 'T3', askA9Raw: '380000000000', filledAt: 1732900100, status: 'FILLED' },
    { listingId: 't3-2', tier: 'T3', askA9Raw: '410000000000', filledAt: 1732903700, status: 'COMPLETED' },
  ];

  // 同档过滤：排除 OPEN 和 CANCELLED，不串档
  const t2Trades = getTierConfirmedTrades(mixedHistory, 'T2');
  assert.equal(t2Trades.length, 1);
  assert.equal(t2Trades[0].askA9Raw, '42000000000');

  const t2Summary = getTierMarketSummary(mixedHistory, 'T2', '45000000000');
  assert.equal(t2Summary.count, 1);
  assert.equal(t2Summary.lastFillRaw, '42000000000');
  assert.equal(t2Summary.floorA9Raw, '45000000000');

  // 0 笔：收起绘图区，不含 svg
  const html0 = renderTradeHistory(mixedHistory, 'T1', false, { floorA9Raw: '5000000000' });
  assert.match(html0, /data-qc-hist-state="empty"/);
  assert.match(html0, /当前记录范围内暂无 T1 成交/);
  assert.match(html0, /最近 120 笔全市场成交中，T1 共 0 笔/);
  assert.doesNotMatch(html0, /<svg/);

  // 1 笔：单条成交小票，不含大画布 svg
  const html1 = renderTradeHistory(mixedHistory, 'T2', false, { floorA9Raw: '45000000000' });
  assert.match(html1, /data-qc-hist-state="single"/);
  assert.match(html1, /42 A9/);
  assert.match(html1, /当前最低挂单/);
  assert.match(html1, /45 A9/);
  assert.doesNotMatch(html1, /<svg/);

  // 2 笔及以上：按时间定位散点图 + 可点点位 + 逐笔列表 + Demo 标识
  const html2 = renderTradeHistory(mixedHistory, 'T3', true, { floorA9Raw: '390000000000' });
  assert.match(html2, /data-qc-hist-state="scatter"/);
  assert.match(html2, /<svg/);
  assert.match(html2, /data-qc-trade-idx="0"/);
  assert.match(html2, /data-qc-trade-idx="1"/);
  assert.match(html2, /演示/);
  assert.match(html2, /最近 120 笔全市场成交中，T3 共 2 笔/);
});

test('验收 1 & 2 · 买卡「全部」不画默认行情、普通卡无 #----、三金额标签准确', async () => {
  setupDom('zh-CN', 'demo');
  const { mountQuestCardMarketPanel } = await import('./quest/quest-cards-ui.js');
  const root = {
    innerHTML: '',
    isConnected: true,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  mountQuestCardMarketPanel(root, { navigate: () => {} });
  const ready = await waitForCondition(() => root.innerHTML.includes('id="qc-card-grid"'), 3000);
  assert.equal(ready, true, 'expected #qc-card-grid to render after demo listings load');

  // 「全部」不渲染行情图，#qc-floor-strip 为 hidden，直接展示卡架
  assert.match(root.innerHTML, /id="qc-floor-strip" hidden/);
  assert.match(root.innerHTML, /id="qc-card-grid"/);
  assert.match(root.innerHTML, /售价/);
  assert.match(root.innerHTML, /45 A9/);
  assert.match(root.innerHTML, /入场额度/);
  assert.match(root.innerHTML, /1,000 A9/);
  // 普通卡不显示 #----
  assert.doesNotMatch(root.innerHTML, /#----/);
  // 真实编号 T4/T5 正常显示
  assert.match(root.innerHTML, /#0019/);
  assert.match(root.innerHTML, /#0003/);
  // 不再出现重复占行的整行标题
  assert.doesNotMatch(root.innerHTML, /<h3>冲关卡交易（A9 计价）<\/h3>/);
});

test('验收 4 & 5 & 6 · 100 张同类卡 1 行、合成前余额核验三态与工作台契约', async () => {
  setupDom('zh-CN', 'demo');
  const { groupQuestCardInventory, evaluateFusionFeeBalance } = await import('./quest/quest-cards-ui.js');
  const hundred = Array.from({ length: 100 }, (_, i) => ({
    cardId: `t1_${i}`,
    tier: 'T1',
    sourceKind: 'CHEST',
    tradable: true,
    status: 'OWNED',
  }));
  const grouped = groupQuestCardInventory(hundred);
  assert.equal(grouped.groups.length, 1);
  assert.equal(grouped.groups[0].operableCount, 100);

  // P1-1 纯逻辑三态校验：余额未知 / 9 A9 不足 / 10 A9 足额
  const fee10 = '10000000000';
  assert.deepEqual(evaluateFusionFeeBalance(null, fee10), { ok: false, kind: 'unknown', balanceRaw: null, shortfallRaw: null });
  assert.deepEqual(evaluateFusionFeeBalance({ balanceAvailable: false, a9BalanceRaw: '10000000000' }, fee10), { ok: false, kind: 'unknown', balanceRaw: null, shortfallRaw: null });
  assert.deepEqual(evaluateFusionFeeBalance({ balanceAvailable: true, a9BalanceRaw: '9000000000' }, fee10), { ok: false, kind: 'insufficient', balanceRaw: '9000000000', shortfallRaw: '1000000000' });
  assert.deepEqual(evaluateFusionFeeBalance({ balanceAvailable: true, a9BalanceRaw: '10000000000' }, fee10), { ok: true, kind: 'ok', balanceRaw: '10000000000', shortfallRaw: '0' });

  const uiSrc = await readFile(join(APP_DIR, 'js/quest/quest-cards-ui.js'), 'utf8');
  assert.ok(uiSrc.includes('data-qc-target='), '合成工作台须提供成品选择器');
  assert.ok(uiSrc.includes('data-qc-find-materials='), '材料不足主按钮须跳转补材料');
  assert.ok(uiSrc.includes('本次消耗 ${inputCount} 张，剩余'), '合成确认单须按配方写明消耗与剩余材料');
  assert.ok(uiSrc.includes('合成升级的是单张卡槽可承载的入场额度'), '确认单须解释单槽入场额度升级');
  assert.ok(uiSrc.includes('qc-fuse-goto-vault'), '合成完成后须提供去金库查看');
  assert.ok(uiSrc.includes('qc-detail-conflict'), '挂单状态变化须保留上下文并提示查看同档其他挂单');
});

function loadPlaywrightOrSkip() {
  try {
    return require('playwright');
  } catch {
    try {
      return require(process.env.A9_PLAYWRIGHT_MODULE || join(
        homedir(),
        '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'
      ));
    } catch {
      return null;
    }
  }
}

test('浏览器端到端验收 · 双视口版式、售价在底栏上方、历史栈返回与缺料跳转返回', async (t) => {
  const pw = loadPlaywrightOrSkip();
  if (!pw) {
    t.skip('Playwright unavailable in this environment');
    return;
  }
  const captureShots = process.env.A9_CAPTURE_SHOTS === '1';
  const shotDir = join(ROOT_DIR, 'output/acceptance/ux-trade-fusion-refactor');
  if (captureShots) await mkdir(shotDir, { recursive: true });

  const browser = await pw.chromium.launch({ executablePath: process.env.A9_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());

  async function openViewport({ width, height, lang, theme }) {
    const ctx = await browser.newContext({ viewport: { width, height }, locale: lang });
    await ctx.addInitScript(({ language, themeMode }) => {
      localStorage.setItem('a9_ui_prefs_v1', JSON.stringify({
        settings: { language, themeMode, soundEnabled: false, hapticEnabled: false },
      }));
      window.__A9_CONFIG__ = {
        mode: 'demo', network: 'testnet', apiBase: '', liveFundsEnabled: false,
        lockMode: false, botHandle: 'A9_TestnetBot',
      };
    }, { language: lang, themeMode: theme });
    const page = await ctx.newPage();
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      if (url.pathname === '/') {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: await readFile(join(APP_DIR, 'index.html'), 'utf8') });
      }
      try {
        const body = await readFile(join(APP_DIR, url.pathname));
        const ext = url.pathname.split('.').pop();
        const type = ext === 'js' ? 'text/javascript; charset=utf-8'
          : ext === 'css' ? 'text/css; charset=utf-8'
          : ext === 'jpg' ? 'image/jpeg'
          : ext === 'png' ? 'image/png'
          : 'application/octet-stream';
        return route.fulfill({ contentType: type, body });
      } catch {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: await readFile(join(APP_DIR, 'index.html'), 'utf8') });
      }
    });
    return { ctx, page, errors };
  }

  for (const vp of [
    { name: '390-zh-light', width: 390, height: 844, lang: 'zh-CN', theme: 'light' },
    { name: '320-en-dark', width: 320, height: 680, lang: 'en-US', theme: 'dark' },
  ]) {
    const { ctx, page, errors } = await openViewport(vp);
    await page.goto(`${ORIGIN}/?mode=demo#/market?tab=cards`, { waitUntil: 'load' });
    await page.locator('#qc-card-grid').waitFor();

    // 1. 首屏可见第一张可售卡及其售价，且售价完整位于底栏上方，无水平溢出
    const firstPriceBox = await page.locator('#qc-card-grid .qc-card-item .qc-listing-price').first().boundingBox();
    const tabbarBox = await page.locator('.app-tabbar').boundingBox();
    assert.ok(firstPriceBox && firstPriceBox.y + firstPriceBox.height <= vp.height, `${vp.name}: first card price must be inside viewport`);
    if (tabbarBox) {
      assert.ok(firstPriceBox.y + firstPriceBox.height <= tabbarBox.y, `${vp.name}: first card price bottom (${firstPriceBox.y + firstPriceBox.height}) must be above tabbar top (${tabbarBox.y})`);
    }
    const overflowBuy = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflowBuy <= 1, `${vp.name}: buy page horizontal overflow ${overflowBuy}px`);
    if (captureShots) await page.screenshot({ path: join(shotDir, `${vp.name}-trade-buy.png`) });

    // 独立的双成交样本，按当前卡架容器宽度测量真实 SVG 刻度。
    const ticksFit = await page.evaluate(async () => {
      const { renderTradeHistory } = await import('/js/quest/trade-history.js');
      const sample = [380, 410].map((price, i) => ({
        tier: 'T3', status: 'FILLED', filledAt: 1732900100 + i * 3600,
        askA9Raw: String(price * 1e9),
      }));
      const host = document.createElement('div');
      document.querySelector('#qc-card-grid').before(host);
      try {
        host.innerHTML = renderTradeHistory(sample, 'T3', true);
        const svg = host.querySelector('svg.qc-scatter-svg').getBoundingClientRect();
        const ticks = [...host.querySelectorAll('.qc-scatter-tick')];
        const boxes = ticks.map(el => el.getBoundingClientRect());
        return ticks.length === 3 && ticks.every(el => parseFloat(getComputedStyle(el).fontSize) >= 11)
          && boxes.every((b, i) => b.width > 0 && b.left >= svg.left && b.right <= svg.right
            && (!i || boxes[i - 1].bottom <= b.top));
      } finally {
        host.remove();
      }
    });
    assert.ok(ticksFit, `${vp.name}: trade chart ticks must fit without overlap`);

    // 无挂单但有成交的档位会自动展开，仍须允许用户收起。
    const emptyTier = page.locator('[data-qc-tier="T1"]');
    await emptyTier.focus();
    await page.keyboard.press('Enter');
    const historyToggle = page.locator('[data-qc-toggle-history]');
    await page.locator('#qc-history-drawer').waitFor();
    assert.equal(await emptyTier.evaluate(el => el === document.activeElement), true);
    await historyToggle.focus();
    await page.keyboard.press('Space');
    assert.equal(await historyToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#qc-history-drawer').count(), 0);
    assert.equal(await historyToggle.evaluate(el => el === document.activeElement), true);

    // 2. 用键盘切到 T2，查看摘要并打开详情。
    const tierTwo = page.locator('[data-qc-tier="T2"]');
    await tierTwo.focus();
    await page.keyboard.press('Enter');
    await page.locator('#qc-floor-strip:not([hidden])').waitFor();
    assert.equal(await tierTwo.evaluate(el => el === document.activeElement), true);
    const firstCard = page.locator('#qc-card-grid .qc-card-item').first();
    await firstCard.focus();
    await firstCard.press('Enter');
    await page.locator('#qc-detail-overlay').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'qc-detail-close');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'qc-buy-now');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'qc-detail-close');
    assert.ok(await page.locator('#qc-buy-now').isVisible());
    if (captureShots) await page.screenshot({ path: join(shotDir, `${vp.name}-trade-detail.png`) });
    await page.keyboard.press('Escape');
    assert.equal(await firstCard.evaluate(el => el === document.activeElement), true);

    // 3. 切换到合成页 → 验证成品可见 + 无溢出
    await page.locator('[data-chest-tab="fuse"]').click();
    await page.locator('#qc-fusion-panel .qc-forge-workbench').waitFor();
    assert.doesNotMatch(await page.locator('.qc-forge-fees').innerText(), /GRAM|网络费用|Network fee/i);
    const overflowFuse = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflowFuse <= 1, `${vp.name}: fusion page horizontal overflow ${overflowFuse}px`);
    if (captureShots) await page.screenshot({ path: join(shotDir, `${vp.name}-fusion-workbench.png`) });

    // 4. 切到 T3（3/10 缺料）→ 点补料跳转到 T2 买卡 → 浏览器返回恢复 T3 配方 → 再返回恢复 T2 买卡筛选
    const targetThree = page.locator('[data-qc-target="T3"]');
    await targetThree.focus();
    await page.keyboard.press('Enter');
    assert.equal(await targetThree.evaluate(el => el === document.activeElement), true);
    await page.locator('[data-qc-find-materials="T2"]').click();
    await page.locator('#qc-market-panel').waitFor();
    assert.equal(await page.locator('[data-qc-tier="T2"]').getAttribute('aria-selected'), 'true');
    await page.goBack();
    await page.locator('#qc-fusion-panel .qc-forge-workbench').waitFor();
    assert.equal(await page.locator('[data-qc-target="T3"]').getAttribute('aria-selected'), 'true', `${vp.name}: browser Back must restore T3 recipe`);
    await page.goBack();
    await page.locator('#qc-market-panel #qc-card-grid').waitFor();
    assert.equal(await page.locator('[data-qc-tier="T2"]').getAttribute('aria-selected'), 'true', `${vp.name}: browser Back must restore T2 buy filter`);

    // 5. 返回合成页验证返回按钮恢复配方 + 确认单截图
    await page.locator('[data-chest-tab="fuse"]').click();
    await page.locator('#qc-fusion-panel .qc-forge-workbench').waitFor();
    await page.locator('[data-qc-target="T3"]').click();
    await page.locator('[data-qc-find-materials="T2"]').click();
    await page.locator('#qc-return-fusion-btn').click();
    await page.locator('#qc-fusion-panel').waitFor();
    assert.equal(await page.locator('[data-qc-target="T3"]').getAttribute('aria-selected'), 'true');

    await page.locator('[data-qc-target="T4"]').click();
    assert.match(await page.locator('.qc-forge-workbench').innerText(), /10 × T3[\s\S]*200 A9/);
    await page.locator('[data-qc-target="T5"]').click();
    assert.match(await page.locator('.qc-forge-workbench').innerText(), /10 × T4[\s\S]*1,000 A9/);
    await page.locator('[data-qc-target="T2"]').click();
    await page.locator('[data-qc-fusion-material="tradable"]').click();
    await page.locator('[data-qc-fuse="T1"]').click();
    await page.locator('#qc-fuse-final').waitFor();
    const fusionFees = await page.locator('.modal-sheet .qc-fee-list').innerText();
    assert.match(fusionFees, /5 A9/);
    assert.doesNotMatch(fusionFees, /GRAM|网络费|Network fee/i);
    if (captureShots) await page.screenshot({ path: join(shotDir, `${vp.name}-fusion-confirm.png`) });
    await page.locator('#qc-fuse-final').click();
    await page.locator('#qc-fuse-goto-vault').waitFor();
    await page.locator('#qc-fuse-stay').click();

    await page.evaluate(async () => (await import('/js/demo-data.js')).demoClaimNewbieQuestCards());
    await page.locator('[data-chest-tab="mall"]').click();
    await page.locator('[data-chest-tab="fuse"]').click();
    await page.locator('[data-qc-target="T2"]').click();
    await page.locator('[data-qc-fusion-material="bound"]').click();
    await page.locator('[data-qc-fuse="T1"][data-qc-fuse-bound="1"]').click();
    await page.locator('#qc-fuse-final').click();
    await page.locator('#qc-fuse-goto-vault').waitFor();
    const boundInventory = await page.evaluate(async () => {
      const { cards } = (await import('/js/demo-data.js')).demoQuestCardsMine();
      return {
        whiteCards: cards.filter((card) => card.sourceKind === 'NEWBIE_FREE' && card.status === 'OWNED').length,
        boundT2: cards.filter((card) => card.tier === 'T2' && card.sourceKind === 'FUSION' && !card.tradable && !card.fusable).length,
      };
    });
    assert.deepEqual(boundInventory, { whiteCards: 10, boundT2: 1 });

    assert.deepEqual(errors, [], `${vp.name}: zero page errors expected`);
    await ctx.close();
  }
});

async function withControlledLiveBrowser(t, setupFn, runFn, setupData) {
  const pw = loadPlaywrightOrSkip();
  if (!pw) {
    t.skip('Playwright unavailable in this environment');
    return;
  }
  const browser = await pw.chromium.launch({ executablePath: process.env.A9_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<main id="app"></main><div id="modal-root" class="hidden"></div><div id="toast-container"></div>' });
    }
    if (!url.pathname.startsWith('/js/')) return route.abort();
    return route.fulfill({ path: join(APP_DIR, url.pathname), contentType: 'text/javascript; charset=utf-8' });
  });
  await page.goto(ORIGIN);
  await page.evaluate(setupFn, setupData);
  await runFn(page);
}

test('选卡合并相同规则的来源并保留新人卡限制', async (t) => {
  await withControlledLiveBrowser(t, async () => {
    window.__A9_CONFIG__ = { mode: 'live', network: 'testnet', apiBase: location.origin };
    const wallet = '0:' + '1'.repeat(64);
    const { setWalletSession } = await import('/js/data.js');
    setWalletSession({ walletKey: wallet, walletAddress: wallet, network: '-3' });
    const cards = [
      { cardId: 'chest', tier: 'T1', sourceKind: 'CHEST', tradable: true, status: 'OWNED' },
      { cardId: 'market', tier: 'T1', sourceKind: 'MARKET', tradable: true, status: 'OWNED' },
      { cardId: 'newbie-a', tier: 'T1', sourceKind: 'NEWBIE_FREE', tradable: false, status: 'OWNED' },
      { cardId: 'newbie-b', tier: 'T1', sourceKind: 'NEWBIE_FREE', tradable: false, status: 'OWNED' },
    ];
    window.fetch = async () => Response.json({ ok: true, data: { cards }, ts: Date.now() });
    const { mountStakeCardSlots } = await import('/js/quest/quest-cards-ui.js');
    mountStakeCardSlots(document.querySelector('#app'), {
      roundId: 3,
      onSlotsChanged: ({ slots }) => { window.selectedCards = slots.map(card => card.cardId); },
    });
  }, async (page) => {
    const tradable = page.locator('[data-qc-group-key="T1|TRADABLE|OWNED"]');
    const newbie = page.locator('[data-qc-group-key="T1|NEWBIE_FREE|OWNED"]');
    await tradable.waitFor();
    assert.equal(await tradable.count(), 1);
    assert.match(await tradable.innerText(), /可选 2 张/);
    assert.doesNotMatch(await tradable.innerText(), /宝箱掉落|参赛需自备/);
    await tradable.locator('[data-qc-step-plus]').click();
    await tradable.locator('[data-qc-step-plus]').click();
    await newbie.locator('[data-qc-step-plus]').click();
    assert.deepEqual(await page.evaluate(() => window.selectedCards), ['chest', 'market', 'newbie-a']);
    assert.equal(await newbie.locator('[data-qc-step-plus]').isDisabled(), true);
    await tradable.locator('[data-qc-step-minus]').click();
    assert.deepEqual(await page.evaluate(() => window.selectedCards), ['chest', 'newbie-a']);
    assert.equal(await newbie.locator('[data-qc-step-plus]').isDisabled(), true);
    assert.equal(await tradable.locator('img').getAttribute('src'), 'assets/quest-cards/t1-white.jpg');
    await page.locator('#qc-hand-clear').click();
    assert.deepEqual(await page.evaluate(() => window.selectedCards), []);
    assert.equal(await tradable.locator('[data-qc-step-plus]').isEnabled(), true);
    assert.equal(await newbie.locator('[data-qc-step-plus]').isEnabled(), true);
  });
});

test('Live 阻塞回归 P1-1 · 合成前核对 A9 余额（未知 / 4 A9 / 5 A9）与 24→14 且成品 +1 实测', async (t) => {
  await withControlledLiveBrowser(t, async (fusionRecipes) => {
    window.__A9_CONFIG__ = { mode: 'live', network: 'testnet', apiBase: location.origin, liveFundsEnabled: true };
    const { store } = await import('/js/store.js');
    const { tonConnect } = await import('/js/tonconnect.js');
    const wallet = '0:' + '1'.repeat(64);
    const { setWalletSession } = await import('/js/data.js');
    setWalletSession({ walletKey: wallet, walletAddress: wallet, network: '-3' });
    const jettonWallet = '0:' + '2'.repeat(64);
    const teamWallet = '0:' + '3'.repeat(64);

    // 真实从 24 张合格 T1 开始，初始 0 张 T2
    const initialCards = Array.from({ length: 24 }, (_, i) => ({
      cardId: `live_t1_${i + 1}`,
      tier: 'T1',
      faceValueRaw: '100000000000',
      sourceKind: 'CHEST',
      tradable: true,
      fusable: true,
      status: 'OWNED',
    }));

    const fx = {
      cards: initialCards,
      balanceAvailable: false,
      a9BalanceRaw: null,
      paymentIntentCalls: 0,
      walletCalls: 0,
      confirmBeforeSignCalls: 0,
      confirmIntentCalls: 0,
    };
    window.fx = fx;

    store.update((s) => {
      s.user.connected = true;
      s.user.address = wallet;
      Object.assign(s.round, {
        currentRound: 9,
        protocolConfig: {
          questCards: { enabled: true, fuseEnabled: true, marketEnabled: true, teamWalletAddress: teamWallet, fusionRecipes },
        },
      });
    });

    tonConnect.confirmBeforeSign = async () => { fx.confirmBeforeSignCalls += 1; return true; };
    tonConnect.sendA9FusionFeeTransfer = async () => { fx.walletCalls += 1; return { txHash: null, boc: 'ok' }; };

    window.fetch = async (input, options) => {
      const url = new URL(input, location.href);
      const path = url.pathname;
      const payload = options?.body ? JSON.parse(options.body) : null;
      const ok = (data) => Response.json({ ok: true, data, ts: Date.now() });

      if (path.startsWith('/api/user/')) {
        return ok({
          balanceAvailable: fx.balanceAvailable,
          a9BalanceRaw: fx.a9BalanceRaw,
          jettonWallet,
          ticketsAvailable: true,
          tickets: [],
        });
      }
      if (path === '/api/cards/mine') {
        const ownedT1 = fx.cards.filter((c) => c.tier === 'T1' && c.status === 'OWNED').length;
        const ownedT2 = fx.cards.filter((c) => c.tier === 'T2' && c.status === 'OWNED').length;
        return ok({
          cards: fx.cards,
          summaryByTier: { T1: { owned: ownedT1 }, T2: { owned: ownedT2 } },
        });
      }
      if (path === '/api/cards/payment-intents' && (!options?.method || options.method === 'GET')) {
        return ok({ items: [] });
      }
      if (path === '/api/cards/payment-intents' && options?.method === 'POST') {
        fx.paymentIntentCalls += 1;
        fx.pendingCards = payload.cardIds;
        return ok({
          intentId: `pi_${fx.paymentIntentCalls}`,
          recipient: teamWallet,
          tier: 'T1',
          requiredCount: fusionRecipes.T1.requiredCount,
          recipeVersion: fusionRecipes.T1.recipeVersion,
          amountRaw: fusionRecipes.T1.feeA9Raw,
          memo: `fuse:pi_${fx.paymentIntentCalls}`,
          expiresAt: Math.floor(Date.now() / 1000) + 180,
          cardIds: payload.cardIds,
        });
      }
      if (path.startsWith('/api/cards/payment-intents/') && path.endsWith('/confirm')) {
        fx.confirmIntentCalls += 1;
        // 只消耗下单时选中的 10 张，确认后产出 1 张 T2。
        let burned = 0;
        for (const c of fx.cards) {
          if (c.tier === 'T1' && c.status === 'OWNED' && fx.pendingCards.includes(c.cardId)) {
            c.status = 'CONSUMED';
            burned += 1;
          }
        }
        const outCard = {
          cardId: `live_t2_${fx.confirmIntentCalls}`,
          tier: 'T2',
          faceValueRaw: '1000000000000',
          sourceKind: 'FUSION',
          tradable: true,
          fusable: true,
          status: 'OWNED',
        };
        fx.cards.push(outCard);
        return ok({ outputCard: outCard, burnedCount: burned });
      }
      return ok({});
    };

    const { mountQuestCardFusionPanel } = await import('/js/quest/quest-cards-ui.js');
    mountQuestCardFusionPanel(document.querySelector('#app'), { navigate: () => {} });
  }, async (page) => {
    // 1) 余额未知：显示“重新读取”，创建付款单与调用钱包次数均为 0
    await page.locator('#qc-fusion-retry').waitFor();
    assert.match(await page.locator('#qc-fusion-retry').innerText(), /重新读取/);
    assert.equal(await page.locator('[data-qc-fuse="T1"]').count(), 0);
    assert.deepEqual(await page.evaluate(() => ({
      pi: window.fx.paymentIntentCalls,
      wallet: window.fx.walletCalls,
      confirm: window.fx.confirmBeforeSignCalls,
    })), { pi: 0, wallet: 0, confirm: 0 });

    // 2) 余额 4 A9（需求 5 A9）：显示还差 1 A9，建单与钱包调用均为 0。
    await page.evaluate(() => {
      window.fx.balanceAvailable = true;
      window.fx.a9BalanceRaw = '4000000000';
    });
    await page.locator('#qc-fusion-retry').click();
    await page.locator('#qc-fusion-fee-shortfall').waitFor();
    assert.match(await page.locator('#qc-fusion-fee-shortfall').innerText(), /还差 1 A9/);
    assert.equal(await page.locator('#qc-fusion-fee-shortfall').isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => ({
      pi: window.fx.paymentIntentCalls,
      wallet: window.fx.walletCalls,
      confirm: window.fx.confirmBeforeSignCalls,
    })), { pi: 0, wallet: 0, confirm: 0 });

    // 3) 余额 5 A9 时，支付一次并从 24 张 T1 中消耗 10 张。
    await page.evaluate(async () => {
      window.fx.a9BalanceRaw = '5000000000';
      const { mountQuestCardFusionPanel } = await import('/js/quest/quest-cards-ui.js');
      mountQuestCardFusionPanel(document.querySelector('#app'), { navigate: () => {} });
    });
    await page.locator('[data-qc-fuse="T1"]').waitFor();
    assert.match(await page.locator('#qc-forge-eligible-count').innerText(), /24 \/ 10/);
    await page.locator('[data-qc-fuse="T1"]').click();
    await page.locator('#qc-fuse-final').waitFor();
    assert.match(await page.locator('#modal-root').innerText(), /剩余 14 张/);
    await page.locator('#qc-fuse-final').click();
    await page.locator('#qc-fuse-goto-vault').waitFor();
    await page.locator('#qc-fuse-stay').click();

    // 只有一次建单、签名与核验，T1 剩 14 张，T2 增加 1 张。
    assert.match(await page.locator('#qc-forge-eligible-count').innerText(), /14 \/ 10/);
    assert.match(await page.locator('[data-qc-target="T3"]').innerText(), /1\/10/);
    assert.deepEqual(await page.evaluate(() => ({
      pi: window.fx.paymentIntentCalls,
      wallet: window.fx.walletCalls,
      confirmIntent: window.fx.confirmIntentCalls,
      t1Owned: window.fx.cards.filter((c) => c.tier === 'T1' && c.status === 'OWNED').length,
      t2Owned: window.fx.cards.filter((c) => c.tier === 'T2' && c.status === 'OWNED').length,
      distinctInputs: new Set(window.fx.pendingCards).size,
    })), { pi: 1, wallet: 1, confirmIntent: 1, t1Owned: 14, t2Owned: 1, distinctInputs: 10 });

    // 4) 确认单打开后余额降为 4 A9，仍拦截新增付款单和钱包调用。
    await page.locator('[data-qc-fuse="T1"]').click();
    await page.locator('#qc-fuse-final').waitFor();
    await page.evaluate(async () => {
      const { tonConnect } = await import('/js/tonconnect.js');
      tonConnect.confirmBeforeSign = async () => {
        window.fx.confirmBeforeSignCalls += 1;
        window.fx.a9BalanceRaw = '4000000000';
        return true;
      };
    });
    await page.locator('#qc-fuse-final').click();
    await page.locator('#qc-fusion-fee-shortfall').waitFor();
    assert.deepEqual(await page.evaluate(() => ({
      confirm: window.fx.confirmBeforeSignCalls,
      pi: window.fx.paymentIntentCalls,
      wallet: window.fx.walletCalls,
    })), { confirm: 2, pi: 1, wallet: 1 });
  }, FUSION_RECIPES);
});

test('Live 阻塞回归 P1-2 · 买卡改价（45 A9 → 48 A9）拒付不发交易、同意复用同一有效锁单', async (t) => {
  await withControlledLiveBrowser(t, async () => {
    window.__A9_CONFIG__ = { mode: 'live', network: 'testnet', apiBase: location.origin, liveFundsEnabled: true };
    const { store } = await import('/js/store.js');
    const { tonConnect } = await import('/js/tonconnect.js');
    const wallet = '0:' + '1'.repeat(64);
    const { setWalletSession } = await import('/js/data.js');
    setWalletSession({ walletKey: wallet, walletAddress: wallet, network: '-3' });
    const jettonWallet = '0:' + '2'.repeat(64);
    const sellerWallet = '0:' + '4'.repeat(64);
    const teamWallet = '0:' + '3'.repeat(64);

    const fx = {
      status: 'OPEN',
      displayedAskRaw: '45000000000',
      serverNewAskRaw: '48000000000',
      lockCalls: 0,
      prepareCalls: 0,
      walletCalls: 0,
      confirmCalls: 0,
      lastWalletAmountRaw: null,
    };
    window.fx = fx;

    store.update((s) => {
      s.user.connected = true;
      s.user.address = wallet;
      Object.assign(s.round, {
        currentRound: 9,
        protocolConfig: {
          questCards: { enabled: true, marketEnabled: true, teamWalletAddress: teamWallet },
        },
      });
    });

    tonConnect.confirmBeforeSign = async () => true;
    tonConnect.sendDualA9MarketTransfer = async (args) => {
      fx.walletCalls += 1;
      fx.lastWalletAmountRaw = (BigInt(args.sellerA9Raw) + BigInt(args.teamFeeA9Raw)).toString();
      return { txHash: null, boc: 'ok' };
    };

    window.fetch = async (input, options) => {
      const path = new URL(input, location.href).pathname;
      const ok = (data) => Response.json({ ok: true, data, ts: Date.now() });

      if (path.startsWith('/api/user/')) {
        return ok({ balanceAvailable: true, a9BalanceRaw: '100000000000', jettonWallet, ticketsAvailable: true, tickets: [] });
      }
      if (path === '/api/market/listings') {
        return ok({
          items: fx.status === 'FILLED' ? [] : [{
            listingId: 'l_price_chg',
            tier: 'T2',
            status: 'OPEN',
            askA9Raw: fx.displayedAskRaw,
            feeBps: 400,
            sourceKind: 'CHEST',
          }],
          floorByTier: { T2: { floorA9Raw: fx.displayedAskRaw } },
          tradeHistory: [],
          teamWalletAddress: teamWallet,
        });
      }
      if (path === '/api/market/listings/l_price_chg/lock') {
        fx.lockCalls += 1;
        // 严格模拟服务端 worker/src/quest-card-engine.mjs:1105 要求 status === 'OPEN'
        if (fx.status !== 'OPEN') {
          return Response.json({ ok: false, error: { code: 'LISTING_UNAVAILABLE', message: '挂单已被锁定或售出' } }, { status: 409 });
        }
        fx.status = 'LOCKED';
        return ok({
          listing: { listingId: 'l_price_chg', tier: 'T2', status: 'LOCKED', askA9Raw: fx.serverNewAskRaw, feeBps: 400 },
          dualTransferPlan: {
            memo: 'buy-order-48',
            sellerTransfer: { to: sellerWallet, a9AmountRaw: '46080000000' },
            teamFeeTransfer: { to: teamWallet, a9AmountRaw: '1920000000' },
          },
        });
      }
      if (path === '/api/market/listings/l_price_chg/payment-prepare') {
        fx.prepareCalls += 1;
        return ok({ expiresAt: Math.floor(Date.now() / 1000) + 120 });
      }
      if (path === '/api/market/listings/l_price_chg/confirm') {
        fx.confirmCalls += 1;
        fx.status = 'FILLED';
        return ok({ listing: { listingId: 'l_price_chg', status: 'FILLED' } });
      }
      return ok({});
    };

    const { mountQuestCardMarketPanel } = await import('/js/quest/quest-cards-ui.js');
    mountQuestCardMarketPanel(document.querySelector('#app'), { navigate: () => {} });
  }, async (page) => {
    // 场景 A：看到 45 A9 → 卖家改到 48 A9 → 买家点击 → 看到新价后拒绝（不能发起支付）
    await page.locator('[data-qc-detail="l_price_chg"]').waitFor();
    await page.locator('[data-qc-detail="l_price_chg"]').click();
    assert.match(await page.locator('#qc-buy-now').innerText(), /45 A9/);
    await page.locator('#qc-buy-now').click();
    await page.locator('#qc-detail-conflict').waitFor();
    assert.match(await page.locator('#qc-detail-conflict').innerText(), /48 A9/);
    assert.match(await page.locator('#qc-buy-now').innerText(), /同意新价并购买 · 48 A9/);
    await page.locator('#qc-decline-new-price').click();
    await page.locator('#qc-detail-overlay').waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => ({
      lock: window.fx.lockCalls,
      prepare: window.fx.prepareCalls,
      wallet: window.fx.walletCalls,
      confirm: window.fx.confirmCalls,
    })), { lock: 1, prepare: 0, wallet: 0, confirm: 0 });

    // 场景 B：重置后再次复现 45 A9 → 48 A9 → 买家看到新价并同意 → 复用同一有效锁单完成支付（1 次锁单、1 次钱包调用）
    await page.evaluate(() => {
      window.fx.status = 'OPEN';
      window.fx.lockCalls = 0;
      window.fx.prepareCalls = 0;
      window.fx.walletCalls = 0;
      window.fx.confirmCalls = 0;
    });
    await page.locator('[data-qc-detail="l_price_chg"]').click();
    await page.locator('#qc-buy-now').click();
    await page.locator('#qc-detail-conflict').waitFor();
    assert.match(await page.locator('#qc-buy-now').innerText(), /同意新价并购买 · 48 A9/);
    await page.locator('#qc-buy-now').click();
    await page.waitForFunction(() => window.fx.confirmCalls === 1);
    assert.deepEqual(await page.evaluate(() => ({
      lock: window.fx.lockCalls,
      prepare: window.fx.prepareCalls,
      wallet: window.fx.walletCalls,
      confirm: window.fx.confirmCalls,
      paidRaw: window.fx.lastWalletAmountRaw,
    })), { lock: 1, prepare: 1, wallet: 1, confirm: 1, paidRaw: '48000000000' });
  });
});

test('Live 买卡拒绝不完整或金额不一致的锁单，并精确校验大整数', async (t) => {
  await withControlledLiveBrowser(t, async () => {
    window.__A9_CONFIG__ = { mode: 'live', network: 'testnet', apiBase: location.origin, liveFundsEnabled: true };
    const { store } = await import('/js/store.js');
    const { setWalletSession } = await import('/js/data.js');
    const { tonConnect } = await import('/js/tonconnect.js');
    const { mountQuestCardMarketPanel } = await import('/js/quest/quest-cards-ui.js');
    const wallet = '0:' + '1'.repeat(64);
    const teamWallet = '0:' + '3'.repeat(64);
    const ask = '10000000000000000000000000001';
    const fx = window.fx = { mode: '', lock: 0, portfolio: 0, review: 0, prepare: 0, wallet: 0, confirm: 0, paid: null };
    setWalletSession({ walletKey: wallet, walletAddress: wallet, network: '-3' });
    store.update(s => {
      s.user.connected = true;
      s.user.address = wallet;
      Object.assign(s.round, { currentRound: 9, protocolConfig: { questCards: { enabled: true, marketEnabled: true, teamWalletAddress: teamWallet } } });
    });
    tonConnect.confirmBeforeSign = async spec => { fx.review += 1; fx.lastReview = spec; return fx.mode !== 'zero-fee'; };
    tonConnect.sendDualA9MarketTransfer = async args => {
      fx.wallet += 1;
      fx.paid = (BigInt(args.sellerA9Raw) + BigInt(args.teamFeeA9Raw)).toString();
      return { txHash: null, boc: 'ok' };
    };
    window.fetch = async input => {
      const path = new URL(input, location.href).pathname;
      const ok = data => Response.json({ ok: true, data, ts: Date.now() });
      if (path.startsWith('/api/user/')) { fx.portfolio += 1; return ok({ jettonWallet: '0:' + '2'.repeat(64) }); }
      if (path === '/api/market/listings') return ok({ items: [{ listingId: 'large', tier: 'T2', status: 'OPEN', askA9Raw: ask, feeBps: 400 }], floorByTier: {}, tradeHistory: [], teamWalletAddress: teamWallet });
      if (path === '/api/market/listings/large/lock') {
        fx.lock += 1;
        const result = {
          listing: { listingId: 'large', tier: 'T2', status: 'LOCKED', askA9Raw: ask, feeBps: 400 },
          dualTransferPlan: { memo: 'large-order', sellerTransfer: { to: '0:' + '4'.repeat(64), a9AmountRaw: '9600000000000000000000000000' }, teamFeeTransfer: { to: teamWallet, a9AmountRaw: '400000000000000000000000001' } },
        };
        if (fx.mode === 'missing-price') delete result.listing.askA9Raw;
        if (fx.mode === 'missing-seller') delete result.dualTransferPlan.sellerTransfer.a9AmountRaw;
        if (fx.mode === 'missing-fee') delete result.dualTransferPlan.teamFeeTransfer.a9AmountRaw;
        if (fx.mode === 'mismatch') result.dualTransferPlan.teamFeeTransfer.a9AmountRaw = '400000000000000000000000000';
        if (fx.mode === 'unsafe-number') result.listing.askA9Raw = Number(ask);
        if (fx.mode === 'negative') result.dualTransferPlan.sellerTransfer.a9AmountRaw = '-1';
        if (fx.mode === 'decimal') result.dualTransferPlan.teamFeeTransfer.a9AmountRaw = '0.5';
        if (fx.mode === 'zero-fee') {
          result.listing.feeBps = 0;
          result.dualTransferPlan.sellerTransfer.a9AmountRaw = ask;
          result.dualTransferPlan.teamFeeTransfer.a9AmountRaw = '0';
        }
        return ok(result);
      }
      if (path === '/api/market/listings/large/payment-prepare') { fx.prepare += 1; return ok({ expiresAt: Math.floor(Date.now() / 1000) + 120 }); }
      if (path === '/api/market/listings/large/confirm') { fx.confirm += 1; return ok({ listing: { listingId: 'large', status: 'FILLED' } }); }
      return ok({ items: [] });
    };
    fx.open = mode => { fx.mode = mode; mountQuestCardMarketPanel(document.querySelector('#app')); };
  }, async page => {
    for (const mode of ['missing-price', 'missing-seller', 'missing-fee', 'mismatch', 'unsafe-number', 'negative', 'decimal']) {
      await page.evaluate(value => window.fx.open(value), mode);
      await page.locator('[data-qc-detail="large"]').click();
      await page.locator('#qc-buy-now').click();
      await page.locator('#qc-detail-conflict').waitFor();
      assert.match(await page.locator('#qc-detail-conflict').innerText(), /锁单信息异常.*锁单.*超时/s);
      assert.equal(await page.locator('#qc-buy-now').isDisabled(), true);
      assert.deepEqual(await page.evaluate(() => ({ portfolio: window.fx.portfolio, review: window.fx.review, prepare: window.fx.prepare, wallet: window.fx.wallet, confirm: window.fx.confirm })),
        { portfolio: 0, review: 0, prepare: 0, wallet: 0, confirm: 0 });
    }
    await page.evaluate(() => window.fx.open('zero-fee'));
    await page.locator('[data-qc-detail="large"]').click();
    await page.locator('#qc-buy-now').click();
    await page.waitForFunction(() => window.fx.review === 1);
    assert.match(await page.evaluate(() => window.fx.lastReview.principalText), /100%/);
    assert.match(await page.evaluate(() => window.fx.lastReview.gasText), /0%/);
    assert.deepEqual(await page.evaluate(() => ({ prepare: window.fx.prepare, wallet: window.fx.wallet })), { prepare: 0, wallet: 0 });
    await page.evaluate(() => window.fx.open('valid'));
    await page.locator('[data-qc-detail="large"]').click();
    await page.locator('#qc-buy-now').click();
    await page.waitForFunction(() => window.fx.confirm === 1);
    assert.deepEqual(await page.evaluate(() => ({ lock: window.fx.lock, review: window.fx.review, prepare: window.fx.prepare, wallet: window.fx.wallet, paid: window.fx.paid })),
      { lock: 9, review: 2, prepare: 1, wallet: 1, paid: '10000000000000000000000000001' });
  });
});

test('访客、未验证、读取失败与成功的空仓位在市场和合成使用各自的提示', async (t) => {
  await withControlledLiveBrowser(t, async (fusionRecipes) => {
    window.__A9_CONFIG__ = { mode: 'live', network: 'testnet', apiBase: location.origin };
    const { store } = await import('/js/store.js');
    const { setWalletSession } = await import('/js/data.js');
    const { mountQuestCardMarketPanel, mountQuestCardFusionPanel } = await import('/js/quest/quest-cards-ui.js');
    const fx = window.fx = { paths: [], orderError: true };
    store.update(s => { s.round.protocolConfig = { questCards: { fusionRecipes } }; });
    fx.connected = () => store.update(s => {
      s.user.connected = true;
      s.user.address = '0:' + '1'.repeat(64);
    });
    fx.verify = () => setWalletSession({ walletKey: store.state.user.address, walletAddress: store.state.user.address, network: '-3' });
    window.fetch = async (input) => {
      const path = new URL(input, location.href).pathname;
      fx.paths.push(path);
      if (path === '/api/market/orders/mine' && fx.orderError) {
        return Response.json({ ok: false, error: { code: 'NETWORK' } }, { status: 503 });
      }
      const data = path === '/api/cards/mine' ? { cards: [] } : { items: [] };
      return Response.json({ ok: true, data, ts: Date.now() });
    };
    fx.open = (tab) => {
      const target = document.createElement('div');
      document.querySelector('#app').replaceChildren(target);
      if (tab === 'fuse') mountQuestCardFusionPanel(target);
      else mountQuestCardMarketPanel(target, { initialTradeTab: tab });
    };
    fx.open('list');
  }, async (page) => {
    assert.equal(await page.locator('[data-qc-wallet]').innerText(), '连接钱包');
    assert.equal(await page.locator('#qc-sell-counts').count(), 0);
    await page.locator('[data-qc-trade-tab="orders"]').click();
    assert.doesNotMatch(await page.locator('#qc-market-panel').innerText(), /暂无订单/);
    await page.evaluate(() => { window.fx.connected(); window.fx.open('fuse'); });
    assert.equal(await page.locator('[data-qc-wallet]').innerText(), '验证钱包');
    assert.ok(!(await page.evaluate(() => window.fx.paths.includes('/api/cards/supply-transparency'))), 'the shared market shell owns the supply request');
    assert.deepEqual(await page.locator('[data-qc-target] small').allTextContents(), Array(4).fill('—/10'));
    assert.deepEqual(await page.evaluate(() => window.fx.paths.filter(path =>
      ['/api/cards/mine', '/api/cards/payment-intents', '/api/market/orders/mine'].includes(path))), []);
    await page.evaluate(() => { window.fx.verify(); window.fx.open('orders'); });
    await page.locator('#qc-market-error-retry').waitFor();
    assert.doesNotMatch(await page.locator('#qc-market-panel').innerText(), /暂无订单/);
    await page.evaluate(() => { window.fx.orderError = false; });
    await page.locator('#qc-market-error-retry').click();
    await page.getByText('当前筛选下暂无订单。').waitFor();
    await page.locator('[data-qc-trade-tab="list"]').click();
    await page.locator('#qc-sell-counts').waitFor();
    assert.deepEqual(await page.locator('#qc-sell-counts b').allTextContents(), ['0', '0', '0', '0']);
    await page.evaluate(() => window.fx.open('fuse'));
    await page.waitForFunction(() => document.querySelector('[data-qc-target] small')?.textContent === '0/10');
    assert.deepEqual(await page.locator('[data-qc-target] small').allTextContents(), Array(4).fill('0/10'));
    assert.equal(await page.locator('#toast-container').innerText(), '');
  }, FUSION_RECIPES);
});

test('买卡分页保留已加载挂单，切档时忽略旧请求', async (t) => {
  await withControlledLiveBrowser(t, async () => {
    window.__A9_CONFIG__ = { mode: 'live', network: 'testnet', apiBase: location.origin };
    const fx = window.fx = { requests: [], failMore: true, release: null };
    const item = (listingId, tier, price) => ({ listingId, tier, status: 'OPEN', askA9Raw: price, createdAt: 1 });
    window.fetch = async (input) => {
      const url = new URL(input, location.href);
      const ok = data => Response.json({ ok: true, data, ts: Date.now() });
      if (url.pathname !== '/api/market/listings') return ok({});
      const tier = url.searchParams.get('tier');
      const cursor = url.searchParams.get('cursor');
      fx.requests.push({ tier, cursor });
      if (tier === 'T2') return ok({ items: [item('tier-two', 'T2', '3000000000')], nextCursor: null, floorByTier: {}, tradeHistory: [] });
      if (cursor === 'second') {
        await new Promise(resolve => { fx.release = resolve; });
        return ok({ items: [item('stale', 'T1', '4000000000')], nextCursor: null, floorByTier: {}, tradeHistory: [] });
      }
      if (cursor === 'first') {
        if (fx.failMore) {
          fx.failMore = false;
          return Response.json({ ok: false, error: { code: 'UNAVAILABLE' } }, { status: 503 });
        }
        return ok({ items: [item('first', 'T1', '1000000000'), item('second', 'T1', '2000000000')], nextCursor: 'second', floorByTier: {}, tradeHistory: [] });
      }
      return ok({ items: [item('first', 'T1', '1000000000')], nextCursor: 'first', floorByTier: {}, tradeHistory: [] });
    };
    const { mountQuestCardMarketPanel } = await import('/js/quest/quest-cards-ui.js');
    mountQuestCardMarketPanel(document.querySelector('#app'));
  }, async (page) => {
    await page.locator('[data-qc-detail="first"]').waitFor();
    assert.match(await page.locator('#qc-market-panel').innerText(), /排序范围为已加载挂单/);
    await page.locator('#qc-more-listings').click();
    await page.waitForFunction(() => document.querySelector('#qc-more-listings') && !document.querySelector('#qc-more-listings').disabled);
    assert.equal(await page.locator('[data-qc-detail="first"]').count(), 1);
    await page.locator('#qc-more-listings').click();
    await page.locator('[data-qc-detail="second"]').waitFor();
    assert.equal(await page.locator('[data-qc-detail="first"]').count(), 1);
    await page.locator('#qc-more-listings').click();
    await page.waitForFunction(() => typeof window.fx.release === 'function');
    await page.locator('[data-qc-tier="T2"]').click();
    await page.locator('[data-qc-detail="tier-two"]').waitFor();
    await page.evaluate(() => window.fx.release());
    await page.waitForTimeout(50);
    assert.equal(await page.locator('[data-qc-detail="stale"]').count(), 0);
    assert.equal(await page.locator('[data-qc-detail="first"]').count(), 0);
    assert.ok((await page.evaluate(() => window.fx.requests)).some(request => request.tier === 'T2'));
  });
});

test('卖卡与订单的分页空态提示还有未加载记录', async (t) => {
  await withControlledLiveBrowser(t, async () => {
    window.__A9_CONFIG__ = { mode: 'live', network: 'testnet', apiBase: location.origin };
    const { store } = await import('/js/store.js');
    const { setWalletSession } = await import('/js/data.js');
    const { mountQuestCardMarketPanel } = await import('/js/quest/quest-cards-ui.js');
    const wallet = '0:' + '1'.repeat(64);
    store.update(s => { s.user.connected = true; s.user.address = wallet; });
    setWalletSession({ walletKey: wallet, walletAddress: wallet, network: '-3' });
    window.fetch = async (input) => {
      const url = new URL(input, location.href);
      let data = {};
      if (url.pathname === '/api/cards/mine') data = { cards: [] };
      if (url.pathname === '/api/market/listings') data = { items: [] };
      if (url.pathname === '/api/market/orders/mine') {
        data = url.searchParams.get('offset') === '50'
          ? { items: [{ listingId: 'seller', tier: 'T2', role: 'seller', status: 'OPEN', askA9Raw: '1000000000' }], nextOffset: null }
          : { items: [{ listingId: 'buyer', tier: 'T1', role: 'buyer', status: 'FILLED', askA9Raw: '1000000000' }], nextOffset: 50 };
      }
      return Response.json({ ok: true, data, ts: Date.now() });
    };
    window.openMarket = tab => {
      const target = document.createElement('div');
      document.querySelector('#app').replaceChildren(target);
      mountQuestCardMarketPanel(target, { initialTradeTab: tab });
    };
    window.openMarket('list');
  }, async (page) => {
    await page.getByText('已加载的记录中没有寄售，加载更多可继续查看。').waitFor();
    await page.locator('#qc-more-orders').click();
    await page.locator('[data-seller-listing-id="seller"]').waitFor();
    await page.evaluate(() => window.openMarket('orders'));
    await page.locator('[data-qc-order-role="seller"]').click();
    await page.getByText('已加载的记录中暂无此类订单，加载更多可继续查看。').waitFor();
    assert.equal(await page.locator('[data-qc-order-role="seller"]').getAttribute('aria-selected'), 'true');
    await page.locator('#qc-more-orders').click();
    await page.locator('[data-order-id="seller"]').waitFor();
  });
});
