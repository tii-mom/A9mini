/**
 * A9 Batch 2 — Battle Report & Deep-Link Black-Box QA Suite
 *
 * Usage:
 *   node output/acceptance/product-review-20261129/2/B-history-qa/run-history-qa.mjs [--port=18762] [--report-only]
 *   bun  output/acceptance/product-review-20261129/2/B-history-qa/run-history-qa.mjs [--port=18762] [--report-only]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMockServer } from './mock-server.mjs';
import { launchBrowser } from './cdp-browser.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const args = process.argv.slice(2);
const portArg = args.find((a) => a.startsWith('--port='));
const PORT = Number(portArg ? portArg.split('=')[1] : (process.env.QA_PORT || 18762));
const REPORT_ONLY = args.includes('--report-only');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseUsd(str) {
  if (!str) return null;
  const m = String(str).match(/\$([0-9]+(?:\.[0-9]+)?)/);
  return m ? Number(m[1]) : null;
}

function usdEquals(str, expected) {
  const n = parseUsd(str);
  return n !== null && Math.abs(n - expected) < 1e-6;
}

function containsUsd(str, expected) {
  if (!str) return false;
  const matches = String(str).match(/\$[0-9]+(?:\.[0-9]+)?/g) || [];
  return matches.some((m) => Math.abs(Number(m.slice(1)) - expected) < 1e-6);
}

async function inspectStagePage(page, { clickSlot = 1 } = {}) {
  if (clickSlot !== null) {
    await page.evaluate(`
      const btn = document.querySelector('[data-q-flag-idx="${clickSlot}"]');
      if (btn && !btn.disabled) btn.click();
    `);
    await sleep(220);
  }
  return page.evaluate(`
    const txt = (sel) => {
      const el = document.querySelector(sel);
      return el ? el.innerText.replace(/\\s+/g, ' ').trim() : null;
    };
    const allTxt = (sel) => Array.from(document.querySelectorAll(sel)).map((e) => e.innerText.replace(/\\s+/g, ' ').trim());
    const buttons = Array.from(document.querySelectorAll('main button, main a.q-btn, main a.btn')).map((el) => ({
      id: el.id || null,
      text: el.innerText.replace(/\\s+/g, ' ').trim(),
      href: el.getAttribute('href') || null,
      disabled: Boolean(el.disabled),
    }));
    const shareButtons = buttons.filter((b) =>
      /分享|share|复制链接|copy link/i.test(b.text) || /share/i.test(b.id || '')
    );
    const currentRoundButtons = buttons.filter((b) =>
      /当前关|当前轮|回当前|view current|current stage|current round/i.test(b.text) || /current/i.test(b.id || '')
    );
    const flags = Array.from(document.querySelectorAll('[data-q-flag-idx]')).map((el) => ({
      idx: Number(el.dataset.qFlagIdx),
      cls: el.className,
      aria: el.getAttribute('aria-label'),
      pressed: el.getAttribute('aria-pressed'),
      disabled: el.disabled,
    }));
    const chartPoints = Array.from(document.querySelectorAll('[data-race-point]')).map((el) => ({
      slot: Number(el.dataset.racePoint),
      aria: el.getAttribute('aria-label'),
      cls: el.className,
    }));
    const poolStats = allTxt('#q-pool-card .q-stat');
    const fullMainText = (document.querySelector('main')?.innerText || '').replace(/\\s+/g, ' ').trim();
    const storageDump = (() => {
      try {
        return {
          localStorageKeys: Object.keys(localStorage),
          sessionStorageKeys: Object.keys(sessionStorage),
        };
      } catch (_) {
        return { localStorageKeys: [], sessionStorageKeys: [], inaccessible: true };
      }
    })();
    return {
      url: location.href,
      hash: location.hash,
      headerBrand: txt('.quest-brand-copy'),
      headerStageLabel: txt('.quest-brand-copy small'),
      walletPill: txt('#btn-wallet-pill'),
      stageAttr: document.querySelector('#quest-stage-view')?.dataset?.stage || null,
      heroTag: txt('.q-cart-tag'),
      heroPhase: txt('.q-phase-pill'),
      heroLabel: txt('.q-hero-label'),
      heroCount: txt('.q-hero-count'),
      heroSub: txt('.q-hero-sub'),
      heroCta: txt('.q-hero-ctas') || txt('.q-hero-note'),
      deeplinkBanner: txt('#q-deeplink-banner'),
      raceChip: txt('#q-race-card .q-chip'),
      chartTargetPrice: txt('.q-target-price'),
      chartCurrentPrice: txt('.q-price-cell b'),
      chartBaseLabel: txt('.q-race-line-label.is-base'),
      chartTargetLabel: txt('.q-race-line-label.is-target'),
      chartStatus: txt('.q-chart-status'),
      chartMeta: txt('.q-chart-meta'),
      chartPointsCount: chartPoints.length,
      chartPoint1Aria: chartPoints.find((p) => p.slot === 1)?.aria || null,
      flagStatus: txt('#q-flag-status'),
      slotDetail: txt('#q-flag-detail'),
      slotDetailIndex: document.querySelector('#q-flag-detail')?.dataset?.flagIndex || null,
      flagsSummary: {
        total: flags.length,
        pass: flags.filter((f) => f.cls.includes('pass')).length,
        fail: flags.filter((f) => f.cls.includes('fail')).length,
        now: flags.filter((f) => f.cls.includes('now')).length,
        missing: flags.filter((f) => f.cls.includes('missing')).length,
        idle: flags.filter((f) => f.cls.includes('idle')).length,
      },
      poolStats,
      shareButtons,
      currentRoundButtons,
      buttonsCount: buttons.length,
      mainTextHead: fullMainText.slice(0, 600),
      fullMainText,
      qaHooks: window.__QA_HOOKS__,
      storageDump,
    };
  `);
}

async function exerciseShareSheet(page) {
  await page.evaluate(`
    const btns = Array.from(document.querySelectorAll('main button, main a.q-btn, main a.btn'));
    const sb = btns.find((b) => /分享|share/i.test(b.innerText) || /share/i.test(b.id || ''));
    sb?.click();
  `);
  await sleep(300);
  const modalInfo = await page.evaluate(`
    const mr = document.querySelector('#modal-root');
    const visible = Boolean(mr && !mr.classList.contains('hidden'));
    const text = visible ? mr.innerText.replace(/\\s+/g, ' ').trim() : '';
    const btns = visible ? Array.from(mr.querySelectorAll('button')).map((b) => ({
      id: b.id || null,
      text: b.innerText.replace(/\\s+/g, ' ').trim(),
      aria: b.getAttribute('aria-label') || null,
    })) : [];
    return { visible, text, btns };
  `);
  if (!modalInfo.visible) {
    const hooks = await page.evaluate(`return window.__QA_HOOKS__;`);
    return {
      modalOpened: false,
      modalText: '',
      modalBtns: [],
      cancelClosedCleanly: false,
      copiedLink: hooks.clipboardWrites.at(-1) || null,
      hooks,
    };
  }

  // Test Cancel Share
  await page.evaluate(`
    const mr = document.querySelector('#modal-root');
    const closeBtn = Array.from(mr.querySelectorAll('button')).find((b) =>
      /取消|关闭|cancel|close/i.test(b.innerText) || /close/i.test(b.getAttribute('aria-label') || '') || /close|cancel/i.test(b.id || '')
    );
    closeBtn?.click();
  `);
  await sleep(220);
  const cancelClosedCleanly = await page.evaluate(`
    const mr = document.querySelector('#modal-root');
    const hooks = window.__QA_HOOKS__;
    return Boolean(mr && mr.classList.contains('hidden')) && hooks.openedUrls.length === 0 && hooks.clipboardWrites.length === 0;
  `);

  // Re-open and test Copy Link
  await page.evaluate(`
    const btns = Array.from(document.querySelectorAll('main button, main a.q-btn, main a.btn'));
    const sb = btns.find((b) => /分享|share/i.test(b.innerText) || /share/i.test(b.id || ''));
    sb?.click();
  `);
  await sleep(260);
  await page.evaluate(`
    const mr = document.querySelector('#modal-root');
    const copyBtn = Array.from(mr.querySelectorAll('button')).find((b) =>
      /复制|copy/i.test(b.innerText) || /copy/i.test(b.id || '')
    );
    copyBtn?.click();
  `);
  await sleep(220);
  const hooks = await page.evaluate(`return window.__QA_HOOKS__;`);
  return {
    modalOpened: true,
    modalText: modalInfo.text,
    modalBtns: modalInfo.btns,
    cancelClosedCleanly,
    copiedLink: hooks.clipboardWrites.at(-1) || null,
    hooks,
  };
}

const results = [];
const logLines = [];

function log(line) {
  logLines.push(line);
  console.log(line);
}

function recordTest(id, title, checks, meta = {}) {
  const failedChecks = checks.filter((c) => !c.pass);
  const status = failedChecks.length === 0 ? 'PASS' : 'FAIL';
  results.push({ id, title, status, checks, failedChecks, ...meta });
  log(`[${status}] ${id} — ${title}`);
  for (const c of checks) {
    if (!c.pass) {
      log(`   ✗ ${c.name}: expected=${JSON.stringify(c.expected)} | actual=${JSON.stringify(c.actual)}`);
    } else {
      log(`   ✓ ${c.name}: ${JSON.stringify(c.actual)}`);
    }
  }
}

async function runAll() {
  const mock = createMockServer(PORT);
  await mock.start();
  const BASE_URL = mock.baseUrl;
  const browser = await launchBrowser(__dirname);
  log(`A9 Batch 2 History & Deep-Link QA Run @ ${new Date().toISOString()}`);
  log(`Local Server: ${BASE_URL} | Browser: ${browser.version} | Mode: live (mocked local API, external blocked)`);
  log('');

  try {
    // =========================================================================
    // T0: Current Candidate Entry Reproduction (Current=R3, Open startapp=round_2)
    // =========================================================================
    {
      mock.setScenario('baseline');
      const page = await browser.newIsolatedPage();
      await page.goto(`${BASE_URL}/?mode=live&startapp=round_2`, 1100);
      const snap = await inspectStagePage(page, { clickSlot: 1 });
      const shareRes = await exerciseShareSheet(page);
      await page.screenshot('00-repro-r2-when-r3.png');
      const reqPaths = mock.getApiLog().map((r) => r.pathname);
      recordTest('T0', '当前候选复现：当前第 3 关，访客打开第 2 关分享链接 (?mode=live&startapp=round_2)', [
        { name: '页面标题为第 2 关（非第 3 关）', expected: '包含 STAGE 02 / 第 02 关', actual: `${snap.heroTag} (header: ${snap.headerStageLabel})`, pass: /02|第\s*2\s*关|Stage\s*0?2/i.test(String(snap.heroTag || '')) },
        { name: '向服务端请求了 /api/rounds/2', expected: '包含 /api/rounds/2', actual: reqPaths, pass: reqPaths.includes('/api/rounds/2') },
        { name: '图表目标价属于第 2 关 ($0.0222)', expected: '$0.0222', actual: snap.chartTargetPrice, pass: usdEquals(snap.chartTargetPrice, 0.0222) },
        { name: '第 1 时段详情属于第 2 关 ($0.0255 / 目标 $0.0222)', expected: '含 $0.0255 与 $0.0222', actual: snap.slotDetail, pass: containsUsd(snap.slotDetail, 0.0255) && containsUsd(snap.slotDetail, 0.0222) },
        { name: '提供独立「查看当前关」入口', expected: '>= 1 个查看当前关按钮', actual: snap.currentRoundButtons, pass: snap.currentRoundButtons.length > 0 },
        { name: '再次分享生成的链接指向第 2 关（非第 3 关）', expected: '分享链接含 round_2 或 /round/2', actual: { shareButtons: snap.shareButtons, copiedLink: shareRes.copiedLink }, pass: snap.shareButtons.length > 0 && Boolean(shareRes.copiedLink && /(?:round_2|\/round\/2)(?:$|[^0-9])/.test(shareRes.copiedLink)) },
      ], {
        screenshot: '00-repro-r2-when-r3.png',
        snapshot: {
          heroTag: snap.heroTag,
          headerStageLabel: snap.headerStageLabel,
          heroPhase: snap.heroPhase,
          chartTargetPrice: snap.chartTargetPrice,
          chartBaseLabel: snap.chartBaseLabel,
          raceChip: snap.raceChip,
          slotDetail: snap.slotDetail,
          currentRoundButtons: snap.currentRoundButtons,
          shareButtons: snap.shareButtons,
          copiedLink: shareRes.copiedLink,
          shareModalBtns: shareRes.modalBtns,
        },
        apiRequests: reqPaths,
        reproSteps: `打开 ${BASE_URL}/?mode=live&startapp=round_2（mock 当前轮=R3, 历史轮=R2），点击第 1 格并触发分享复制链接。`,
      });
      await page.close();
    }

    // =========================================================================
    // T1: Historical vs Current Round Data Isolation (Assert EVERY item)
    // =========================================================================
    {
      mock.setScenario('baseline');
      const page = await browser.newIsolatedPage();
      await page.goto(`${BASE_URL}/?mode=live&startapp=round_2`, 1100);
      const snap = await inspectStagePage(page, { clickSlot: 1 });
      await page.screenshot('01-data-isolation-r2.png');
      const fullText = snap.fullMainText;
      const r3Leaks = [];
      if (containsUsd(fullText, 0.0333)) r3Leaks.push('$0.0333');
      if (containsUsd(fullText, 0.0341)) r3Leaks.push('$0.0341');
      if (containsUsd(fullText, 0.0352)) r3Leaks.push('$0.0352');
      if (fullText.includes('733,000,000')) r3Leaks.push('733,000,000');
      if (fullText.includes('33,333,000')) r3Leaks.push('33,333,000');
      recordTest('T1', '样例 1：历史轮 R2 vs 当前轮 R3 逐项数据隔离断言', [
        { name: '主卡轮次标题为第 02 关', expected: 'STAGE 02 / 第 02 关', actual: snap.heroTag, pass: /02|第\s*2\s*关/i.test(String(snap.heroTag || '')) },
        { name: '目标价为 R2 ($0.0222) 且不含 R3 ($0.0333)', expected: '$0.0222', actual: snap.chartTargetPrice, pass: usdEquals(snap.chartTargetPrice, 0.0222) },
        { name: '基准价为 R2 ($0.0150) 且不含 R3 ($0.0222 基准)', expected: '$0.0150', actual: snap.chartBaseLabel, pass: containsUsd(snap.chartBaseLabel, 0.015) },
        { name: '达标格数为 R2 (10 / 12) 且非 R3 (3 / 12)', expected: '10 / 12', actual: snap.raceChip, pass: Boolean(snap.raceChip && snap.raceChip.includes('10 / 12')) },
        { name: '12 格旗帜通过数为 10 格（R2）、未达标 2 格', expected: { pass: 10, fail: 2 }, actual: { pass: snap.flagsSummary.pass, fail: snap.flagsSummary.fail }, pass: snap.flagsSummary.pass === 10 && snap.flagsSummary.fail === 2 },
        { name: '结算状态为 R2 已结算通关（非 R3 12 小时冲价）', expected: '已结算通关 / Passed & Settled', actual: `${snap.heroPhase} | ${snap.flagStatus}`, pass: /通关|Passed/i.test(`${snap.heroPhase} ${snap.flagStatus}`) && !/12\s*小时冲价|Push Live/i.test(String(snap.heroPhase || '')) },
        { name: '点击第 1 格详情为 R2 均价 $0.0255（非 R3 $0.0341）', expected: '$0.0255 / 目标 $0.0222', actual: snap.slotDetail, pass: containsUsd(snap.slotDetail, 0.0255) && containsUsd(snap.slotDetail, 0.0222) },
        { name: '正文完全无当前轮 R3 数据串入（$0.0333/$0.0341/$0.0352/733M/33.3M）', expected: [], actual: r3Leaks, pass: r3Leaks.length === 0 },
      ], {
        screenshot: '01-data-isolation-r2.png',
        reproSteps: `场景 baseline 下打开 ${BASE_URL}/?mode=live&startapp=round_2，点击第 1 格并逐项核对标题、目标价、基准价、12 格旗帜、结算态、时段详情与正文防串轮。`,
      });
      await page.close();
    }

    // =========================================================================
    // T2: Race Condition — Open R1 (slow 950ms) then R2 (fast 25ms); R1 arrives LAST
    // =========================================================================
    {
      mock.setScenario('race_r1_slow_r2_fast');
      const page = await browser.newIsolatedPage();
      await page.goto(`${BASE_URL}/?mode=live#/round?dl=round&round=1`, 180);
      await page.evaluate(`window.location.hash = '#/round?dl=round&round=2';`);
      await sleep(350);
      await page.evaluate(`
        const btn = document.querySelector('[data-q-flag-idx="1"]');
        if (btn && !btn.disabled) btn.click();
      `);
      await sleep(1100);
      const snap = await inspectStagePage(page, { clickSlot: null });
      const shareRes = await exerciseShareSheet(page);
      await page.screenshot('02-race-r1-late-r2-wins.png');
      const apiLog = mock.getApiLog();
      const reqs = apiLog.map((r) => `${r.pathname}(${r.durationMs ?? '?'}ms)`);
      recordTest('T2', '样例 2：连续切两轮（R1 慢回 950ms、R2 快回 25ms），晚到的 R1 不能覆盖正文、展开格与分享结果', [
        { name: '正文标题最终停留在最后选择的第 02 关', expected: 'STAGE 02 / 第 02 关', actual: snap.heroTag, pass: /02|第\s*2\s*关/i.test(String(snap.heroTag || '')) },
        { name: '目标价与达标格数属于 R2 ($0.0222, 10 / 12)', expected: '$0.0222 & 10 / 12', actual: `${snap.chartTargetPrice} | ${snap.raceChip}`, pass: usdEquals(snap.chartTargetPrice, 0.0222) && Boolean(snap.raceChip?.includes('10 / 12')) },
        { name: '已展开的第 1 格详情仍属于 R2 ($0.0255 / 目标 $0.0222)', expected: '含 $0.0255 与 $0.0222', actual: snap.slotDetail, pass: containsUsd(snap.slotDetail, 0.0255) && containsUsd(snap.slotDetail, 0.0222) },
        { name: '分享结果也属于最后选择的 R2（非晚到的 R1）', expected: '分享链接含 round_2 且不含 round_1', actual: shareRes.copiedLink, pass: Boolean(shareRes.copiedLink && /(?:round_2|\/round\/2)(?:$|[^0-9])/.test(shareRes.copiedLink) && !/(?:round_1|\/round\/1)(?:$|[^0-9])/.test(shareRes.copiedLink)) },
        { name: '并发请求记录中包含慢回 R1 与快回 R2', expected: '含 /api/rounds/1 与 /api/rounds/2', actual: reqs, pass: apiLog.some((r) => r.pathname === '/api/rounds/1') && apiLog.some((r) => r.pathname === '/api/rounds/2') },
      ], {
        screenshot: '02-race-r1-late-r2-wins.png',
        apiRequests: reqs,
        reproSteps: `场景 race_r1_slow_r2_fast 下先进入 #/round?dl=round&round=1（950ms 延迟），180ms 后切至 #/round?dl=round&round=2（25ms 返回），展开第 1 格、等 1100ms 让 R1 晚到后断言正文、展开格与分享结果。`,
      });
      await page.close();
    }

    // =========================================================================
    // T3a–T3d: Fault & Anomaly Isolation
    // =========================================================================
    {
      mock.setScenario('mismatch_r2_returns_r3');
      const page = await browser.newIsolatedPage();
      await page.goto(`${BASE_URL}/?mode=live&startapp=round_2`, 1100);
      const snap = await inspectStagePage(page, { clickSlot: 1 });
      await page.screenshot('03a-mismatch.png');
      const apiLog = mock.getApiLog();
      const leakedR3 = containsUsd(snap.fullMainText, 0.0333) || containsUsd(snap.fullMainText, 0.0341);
      recordTest('T3a', '样例 3a：请求第 2 关却收到第 3 关回包 — 必须拦截错配且不补画当前轮数据', [
        { name: '实际发起了 /api/rounds/2 请求', expected: '包含 /api/rounds/2', actual: apiLog.map((r) => r.pathname), pass: apiLog.some((r) => r.pathname === '/api/rounds/2') },
        { name: '页面未把错配的 R3 价格 ($0.0333 / $0.0341) 绘制到战报', expected: '不绘制 $0.0333 与 $0.0341', actual: { target: snap.chartTargetPrice, slot1: snap.slotDetail, leakedR3 }, pass: !leakedR3 },
        { name: '页面给出明确的轮次不匹配/不可用提示', expected: '含 mismatch / 不匹配提示', actual: snap.mainTextHead.slice(0, 220), pass: /不匹配|暂不可用|异常|核验失败|unavailable|mismatch/i.test(snap.mainTextHead) },
      ], { screenshot: '03a-mismatch.png', reproSteps: `场景 mismatch_r2_returns_r3 下 mock /api/rounds/2 返回 roundId=3 数据，打开 ${BASE_URL}/?mode=live&startapp=round_2。` });
      await page.close();
    }

    {
      mock.setScenario('not_found_r99');
      const page = await browser.newIsolatedPage();
      await page.goto(`${BASE_URL}/?mode=live&startapp=round_99`, 1100);
      const snap = await inspectStagePage(page, { clickSlot: 1 });
      await page.screenshot('03b-not-found.png');
      const apiLog = mock.getApiLog();
      const drewCurrentR3 = containsUsd(snap.fullMainText, 0.0333) || containsUsd(snap.fullMainText, 0.0341);
      recordTest('T3b', '样例 3b：历史轮不存在 (round_99 -> 404) — 给出明确缺失态且不补画当前轮 R3 数据', [
        { name: '实际发起了 /api/rounds/99 请求并收到 404', expected: '/api/rounds/99 status=404', actual: apiLog.filter((r) => r.pathname === '/api/rounds/99'), pass: apiLog.some((r) => r.pathname === '/api/rounds/99' && r.status === 404) },
        { name: '未补画当前轮 R3 的目标价 ($0.0333) 与时段详情 ($0.0341)', expected: '不绘制 R3 数据', actual: { target: snap.chartTargetPrice, slot1: snap.slotDetail, drewCurrentR3 }, pass: !drewCurrentR3 },
        { name: '明确提示第 99 关不存在或未找到', expected: '含不存在/未找到/not found', actual: snap.mainTextHead.slice(0, 220), pass: /不存在|未找到|无此轮|not found|unavailable/i.test(snap.mainTextHead) },
      ], { screenshot: '03b-not-found.png', reproSteps: `场景 not_found_r99 下打开 ${BASE_URL}/?mode=live&startapp=round_99（/api/rounds/99 返回 404）。` });
      await page.close();
    }

    {
      mock.setScenario('missing_slot_5');
      const page = await browser.newIsolatedPage();
      await page.goto(`${BASE_URL}/?mode=live&startapp=round_2`, 1100);
      const snap = await inspectStagePage(page, { clickSlot: 5 });
      await page.screenshot('03c-missing-slot.png');
      recordTest('T3c', '样例 3c：历史轮第 5 格缺采样 — 第 5 格显式标缺且不补画当前轮 R3 采样', [
        { name: '目标价为 R2 ($0.0222) 而非 R3 ($0.0333)', expected: '$0.0222', actual: snap.chartTargetPrice, pass: usdEquals(snap.chartTargetPrice, 0.0222) },
        { name: '点击第 5 格显式标缺（缺采样 / Missing sample）且均价为 —', expected: '含缺采样/Missing sample 且均价 —', actual: snap.slotDetail, pass: Boolean(snap.slotDetail && /缺少确认数据|缺采样|Confirmation missing|Missing sample/i.test(snap.slotDetail) && snap.slotDetail.includes('—')) },
        { name: '第 5 格未补画 R3 的暂定/采样价格 ($0.0352)', expected: '不含 $0.0352', actual: snap.slotDetail, pass: !containsUsd(snap.slotDetail, 0.0352) },
      ], { screenshot: '03c-missing-slot.png', reproSteps: `场景 missing_slot_5 下打开 ${BASE_URL}/?mode=live&startapp=round_2（R2 candles 缺 index=4），点击第 5 格。` });
      await page.close();
    }

    {
      mock.setScenario('oracle_paused');
      const page = await browser.newIsolatedPage();
      await page.goto(`${BASE_URL}/?mode=live&startapp=round_2`, 1100);
      const snap = await inspectStagePage(page, { clickSlot: 1 });
      await page.screenshot('03d-oracle-paused.png');
      recordTest('T3d', '样例 3d：预言机暂停 (ORACLE_PAUSED) — 明确显示判定暂停且不补画当前轮价格', [
        { name: '轮次为第 02 关且目标价为 $0.0222', expected: 'STAGE 02 / $0.0222', actual: `${snap.heroTag} | ${snap.chartTargetPrice}`, pass: /02/.test(String(snap.heroTag || '')) && usdEquals(snap.chartTargetPrice, 0.0222) },
        { name: '状态与图表显示「判定暂停 / Oracle paused」', expected: '包含 判定暂停 / Oracle paused', actual: `${snap.heroPhase} | ${snap.chartStatus} | ${snap.flagStatus}`, pass: /判定暂停|预言机|paused/i.test(`${snap.heroPhase} ${snap.chartStatus} ${snap.flagStatus}`) },
        { name: '未补画当前轮 R3 价格 ($0.0333 / $0.0352)', expected: '不含 R3 价格', actual: `${snap.chartTargetPrice} | ${snap.chartCurrentPrice}`, pass: !usdEquals(snap.chartTargetPrice, 0.0333) && !usdEquals(snap.chartCurrentPrice, 0.0352) },
      ], { screenshot: '03d-oracle-paused.png', reproSteps: `场景 oracle_paused 下打开 ${BASE_URL}/?mode=live&startapp=round_2（R2 state=ORACLE_PAUSED, priceValid=false）。` });
      await page.close();
    }

    // =========================================================================
    // T4a / T4b / T4c / T4d: 7/12, 8/12 Unsettled, 8/12 Settled, Refresh/Lang/Jump/Back
    // =========================================================================
    {
      mock.setScenario('state_7_of_12');
      const page = await browser.newIsolatedPage();
      await page.goto(`${BASE_URL}/?mode=live&startapp=round_2`, 1100);
      const snap = await inspectStagePage(page, { clickSlot: 1 });
      await page.screenshot('04a-7of12.png');
      recordTest('T4a', '样例 4a：区分 7/12（未达门槛，严禁显示已通关）', [
        { name: '显示 R2 的 7 / 12 达标与 $0.0222 目标价', expected: '7 / 12 & $0.0222', actual: `${snap.raceChip} | ${snap.chartTargetPrice}`, pass: Boolean(snap.raceChip?.includes('7 / 12')) && usdEquals(snap.chartTargetPrice, 0.0222) },
        { name: '未误标「已通关 / 本轮通关 / Passed & Settled」', expected: '不含通关结论', actual: `${snap.heroPhase} | ${snap.flagStatus}`, pass: !/本轮通关|链上已结算通关|Passed & Settled|Passed and settled/i.test(`${snap.heroPhase} ${snap.flagStatus}`) },
      ], { screenshot: '04a-7of12.png', reproSteps: `场景 state_7_of_12 下打开 ${BASE_URL}/?mode=live&startapp=round_2。` });
      await page.close();
    }

    {
      mock.setScenario('state_8_of_12_unsettled');
      const page = await browser.newIsolatedPage();
      await page.goto(`${BASE_URL}/?mode=live&startapp=round_2`, 1100);
      const snap = await inspectStagePage(page, { clickSlot: 1 });
      await page.screenshot('04b-8of12-unsettled.png');
      recordTest('T4b', '样例 4b：区分 8/12 但尚未链上结算（SETTLING_SUCCESS）', [
        { name: '显示 R2 的 8 / 12 达标与 $0.0222 目标价', expected: '8 / 12 & $0.0222', actual: `${snap.raceChip} | ${snap.chartTargetPrice}`, pass: Boolean(snap.raceChip?.includes('8 / 12')) && usdEquals(snap.chartTargetPrice, 0.0222) },
        { name: '明确标示「尚未链上结算 / Unsettled / Awaiting」且未误标「已结算通关」', expected: '含 Unsettled/Awaiting/结算中，不含已结算通关', actual: `${snap.heroPhase} | ${snap.flagStatus}`, pass: /结算中|尚未.*结算|等待链上结算|Unsettled|Settling|Awaiting/i.test(`${snap.heroPhase} ${snap.flagStatus}`) && !/链上已结算通关|本轮通关|Passed & Settled|Passed and settled/i.test(`${snap.heroPhase} ${snap.flagStatus}`) },
      ], { screenshot: '04b-8of12-unsettled.png', reproSteps: `场景 state_8_of_12_unsettled 下打开 ${BASE_URL}/?mode=live&startapp=round_2。` });
      await page.close();
    }

    {
      mock.setScenario('state_8_of_12_settled');
      const page = await browser.newIsolatedPage();
      await page.goto(`${BASE_URL}/?mode=live&startapp=round_2`, 1100);
      const snap = await inspectStagePage(page, { clickSlot: 1 });
      await page.screenshot('04c-8of12-settled.png');
      recordTest('T4c', '样例 4c：区分 8/12 已链上结算（SUCCEEDED）', [
        { name: '显示 R2 的 8 / 12 达标与 $0.0222 目标价', expected: '8 / 12 & $0.0222', actual: `${snap.raceChip} | ${snap.chartTargetPrice}`, pass: Boolean(snap.raceChip?.includes('8 / 12')) && usdEquals(snap.chartTargetPrice, 0.0222) },
        { name: '明确标示「已结算通关 / Passed & Settled」', expected: '含已结算通关 / Passed & Settled', actual: `${snap.heroPhase} | ${snap.flagStatus}`, pass: /本轮通关|已结算通关|Passed/i.test(String(snap.heroPhase || '')) && /链上已结算通关|Passed and settled/i.test(String(snap.flagStatus || '')) },
      ], { screenshot: '04c-8of12-settled.png', reproSteps: `场景 state_8_of_12_settled 下打开 ${BASE_URL}/?mode=live&startapp=round_2。` });
      await page.close();
    }

    {
      mock.setScenario('baseline');
      const page = await browser.newIsolatedPage();
      await page.goto(`${BASE_URL}/?mode=live&startapp=round_2`, 1100);

      // 1) Refresh
      await page.reload(1100);
      const afterReload = await inspectStagePage(page, { clickSlot: 1 });

      // 2) Switch language to zh-CN (since headless default is en-US), then verify zh-CN on R2
      await page.evaluate(`document.querySelector('#btn-header-more')?.click();`);
      await sleep(250);
      await page.evaluate(`
        const items = Array.from(document.querySelectorAll('#modal-root button'));
        items.find((b) => /语言|Language/i.test(b.innerText))?.click();
      `);
      await sleep(250);
      await page.evaluate(`
        const items = Array.from(document.querySelectorAll('#modal-root button'));
        items.find((b) => /简体中文|中文/i.test(b.innerText))?.click();
      `);
      await sleep(500);
      const afterZh = await inspectStagePage(page, { clickSlot: 1 });
      await page.screenshot('04d-lang-zh.png');

      // 3) Click "查看当前关 / View Current Stage" (schedule click via setTimeout so evaluate returns before any full navigation)
      const jumped = await page.evaluate(`
        const btns = Array.from(document.querySelectorAll('main button, main a.q-btn, main a.btn'));
        const goCur = btns.find((b) => /当前关|当前轮|回当前|view current|current stage|current round/i.test(b.innerText) || /current/i.test(b.id || ''));
        if (!goCur) return { found: false };
        const text = goCur.innerText.trim();
        setTimeout(() => goCur.click(), 20);
        return { found: true, text };
      `);
      await sleep(1100);
      const afterJump = await inspectStagePage(page, { clickSlot: 1 });
      await page.screenshot('04d-jumped-current-r3.png');

      // 4) Browser Back
      await page.evaluate(`setTimeout(() => window.history.back(), 20); return true;`);
      await sleep(1100);
      const afterBack = await inspectStagePage(page, { clickSlot: 1 });

      recordTest('T4d', '样例 4d：刷新、切换语言、从历史页主动去当前轮与浏览器返回', [
        { name: '刷新后仍停留在历史 R2 ($0.0222, 10 / 12)', expected: '02 & $0.0222', actual: `${afterReload.heroTag} | ${afterReload.chartTargetPrice}`, pass: /02/.test(String(afterReload.heroTag || '')) && usdEquals(afterReload.chartTargetPrice, 0.0222) },
        { name: '切换中文后界面变为中文且仍停留在 R2 (第 02 关, $0.0222)', expected: '第 02 关 & $0.0222', actual: `${afterZh.heroTag} | ${afterZh.chartTargetPrice} | ${afterZh.raceChip}`, pass: /第\s*02\s*关/.test(String(afterZh.heroTag || '')) && usdEquals(afterZh.chartTargetPrice, 0.0222) },
        { name: '从历史页点击「查看当前关」成功切至当前轮 R3 (第 03 关, $0.0333)', expected: '找到按钮并切至第 03 关 / $0.0333', actual: { jumped, tagAfterJump: afterJump.heroTag, targetAfterJump: afterJump.chartTargetPrice }, pass: jumped.found && usdEquals(afterJump.chartTargetPrice, 0.0333) && /03/.test(String(afterJump.heroTag || '')) },
        { name: '浏览器返回 (history.back) 后回到历史 R2 (第 02 关, $0.0222)', expected: '返回后回到第 02 关 / $0.0222', actual: { hash: afterBack.hash, tag: afterBack.heroTag, target: afterBack.chartTargetPrice }, pass: jumped.found && /02/.test(String(afterBack.heroTag || '')) && usdEquals(afterBack.chartTargetPrice, 0.0222) },
      ], {
        screenshot: '04d-lang-zh.png',
        reproSteps: `打开 ${BASE_URL}/?mode=live&startapp=round_2 → 刷新 → 顶栏设置切简体中文 → 点击「查看当前关」→ history.back()。`,
      });
      await page.close();
    }

    // =========================================================================
    // T5: Share Link Generation, Cancel, Copy, Fresh Guest Session (Zero External Send)
    // =========================================================================
    {
      mock.setScenario('baseline');
      const page1 = await browser.newIsolatedPage();
      await page1.goto(`${BASE_URL}/?mode=live&startapp=round_2`, 1100);
      const snap1 = await inspectStagePage(page1, { clickSlot: null });
      const shareRes = await exerciseShareSheet(page1);
      await page1.screenshot('05-share-sheet.png');

      const copiedLink = shareRes.copiedLink;
      const externalSendsBeforeGuest =
        (shareRes.hooks?.openedUrls?.length || 0) +
        (shareRes.hooks?.tgShares?.length || 0) +
        (shareRes.hooks?.nativeShares?.length || 0);

      let guestStartApp = 'round_2';
      let copiedLinkTargetsR2 = false;
      if (copiedLink) {
        const m = copiedLink.match(/startapp=([A-Za-z0-9_-]+)/) || copiedLink.match(/\/c\/round\/(\d+)/);
        if (m) {
          guestStartApp = copiedLink.includes('startapp=') ? m[1] : `round_${m[1]}`;
          copiedLinkTargetsR2 = /(?:round_2|\/round\/2)(?:$|[^0-9])/.test(copiedLink);
        }
      }
      await page1.close();

      // Brand-new isolated browser process with empty user-data-dir (0 storage, 0 wallet)
      const guestBrowser = await launchBrowser(__dirname);
      try {
        const guestPage = await guestBrowser.newIsolatedPage();
        await guestPage.goto(copiedLink.trim().split(/\s+/).at(-1), 1100);
        const guestSnap = await inspectStagePage(guestPage, { clickSlot: 1 });
        await guestPage.screenshot('05-guest-fresh-session.png');

        const guestExternalCount =
          (guestSnap.qaHooks?.openedUrls?.length || 0) +
          (guestSnap.qaHooks?.tgShares?.length || 0) +
          (guestSnap.qaHooks?.nativeShares?.length || 0);

        recordTest('T5', '样例 5：页面生成分享链接、取消分享、复制链接与无钱包/零存储新会话打开（全程不外发）', [
          { name: '页面存在分享入口并可生成指向 R2 的分享链接', expected: '存在分享按钮且复制链接含 round_2', actual: { shareButtons: snap1.shareButtons, copiedLink }, pass: snap1.shareButtons.length > 0 && copiedLinkTargetsR2 },
          { name: '取消分享后弹层关闭且无剪贴板写入/无外发', expected: true, actual: shareRes.cancelClosedCleanly, pass: shareRes.cancelClosedCleanly },
          { name: '独立全新访客浏览器零存储、未连钱包打开链接', expected: 'wallet 未连接且 sessionStorage=0', actual: { wallet: guestSnap.walletPill, localStorageKeys: guestSnap.storageDump.localStorageKeys, sessionStorageKeys: guestSnap.storageDump.sessionStorageKeys }, pass: /连接钱包|Connect/i.test(String(guestSnap.walletPill || '')) && guestSnap.storageDump.sessionStorageKeys.length === 0 },
          { name: '新访客打开后完整展示 R2 战报 ($0.0222, 10 / 12, 第 1 格 $0.0255)', expected: 'STAGE 02 / $0.0222 / 10 / 12 / $0.0255', actual: `${guestSnap.heroTag} | ${guestSnap.chartTargetPrice} | ${guestSnap.raceChip} | ${guestSnap.slotDetail}`, pass: /02/.test(String(guestSnap.heroTag || '')) && usdEquals(guestSnap.chartTargetPrice, 0.0222) && Boolean(guestSnap.raceChip?.includes('10 / 12')) && containsUsd(guestSnap.slotDetail, 0.0255) },
          { name: '全程未向外发送任何外部链接或消息', expected: 'externalSends=0', actual: { externalSendsBeforeGuest, guestExternalCount, blockedExternalAttempted: page1.blockedExternalUrls.length + guestPage.blockedExternalUrls.length }, pass: externalSendsBeforeGuest === 0 && guestExternalCount === 0 },
        ], {
          screenshot: '05-guest-fresh-session.png',
          reproSteps: `打开 ${BASE_URL}/?mode=live&startapp=round_2 → 点击分享 → 取消分享 → 再次点击分享并复制链接 → 启动全新无存储无钱包浏览器打开 ${BASE_URL}/?mode=live&startapp=${guestStartApp}。`,
        });
        await guestPage.close();
      } finally {
        await guestBrowser.close();
      }
    }

    // =========================================================================
    // T6: Existing round / bet / burn Entry Points & 7 AGENTS.md Historical Routes
    // =========================================================================
    {
      mock.setScenario('baseline');
      const dlChecks = [];
      for (const [param, expectType, expectRound] of [
        ['round_2', 'round', '2'],
        ['bet_2', 'bet', '2'],
        ['burn_2', 'burn', '2'],
        ['round_3_refqa', 'round', '3'],
      ]) {
        const p = await browser.newIsolatedPage();
        await p.goto(`${BASE_URL}/?mode=live&startapp=${param}`, 1050);
        const snap = await inspectStagePage(p, { clickSlot: null });
        if (param === 'burn_2') await p.screenshot('06-deeplink-burn.png');
        const expectedHashPart = `dl=${expectType}`;
        const hashOk = snap.hash.includes(expectedHashPart) && snap.hash.includes(`round=${expectRound}`);
        const roundMatches = expectRound === '2'
          ? (/02/.test(String(snap.heroTag || '')) && usdEquals(snap.chartTargetPrice, 0.0222))
          : (/03/.test(String(snap.heroTag || '')) && usdEquals(snap.chartTargetPrice, 0.0333));
        const noErrors = p.pageErrors.length === 0;
        dlChecks.push({
          name: `startapp=${param} 路由解析、对应轮次展示与 0 报错`,
          expected: `hash 含 ${expectedHashPart}&round=${expectRound}, 渲染 R${expectRound}, 0 报错`,
          actual: { hash: snap.hash, heroTag: snap.heroTag, target: snap.chartTargetPrice, pageErrors: p.pageErrors },
          pass: hashOk && roundMatches && noErrors,
        });
        await p.close();
      }

      const routePage = await browser.newIsolatedPage();
      await routePage.goto(`${BASE_URL}/?mode=live#/round`, 900);
      const historicalRoutes = [
        { from: '#/internal/market', expectHashPrefix: '#/market', label: '宝箱商城别名' },
        { from: '#/market', expectHashPrefix: '#/market', label: '宝箱商城规范路由' },
        { from: '#/claim', expectHashPrefix: '#/rewards', label: '金库/领奖别名' },
        { from: '#/rewards', expectHashPrefix: '#/rewards', label: '金库规范路由' },
        { from: '#/warmup', expectHashPrefix: '#/round?stage=warmup', label: '预热别名' },
        { from: '#/team/invite', expectHashPrefix: '#/team/invite', label: '战队邀请深链' },
        { from: '#/risk/audit', expectHashPrefix: '#/rules', label: '风险审计深链' },
      ];
      for (const hr of historicalRoutes) {
        await routePage.evaluate(`window.location.hash = ${JSON.stringify(hr.from)};`);
        await sleep(500);
        const state = await routePage.evaluate(`
          return {
            hash: location.hash,
            routeAttr: document.body.dataset.gameRoute || null,
            is404: document.body.dataset.gameRoute === '/404' || /404|页面不存在/.test(document.querySelector('main')?.innerText || ''),
          };
        `);
        if (hr.from === '#/risk/audit') await routePage.screenshot('06-routes-risk-audit.png');
        dlChecks.push({
          name: `AGENTS.md 历史路由 ${hr.from} (${hr.label})`,
          expected: `收敛至 ${hr.expectHashPrefix} 且非 404`,
          actual: { hash: state.hash, routeAttr: state.routeAttr, is404: state.is404 },
          pass: state.hash.startsWith(hr.expectHashPrefix) && !state.is404 && routePage.pageErrors.length === 0,
        });
      }
      await routePage.close();

      recordTest('T6', '样例 6：既有 round / bet / burn 深链入口与 AGENTS.md 7 条历史路由回归', dlChecks, {
        screenshot: '06-deeplink-burn.png',
        reproSteps: `依次访问 ?mode=live&startapp=round_2|bet_2|burn_2|round_3_refqa 与 7 条 AGENTS.md 历史路由。`,
      });
    }
  } finally {
    await browser.close();
    mock.stop();
  }

  const passedCount = results.filter((r) => r.status === 'PASS').length;
  const failedCount = results.filter((r) => r.status === 'FAIL').length;
  log('');
  log(`=== SUMMARY: ${passedCount}/${results.length} PASS, ${failedCount} FAIL ===`);

  const report = {
    generatedAt: new Date().toISOString(),
    baseUrl: BASE_URL,
    port: PORT,
    browser: browser.version,
    summary: { total: results.length, pass: passedCount, fail: failedCount },
    results,
  };
  fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(__dirname, 'qa-run.log'), logLines.join('\n') + '\n');

  if (!REPORT_ONLY && failedCount > 0) {
    process.exitCode = 1;
  }
}

runAll().catch((err) => {
  console.error('QA runner fatal error:', err);
  process.exit(1);
});
