import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.env.A9_UI_CHECK_OUT || path.join(site, '../output/playwright/shared-web'));
const port = Number(process.env.A9_UI_CHECK_PORT || 4187);
const base = `http://127.0.0.1:${port}`;
const walletA = '0:' + 'ab'.repeat(32);
const results = [];
const internalCopy = /\bv1[567](?:\.\d+)?\b|ERR_0x|SENTINEL ENGINE|推广发卡限量|历史旧 A9 预算口径/i;
await mkdir(out, { recursive: true });
const server = spawn(process.execPath, [path.join(site, 'scripts/dev-server.mjs'), '--port', String(port)]);
server.stderr.on('data', data => process.stderr.write(data));
const launchArgs = (process.env.A9_CHROMIUM_ARGS || '').split(/\s+/).filter(Boolean);
const singleProcessMode = launchArgs.includes('--single-process');
async function launchBrowser() {
  if (process.env.A9_CHROMIUM_EXECUTABLE) {
    return chromium.launch({ executablePath: process.env.A9_CHROMIUM_EXECUTABLE, args: launchArgs });
  }
  try { return await chromium.launch({ channel: 'chrome', args: launchArgs }); }
  catch { return chromium.launch({ args: launchArgs }); }
}
let browser;
async function check(name, fn) {
  try { await fn(); results.push({ name, passed: true }); console.log(`PASS ${name}`); }
  catch (error) { results.push({ name, passed: false, error: String(error) }); console.error(`FAIL ${name}: ${error}`); }
}
async function contextFor({ session = false, demo = false, telegram = false, language = 'zh-CN', theme = 'light', width = 1280, height = 800 } = {}) {
  const ownedBrowser = singleProcessMode ? await launchBrowser() : null;
  const hostBrowser = ownedBrowser || browser;
  const context = await hostBrowser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
  if (ownedBrowser) {
    const origClose = context.close.bind(context);
    context.close = async () => { await origClose().catch(() => {}); await ownedBrowser.close().catch(() => {}); };
  }
  context.setDefaultTimeout(8000);
  await context.addInitScript(({ language, theme }) => {
    localStorage.setItem('a9_ui_prefs_v1', JSON.stringify({ settings: { language, themeMode: theme, reducedMotion: true } }));
    localStorage.setItem('a9_official_lang', language === 'en-US' ? 'en' : 'zh');
    localStorage.setItem('a9_official_theme', theme);
  }, { language, theme });
  if (telegram) await context.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 Telegram' });
    window.Telegram = { WebApp: { initData: 'local-demo-fixture', ready() {}, expand() {} } };
  });
  if (demo) await context.route('**/js/runtime-config.js', route => route.fulfill({
    contentType: 'application/javascript',
    body: "window.__A9_CONFIG__ = Object.freeze({mode:'demo',lockMode:false,liveFundsEnabled:false,allowedLiveActions:[]});",
  }));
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
async function assertDialogLayout(page, width, height) {
  const sheet = page.locator('.modal-sheet');
  const box = await sheet.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= width + 1);
  assert.ok(box.y >= 0 && box.y + box.height <= height + 1);
  if (width >= 960) assert.ok(box.width >= 760 && box.width <= 880, 'complex desktop dialog width');
  const footerElement = page.locator('.q-sheet-foot');
  if (await footerElement.count()) {
    const footer = await footerElement.boundingBox();
    assert.ok(footer.y >= box.y && footer.y + footer.height <= height + 1, 'footer stays visible');
  }
  assert.ok(await page.locator('.q-sheet-body').evaluate(e => e.clientHeight > 50), 'scrollable body remains usable');
}
async function assertVaultInventory(page) {
  const cards = await page.locator('#q-vault-quest-cards-card .qc-group-row').evaluateAll(rows => rows.map(row => {
    const info = row.firstElementChild;
    const face = info.querySelector('.qc-cart-face');
    const title = info.querySelector('.qc-cart-tier');
    const textRects = element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return [...range.getClientRects()].filter(rect => rect.width > 0);
    };
    const infoBox = info.getBoundingClientRect();
    const faceRects = textRects(face);
    return {
      amount: face.innerText,
      infoWidth: infoBox.width,
      amountLines: new Set(faceRects.map(rect => Math.round(rect.top))).size,
      titleLines: new Set(textRects(title).map(rect => Math.round(rect.top))).size,
      amountFits: faceRects.every(rect => rect.left >= infoBox.left - 1 && rect.right <= infoBox.right + 1),
    };
  }));
  assert.ok(cards.length > 0, 'vault fixture must contain inventory');
  for (const card of cards) {
    assert.equal(card.amountLines, 1, `vault amount wraps: ${JSON.stringify(card)}`);
    assert.ok(card.infoWidth >= 140 && card.amountFits && card.titleLines <= 2, `vault information is squeezed: ${JSON.stringify(card)}`);
  }
}
async function assertChestAuditSeparated(page) {
  const audit = await page.locator('#q-mall-head-card a[href="#/rules#audit"]').boundingBox();
  const art = await page.locator('#q-mall-head-card .q-art').boundingBox();
  assert.ok(audit && art, 'chest audit and art must be present');
  assert.ok(audit.x + audit.width <= art.x + 1 || art.x + art.width <= audit.x + 1
    || audit.y + audit.height <= art.y + 1 || art.y + art.height <= audit.y + 1,
  `chest audit overlaps art: ${JSON.stringify({ audit, art })}`);
}
async function assertSupplyStrip(page, selector, width) {
  const strip = page.locator(selector);
  await strip.waitFor({ state: 'visible' });
  const box = await strip.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, `supply strip exceeds viewport: ${JSON.stringify(box)}`);
  assert.ok(await strip.evaluate(element => element.scrollWidth <= element.clientWidth + 1), 'supply strip has internal horizontal overflow');
  const text = await strip.innerText();
  assert.match(text, /链上发行，数量有限|Limited on-chain issuance/);
  assert.doesNotMatch(text, /360,880|1,000,000|340,000,000|本轮 T[45]|Round T[45]/);
  const entry = await strip.getByRole('button', { name: /查看账本|View ledger/ }).boundingBox();
  assert.ok(entry && entry.width >= 44 && entry.height >= 44, 'Ledger button has a usable touch target');
}

