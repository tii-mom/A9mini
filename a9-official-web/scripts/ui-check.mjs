import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(site, '../output/playwright/shared-web');
const base = 'http://127.0.0.1:4187';
const walletA = '0:' + 'ab'.repeat(32);
const results = [];
await mkdir(out, { recursive: true });
const server = spawn(process.execPath, [path.join(site, 'scripts/dev-server.mjs'), '--port', '4187']);
server.stderr.on('data', data => process.stderr.write(data));
let browser;
async function check(name, fn) {
  try { await fn(); results.push({ name, passed: true }); console.log(`PASS ${name}`); }
  catch (error) { results.push({ name, passed: false, error: String(error) }); console.error(`FAIL ${name}: ${error}`); }
}
async function contextFor({ session = false, width = 1280, height = 800 } = {}) {
  const context = await browser.newContext({ viewport: { width, height } });
  context.setDefaultTimeout(8000);
  if (session) {
    await context.request.get(base + '/api/_fixture/login');
    await context.addInitScript(address => {
      window.TON_CONNECT_UI = { TonConnectUI: class {
        constructor() { this.account = { address, chain: '-3' }; }
        onStatusChange(callback) { window.fixtureWalletCallback = callback; queueMicrotask(() => callback({ account: this.account })); }
        setConnectRequestParameters() {}
        openModal() { return Promise.resolve(); }
        async disconnect() { await window.fixtureWalletCallback(null); }
      } };
    }, walletA);
  }
  return context;
}
async function ready(page, hash = '#/round') {
  await page.goto(base + '/' + hash, { waitUntil: 'networkidle' });
  await page.locator('#app-tabbar .tab-item').first().waitFor({ state: 'attached' });
}
async function verified(page) {
  await page.waitForFunction(async () => (await import('/app/js/store.js')).store.state.user.walletVerified);
}
try {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { if ((await fetch(base + '/api/config')).ok) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  try { browser = await chromium.launch({ channel: 'chrome' }); } catch { browser = await chromium.launch(); }
  const routes = ['round', 'rewards', 'market', 'team'];
  for (const [width, height] of [[320, 740], [390, 844], [768, 1024], [1280, 800], [1440, 900]]) {
    const context = await contextFor({ width, height });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
    for (const route of routes) {
      await ready(page, `#/${route}`);
      for (const theme of ['light', 'dark']) {
        await page.evaluate(async theme => { const app = await import('/app/js/app.js'); app.applyTheme(theme); }, theme);
        await check(`${route} ${width} ${theme} layout`, async () => {
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
          const shell = await page.locator('#tma-shell').boundingBox();
          assert.ok(width < 960 ? shell.width <= 480 : shell.width > 960);
          const nav = await page.locator('#app-tabbar').boundingBox();
          assert.ok(width < 960 ? nav.y > height - 130 : nav.width === 220);
        });
        await page.screenshot({ path: path.join(out, `${route}-${width}-${theme}.png`), fullPage: true });
      }
    }
    await check(`guest requests and scripts ${width}`, () => assert.deepEqual(errors, []));
    await context.close();
  }
  {
    const context = await contextFor({ session: true });
    const page = await context.newPage();
    await ready(page, '#/rewards'); await verified(page);
    await check('shared card inventory matches actual backend', async () => {
      const api = await (await context.request.get(base + '/api/cards/mine')).json();
      assert.equal(api.data.cards[0].tier, 'T2');
      assert.match(await page.locator('#app-main').innerText(), /1,000/);
    });
    await ready(page, '#/market?tab=trade&sub=sell'); await verified(page);
    await check('legacy official trade deep link opens Sell', async () => {
      await page.locator('[data-qc-trade-tab="list"].is-active').waitFor();
    });
    await check('market secondary tabs preserve back history', async () => {
      await page.locator('[data-qc-trade-tab="orders"]').click();
      assert.match(page.url(), /sub=orders/);
      await page.goBack({ waitUntil: 'networkidle' });
      await page.locator('[data-qc-trade-tab="list"].is-active').waitFor();
    });
    await ready(page, '#/team/bind-tg'); await verified(page);
    await context.route('**/api/team/bind-tg', route => route.fulfill({ status: 409, json: { ok: false, error: { code: 'TEST_REJECTED', message: 'fixture rejection' } } }));
    await check('failed squad form retains both fields', async () => {
      await page.locator('[name="teamId"]').fill('TM-WEB');
      await page.locator('[name="tgGroupHandle"]').fill('@web_test');
      await page.locator('#btn-live-submit-tg').click();
      await page.waitForLoadState('networkidle');
      assert.equal(await page.locator('[name="teamId"]').inputValue(), 'TM-WEB');
      assert.equal(await page.locator('[name="tgGroupHandle"]').inputValue(), '@web_test');
    });
    await check('wallet switch clears identity and private state', async () => {
      await page.evaluate(() => window.fixtureWalletCallback({ account: { address: '0:' + 'cd'.repeat(32), chain: '-3' } }));
      const state = await page.evaluate(async () => (await import('/app/js/store.js')).store.state);
      assert.equal(state.user.walletVerified, false);
      assert.equal(state.user.a9Available, null);
      assert.deepEqual(state.certificates, []);
      assert.equal(state.team.id, null);
    });
    await context.close();
  }
  {
    const context = await contextFor({ session: true }); const page = await context.newPage();
    await ready(page); await verified(page);
    await check('wallet menu logs out all real fixture sessions', async () => {
      await page.locator('#btn-wallet-pill').click();
      await page.locator('#tc-logout-all').click();
      await page.waitForLoadState('networkidle');
      const probe = await (await context.request.get(base + '/api/auth/session')).json();
      assert.equal(probe.data.authenticated, false);
      const state = await page.evaluate(async () => (await import('/app/js/store.js')).store.state);
      assert.equal(state.user.walletVerified, false);
    });
    await context.close();
  }
  {
    const context = await contextFor({ session: true }); const page = await context.newPage();
    await ready(page); await verified(page);
    await context.route('**/api/auth/logout-all', route => route.fulfill({ status: 503, json: { ok: false, error: { code: 'SERVICE_UNAVAILABLE' } } }));
    await check('failed logout is reported without claiming completion', async () => {
      await page.locator('#btn-wallet-pill').click();
      await page.locator('#tc-logout-all').click();
      await page.getByText('退出未完成，请重试', { exact: true }).waitFor();
      const probe = await (await context.request.get(base + '/api/auth/session')).json();
      assert.equal(probe.data.authenticated, true);
    });
    await context.close();
  }
  {
    const context = await contextFor(); const page = await context.newPage();
    await ready(page, '#/settings');
    await check('language setting switches the shared navigation to English', async () => {
      await page.locator('#set-lang-row').click();
      await page.locator('[data-choice-val="en-US"]').click();
      await ready(page, '#/market');
      assert.match(await page.locator('#app-tabbar').innerText(), /Quest/);
      assert.match(await page.locator('#app-main').innerText(), /Chests/);
    });
    await context.close();
  }
  {
    const context = await contextFor({ session: true }); const page = await context.newPage();
    await ready(page); await verified(page);
    await check('actual AUTH_REQUIRED expiry clears verified state', async () => {
      await context.request.get(base + '/api/_fixture/revoke');
      await page.evaluate(async () => { try { await (await import('/app/js/data.js')).fetchMyQuestCards(); } catch {} });
      const state = await page.evaluate(async () => (await import('/app/js/store.js')).store.state);
      assert.equal(state.user.walletVerified, false);
      assert.equal(state.user.a9Available, null);
      assert.equal(await page.evaluate(async () => (await import('/app/js/data.js')).getWalletSession()), null);
    });
    await context.close();
  }
  {
    const context = await contextFor({ session: true }); const page = await context.newPage();
    await context.request.get(base + '/api/_fixture/login?wallet=b');
    const ref = (await (await context.request.get(base + '/api/me')).json()).data.referralCode;
    await context.request.get(base + '/api/_fixture/login');
    await check('official invitation is recorded by the real router', async () => {
      await page.goto(base + '/?ref=' + ref, { waitUntil: 'networkidle' }); await verified(page);
      const data = await (await context.request.get(base + '/api/_fixture/calls')).json();
      assert.ok(data.referrals.some(row => row.referrerId));
    });
    await context.close();
  }
  {
    const context = await contextFor(); const page = await context.newPage();
    await ready(page);
    await check('wallet SDK loads with deployment CSP', async () => {
      const violations = [];
      await page.exposeFunction('recordCspFailure', event => violations.push(event));
      await page.evaluate(() => document.addEventListener('securitypolicyviolation', event => window.recordCspFailure(event.violatedDirective)));
      await page.locator('#btn-wallet-pill').click();
      await page.locator('#tc-real-connect').waitFor();
      await page.locator('#tc-real-connect').click();
      await page.waitForTimeout(1000);
      assert.ok(await page.evaluate(() => Boolean(window.TON_CONNECT_UI?.TonConnectUI)));
      assert.ok(!violations.some(directive => directive.startsWith('style-src')));
      await page.screenshot({ path: path.join(out, 'wallet-csp.png'), fullPage: true });
    });
    await context.close();
  }
} finally {
  await browser?.close(); server.kill('SIGTERM');
  await writeFile(path.join(out, 'summary.json'), JSON.stringify({ results, failures: results.filter(result => !result.passed).length }, null, 2));
}
const failed = results.filter(result => !result.passed).length;
console.log(`${results.length - failed}/${results.length} checks passed`);
if (failed) process.exitCode = 1;
