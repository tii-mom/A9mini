/**
 * A9 Quest 首次引导（仅本次会话出现一次，严格 sessionStorage，不写 localStorage）
 * - 与 tx-ux.js 的会话态约定一致：关闭标签页/重开小程序后会再次出现，不持久化到本地存储。
 * - 不新增图片资源，图标全部复用 quest-ui.js 的线性 SVG。
 * - 可随时点「跳过引导」直接进入核心玩法，不强制阻断操作。
 */

import { L } from '../i18n.js';
import { qIcon } from './quest-ui.js';

const ONBOARD_SESSION_KEY = 'a9_onboard_seen_v1';

function getSessionStorageSafe() {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch (_) {
    return null;
  }
}

/** 本次会话是否已经看过引导（标签页关闭或重新打开小程序后会再次显示）。 */
export function hasSeenOnboarding() {
  const ss = getSessionStorageSafe();
  if (!ss) return true; // 无 sessionStorage 时不强行打断，视为已读
  try {
    return ss.getItem(ONBOARD_SESSION_KEY) === '1';
  } catch (_) {
    return true;
  }
}

export function markOnboardingSeen() {
  const ss = getSessionStorageSafe();
  if (!ss) return;
  try {
    ss.setItem(ONBOARD_SESSION_KEY, '1');
  } catch (_) {}
}

const STEP_ICONS = ['lock', 'clock', 'chest'];

export function renderWalletGuideSteps() {
  return `
    <ol class="tc-wallet-guide-steps">
      <li>
        <b>${L('第 1 步：安装 TON 钱包', 'Step 1: Install a TON wallet')}</b>
        <span>${L('可选 OKX Web3 钱包、Bitget Wallet 或 TokenPocket。', 'Choose OKX Web3 Wallet, Bitget Wallet, or TokenPocket.')}</span>
        <strong>${L('手抄助记词并离线保存；官方永远不会索要助记词。', 'Write down your recovery phrase and store it offline. Official support will never ask for it.')}</strong>
      </li>
      <li>
        <b>${L('第 2 步：准备 GRAM', 'Step 2: Get GRAM')}</b>
        <span>${L('从你使用的主流交易所购买 GRAM，并经 TON 网络提币到个人钱包。', 'Buy GRAM on a mainstream exchange and withdraw it to your personal wallet over the TON network.')}</span>
        <span>${L('建议至少准备 1.5 GRAM，覆盖 0.99 GRAM 体验箱和链上 Gas；合约余量自动退回。', 'Prepare at least 1.5 GRAM for the 0.99 GRAM starter chest and network gas. Contract excess is returned automatically.')}</span>
      </li>
      <li>
        <b>${L('第 3 步：打开 A9', 'Step 3: Open A9')}</b>
        <span>${L('微信内点击右上角「···」，选择在默认浏览器打开 app.a9.lat。', 'In WeChat, tap the top-right menu and open app.a9.lat in your default browser.')}</span>
        <span>${L('连接钱包并免费签名即可开始。', 'Connect your wallet and sign a free message to begin.')}</span>
      </li>
    </ol>
  `;
}

