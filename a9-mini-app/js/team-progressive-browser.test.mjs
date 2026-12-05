import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const app = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://a9-team-fixture.invalid';
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

test('delayed team sections preserve input, focus, tier selection and expanded details', async (t) => {
  let playwright;
  try { playwright = require('playwright'); }
  catch { playwright = require(process.env.A9_PLAYWRIGHT_MODULE || join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }
  const browser = await playwright.chromium.launch({ executablePath: process.env.A9_CHROMIUM_EXECUTABLE });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  const requests = new Map();
  page.on('pageerror', error => errors.push(error.message));
  const gates = { promo: deferred(), airdrop: deferred(), referral: deferred() };
  t.after(async () => {
    Object.values(gates).forEach(gate => gate.resolve());
    await browser.close();
  });
  await page.addInitScript(() => {
    window.__A9_CONFIG__ = { mode: 'live', network: 'testnet', apiBase: '', liveFundsEnabled: false };
  });
  await page.route(`${origin}/**`, async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><body><main id="fixture"></main><div id="modal-root"></div></body></html>' });
    if (!url.pathname.startsWith('/api/')) {
      try { return route.fulfill({ contentType: 'text/javascript', body: await readFile(join(app, url.pathname)) }); }
      catch { return route.abort(); }
    }
    requests.set(url.pathname, (requests.get(url.pathname) || 0) + 1);
    let data = { items: [] };
    if (url.pathname.startsWith('/api/team/')) data = { role: 'none' };
    else if (url.pathname === '/api/me') data = { walletKey: 'team-ui-wallet', network: '-3', referralCode: 'ABC234' };
    else if (url.pathname === '/api/chests/me') data = { freeChests: [
      { chestId: 'one', tier: 'bronze', status: 'READY', labelZh: '第一档' },
      { chestId: 'two', tier: 'silver', status: 'READY', labelZh: '第二档' },
    ] };
    else if (url.pathname.startsWith('/api/promo/balance/')) { await gates.promo.promise; data = { claimableRaw: '123000000000' }; }
    else if (url.pathname === '/api/v17/airdrop/draws') { await gates.airdrop.promise; data = { items: [{ roundId: 4, winnerWallet: 'test-winner', seedHash: 'test-seed' }] }; }
    else if (url.pathname === '/api/v17/stake-referral/me') { await gates.referral.promise; data = { count: 7 }; }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data, ts: Date.now() }) });
  });
  await page.goto(`${origin}/`);
  await page.evaluate(async () => {
    const { store } = await import('/js/store.js');
    const { setWalletSession } = await import('/js/data.js');
    const { renderTeamView } = await import('/js/quest/team-view.js');
    Object.assign(store.state.user, { connected: true, address: 'team-ui-wallet', walletChain: '-3', walletVerified: true, referralCode: '' });
    setWalletSession({ walletKey: 'team-ui-wallet', network: '-3' });
    renderTeamView(document.querySelector('#fixture'), () => {});
  });
  await page.waitForSelector('[data-q-tier-tab="1"]');
  await page.waitForFunction(() => ['ready', 'code-only'].includes(document.querySelector('#q-team-invite-panel')?.dataset.inviteState));
  await page.locator('.q-team-legacy > summary').click();
  const input = page.locator('#q-join-team-input');
  await input.fill('TM-ALPHA');
  await input.evaluate(element => element.setSelectionRange(3, 3));
  await page.evaluate(() => window.scrollTo(0, 250));
  const beforePromoScroll = await page.evaluate(() => window.scrollY);
  gates.promo.resolve();
  await page.waitForFunction(() => document.querySelector('.q-team-legacy b')?.textContent !== '—');
  assert.equal(await input.inputValue(), 'TM-ALPHA');
  assert.equal(await input.evaluate(element => document.activeElement === element && element.selectionStart === 3), true);
  assert.equal(await page.locator('.q-team-legacy').evaluate(element => element.open), true);
  assert.equal(await page.evaluate(() => window.scrollY), beforePromoScroll);

  await page.locator('[data-q-tier-tab="1"]').click();
  const beforeAirdropScroll = await page.evaluate(() => window.scrollY);
  gates.airdrop.resolve();
  await page.waitForSelector('#q-airdrop-draws-card');
  assert.equal(await page.locator('[data-q-tier-tab="1"]').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('[data-q-tier-tab="1"]').evaluate(element => document.activeElement === element), true);
  assert.equal(await input.inputValue(), 'TM-ALPHA');
  assert.equal(await page.evaluate(() => window.scrollY), beforeAirdropScroll);

  await page.locator('#q-airdrop-draws-card > summary').click();
  await page.locator('[data-q-airdrop-seed] > summary').click();
  gates.referral.resolve();
  await page.waitForFunction(() => document.querySelector('#team-commission-summary .q-stat:last-child b')?.textContent.trim() === '7');
  assert.equal(await page.locator('#q-airdrop-draws-card').evaluate(element => element.open), true);
  assert.equal(await page.locator('[data-q-airdrop-seed]').evaluate(element => element.open), true);
  assert.equal(await page.locator('[data-q-airdrop-seed] > summary').evaluate(element => document.activeElement === element), true);
  assert.deepEqual(errors, []);
  assert.deepEqual([...requests.values()], [1, 1, 1, 1, 1, 1]);
});
