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
  assert.match(await page.locator('#q-mall-head-card h2').innerText(), zh ? /宝箱商城/ : /Chest Mall/);
}

async function assertTradeNav(page, zh) {
  const inner = await labels(page, '.qc-trade-subtabs [data-qc-trade-tab]');
  assert.deepEqual(inner.map((x) => x.text), zh ? ['买卡', '卖卡', '订单'] : ['Buy', 'Sell', 'Orders']);
  assert.deepEqual(inner.map((x) => x.aria), zh ? ['买卡', '卖卡', '订单'] : ['Buy', 'Sell', 'Orders']);
  assert.equal(inner[0].selected, 'true');
}

test('r2 浏览器 · 中文市场两层导航、深链与选中内容一致', async (t) => {
  const { browser, ctx, page, errors } = await openApp('zh-CN');
  t.after(async () => { await ctx.close(); await browser.close(); });
  await page.goto(`${ORIGIN}/?mode=demo#/round`, { waitUntil: 'load' });
  await page.locator('[data-tab-key="market"]').click();
  await page.locator('#q-chest-subtabs').waitFor();
  await assertMarketNav(page, true);

  await page.locator('[data-chest-tab="cards"]').click();
  await page.locator('#qc-market-panel').waitFor();
  await assertTradeNav(page, true);
  await page.locator('[data-qc-trade-tab="list"]').click();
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
