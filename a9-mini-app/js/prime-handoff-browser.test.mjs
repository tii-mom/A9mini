import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { homedir } from 'node:os';

const appDir = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const origin = 'https://a9-handoff-fixture.invalid';

function loadPlaywright() {
  let playwright;
  try {
    playwright = require('playwright');
  } catch {
    playwright = require(process.env.A9_PLAYWRIGHT_MODULE || join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
  }
  return playwright;
}

test('first-screen action remains available until the round module can accept it', async () => {
  const browser = await loadPlaywright().chromium.launch({ executablePath: process.env.A9_CHROMIUM_EXECUTABLE });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.__primeTrustedClicks = 0;
    document.addEventListener('click', event => {
      if (event.isTrusted && event.target.closest('#a9-prime-cta')) window.__primeTrustedClicks += 1;
    }, true);
  });
  let releaseStage;
  const stageGate = new Promise(resolve => { releaseStage = resolve; });
  let stageRequested;
  const stageRequest = new Promise(resolve => { stageRequested = resolve; });
  try {
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/js/quest/stage-view.js') {
        stageRequested();
        await stageGate;
      }
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      try {
        const body = await readFile(join(appDir, name));
        const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html';
        await route.fulfill({ contentType: type, body });
      } catch {
        await route.abort();
      }
    });
    await page.goto(`${origin}/?mode=demo`, { waitUntil: 'domcontentloaded' });
    await stageRequest;
    const prime = page.locator('#a9-prime-cta');
    await prime.waitFor({ state: 'visible' });
    await page.waitForFunction(() => !document.querySelector('#a9-prime-cta')?.disabled);
    const box = await prime.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    releaseStage();
    await page.waitForTimeout(300);
    assert.equal(await prime.count(), 1, 'the pressed button stays mounted until pointerup');
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.__primeTrustedClicks), 1);
    await page.locator('[data-card-preset="100"]:enabled').waitFor({ state: 'visible', timeout: 10000 });
    assert.deepEqual(errors, []);
  } finally {
    releaseStage();
    await context.close();
    await browser.close();
  }
});

test('first-screen action stays under the same tap point after handoff', async () => {
  const browser = await loadPlaywright().chromium.launch({ executablePath: process.env.A9_CHROMIUM_EXECUTABLE });
  try {
    for (const [width, height] of [[320, 568], [320, 844], [390, 844], [1280, 800]]) for (const language of ['zh-CN', 'en-US']) for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport: { width, height }, locale: language, isMobile: width < 500, hasTouch: width < 500 });
      await context.addInitScript(({ language, theme }) => {
        localStorage.setItem('a9_ui_prefs_v1', JSON.stringify({ settings: { language, themeMode: theme } }));
      }, { language, theme });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      let releaseStage;
      const gate = new Promise(resolve => { releaseStage = resolve; });
      try {
        await page.route('**/*', async route => {
          const url = new URL(route.request().url());
          if (url.origin !== origin) return route.abort();
          if (url.pathname === '/js/quest/stage-view.js') await gate;
          const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
          try {
            const body = await readFile(join(appDir, name));
            const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html';
            await route.fulfill({ contentType: type, body });
          } catch { await route.abort(); }
        });
        await page.goto(`${origin}/?mode=demo`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelector('#a9-prime-cta:enabled'), null, { timeout: 10000 });
        const point = await page.evaluate(() => {
          const r = document.querySelector('#a9-prime-cta').getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        releaseStage();
        await page.waitForFunction(() => window.__A9_APP_READY_TS, null, { timeout: 10000 });
        const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.id, point);
        assert.equal(hit, 'q-open-stake', `${width}x${height} ${language} ${theme}: handoff changed the tap target`);
        assert.deepEqual(errors, []);
      } finally {
        releaseStage();
        await context.close();
      }
    }
  } finally { await browser.close(); }
});

