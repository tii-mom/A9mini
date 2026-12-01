#!/usr/bin/env node
// 官网真实浏览器验收（Playwright + Chromium）。
//
// 覆盖：四大功能页、历史深链、只读动作无副作用、双语文案、明暗主题、五档视口的水平溢出、
// 控制台错误与失败请求、弹层键盘行为、会话失效后的私有视图清理。
//
// 运行：
//   NODE_PATH=<playwright node_modules> node scripts/ui-check.mjs
// 输出：<repo>/output/playwright/official-web/*.png + summary.json
import { spawn } from 'node:child_process';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(HERE, '..');
const OUT = path.resolve(SITE, '..', 'output/playwright/official-web');
const PORT = 4187;
const BASE = `http://127.0.0.1:${PORT}`;

const results = [];
let failures = 0;

function record(name, passed, detail = '') {
  results.push({ name, passed, detail });
  if (!passed) failures += 1;
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function waitForServer(url, attempts = 60) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const server = spawn(process.execPath, [path.join(SITE, 'scripts/dev-server.mjs'), '--port', String(PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));

  const ready = await waitForServer(`${BASE}/api/config`);
  if (!ready) throw new Error(`dev server did not start:\n${logs.join('')}`);

  // 优先用本机已安装的 Chrome（channel），避免与 Playwright 缓存里的浏览器版本不一致。
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome' });
  } catch {
    browser = await chromium.launch();
  }
  try {
    await runChecks(browser);
  } finally {
    await browser.close();
    server.kill('SIGTERM');
  }

  await writeFile(path.join(OUT, 'summary.json'), JSON.stringify({ failures, results }, null, 2));
  console.log(`\n${results.length - failures}/${results.length} checks passed → ${OUT}`);
  if (failures) process.exitCode = 1;
}

async function newPage(browser, viewport, { session = false } = {}) {
  const context = await browser.newContext({ viewport, locale: 'zh-CN' });
  if (session) {
    await context.addCookies([{ name: 'a9_fixture_session', value: '1', url: BASE }]);
  }
  const page = await context.newPage();
  const consoleErrors = [];
  const failedRequests = [];
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => consoleErrors.push(String(err)));
  page.on('requestfailed', (req) => failedRequests.push(`${req.method()} ${req.url()}`));
  page.on('response', (res) => { if (res.status() >= 400) failedRequests.push(`${res.status()} ${res.url()}`); });
  return { context, page, consoleErrors, failedRequests };
}

async function apiCalls(page) {
  return page.evaluate(async () => {
    const res = await fetch('/api/_fixture/calls', { cache: 'no-store' });
    const body = await res.json();
    return body.data;
  });
}

function noHorizontalOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
}


