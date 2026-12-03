/**
 * 命名纠偏浏览器回归：实际渲染文字、顺序、选中态与读屏名称。
 * 防止只改源码字符串或专项静态断言却让错误标签继续通过。
 * 运行：A9_CHROMIUM_EXECUTABLE=<chrome> node --test a9-ux-r2-browser.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const APP_DIR = fileURLToPath(new URL('../', import.meta.url));
const ORIGIN = 'https://a9-r2-fixture.invalid';
const require = createRequire(import.meta.url);

function loadPlaywright() {
  try {
    return require('playwright');
  } catch {
    return require(process.env.A9_PLAYWRIGHT_MODULE || join(
      require('node:os').homedir(),
      '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
  }
}

async function openApp(lang) {
  const pw = loadPlaywright();
  const browser = await pw.chromium.launch({ executablePath: process.env.A9_CHROMIUM_EXECUTABLE });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: lang });
  await ctx.addInitScript((language) => {
    localStorage.setItem('a9_ui_prefs_v1', JSON.stringify({
      settings: { language, themeMode: 'light', soundEnabled: false, hapticEnabled: false },
    }));
    window.__A9_CONFIG__ = {
      mode: 'demo', network: 'testnet', apiBase: '', liveFundsEnabled: false,
      lockMode: false, botHandle: 'A9_TestnetBot',
    };
  }, lang);
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === '/') {
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: await readFile(join(APP_DIR, 'index.html'), 'utf8'),
      });
    }
    try {
      const body = await readFile(join(APP_DIR, url.pathname));
      const ext = url.pathname.split('.').pop();
      const type = ext === 'js' ? 'text/javascript' : ext === 'css' ? 'text/css' : 'application/octet-stream';
      return route.fulfill({ contentType: `${type}; charset=utf-8`, body });
    } catch {
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: await readFile(join(APP_DIR, 'index.html'), 'utf8'),
      });
    }
  });
  return { browser, ctx, page, errors };
}

async function labels(page, selector) {
  return page.locator(selector).evaluateAll((els) => els.map((el) => ({
    text: (el.textContent || '').trim(),
    aria: el.getAttribute('aria-label') || '',
    selected: el.getAttribute('aria-selected') || '',
  })));
}

async function assertMarketNav(page, zh) {
  const top = await labels(page, '#q-chest-subtabs [data-chest-tab]');
  assert.deepEqual(top.map((x) => x.text), zh ? ['宝箱', '交易', '合成'] : ['Chests', 'Trade', 'Fusion']);
  assert.deepEqual(top.map((x) => x.aria), zh ? ['宝箱', '交易', '合成'] : ['Chests', 'Trade', 'Fusion']);
  assert.equal(top[0].selected, 'true');
  assert.match(await page.locator('#q-mall-head-card h2').innerText(), zh ? /^宝箱$/ : /^Chests$/);
}

async function assertTradeNav(page, zh) {
  const inner = await labels(page, '.qc-trade-subtabs [data-qc-trade-tab]');
  assert.deepEqual(inner.map((x) => x.text), zh ? ['买卡', '卖卡', '订单'] : ['Buy', 'Sell', 'Orders']);
  assert.deepEqual(inner.map((x) => x.aria), zh ? ['买卡', '卖卡', '订单'] : ['Buy', 'Sell', 'Orders']);
  assert.equal(inner[0].selected, 'true');
}

test('real TON Connect connector loads the wallet list from the local origin', async (t) => {
  const { browser, ctx, page } = await openApp('zh-CN');
  t.after(async () => { await ctx.close(); await browser.close(); });
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.goto(`${ORIGIN}/`);
  await page.addScriptTag({ url: `${ORIGIN}/js/vendor/tonconnect-ui.min.js` });
  const wallets = await page.evaluate(async () => {
    const connector = new window.TON_CONNECT_UI.TonConnect({
      manifestUrl: `${location.origin}/tonconnect-manifest.json`,
      walletsListSource: `${location.origin}/assets/tonconnect-wallets-v2.json`,
    });
    const entries = (await connector.getWallets()).filter((wallet) => ['okxWallet', 'bitgetTonWallet', 'tokenpocket'].includes(wallet.appName));
    await Promise.all(entries.map((entry) => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = resolve;
      image.onerror = reject;
      image.src = entry.imageUrl;
    })));
    return entries.map((entry) => ({ name: entry.appName, image: entry.imageUrl }));
  });
  for (const app of ['okxWallet', 'bitgetTonWallet', 'tokenpocket']) {
    assert.ok(wallets.some((wallet) => wallet.name === app && wallet.image.startsWith('/assets/wallet-icons/')));
  }
  assert.ok(requests.includes(`${ORIGIN}/assets/tonconnect-wallets-v2.json`));
  assert.ok(!requests.some((url) => url.includes('raw.githubusercontent.com/ton-blockchain/wallets-list')));
});

test('poster preview remains a savable image within 390px and 320px mobile viewports', async (t) => {
  const { browser, ctx, page } = await openApp('zh-CN');
  t.after(async () => { await ctx.close(); await browser.close(); });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(async () => {
    const { openViralPosterSheet } = await import('/js/share.js');
    await openViralPosterSheet({ type: 'chest', context: { ref: 'ABC234', totalA9Raw: '100000000000', cardReward: '2 张 T1' } });
  });
  const poster = page.locator('#q-viral-poster-image');
  await poster.waitFor();
  await page.waitForFunction(() => document.querySelector('#q-viral-poster-image')?.naturalWidth === 1080);
  assert.match(await page.locator('body').innerText(), /长按图片保存/);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const rect = await poster.boundingBox();
    assert.ok(rect.width > 0 && rect.x >= 0 && rect.x + rect.width <= width);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.ok((await page.screenshot()).byteLength > 1000);
  }
});

test('r2 浏览器 · 弹层 Tab 循环包含折叠标题并跳过隐藏按钮', async (t) => {
  const { browser, ctx, page, errors } = await openApp('zh-CN');
  t.after(async () => { await ctx.close(); await browser.close(); });
  await page.goto(`${ORIGIN}/?mode=demo#/market`);
  await page.locator('#qc-chest-supply-open').focus();
  await page.evaluate(async () => {
    const { openModal } = await import('/js/components.js');
    openModal('<h3>明细</h3><button id="test-dismiss">关闭</button><details><summary id="test-summary">展开明细</summary><button id="test-copy">复制</button></details>');
  });
  const activeId = () => page.evaluate(() => document.activeElement.id);
  assert.equal(await activeId(), 'test-dismiss');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await activeId(), 'test-summary');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert.equal(await activeId(), 'test-copy');
  await page.keyboard.press('Tab');
  assert.equal(await activeId(), 'test-dismiss');
  await page.keyboard.press('Escape');
  assert.equal(await activeId(), 'qc-chest-supply-open');
  assert.deepEqual(errors, []);
});

test('r2 浏览器 · 中文市场两层导航、深链与选中内容一致', async (t) => {
  const { browser, ctx, page, errors } = await openApp('zh-CN');
  t.after(async () => { await ctx.close(); await browser.close(); });
  await page.goto(`${ORIGIN}/?mode=demo#/round`, { waitUntil: 'load' });
  await page.locator('[data-tab-key="market"]').click();
  await page.locator('#q-chest-subtabs').waitFor();
  await assertMarketNav(page, true);

  await page.locator('[data-chest-tab="cards"]').press('Enter');
  await page.locator('#qc-market-panel').waitFor();
  assert.equal(await page.locator('[data-chest-tab="cards"]').evaluate((el) => el === document.activeElement), true);
  await assertTradeNav(page, true);
  await page.locator('[data-qc-trade-tab="list"]').press('Enter');
  await page.locator('#qc-market-panel').getByText(/寄售 1 张/).first().waitFor();
  assert.equal(await page.locator('[data-qc-trade-tab="list"]').evaluate((el) => el === document.activeElement), true);
  assert.match(await page.locator('#qc-market-panel').innerText(), /可寄售/);
  assert.match(await page.locator('#qc-market-panel').innerText(), /寄售 1 张/);

  await page.locator('[data-chest-tab="fuse"]').click();
  await page.locator('#qc-fusion-panel').waitFor();
  assert.match(await page.locator('#qc-fusion-panel').innerText(), /10 × T1 白卡/);

  await page.goto(`${ORIGIN}/?mode=demo#/internal/market`, { waitUntil: 'load' });
  await assertMarketNav(page, true);
  await page.goto(`${ORIGIN}/?mode=demo#/market?tab=cards`, { waitUntil: 'load' });
  await page.locator('#qc-market-panel').waitFor();
  await assertTradeNav(page, true);
  await page.goto(`${ORIGIN}/?mode=demo#/market?tab=fuse`, { waitUntil: 'load' });
  await page.locator('#qc-fusion-panel').waitFor();
  const active = await page.locator('#q-chest-subtabs .qc-subtab.is-active').innerText();
  assert.equal(active.trim(), '合成');
  assert.deepEqual(errors, []);
});

test('r2 浏览器 · 英文市场两层导航文字与读屏名称同步', async (t) => {
  const { browser, ctx, page, errors } = await openApp('en-US');
  t.after(async () => { await ctx.close(); await browser.close(); });
  await page.goto(`${ORIGIN}/?mode=demo#/round`, { waitUntil: 'load' });
  await page.locator('[data-tab-key="market"]').click();
  await page.locator('#q-chest-subtabs').waitFor();
  await assertMarketNav(page, false);
  await page.locator('[data-chest-tab="cards"]').click();
  await page.locator('#qc-market-panel').waitFor();
  await assertTradeNav(page, false);
  assert.deepEqual(errors, []);
});

test('r2 浏览器 · 记录筛选保留焦点，宝箱小票加载失败后可恢复', async (t) => {
  const { browser, ctx, page, errors } = await openApp('zh-CN');
  t.after(async () => { await ctx.close(); await browser.close(); });
  await page.route('**/js/pages/warmup_market.js', (route) => route.abort(), { times: 1 });
  await page.goto(`${ORIGIN}/?mode=demo#/records`);

  const settled = page.locator('[data-rf="settled"]');
  await settled.focus();
  await page.keyboard.press('Enter');
  assert.equal(await settled.getAttribute('aria-pressed'), 'true');
  assert.equal(await settled.evaluate((el) => el === document.activeElement), true);

  const receipts = page.locator('[data-rec-type="market"]');
  await receipts.focus();
  await page.keyboard.press('Enter');
  const retry = page.locator('#btn-rec-retry-receipts');
  await retry.waitFor();
  assert.equal(await receipts.evaluate((el) => el === document.activeElement), true);
  await retry.click();
  await page.locator('#records-sub-host .receipt-summary-card').waitFor();
  assert.equal(await receipts.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(errors, []);
});