test('narrow desktop waits for the actual action and responds to viewport changes', async () => {
  const browser = await loadPlaywright().chromium.launch({ executablePath: process.env.A9_CHROMIUM_EXECUTABLE });
  try {
    for (const mode of ['demo', 'live']) {
      const context = await browser.newContext({ viewport: { width: 960, height: 800 }, locale: 'zh-CN' });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      let releaseStage;
      const gate = new Promise(resolve => { releaseStage = resolve; });
      try {
        await page.route('**/*', async route => {
          const url = new URL(route.request().url());
          if (url.origin !== origin) return route.abort();
          if (url.pathname === '/js/quest/stage-view.js') await gate;
          const now = Date.now();
          const round = { roundId: 3, state: 'STAKING_OPEN', stakeOpenAt: now - 3600000,
            stakeCloseAt: now + 3600000, rewardBudgetRaw: '700000000000000000', targetPriceUsdE8: '597400' };
          if (url.pathname === '/api/config') return route.fulfill({ json: { ok: true, data: { earlyWindowSeconds: 21600, network: 'testnet' }, ts: now } });
          if (url.pathname === '/api/rounds') return route.fulfill({ json: { ok: true, data: [round], ts: now } });
          if (url.pathname === '/api/rounds/3') return route.fulfill({ json: { ok: true, data: round, ts: now } });
          if (url.pathname === '/api/warmup/current') return route.fulfill({ json: { ok: true, data: {}, ts: now } });
          const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
          try {
            const body = await readFile(join(appDir, name));
            const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html';
            await route.fulfill({ contentType: type, body });
          } catch { await route.abort(); }
        });
        await page.goto(`${origin}/?mode=${mode}`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelector('#a9-prime')?.getAttribute('aria-busy') === 'false', null, { timeout: 10000 });
        const prime = page.locator('#a9-prime-cta');
        assert.equal(await prime.isDisabled(), true, `${mode}: narrow desktop should wait`);
        assert.match(await prime.innerText(), /正在准备|Preparing/);
        await page.setViewportSize({ width: 1024, height: 800 });
        await page.waitForFunction(() => !document.querySelector('#a9-prime-cta')?.disabled);
        await page.setViewportSize({ width: 1023, height: 800 });
        await page.waitForFunction(() => document.querySelector('#a9-prime-cta')?.disabled);
        await page.setViewportSize({ width: 959, height: 800 });
        await page.waitForFunction(() => !document.querySelector('#a9-prime-cta')?.disabled);
        await page.setViewportSize({ width: 960, height: 800 });
        await page.waitForFunction(() => document.querySelector('#a9-prime-cta')?.disabled);
        releaseStage();
        await page.waitForFunction(() => window.__A9_APP_READY_TS, null, { timeout: 10000 });
        const real = page.locator(mode === 'demo' ? '#q-open-stake' : '#q-stage-connect');
        assert.equal(await real.isEnabled(), true, `${mode}: real action should be available after handoff`);
        assert.deepEqual(errors, []);
      } finally {
        releaseStage();
        await context.close();
      }
    }
  } finally { await browser.close(); }
});

test('narrow desktop shows a retry when the round page fails to load', async () => {
  const browser = await loadPlaywright().chromium.launch({ executablePath: process.env.A9_CHROMIUM_EXECUTABLE });
  const context = await browser.newContext({ viewport: { width: 960, height: 800 }, locale: 'zh-CN' });
  const page = await context.newPage();
  let releaseStage;
  const gate = new Promise(resolve => { releaseStage = resolve; });
  try {
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/js/quest/stage-view.js') {
        await gate;
        return route.abort('failed');
      }
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      try {
        const body = await readFile(join(appDir, name));
        const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html';
        await route.fulfill({ contentType: type, body });
      } catch { await route.abort(); }
    });
    await page.goto(`${origin}/?mode=demo`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#a9-prime')?.getAttribute('aria-busy') === 'false', null, { timeout: 10000 });
    assert.equal(await page.locator('#a9-prime-cta').isDisabled(), true);
    releaseStage();
    await page.locator('#data-retry').waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await page.locator('#data-retry').isEnabled(), true);
  } finally {
    releaseStage();
    await context.close();
    await browser.close();
  }
});

