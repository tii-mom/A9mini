import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const JS_DIR = dirname(fileURLToPath(import.meta.url));
const APP_DIR = join(JS_DIR, '..');

test('第 5 阶段（Phase 3）UI 安全、对比度、历史同步、单槽锁与 v17.3 文案回归', async () => {
  if (!globalThis.window) {
    const classSet = new Set(['hidden']);
    const modalRoot = {
      id: 'modal-root',
      innerHTML: '',
      attrs: {},
      classList: {
        add(c) { classSet.add(c); },
        remove(c) { classSet.delete(c); },
        contains(c) { return classSet.has(c); },
      },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      removeAttribute(k) { delete this.attrs[k]; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
    };
    const fakeDoc = {
      body: { style: {}, classList: { add() {}, remove() {} } },
      documentElement: { style: {}, dataset: {}, classList: { add() {}, remove() {} } },
      addEventListener() {},
      removeEventListener() {},
      getElementById(id) { return id === 'modal-root' ? modalRoot : null; },
    };
    globalThis.document = fakeDoc;
    globalThis.window = {
      location: { search: '?mode=demo', hash: '#/round', href: 'https://app.a9.lat/?mode=demo#/round', origin: 'https://app.a9.lat', pathname: '/' },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
      matchMedia: () => ({ matches: false, addEventListener() {} }),
    };
  }

  const { escapeCssAttr, escapeHtml, openModal, closeModal } = await import('./components.js');
  const { getBotHandle } = await import('./share.js');
  const { store } = await import('./store.js');
  // 1) CSS 属性选择器转义工具与多页面接入校验
  assert.equal(typeof escapeCssAttr, 'function');
  const raw = 'a"] [x="1';
  const escaped = escapeCssAttr(raw);
  assert.notEqual(escaped, raw);
  assert.ok(!/(^|[^\\])"/.test(escaped));
  for (const rel of ['quest/vault-view.js', 'pages/wealthverse.js', 'pages/round_hub.js']) {
    assert.ok(readFileSync(join(JS_DIR, rel), 'utf8').includes('escapeCssAttr('), `${rel} must use escapeCssAttr`);
  }

  // 2) openModal / closeModal 无障碍 dialog 属性验证
  const rootEl = globalThis.document.getElementById('modal-root');
  if (rootEl && rootEl.attrs) {
    openModal('<div class="card-title">Test Dialog</div>');
    assert.ok(rootEl.innerHTML.includes('role="dialog" aria-modal="true"'));
    assert.equal(rootEl.attrs['aria-hidden'], 'false');
    closeModal();
    assert.equal(rootEl.attrs['aria-hidden'], 'true');
  }

  const compCss = readFileSync(join(APP_DIR, 'css/components.css'), 'utf8');
  assert.ok(!/\.tc-wallet-guide summary\s*\{\s*color:\s*var\(--red\)/.test(compCss));
  assert.ok(!/\.tc-wallet-guide-steps strong\s*\{\s*color:\s*var\(--red\)/.test(compCss));

  // 3) 全局单槽锁接入 quest-cards-ui 与 history 同步接入 app/chest-view/stage-view
  const qcuSrc = readFileSync(join(JS_DIR, 'quest/quest-cards-ui.js'), 'utf8');
  assert.ok(qcuSrc.includes("import { pendingTxManager } from '../tx-ux.js'"));
  assert.ok(qcuSrc.includes("pendingTxManager.isLocked('market')"));
  assert.ok(qcuSrc.includes("pendingTxManager.isLocked('official_cap')"));
  assert.ok(qcuSrc.includes("pendingTxManager.isLocked('fusion')"));
  // P1-4: buyListing 必须在调 lockQuestCardListing 前验单槽锁，且旧单核验仅按 refId 清锁
  const buyStart = qcuSrc.indexOf('const buyListing = async');
  const buyFnSlice = qcuSrc.slice(buyStart, qcuSrc.indexOf('export function evaluateFusionFeeBalance'));
  assert.ok(buyStart > 0);
  assert.ok(buyFnSlice.indexOf("pendingTxManager.isLocked('market')") > 0);
  assert.ok(buyFnSlice.indexOf("pendingTxManager.isLocked('market')") < buyFnSlice.indexOf('lockQuestCardListing('));
  assert.ok(qcuSrc.includes('clearPendingTxIfRef(lid)'));
  assert.ok(qcuSrc.includes('clearPendingTxIfRef(intentId)'));

  // P2-1: share.getBotHandle 正则严格校验与 quest/team-view.js botHandle HTML 转义
  const teamViewSrc = readFileSync(join(JS_DIR, 'quest/team-view.js'), 'utf8');
  assert.ok(teamViewSrc.includes('const safeBotHandle = escapeHtml(botHandle)'));
  assert.ok(teamViewSrc.includes('将 @${safeBotHandle}'));
  assert.ok(teamViewSrc.includes('复制 @${safeBotHandle}'));
  const prevProto = store.state.round?.protocolConfig;
  const prevWinCfg = globalThis.window.__A9_CONFIG__;
  try {
    store.state.round = store.state.round || {};
    store.state.round.protocolConfig = { ...(prevProto || {}), network: 'mainnet' };
    globalThis.window.__A9_CONFIG__ = { botHandle: '<img src=x onerror=alert(1)>' };
    assert.equal(getBotHandle(), 'A9_TonBot');
    store.state.round.protocolConfig = { ...(prevProto || {}), network: 'testnet' };
    assert.equal(getBotHandle(), '');
    globalThis.window.__A9_CONFIG__ = { botHandle: '@A9_TestnetBot' };
    assert.equal(getBotHandle(), 'A9_TestnetBot');
    assert.equal(escapeHtml('<script>'), '&lt;script&gt;');
  } finally {
    if (store.state.round) store.state.round.protocolConfig = prevProto;
    globalThis.window.__A9_CONFIG__ = prevWinCfg;
  }

  const appSrc = readFileSync(join(JS_DIR, 'app.js'), 'utf8');
  assert.ok(appSrc.includes("'a9:location-synced'"));
  const chestSrc = readFileSync(join(JS_DIR, 'quest/chest-view.js'), 'utf8');
  assert.ok(chestSrc.includes("'a9:location-synced'"));
  assert.ok(chestSrc.includes("pendingTxManager.isLocked('presale')"));

  // 4) 过时随机开箱与旧版本号文案清理确认
  const termsHtml = readFileSync(join(APP_DIR, 'terms.html'), 'utf8');
  const posterSrc = readFileSync(join(JS_DIR, 'poster.js'), 'utf8');
  const theaterSrc = readFileSync(join(JS_DIR, 'chest-theater.js'), 'utf8');
  assert.ok(!termsHtml.includes('v17.0'));
  assert.ok(!posterSrc.includes('v17.0') && !posterSrc.includes('纯随机开箱'));
  assert.ok(!theaterSrc.includes('随机加赠（合体）') && !theaterSrc.includes('保底 + 随机加赠'));
});
