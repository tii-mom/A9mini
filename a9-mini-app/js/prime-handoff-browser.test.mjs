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

test('first-screen action remains available until the round module can accept it', async () => {
  let playwright;
  try {
    playwright = require('playwright');
  } catch {
    playwright = require(process.env.A9_PLAYWRIGHT_MODULE || join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
  }
  const browser = await playwright.chromium.launch({ executablePath: process.env.A9_CHROMIUM_EXECUTABLE });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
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
    assert.equal(await page.evaluate(() => window.__A9_PRIME_CTA__), true);
    await page.locator('[data-card-preset="100"]:enabled').waitFor({ state: 'visible', timeout: 10000 });
    assert.deepEqual(errors, []);
  } finally {
    releaseStage();
    await context.close();
    await browser.close();
  }
});