function stepMeta(idx, { isLive = false, fundsEnabled = false } = {}) {
  const isReadOnly = Boolean(isLive && !fundsEnabled);
  if (idx === 0) {
    return {
      headline: L('第 1 步：锁仓 A9（100 A9 起）', 'Step 1: Lock A9 (from 100 A9)'),
      body: L(
        '以 100 A9 为例：头矿 6 小时内锁仓，未通关退 95 A9（烧 5 A9）；普通时段退 90 A9（烧 10 A9）；24 小时锁仓期内提前解押退 85 A9（烧 15 A9）。比例均按 A9 数量计，另需网络 GRAM Gas，不代表法币保值。',
        '100 A9 example: First-6H lock refunds 95 A9 on miss (5 burned); Standard refunds 90 A9 (10 burned); early exit during 24H lock refunds 85 A9 (15 burned). Rates are in A9 units, excluding GRAM gas and price changes.'
      ),
      stepLabel: L('锁 A9', 'Lock A9'),
    };
  }
  if (idx === 1) {
    return {
      headline: L('第 2 步：12 小时冲价（8/12 通关）', 'Step 2: 12H Push (8/12 to Pass)'),
      body: L(
        '24 小时封盘后禁进禁出，进入 12 小时冲价。每小时均价达目标价记 1 面旗，集满 8/12 面即通关分奖，链上合约自动结算。',
        'After 24H lock closes, entries and exits pause for 12H. Each hourly average at or above target earns 1 flag — 8 of 12 passes to share the pool on-chain.'
      ),
      stepLabel: L('冲 12H', '12H Push'),
    };
  }
  return {
    headline: isReadOnly
      ? L('第 3 步：只读预览 · 先看规则与账单', 'Step 3: Read-Only · Rules & Example')
      : L('第 3 步：达标分奖或自动止损退本', 'Step 3: Rewards or Auto Stop-Loss'),
    body: isReadOnly
      ? L(
          '当前实盘为只读模式，暂未开放链上签名与资金操作。可先看规则或 100 A9 账单示例；连接钱包仅用于查看你的只读持仓与记录。',
          'Live mode is read-only with signing disabled. Review rules or the 100 A9 example; connecting a wallet only unlocks read-only portfolio viewing.'
        )
      : L(
          '通关退 100% 本金，奖金 20% 秒提、80% 分 14 天逐秒解锁（封顶 5×）。未通关自动退本（头矿退 95%、普通退 90%），锁仓期提前解押退 85%。',
          'Pass: 100% A9 principal back; rewards vest 20% instant + 80% over 14 days (5× cap). Miss: auto refund by tier (95% First 6H, 90% Standard); early exit refunds 85%.'
        ),
    stepLabel: isReadOnly ? L('只读权限', 'Read-Only') : L('领奖/退本', 'Outcome'),
  };
}

/**
 * 唯一新人横幅（四态：loading / unclaimed / claiming / claimed / error）。
 * 资格只来自真实库存接口，不写 localStorage / sessionStorage；关闭 3 步示例不会改变资格显示。
 */
export function renderOnboardingBanner({ isLive = false, fundsEnabled = false, state = 'unclaimed', reason = '', nextStep = '' } = {}) {
  const isReadOnly = Boolean(isLive && !fundsEnabled);
  const guideText = isReadOnly
    ? L('先看规则与 100 A9 账单示例', 'See rules & 100 A9 example')
    : L('看 3 步示例', 'See 3-step guide');
  const guideBtn = `<button class="q-btn q-btn-ghost q-btn-sm q-newbie-guide" id="q-ob-open" type="button">${qIcon('info', 14)} ${escapeIconless(guideText)}</button>`;
  let body;
  let primary = '';
  if (state === 'loading') {
    body = L('正在核对新人资格…', 'Checking new-player eligibility…');
  } else if (state === 'claiming') {
    body = L('正在领取 20 张 T1 冲关卡，完成后自动显示已领取。', 'Claiming 20 T1 Quest Cards; this banner updates automatically.');
    primary = `<button class="q-btn q-btn-red q-btn-sm" id="qc-btn-claim-newbie" type="button" disabled>${L('领取中…', 'Claiming…')}</button>`;
  } else if (state === 'claimed') {
    body = L('20 张 T1 已到账金库；每张提供 100 A9 入场额度，每轮最多用 1 张，参赛仍需自备等额 A9 和 GRAM。', '20 T1 cards are in your Vault; 100 A9 entry quota each, max 1 per round, plus own A9 and GRAM to enter.');
    primary = `<button class="q-btn q-btn-red q-btn-sm" id="qc-claimed-goto-vault" type="button">${L('去金库看卡', 'View in Vault')}</button>`;
  } else if (state === 'error') {
    body = `${escapeIconless(reason || L('新人资格读取失败，暂无法确认是否已领取。', 'Could not verify new-player eligibility.'))}${nextStep ? ` <span class="q-newbie-sub">${escapeIconless(nextStep)}</span>` : ''}`;
    primary = `<button class="q-btn q-btn-red q-btn-sm" id="qc-newbie-retry" type="button">${L('重试读取', 'Retry')}</button>`;
  } else {
    body = L('20 张 T1，每张提供 100 A9 入场额度，每轮最多使用 1 张新人卡，参赛需自备 A9 和 GRAM。', '20 T1 cards, 100 A9 entry quota each, max 1 newbie card per round; bring your own A9 and GRAM to enter.');
    primary = `<button class="q-btn q-btn-red q-btn-sm" id="qc-btn-claim-newbie" type="button">${L('领 20 张 T1', 'Claim 20 T1')}</button>`;
  }
  return `
    <section class="q-ob-banner q-newbie-unified" id="q-onboard-banner" data-newbie-state="${escapeIconless(state)}" data-ob-readonly="${isReadOnly ? '1' : '0'}" aria-live="polite">
      <span class="q-ob-banner-ic" aria-hidden="true">${qIcon('gift', 18)}</span>
      <div class="q-newbie-copy">
        <b>${state === 'claimed' ? L('新人卡已领取', 'Newbie cards claimed') : state === 'error' ? L('资格读取失败', 'Eligibility unavailable') : L('新人入门 · 20 张 T1', 'New here · 20 T1 cards')}</b>
        <span>${body}</span>
      </div>
      <div class="q-newbie-actions">${primary}${guideBtn}</div>
    </section>
  `;
}