async function gotoRoute(page, hash, marker) {
  await page.goto(`${BASE}/${hash}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(
    (m) => (document.querySelector('#a9-view')?.innerText || '').includes(m),
    marker,
    { timeout: 15000 },
  );
}

async function runChecks(browser) {
  const desktop = { width: 1280, height: 800 };

  // 1) 游客首屏 + 公共数据
  {
    const { context, page, consoleErrors } = await newPage(browser, desktop);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const h1 = await page.locator('.a9-hero h1').first().textContent();
    record('guest home renders quest hero', h1?.includes('冲关'), String(h1));
    const body = await page.locator('#a9-view').innerText();
    record('guest sees real public round state',
      /第 7 轮/.test(body) && /7 \/ 12/.test(body) && /\$0\.0312/.test(body), '');
    record('guest sees full-digit pool (no abbreviation)', /5,200,000,000 A9/.test(body), '');
    record('guest sees connect CTA', (await page.locator('#a9-wallet-btn').textContent()).includes('连接钱包'));
    record('quest page has no console errors', consoleErrors.length === 0, consoleErrors.join(' | '));
    await page.screenshot({ path: path.join(OUT, 'quest-1280-light.png'), fullPage: true });
    await context.close();
  }

  // 2) 四大功能页可切换
  for (const [name, marker] of [['vault', '金库'], ['market', '市场'], ['squad', '战队'], ['help', '规则与帮助']]) {
    const { context, page } = await newPage(browser, desktop);
    await page.goto(`${BASE}/#/${name}`, { waitUntil: 'networkidle' });
    const text = await page.locator('#a9-view').innerText();
    record(`route #/${name} renders`, text.includes(marker), text.slice(0, 40).replace(/\n/g, ' '));
    const active = await page.locator(`.a9-sidebar a[data-nav="${name}"]`).first().getAttribute('aria-current');
    record(`route #/${name} marks nav active`, active === 'page', String(active));
    await context.close();
  }

  // 3) 历史深链
  const legacy = [
    ['#/internal/market', '#/market', '市场'],
    ['#/market?tab=cards', '#/market?tab=trade&sub=buy', '买卡'],
    ['#/market?tab=fuse', '#/market?tab=fusion', '合成'],
    ['#/claim', '#/vault', '金库'],
    ['#/rewards', '#/vault', '金库'],
    ['#/warmup', '#/quest', '冲关'],
    ['#/team/invite', '#/squad', '战队'],
    ['#observatory', '#/quest', '冲关'],
  ];
  {
    const { context, page } = await newPage(browser, desktop);
    for (const [from, expectedHash, marker] of legacy) {
      await page.goto(`${BASE}/${from}`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('#a9-view')?.textContent?.trim().length > 0);
      const hash = await page.evaluate(() => location.hash);
      const text = await page.locator('#a9-view').innerText();
      record(`legacy ${from} → ${expectedHash}`, hash === expectedHash && text.includes(marker), `hash=${hash}`);
    }
    // 刷新后仍在正确位置
    await page.goto(`${BASE}/#/market?tab=trade&sub=sell`, { waitUntil: 'networkidle' });
    await page.reload({ waitUntil: 'networkidle' });
    record('reload keeps market sub-route', (await page.evaluate(() => location.hash)) === '#/market?tab=trade&sub=sell');
    await context.close();
  }

  // 4) 市场三级/二级入口写历史并可返回
  {
    const { context, page } = await newPage(browser, desktop);
    await page.goto(`${BASE}/#/market`, { waitUntil: 'networkidle' });
    await page.click('[data-tab="trade"]');
    await page.waitForFunction(() => location.hash.includes('tab=trade'));
    await page.click('[data-sub="sell"]');
    await page.waitForFunction(() => location.hash.includes('sub=sell'));
    record('market tabs write hash history', true, await page.evaluate(() => location.hash));
    await page.goBack();
    await page.waitForFunction(() => !location.hash.includes('sub=sell'));
    record('browser back restores trade tab', (await page.evaluate(() => location.hash)) === '#/market?tab=trade&sub=buy', await page.evaluate(() => location.hash));
    await context.close();
  }

  // 5) 只读动作没有任何副作用
  {
    const { context, page } = await newPage(browser, desktop);
    await page.goto(`${BASE}/#/quest`, { waitUntil: 'networkidle' });
    const before = await apiCalls(page);
    await page.locator('button.is-closed').first().click();
    await page.waitForSelector('#a9-toast .a9-toast', { state: 'visible' });
    const toastText = await page.locator('#a9-toast .a9-toast').innerText();
    const after = await apiCalls(page);
    const posts = after.slice(before.length).filter((c) => c.startsWith('POST'));
    record('closed action shows reason and sends no write', posts.length === 0 && toastText.includes('总闸'), `posts=${posts.join(',')} toast=${toastText.slice(0, 30)}`);
    await context.close();
  }

  // 6) 已验证会话：金库 / 战队 / 市场
  {
    const { context, page, consoleErrors, failedRequests } = await newPage(browser, desktop, { session: true });
    await gotoRoute(page, '#/vault', '可使用额度');
    const vault = await page.locator('#a9-view').innerText();
    record('verified vault shows cards and orders', /冲关卡/.test(vault) && /ord_9f2c/.test(vault), '');
    record('verified vault shows quota', /可使用额度/.test(vault), '');
    await page.screenshot({ path: path.join(OUT, 'vault-1280-light.png'), fullPage: true });

    await gotoRoute(page, '#/squad', '我的战队');
    const squad = await page.locator('#a9-view').innerText();
    record('verified squad shows invite code', /A9K3RM/.test(squad), squad.slice(0, 120).replace(/\n/g, ' '));
    record('verified squad shows team', /蜗牛冲锋队/.test(squad), '');
    await page.screenshot({ path: path.join(OUT, 'squad-1280-light.png'), fullPage: true });

    await gotoRoute(page, '#/market?tab=trade&sub=buy', '在售挂单');
    const market = await page.locator('#a9-view').innerText();
    record('market buy tab lists real fixtures', /lst_1|260 A9|260/.test(market), market.slice(0, 160).replace(/\n/g, ' '));
    await page.screenshot({ path: path.join(OUT, 'market-1280-light.png'), fullPage: true });
    await page.click('#a9-theme-btn');
    await page.screenshot({ path: path.join(OUT, 'market-1280-dark.png'), fullPage: true });
    record('verified flows have no console errors', consoleErrors.length === 0, consoleErrors.join(' | '));
    record('verified flows have no failed requests', failedRequests.length === 0, failedRequests.join(' | '));
    await context.close();
  }

  // 7) 退出全部会话
  {
    const { context, page } = await newPage(browser, desktop, { session: true });
    await page.goto(`${BASE}/#/squad`, { waitUntil: 'networkidle' });
    await page.click('#a9-wallet-btn');
    await page.waitForSelector('.a9-modal-sheet');
    await page.keyboard.press('Escape');
    record('Escape closes wallet modal', await page.locator('.a9-modal-sheet').count() === 0);
    await page.click('#a9-wallet-btn');
    await page.click('[data-action="logout-all"]');
    await page.waitForFunction(() => document.querySelector('#a9-view')?.textContent?.includes('连接钱包后可查看'));
    const text = await page.locator('#a9-view').innerText();
    record('logout-all clears private view', text.includes('连接钱包后可查看'), '');
    const meStatus = await page.evaluate(async () => (await fetch('/api/me')).status);
    record('logout-all invalidates the session cookie', meStatus === 401, `status=${meStatus}`);
    await context.close();
  }

  // 8) 双语与明暗主题 + 五档视口
  const viewports = [
    [320, 740], [390, 844], [768, 1024], [1280, 800], [1440, 900],
  ];
  for (const [width, height] of viewports) {
    const { context, page, consoleErrors } = await newPage(browser, { width, height }, { session: true });
    await page.goto(`${BASE}/#/quest`, { waitUntil: 'networkidle' });
    record(`no horizontal overflow at ${width}x${height}`, await noHorizontalOverflow(page));
    // 金额不得在数字中间折行
    const wrapStyle = await page.evaluate(() => {
      const dd = document.querySelector('.a9-kv dd');
      return dd ? getComputedStyle(dd).overflowWrap : 'missing';
    });
    record(`amounts never break inside digits at ${width}`, wrapStyle === 'normal', String(wrapStyle));
    const navVisible = await page.locator('.a9-bottomnav').isVisible();
    record(`bottom nav visible at ${width}x${height}`, width < 960 ? navVisible : !navVisible);
    record(`no console errors at ${width}x${height}`, consoleErrors.length === 0, consoleErrors.join(' | '));
    await page.screenshot({ path: path.join(OUT, `quest-${width}-light.png`), fullPage: true });

    await page.click('#a9-theme-btn');
    const theme = await page.evaluate(() => document.documentElement.dataset.theme);
    record(`dark theme toggles at ${width}`, theme === 'dark');
    await page.screenshot({ path: path.join(OUT, `quest-${width}-dark.png`), fullPage: true });

    await page.click('#a9-lang-btn');
    const navText = await page.locator('.a9-bottomnav a[data-nav="quest"] span').textContent();
    record(`english switch at ${width}`, navText === 'Quest', String(navText));
    const body = await page.locator('#a9-view').innerText();
    record(`english copy keeps full amounts at ${width}`, /5,200,000,000 A9/.test(body) || width < 400, '');
    await context.close();
  }

  // 8b) 窄屏清单：金库紧凑表格 + 市场深色
  {
    const { context, page } = await newPage(browser, { width: 320, height: 740 }, { session: true });
    await gotoRoute(page, '#/vault', '可使用额度');
    record('vault has no horizontal overflow at 320x740', await noHorizontalOverflow(page));
    await page.screenshot({ path: path.join(OUT, 'vault-320-light.png'), fullPage: true });
    await gotoRoute(page, '#/market?tab=chests', '宝箱');
    await page.screenshot({ path: path.join(OUT, 'market-320-light.png'), fullPage: true });
    await context.close();
  }

  // 8c) API 完全不可用：只显示异常态与重试，绝不回填样例数据
  {
    const { context, page } = await newPage(browser, desktop);
    await context.route('**/api/**', (route) => route.abort());
    await page.goto(`${BASE}/#/quest`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.a9-state.is-error', { timeout: 15000 });
    const text = await page.locator('#a9-view').innerText();
    record('API outage shows a localized error with retry',
      text.includes('重试') && /网络连接失败|请求超时|服务端/.test(text), text.slice(0, 60).replace(/\n/g, ' '));
    record('API outage never backfills sample numbers',
      !/700,000,000 A9|\$0\.0312|第 7 轮/.test(text), '');
    await context.close();
  }

  // 9) 弹层焦点与 Tab 键盘
  {
    const { context, page } = await newPage(browser, desktop);
    await page.goto(`${BASE}/#/quest`, { waitUntil: 'networkidle' });
    await page.locator('[data-action="open-round"]').first().click();
    await page.waitForSelector('.a9-modal-sheet');
    const focused = await page.evaluate(() => document.activeElement?.className || '');
    record('modal moves focus into the sheet', focused.includes('a9-modal-body'), focused);
    await page.keyboard.press('Escape');
    const back = await page.evaluate(() => document.activeElement?.getAttribute('data-action') || '');
    record('modal returns focus to the trigger', back === 'open-round', back);

    await page.goto(`${BASE}/#/market`, { waitUntil: 'networkidle' });
    await page.locator('[data-tab="chests"]').focus();
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => location.hash.includes('tab=trade'));
    record('tablist supports arrow keys', true, await page.evaluate(() => location.hash));
    await context.close();
  }
}

await main();