test('first-screen script accepts cached shells without the new labels', async () => {
  const browser = await loadPlaywright().chromium.launch({ executablePath: process.env.A9_CHROMIUM_EXECUTABLE });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || url.pathname === '/js/app.js') return route.abort();
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      try {
        let body = await readFile(join(appDir, name));
        if (name === 'index.html') {
          body = body.toString().replace('data-prime-action-title', 'data-legacy-title').replace('data-prime-action-status', 'data-legacy-status');
        }
        const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html';
        await route.fulfill({ contentType: type, body });
      } catch { await route.abort(); }
    });
    await page.goto(`${origin}/?mode=demo`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#a9-prime')?.getAttribute('aria-busy') === 'false', null, { timeout: 10000 });
    assert.equal(await page.locator('#a9-prime-cta').isEnabled(), true);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await browser.close();
  }
});

test('first-screen entry is disabled outside the locking phase', async () => {
  const browser = await loadPlaywright().chromium.launch({ executablePath: process.env.A9_CHROMIUM_EXECUTABLE });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  let state = 'STAKING_OPEN';
  try {
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || url.pathname === '/js/app.js') return route.abort();
      if (url.pathname === '/api/config') return route.fulfill({ json: { ok: true, data: { earlyWindowSeconds: 21600 }, ts: Date.now() } });
      if (url.pathname === '/api/rounds') return route.fulfill({ json: { ok: true, data: [{
        roundId: 3, state, stakeCloseAt: Date.now() + 3600000, rewardBudgetRaw: '1000000000', targetPriceUsdE8: '597400',
      }], ts: Date.now() } });
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      try {
        const body = await readFile(join(appDir, name));
        const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html';
        await route.fulfill({ contentType: type, body });
      } catch {
        await route.abort();
      }
    });
    await page.goto(`${origin}/?mode=live`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#a9-prime')?.getAttribute('aria-busy') === 'false');
    assert.equal(await page.locator('#a9-prime-cta').isEnabled(), true);
    state = 'STAKING_CLOSED';
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#a9-prime')?.getAttribute('aria-busy') === 'false');
    assert.equal(await page.locator('#a9-prime-cta').isDisabled(), true);
  } finally {
    await context.close();
    await browser.close();
  }
});

test('first screen treats an empty live round list as a neutral bilingual state', async () => {
  const browser = await loadPlaywright().chromium.launch({ executablePath: process.env.A9_CHROMIUM_EXECUTABLE });
  try {
    for (const language of ['zh-CN', 'en-US']) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: language });
      const page = await context.newPage();
      await context.addInitScript(lang => localStorage.setItem('a9_ui_prefs_v1', JSON.stringify({ settings: { language: lang } })), language);
      try {
        await page.route('**/*', async route => {
          const url = new URL(route.request().url());
          if (url.origin !== origin || url.pathname === '/js/app.js') return route.abort();
          if (url.pathname === '/api/config') return route.fulfill({ json: { ok: true, data: {}, ts: Date.now() } });
          if (url.pathname === '/api/rounds') return route.fulfill({ json: { ok: true, data: [], ts: Date.now() } });
          const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
          try {
            const body = await readFile(join(appDir, name));
            const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html';
            await route.fulfill({ contentType: type, body });
          } catch { await route.abort(); }
        });
        await page.goto(`${origin}/?mode=live`, { waitUntil: 'domcontentloaded' });
        const shell = page.locator('#a9-prime');
        await page.waitForFunction(() => document.querySelector('#a9-prime')?.getAttribute('role') === 'status');
        assert.equal(await shell.getAttribute('role'), 'status');
        assert.equal(await shell.getAttribute('aria-busy'), 'false');
        assert.doesNotMatch(await shell.innerText(), /暂不可用|unavailable/i);
        assert.match(await shell.innerText(), language === 'en-US' ? /First stage coming soon/ : /首关待开启/);
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
});