/** 渲染引导卡的某一步（idx: 0..2），供可选弹层或测试直接渲染。 */
export function renderOnboardingCard(idx, { isLive = false, fundsEnabled = false } = {}) {
  const step = Math.max(0, Math.min(2, idx));
  const isReadOnly = Boolean(isLive && !fundsEnabled);
  const meta = stepMeta(step, { isLive, fundsEnabled });
  const isLast = step === 2;
  const stepsHtml = STEP_ICONS.map((ic, i) => {
    const active = i === step;
    const done = i < step;
    return `
      <div class="q-ob-step${active ? ' active' : ''}${done ? ' done' : ''}">
        <div class="q-ob-icon">${done ? qIcon('check', 16) : qIcon(ic, 16)}</div>
        <span>${escapeIconless(stepMeta(i, { isLive, fundsEnabled }).stepLabel)}</span>
      </div>
    `;
  }).join('');
  const dotsHtml = [0, 1, 2].map((i) => `<div class="q-ob-dot${i === step ? ' active' : ''}"></div>`).join('');

  const actionsHtml = isLast && isReadOnly
    ? `
      <div class="q-ob-actions">
        <button class="q-btn q-btn-red q-btn-block" id="q-ob-bill-example" type="button">${qIcon('chart', 16)} ${L('查看 100 A9 账单示例', 'See 100 A9 Bill Example')}</button>
        <div class="q-btn-row" style="margin-top:8px;">
          <a class="q-btn q-btn-ghost q-grow" id="q-ob-rules" href="#/rules">${L('查看完整规则', 'View Rules')}</a>
          <button class="q-btn q-btn-ghost q-grow" id="q-ob-next" type="button">${L('知道了', 'Got it')}</button>
        </div>
      </div>
    `
    : `
      <button class="q-btn q-btn-red q-btn-block" id="q-ob-next" type="button">
        ${isLast ? qIcon('check', 16) : qIcon('chevR', 16)}
        ${isLast ? L('知道了，返回本关', 'Got it, view stage') : L('下一步', 'Next')}
      </button>
      ${!isLast ? `<button class="q-btn-ghost-text" id="q-ob-skip" type="button">${L('跳过说明', 'Skip guide')}</button>` : ''}
    `;

  return `
    <section class="q-card q-ob-card" id="q-onboard-card" data-ob-step="${step}" data-ob-readonly="${isReadOnly ? '1' : '0'}">
      <div class="q-ob-steps">${stepsHtml}</div>
      <div class="q-ob-headline">${escapeIconless(meta.headline)}</div>
      <div class="q-ob-body">${escapeIconless(meta.body)}</div>
      <div class="q-ob-dots">${dotsHtml}</div>
      ${actionsHtml}
    </section>
  `;
}

// 引导文案含运行时错误文本，必须执行完整 HTML 实体转义（避免引入 components.js 循环依赖）。
function escapeIconless(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