test('Web entry leaves Telegram unloaded, uses desktop left sidebar navigation, and guides WeChat visitors', async (t) => {
  const { browser, ctx, page } = await openApp('zh-CN');
  t.after(async () => { await ctx.close(); await browser.close(); });
  const telegramRequests = [];
  page.on('request', (request) => {
    if (new URL(request.url()).hostname === 'telegram.org') telegramRequests.push(request.url());
  });
  await page.goto(ORIGIN + '/');
  await page.locator('#app-tabbar').waitFor();
  const shell = page.locator('#tma-shell');
  assert.equal((await shell.boundingBox()).width, 390);
  await page.setViewportSize({ width: 1200, height: 850 });
  const desktop = await shell.boundingBox();
  assert.equal(desktop.width, 1200);
  assert.equal(desktop.x, 0);
  const nav = page.locator('#web-nav-column > #app-tabbar');
  await nav.waitFor();
  const sidebarBox = await page.locator('#web-nav-column').boundingBox();
  const navBox = await nav.boundingBox();
  const mainBox = await page.locator('#app-main').boundingBox();
  assert.ok(Math.abs(sidebarBox.width - 208) <= 2, `expected 208px sidebar, got ${sidebarBox.width}`);
  assert.ok(navBox.x + navBox.width < mainBox.x, 'sidebar sits to the left of main content');
  assert.ok(mainBox.width >= 900 && mainBox.width <= 1125, `unexpected desktop main width ${mainBox.width}`);
  const navRows = await nav.locator('.tab-item').evaluateAll(links => links.map(link => Math.round(link.getBoundingClientRect().top)));
  for (let i = 1; i < navRows.length; i += 1) {
    assert.ok(navRows[i] > navRows[i - 1], 'sidebar tabs stack vertically');
  }

  await page.locator('[data-tab-key="market"]').focus();
  await page.evaluate(async () => (await import('/js/store.js')).store.update(s => { s.user.a9Available += 1; }));
  assert.equal(await page.evaluate(() => document.activeElement.dataset.tabKey), 'market');
  await page.goto(ORIGIN + '/#/rules');
  await nav.waitFor();
  assert.equal(await nav.getAttribute('aria-hidden'), null);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#app-tabbar.hidden').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#web-nav-column > #app-tabbar').count(), 0);
  await page.goto(ORIGIN + '/#/round');
  assert.ok((await page.locator('#app-tabbar').boundingBox()).y >= 714);
  assert.equal(await page.locator('link[rel="manifest"]').getAttribute('href'), './manifest.webmanifest');
  assert.equal(telegramRequests.length, 0);

  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 MicroMessenger' });
  });
  await page.reload();
  await page.getByRole('dialog', { name: '请在默认浏览器打开 A9' }).waitFor();
  assert.match(await page.locator('#in-app-browser-guide').innerText(), /点击右上角/);
  assert.equal(await shell.getAttribute('inert'), '');
});

test('Telegram launch data survives until the conditional SDK reads the fragment', async (t) => {
  const { browser, ctx, page } = await openApp('zh-CN');
  t.after(async () => { await ctx.close(); await browser.close(); });
  await page.route('https://telegram.org/js/telegram-web-app.js', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    await route.fulfill({
      contentType: 'text/javascript',
      body: 'window.sdkLaunchFragment = location.hash; window.Telegram = { WebApp: { initData: "launch" } };',
    });
  });
  await page.goto(ORIGIN + '/#tgWebAppPlatform=ios&tgWebAppData=start_param%3Dmarket');
  await page.waitForFunction(() => window.sdkLaunchFragment !== undefined);
  assert.match(await page.evaluate(() => window.sdkLaunchFragment), /tgWebAppData=/);
  await page.waitForURL((url) => /^#\/(?:internal\/)?market$/.test(url.hash));
});