try {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { if ((await fetch(base + '/api/config')).ok) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  if (!singleProcessMode) browser = await launchBrowser();
  const routes = ['round', 'rewards', 'market', 'market?tab=cards', 'market?tab=cards&sub=sell', 'market?tab=cards&sub=orders', 'market?tab=fuse', 'team', 'team/invite'];
  const viewports = [[960, 768], [1024, 768], [1280, 800], [1440, 900], [1920, 1080], [390, 844], [360, 640], [320, 568]];
  for (const [width, height] of viewports) {
    for (const language of ['zh-CN', 'en-US']) {
      for (const theme of ['light', 'dark']) {
        const context = await contextFor({ demo: true, width, height, language, theme });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(String(error)));
        for (const route of routes) {
          await ready(page, `#/${route}`);
          await page.locator('#app-main .q-view').waitFor();
          await check(`${route} ${width}x${height} ${language} ${theme}`, async () => {
            assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
            assert.doesNotMatch(await page.locator('#app-main').innerText(), internalCopy);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'horizontal overflow');
            const shell = await page.locator('#tma-shell').boundingBox();
            assert.ok(width < 960 ? shell.width <= 800 : Math.abs(shell.width - width) <= 2);
            if (width >= 960) {
              const header = await page.locator('#app-header').boundingBox();
              assert.ok(Math.abs(header.width - width) <= 2, 'desktop header must span full viewport width');
              assert.ok(header.height >= 54 && header.height <= 68, `desktop header height ${header.height}`);
              const sidebar = await page.locator('#web-nav-column').boundingBox();
              const expectedSidebar = width >= 1200 ? 208 : 176;
              assert.ok(Math.abs(sidebar.width - expectedSidebar) <= 2, `desktop sidebar width ${sidebar.width} !== ${expectedSidebar}`);
              const nav = await page.locator('#web-nav-column > #app-tabbar').boundingBox();
              const main = await page.locator('#app-main').boundingBox();
              assert.ok(nav.x + nav.width < main.x, 'desktop sidebar navigation sits to the left of main content');
              assert.equal(await page.locator('#app-tabbar').getAttribute('aria-hidden'), null);
              assert.equal(await page.locator('#web-nav-column > .web-document-links').count(), 1, 'sidebar owns document links on desktop (no duplicate bottom footer)');
              const rowPositions = await page.locator('#app-tabbar .tab-item').evaluateAll(elements => elements.map(e => Math.round(e.getBoundingClientRect().top)));
              for (let i = 1; i < rowPositions.length; i += 1) {
                assert.ok(rowPositions[i] > rowPositions[i - 1], 'four desktop sidebar destinations stack vertically');
              }
              const paper = page.locator('.web-redpaper-header');
              assert.equal(await paper.isVisible(), true);
              assert.equal((await paper.innerText()).trim(), language === 'zh-CN' ? '红皮书' : 'Redpaper');
              assert.equal(await paper.getAttribute('href'), '/redpaper/');
              const paperBox = await paper.boundingBox();
              const walletBox = await page.locator('#btn-wallet-pill').boundingBox();
              const moreBox = await page.locator('#btn-header-more').boundingBox();
              assert.ok(paperBox.x + paperBox.width <= walletBox.x, 'Redpaper sits beside the wallet');
              assert.ok(paperBox.height >= 35.5 && paperBox.height <= 38.5, `header redpaper height ${paperBox.height}`);
              assert.ok(walletBox.height >= 35.5 && walletBox.height <= 38.5, `header wallet height ${walletBox.height}`);
              assert.ok(moreBox.height >= 35.5 && moreBox.height <= 38.5, `header settings height ${moreBox.height}`);
            } else {
              if (route !== 'team/invite') {
                const nav = await page.locator('#app-tabbar').boundingBox();
                assert.ok(nav.y >= height - 130);
              }
              assert.equal(await page.locator('#web-nav-column > .web-document-links').count(), 0, 'mobile keeps document links in footer');
            }
            const footerPaper = page.locator('.web-document-links .web-redpaper-link');
            assert.equal((await footerPaper.innerText()).trim(), language === 'zh-CN' ? '红皮书' : 'Redpaper');
            assert.equal(await footerPaper.getAttribute('href'), '/redpaper/');
            if (width < 960) {
              assert.ok(await footerPaper.evaluate(e => parseFloat(getComputedStyle(e).borderTopWidth) >= 2));
            }
            if (route.startsWith('market')) {
              const main = await page.locator('#quest-chest-view').boundingBox();
              const panel = await page.locator(route.includes('cards') ? '#qc-market-panel' : route.includes('fuse') ? '#qc-fusion-panel' : '#q-chest-mall-body').boundingBox();
              assert.ok(panel.width >= main.width - 4, 'market panel must use its content region');
            }
            if (route.startsWith('market')) {
              await assertSupplyStrip(page, '#qc-chest-supply', width);
            }
            if (route === 'market') {
              const supply = await page.locator('#qc-chest-supply').boundingBox();
              const art = await page.locator('#q-mall-head-card .q-art').boundingBox();
              assert.ok(supply.x + supply.width <= art.x + 1 || art.x + art.width <= supply.x + 1
                || supply.y + supply.height <= art.y + 1 || art.y + art.height <= supply.y + 1,
                `chest supply strip overlaps chest art: ${JSON.stringify({ supply, art })}`);
            }
            if (route === 'market?tab=cards' && [320, 1440].includes(width) && language === 'zh-CN' && theme === 'light') {
              await page.locator('#qc-chest-supply-open').click();
              await page.locator('.modal-sheet').waitFor({ state: 'visible' });
              await assertDialogLayout(page, width, height);
              await page.locator('#qc-ledger-overview').getByText('500,000 张', { exact: true }).waitFor();
              const anchors = page.locator('.qc-ledger-anchors-details');
              assert.equal(await anchors.evaluate(element => element.open), false);
              await page.locator('#qc-ledger-jump-anchors').click();
              assert.equal(await anchors.evaluate(element => element.open), true);
              const modalText = await page.locator('.modal-sheet').innerText();
              assert.ok((modalText.includes('liveSnapshotDigest') || modalText.includes('SHA-256')) && modalText.includes('Merkle Root'));
              assert.ok(modalText.includes('500,000') && modalText.includes('1,000,000'));
              assert.ok(!modalText.includes('340,000,000 A9'));
              await page.getByText('销毁与本轮限量', { exact: true }).click();
              assert.match(await page.locator('[data-qc-round-cap="T4"]').innerText(), /^\d+ \/ \d+$/);
              assert.match(await page.locator('[data-qc-round-cap="T5"]').innerText(), /^\d+ \/ \d+$/);
              assert.ok(await page.locator('.modal-sheet').evaluate(element => element.scrollWidth <= element.clientWidth + 1));
              await page.locator('#q-sheet-close').click();
            }
            if (route === 'round') {
              const howTo = page.locator('#q-stage-action-card details.q-how-to');
              assert.equal(await howTo.count(), 1, 'participation card has collapsible how-to');
              assert.equal(await howTo.evaluate(e => e.open), false, 'participation how-to is collapsed by default');
              const panel = howTo.locator('.q-how-panel');
              assert.equal(await panel.isVisible(), false);
              await howTo.locator('summary').press('Enter');
              assert.equal(await panel.isVisible(), true);
              assert.equal(await panel.locator('.q-how-steps li').count(), 3);
              assert.deepEqual(await panel.locator('.q-how-refunds dd').allTextContents(), ['95%', '90%', '85%']);
              assert.deepEqual(await panel.locator('.q-how-refunds > div:has(.q-how-current) dd').allTextContents(), ['95%']);
              assert.match(await panel.locator('.q-how-round').innerText(), /700,000,000 A9/);
              assert.match(await panel.locator('.q-how-steps').innerText(), /8\/12|8 of 12/);
              assert.equal(await panel.locator('.q-how-link').getAttribute('href'), '#/rules');
              assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
              await howTo.locator('summary').press('Enter');
              assert.equal(await panel.isVisible(), false);
            }
            if (route === 'market') {
              await assertChestAuditSeparated(page);
              const mallSub = (await page.locator('#q-mall-head-card > p').innerText()).trim();
              assert.equal(mallSub, language === 'zh-CN' ? '固定 A9 额度直发 + 冲关卡' : 'Fixed A9 + Quest Cards');
              assert.equal(await page.locator('.q-chest-card').count(), 6);
              const cardChildren = await page.locator('.q-chest-card').evaluateAll(els => els.map(e => e.children.length));
              assert.ok(cardChildren.every(n => n === 4), `each chest card must keep exactly 4 elements: ${JSON.stringify(cardChildren)}`);
              assert.equal(await page.locator('.q-chest-card .q-per, .q-chest-card [data-sku-price-split]').count(), 0, 'outer chest cards have no verbose sub-rows');
              if (width >= 960) {
                assert.equal(await page.locator('.q-chest-grid').evaluate(e => getComputedStyle(e).gridTemplateColumns.split(' ').length), 3);
                assert.equal(await page.locator('.q-chest-grid > *').count(), 6);
              }
              if ([320, 1440].includes(width) && language === 'zh-CN' && theme === 'light') {
                await page.locator('.q-chest-card').first().click();
                await page.locator('.modal-sheet').waitFor({ state: 'visible' });
                await assertDialogLayout(page, width, height);
                assert.equal((await page.locator('#q-buy-chest-price').innerText()).trim(), '0.99 GRAM');
                assert.equal((await page.locator('#q-buy-delivery-fee').innerText()).trim(), '0.06 GRAM');
                assert.equal((await page.locator('#q-buy-total-pay').innerText()).trim(), '1.05 GRAM');
                const buyText = await page.locator('.modal-sheet').innerText();
                assert.ok(buyText.includes('0.03 GRAM'), 'buy sheet discloses 0.03 GRAM refund fee');
                await page.locator('#q-sheet-close').click();
              }
            }
            if (route === 'market?tab=cards' && width >= 1440) {
              assert.equal(await page.locator('#qc-card-grid').evaluate(e => getComputedStyle(e).gridTemplateColumns.split(' ').length), 4);
            }
            const headerControls = await page.locator('.app-header button, .app-header a').evaluateAll(elements => elements.filter(e => {
              const r = e.getBoundingClientRect();
              return r.width && r.height && !e.disabled && e.checkVisibility();
            }).map(e => ({ tag: e.tagName, class: e.className, text: (e.innerText || e.getAttribute('aria-label') || '').trim(), width: e.getBoundingClientRect().width, height: e.getBoundingClientRect().height })));
            const minHeaderSize = width >= 960 ? 35.5 : 43.9;
            for (const control of headerControls) assert.ok(control.width >= minHeaderSize && control.height >= minHeaderSize, `small header target ${JSON.stringify(control)}`);
            const viewControls = await page.locator('.q-view button, .q-view a, .q-view summary').evaluateAll(elements => elements.filter(e => {
              const r = e.getBoundingClientRect();
              return r.width && r.height && !e.disabled && e.checkVisibility();
            }).map(e => ({ tag: e.tagName, class: e.className, text: (e.innerText || e.getAttribute('aria-label') || '').trim(), width: e.getBoundingClientRect().width, height: e.getBoundingClientRect().height })));
            for (const control of viewControls) assert.ok(control.width >= 43.9 && control.height >= 43.9, `small target ${JSON.stringify(control)}`);
            const clipped = await page.locator('.q-btn, .qc-subtab, .qc-tier-tab, .qc-sum-pill').evaluateAll(elements => elements.filter(e => e.checkVisibility() && e.getClientRects().length && e.scrollWidth > e.clientWidth + 1).map(e => e.innerText));
            assert.deepEqual(clipped, [], 'clipped control labels');
            if (route === 'round') {
              if (width < 960) {
                assert.equal(await page.locator('#qc-stage-goto-records-desktop').count(), 0);
                assert.equal(await page.locator('#q-stage-action-card #qc-stage-goto-records').isVisible(), true);
                assert.equal(await page.locator('#q-stage-action-card .q-stage-action-heading > h3').count(), 1);
                if (height <= 700) assert.equal(await page.locator('#quest-stage-view > .q-hero .q-hero-count').evaluate(e => getComputedStyle(e).fontSize), '30px');
              }
              if (width < 640 && height <= 700) {
                const action = await page.locator('#q-open-stake').boundingBox();
                const dock = await page.locator('#app-tabbar').boundingBox();
                assert.ok(action.y + action.height <= dock.y - 4, 'primary lock action must be above the dock on short screens');
              }
              const amountsFit = await page.locator('#q-pool-card .q-stat b').evaluateAll(elements => elements.every(e => {
                const range = document.createRange();
                range.selectNodeContents(e);
                return new Set([...range.getClientRects()].map(r => Math.round(r.top))).size <= 1;
              }));
              assert.ok(amountsFit, 'pool amounts must remain on one line');
            }
            if (route === 'rewards') {
              const claim = page.locator('#q-tickets-card [data-q-tk-claim]').first();
              assert.ok(await claim.evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'clipped claim label');
              if (width >= 960) {
                await assertVaultInventory(page);
                assert.equal(await page.locator('#q-instant-curve-card').isVisible(), false, 'cashout estimate is opened from its ticket');
              }
              const contrasts = await page.locator('.qc-sum-pill').evaluateAll(elements => elements.map(e => {
                const parse = css => {
                  const values = css.match(/[0-9.]+/g).map(Number);
                  return [values[0], values[1], values[2], values[3] ?? 1];
                };
                const composite = (front, back) => {
                  const alpha = front[3] + back[3] * (1 - front[3]);
                  if (!alpha) return [0, 0, 0, 0];
                  return [0, 1, 2].map(i => (front[i] * front[3] + back[i] * back[3] * (1 - front[3])) / alpha).concat(alpha);
                };
                let backgroundColor = [0, 0, 0, 0];
                for (let node = e; node && backgroundColor[3] < .999; node = node.parentElement) {
                  backgroundColor = composite(backgroundColor, parse(getComputedStyle(node).backgroundColor));
                }
                backgroundColor = composite(backgroundColor, [255, 255, 255, 1]);
                const foregroundColor = composite(parse(getComputedStyle(e).color), backgroundColor);
                const luminance = rgb => {
                  const channels = rgb.slice(0, 3).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
                  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
                };
                const foreground = luminance(foregroundColor);
                const background = luminance(backgroundColor);
                return { text: e.innerText, ratio: (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05) };
              }));
              for (const item of contrasts) assert.ok(item.ratio >= 4.5, `filter contrast ${JSON.stringify(item)}`);
            }
            if (route === 'team') {
              assert.equal(await page.locator('#q-promo-cap-card').count(), 0);
              if (width >= 960) {
                const [left, right] = await Promise.all(
                  ['#q-free-ladder-card', '#team-commission-summary'].map(selector => page.locator(selector).boundingBox())
                );
                assert.ok(Math.abs(left.y - right.y) <= 2 && Math.abs(left.width - right.width) <= 2, 'squad columns should align and have equal width');
              }
              if (language === 'en-US') {
                const teamTitle = (await page.locator('#quest-team-view .q-team-hero .q-hero-count').innerText()).trim();
                assert.ok(!/[一-鿿]/.test(teamTitle), `team en-US title contains Chinese: ${teamTitle}`);
                assert.equal(teamTitle, 'A9 Squad');
              }
            }
            if (route === 'team/invite') {
              await page.locator('.q-invite-details').waitFor({ state: 'visible' });
              assert.equal(await page.locator('#q-team-round-report-card').count(), 0);
            }
          });
          await page.screenshot({ path: path.join(out, `${route.replaceAll(/[^a-z0-9]/gi, '-')}-${width}-${language}-${theme}.png`), fullPage: true });
        }
        await check(`purchase dialog ${width} ${language} ${theme}`, async () => {
          await ready(page, '#/market');
          await page.locator('[data-pick-sku]').first().click();
          await assertDialogLayout(page, width, height);
          await page.screenshot({ path: path.join(out, `purchase-${width}-${language}-${theme}.png`) });
          await page.keyboard.press('Escape');
        });
        await check(`fusion dialog ${width} ${language} ${theme}`, async () => {
          await ready(page, '#/market?tab=fuse');
          await page.locator('[data-qc-fuse]').first().click();
          await assertDialogLayout(page, width, height);
          await page.screenshot({ path: path.join(out, `fusion-confirm-${width}-${language}-${theme}.png`) });
          await page.keyboard.press('Escape');
        });
        await check(`lock dialog ${width} ${language} ${theme}`, async () => {
          await ready(page);
          await page.locator('#q-open-stake').click();
          await assertDialogLayout(page, width, height);
          await page.locator('#q-sheet-close').focus();
          await page.keyboard.press('Shift+Tab');
          assert.equal(await page.evaluate(() => document.activeElement.id), 'q-stake-next');
          await page.keyboard.press('Tab');
          assert.equal(await page.evaluate(() => document.activeElement.id), 'q-sheet-close');
          await page.locator('#q-stake-next').click();
          await assertDialogLayout(page, width, height);
          await page.screenshot({ path: path.join(out, `lock-confirm-${width}-${language}-${theme}.png`) });
          await page.keyboard.press('Escape');
        });
        await check(`12 hourly periods and corrected demo clock ${width} ${language} ${theme}`, async () => {
          if (width === 390 && language === 'zh-CN' && theme === 'light') {
            await page.waitForTimeout(1500);
            assert.equal(await page.locator('#q-race-card .q-race-chart-canvas').count(), 0);
          }
          await page.evaluate(async () => {
            const { store } = await import('/app/js/store.js');
            const { setDemoRoundStage } = await import('/app/js/demo-data.js');
            store.update(s => setDemoRoundStage(s.round, 'observation'));
            await (await import('/app/js/app.js')).renderCurrentRoute();
          });
          await page.locator('#quest-stage-view[data-stage="charge"]').waitFor();
          assert.equal(await page.locator('#q-race-card [data-q-flag-idx]').count(), 12);
          const ratio = await page.evaluate(async () => { const r = (await import('/app/js/store.js')).store.state.round; return r.targetPrice / r.roundBasePrice; });
          assert.ok(ratio >= 1.3 && ratio <= 2);
          const clock = await page.locator('#round-cd').innerText();
          assert.ok(Number(clock.split(':')[0]) <= 12, clock);
          await page.locator('#q-race-card [data-q-flag-idx="1"]').click();
          await page.locator('#q-flag-detail').waitFor();
          assert.equal(await page.locator('#q-race-card .q-race-chart-canvas').count(), 0);
          assert.equal(await page.locator('#q-race-card .q-price-cell').count(), 2);
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({ path: path.join(out, `push-${width}-${language}-${theme}.png`), fullPage: true });
        });
        await check(`rules and help ${width} ${language} ${theme}`, async () => {
          await ready(page, '#/rules');
          const guide = page.locator('.user-guide');
          await guide.waitFor();
          assert.match(await guide.innerText(), /\+0\.06 GRAM/);
          await guide.locator('#rules-section-matrix summary').click();
          await guide.locator('#rules-section-audit summary').click();
          assert.doesNotMatch(await guide.innerText(), internalCopy);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        });
        await check(`redpaper ${width} ${language} ${theme}`, async () => {
          await page.goto(base + '/redpaper/', { waitUntil: 'networkidle' });
          assert.equal(await page.locator('html').getAttribute('lang'), language === 'en-US' ? 'en' : 'zh-CN');
          assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
          assert.equal(await page.locator('.paper-chapter').count(), 5);
          const copy = await page.locator('#paper-main').innerText();
          assert.doesNotMatch(copy, internalCopy);
          for (const rule of ['10,000,000,000 A9', '7,000,000,000 A9', '24H', '12H', '95%', '90%', '85%']) assert.ok(copy.includes(rule), rule);
          await page.locator('#paper-principal').fill('2000');
          assert.equal((await page.locator('#paper-reward-cap').innerText()).trim(), '10,000 A9');
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
          await page.screenshot({ path: path.join(out, `redpaper-${width}-${language}-${theme}.png`), fullPage: true });
        });
        await check(`demo scripts ${width} ${language} ${theme}`, () => assert.deepEqual(errors, []));
        await context.close();
      }
    }
  }
  for (const width of [960, 1199, 1200]) {
    for (const language of ['zh-CN', 'en-US']) {
      for (const theme of ['light', 'dark']) {
        const context = await contextFor({ demo: true, width, height: 900, language, theme });
        const page = await context.newPage();
        await ready(page, '#/rewards');
        await check(`vault inventory readable at boundary ${width} ${language} ${theme}`, () => assertVaultInventory(page));
        await page.screenshot({ path: path.join(out, `vault-boundary-${width}-${language}-${theme}.png`), fullPage: true });
        await context.close();
      }
    }
  }
  for (const [width, height] of [[390, 844], [320, 568], [1440, 900]]) {
    for (const language of ['zh-CN', 'en-US']) {
      for (const theme of ['light', 'dark']) {
        const context = await contextFor({ demo: true, telegram: true, width, height, language, theme });
        const page = await context.newPage();
        await check(`Telegram keeps compact layout ${width} ${language} ${theme}`, async () => {
          await ready(page);
          assert.equal(await page.locator('html').getAttribute('data-surface'), 'telegram');
          assert.equal(await page.locator('#web-nav-column').count(), 0);
          assert.equal(await page.locator('#qc-stage-goto-records-desktop').count(), 0);
          assert.equal(await page.locator('#q-stage-action-card #qc-stage-goto-records').isVisible(), true);
          if (width === 320) assert.equal(await page.locator('#quest-stage-view > .q-hero .q-hero-count').evaluate(e => getComputedStyle(e).fontSize), '30px');
          const dock = await page.locator('#app-tabbar').boundingBox();
          assert.ok(dock.y >= height - 130 && dock.width <= 416);
          await page.screenshot({ path: path.join(out, `telegram-round-${width}-${language}-${theme}.png`), fullPage: true });
          await ready(page, '#/market');
          await assertChestAuditSeparated(page);
          assert.equal(await page.locator('#app-main + .web-document-links .web-redpaper-link').isVisible(), true);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        });
        await context.close();
      }
    }
  }
  {
    const context = await contextFor({ demo: true });
    const page = await context.newPage();
    await ready(page);
    await check('stage records stay visible across desktop breakpoint and preserve back history', async () => {
      assert.equal(await page.locator('#qc-stage-goto-records-desktop').count(), 0);
      assert.equal(await page.locator('#q-stage-action-card #qc-stage-goto-records').isVisible(), true);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('#q-stage-action-card #qc-stage-goto-records').waitFor({ state: 'visible' });
      await page.setViewportSize({ width: 960, height: 900 });
      await page.locator('#q-stage-action-card #qc-stage-goto-records').click();
      await page.waitForURL('**/#/records');
      await page.locator('a[href="#/round?history=1"]').click();
      await page.waitForURL('**/#/round?history=1');
      await page.locator('#q-stage-history-card[open]').waitFor();
      await page.goBack();
      await page.waitForURL('**/#/records');
      await page.goBack();
      await page.locator('#q-stage-action-card').waitFor();
      assert.equal(await page.locator('#q-stage-action-card #qc-stage-goto-records').isVisible(), true);
    });
    await context.close();
  }
  {
    const context = await contextFor({ demo: true, width: 390, height: 844 });
    const page = await context.newPage();
    await ready(page, '#/rewards');
    await check('vault recent activity opens full records with filters', async () => {
      await page.locator('#q-vault-activity a[href="#/records?type=other"]').click();
      await page.waitForURL('**/#/records?type=other');
      await page.locator('#records-activity-root [data-activity-filter="cards"]').click();
      assert.equal(await page.locator('#records-activity-root [data-activity-filter="cards"]').getAttribute('aria-pressed'), 'true');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.locator('a[href="#/rewards?panel=legacy"]').click();
      await page.waitForURL('**/#/rewards?panel=legacy');
      await page.locator('#q-promo-vault-card').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#q-promo-vault-card').evaluate(element => element.open), true);
      await ready(page, '#/rewards');
      assert.equal(await page.locator('#q-promo-vault-card').isVisible(), false);
      await page.locator('.q-vault-cashout-compare summary').first().click();
      await page.locator('[data-q-open-curve]').first().click();
      assert.equal(await page.locator('#q-instant-curve-card').isVisible(), true);
    });
    await context.close();
  }
  {
    const context = await contextFor({ demo: true, width: 390, height: 844 });
    const page = await context.newPage();
    await ready(page);
    await check('first lock bill includes principal, cards, demo label and focus return', async () => {
      await page.locator('#q-open-stake').click();
      const amount = await page.locator('#q-stake-input').inputValue();
      assert.equal(await page.locator('#q-stake-input').isEditable(), false);
      await page.locator('#q-stake-next').click();
      assert.ok((await page.locator('.q-bill-principal').innerText()).includes(amount));
      assert.match(await page.locator('#q-stake-bill-cards').innerText(), /T[1-5]/);
      assert.match(await page.locator('#q-stake-submit').innerText(), /模拟/);
      await page.locator('.q-mode-notice').waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'q-open-stake');
    });
    await check('new page starts at top and browser back restores its scroll', async () => {
      await page.evaluate(() => window.scrollTo(0, 500));
      await page.locator('#app-tabbar [data-tab-key="market"]').click();
      await page.locator('#quest-chest-view').waitFor();
      await page.waitForFunction(() => window.scrollY === 0);
      await page.goBack();
      await page.locator('#quest-stage-view').waitFor();
      await page.waitForFunction(() => window.scrollY >= 490);
    });
    await context.close();
  }
  {
    const context = await contextFor({ demo: true });
    const page = await context.newPage();
    await ready(page);
    await check('closing a dialog restores focus to a recreated trigger', async () => {
      await page.locator('#q-open-stake').click();
      await page.evaluate(() => {
        const trigger = document.getElementById('q-open-stake');
        trigger.replaceWith(trigger.cloneNode(true));
      });
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'q-open-stake');
    });
    await check('document links retain keyboard focus across store notifications', async () => {
      await page.locator('.web-document-links a').first().focus();
      await page.evaluate(async () => (await import('/app/js/store.js')).store.update(() => {}));
      assert.equal(await page.evaluate(() => document.activeElement.closest('.web-document-links') !== null), true);
    });
    await check('desktop navigation survives header updates and follows visual Tab order', async () => {
      await page.locator('#app-tabbar [data-tab-key="market"]').focus();
      await page.evaluate(async () => (await import('/app/js/store.js')).store.update(s => { s.user.a9Available += 1; }));
      assert.equal(await page.evaluate(() => document.activeElement.dataset.tabKey), 'market');
      await page.locator('.quest-brand').focus();
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.classList.contains('web-redpaper-header')), true);
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-wallet-pill');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-header-more');
      for (const tab of ['round', 'rewards', 'market', 'team']) {
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.tabKey), tab);
      }
    });
    await check('stack pages keep desktop navigation and restore mobile visibility on resize', async () => {
      await ready(page, '#/rules');
      await page.locator('#web-nav-column > #app-tabbar').waitFor();
      assert.equal(await page.locator('#web-nav-column > .web-document-links').count(), 1);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('#app-tabbar.hidden').waitFor({ state: 'attached' });
      assert.equal(await page.locator('#app-tabbar').getAttribute('aria-hidden'), 'true');
      assert.equal(await page.locator('.web-redpaper-header').isVisible(), false);
      await page.setViewportSize({ width: 1024, height: 768 });
      await page.locator('#web-nav-column > #app-tabbar:not(.hidden)').waitFor();
      assert.equal(await page.locator('#app-tabbar').getAttribute('aria-hidden'), null);
      await page.locator('#app-tabbar [data-tab-key="market"]').click();
      await page.locator('#quest-chest-view').waitFor();
      await page.goBack();
      assert.match(page.url(), /#\/rules$/);
    });
    await check('Redpaper preserves validated referral codes and opens the document', async () => {
      await page.goto(base + '/?ref=ab12cd#/round', { waitUntil: 'networkidle' });
      for (const selector of ['.web-redpaper-header', '.web-document-links .web-redpaper-link']) {
        assert.equal(await page.locator(selector).getAttribute('href'), '/redpaper/?ref=AB12CD');
      }
      await page.locator('.web-redpaper-header').click();
      await page.waitForURL('**/redpaper/?ref=AB12CD');
      assert.match(await page.locator('h1').innerText(), /红皮书|Redpaper/);
      await page.goto(base + '/?ref=%22%3E%3Csvg%3E#/round', { waitUntil: 'networkidle' });
      assert.equal(await page.locator('.web-redpaper-header').getAttribute('href'), '/redpaper/');
    });
    await context.close();
  }
  {
    const context = await contextFor({ width: 390, height: 844 });
    const page = await context.newPage();
    let targetOverride = null;
    await context.route(/\/api\/rounds\/\d+(\?|$)/, async route => {
      if (!targetOverride) return route.continue();
      const response = await route.fetch();
      const json = await response.json();
      json.data.targetPriceUsdE8 = targetOverride;
      await route.fulfill({ response, json });
    });
    await check('round risk disclosure stays open or closed as selected during live refresh', async () => {
      await page.goto(base + '/?poll=1000#/round', { waitUntil: 'networkidle' });
      const details = page.locator('#q-stage-action-card > .q-how-to');
      const summary = details.locator('summary');
      const initialTarget = await page.evaluate(async () => (await import('/app/js/store.js')).store.state.round.targetPrice);
      const readAfterPoll = async (offset) => {
        targetOverride = String(Math.round(initialTarget * 1e8) + offset);
        await page.waitForFunction(async (raw) => {
          const { store } = await import('/app/js/store.js');
          return Math.round(store.state.round.targetPrice * 1e8) === Number(raw);
        }, targetOverride);
      };
      assert.equal(await details.evaluate(element => element.open), false);
      await summary.click();
      await readAfterPoll(100);
      assert.equal(await details.evaluate(element => element.open), true);
      await summary.click();
      await readAfterPoll(200);
      assert.equal(await details.evaluate(element => element.open), false);
    });
    await context.close();
  }
  for (const [width, height] of [[320, 568], [1440, 900]]) {
    const context = await contextFor({ width, height });
    const page = await context.newPage();
    let configUnavailable = true;
    await context.route('**/api/config*', route => configUnavailable
      ? route.fulfill({ status: 503, json: { ok: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Temporarily unavailable' } } })
      : route.continue());
    await check(`live configuration failure and retry ${width}`, async () => {
      await ready(page);
      await page.locator('#a9-notice-retry').waitFor();
      await page.locator('[data-round-notice="unavailable"]').waitFor();
      assert.equal(await page.evaluate(async () => (await import('/app/js/config.js')).config.isDemo), false);
      configUnavailable = false;
      await page.locator('#a9-notice-retry').click();
      await page.locator('#a9-round-status-notice').waitFor({ state: 'detached' });
      await page.locator('#quest-stage-view').waitFor();
      assert.equal(await page.evaluate(async () => (await import('/app/js/store.js')).store.fundsEnabled), false);
      await ready(page, '#/market?tab=cards');
      await page.locator('#qc-market-block-notice').waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    });
    await context.close();
  }
  {
    const context = await contextFor({ session: true });
    const page = await context.newPage();
    await ready(page, '#/rewards'); await verified(page);
    await check('shared card inventory matches actual backend', async () => {
      const api = await (await context.request.get(base + '/api/cards/mine')).json();
      assert.equal(api.data.cards[0].tier, 'T2');
      await page.locator('#q-vault-quest-cards-card .qc-vault-inventory > summary').click();
      const face = page.locator('#q-vault-quest-cards-card .qc-group-row .qc-cart-face').first();
      await face.waitFor({ state: 'visible' });
      assert.match(await face.innerText(), /1,000/);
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
      try { await page.locator('[name="teamId"]').fill('TM-WEB'); }
      catch (error) { throw new Error(`${error}\nURL: ${page.url()}\nPage: ${(await page.locator('#app-main').innerText()).slice(0, 1000)}`); }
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
    const context = await contextFor({ session: true });
    const page = await context.newPage();
    await ready(page); await verified(page);
    await check('a queued old history event cannot hide a newer route', async () => {
      await page.locator('#quest-stage-view').waitFor({ state: 'visible' });
      await page.evaluate(() => {
        const previous = location.href;
        history.replaceState(null, '', '#/team/bind-tg');
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: previous, newURL: previous }));
      });
      await page.locator('#live-tg-bind-form [name="teamId"]').waitFor({ state: 'visible' });
      assert.match(page.url(), /#\/team\/bind-tg$/);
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
    const context = await contextFor({ session: true });
    await context.addInitScript(() => sessionStorage.setItem('a9_referrer_id_v1', 'ABC234'));
    const page = await context.newPage();
    await context.route('**/api/referral/attribution', async route => {
      await route.fulfill({ json: { ok: true, data: { referrerId: null }, ts: Date.now() } });
    });
    await check('wallet return submits session referral after verification', async () => {
      const request = page.waitForRequest('**/api/referral/attribution');
      await page.goto(base + '/?startapp=tonconnect_round', { waitUntil: 'networkidle' });
      await verified(page);
      const attribution = (await request).postDataJSON();
      assert.equal(attribution.referrerId, 'ABC234');
      assert.equal(attribution.startapp, null);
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
