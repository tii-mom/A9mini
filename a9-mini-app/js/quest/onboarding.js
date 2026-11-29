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

function stepMeta(idx, { isLive = false, fundsEnabled = false } = {}) {
  const isReadOnly = Boolean(isLive && !fundsEnabled);
  if (idx === 0) {
    return {
      headline: L('第一步：按 A9 数量锁仓（100 A9 起）', 'Step 1: Lock A9 (from 100 A9)'),
      body: L(
        '以 100 A9 为例：头矿前 6 小时锁仓，未通关退 95 A9（销毁 5 A9）；普通时段锁仓，未通关退 90 A9（销毁 10 A9）；24 小时锁仓期内提前解押退 85 A9（销毁 15 A9）。所有比例均按 A9 代币数量计算，另需网络 GRAM Gas，不代表法币保值。',
        '100 A9 example: First-6H lock refunds 95 A9 if missed (5 A9 burned); Standard lock refunds 90 A9 (10 A9 burned); early exit during the 24H lock window refunds 85 A9 (15 A9 burned). All rates are in A9 token units, excluding GRAM gas and A9 market price changes.'
      ),
      stepLabel: L('锁 A9', 'Lock A9'),
    };
  }
  if (idx === 1) {
    return {
      headline: L('第二步：12 小时冲价判定（8/12 通关）', 'Step 2: 12-Hour Price Push (8/12 to Pass)'),
      body: L(
        '24 小时锁仓封盘后禁进禁出，进入 12 小时冲价。每 1 小时均价达目标价记 1 面旗，拿够 8/12 面即通关分奖；结果由链上合约结算。',
        'After the 24H lock closes, entries and exits stop for the 12H push. Each hourly average at or above target earns one flag — 8 of 12 passes to share the pool, settled on-chain.'
      ),
      stepLabel: L('等判定', '12H Push'),
    };
  }
  return {
    headline: isReadOnly
      ? L('第三步：只读模式 · 先看规则与账单示例', 'Step 3: Read-Only · Rules & Bill Example')
      : L('第三步：按结果结算 A9（分奖或按档退回）', 'Step 3: Settlement in A9 (Rewards or Refund)'),
    body: isReadOnly
      ? L(
          '当前真实模式仅开放只读查看，暂未开启链上签名与资金操作。你可以先看规则或 100 A9 账单示例；连接钱包仅用于查看你的只读持仓与记录，不会开启交易权限。',
          'Live mode is currently read-only with signing disabled. Review the rules or a 100 A9 bill example first; connecting a wallet only unlocks read-only viewing of your balances and records.'
        )
      : L(
          '通关：退回全部 A9 本金，奖金 20% 秒提、80% 在 14 天内逐秒解锁（单轮封顶本金 5×）。未通关：按 A9 数量自动退回（头矿退 95%、普通退 90%），锁仓期提前解押退 85%（扣 15% 销毁）。',
          'If passed: 100% A9 principal back; rewards unlock 20% instantly + 80% over 14 days (5× cap). If missed: A9 refunds by tier (95% First 6H, 90% Standard); early exit during lock refunds 85% (15% burned).'
        ),
    stepLabel: isReadOnly ? L('只读权限', 'Read-Only') : L('按结果退/分', 'Outcome'),
  };
}

/** 渲染紧凑单行可选引导条（避免小屏首屏把本轮状态与主按钮挤出可视区）。 */
export function renderOnboardingBanner({ isLive = false, fundsEnabled = false } = {}) {
  const isReadOnly = Boolean(isLive && !fundsEnabled);
  const label = isReadOnly
    ? L('第一次来？用 100 A9 看规则与账单示例', 'New here? See rules & 100 A9 example')
    : L('第一次来？用 100 A9 看例子', 'New here? See a 100 A9 example');
  return `
    <div class="q-ob-banner" id="q-onboard-banner" data-ob-readonly="${isReadOnly ? '1' : '0'}">
      <button class="q-ob-banner-open" id="q-ob-open" type="button">
        <span class="q-ob-banner-ic">${qIcon('info', 15)}</span>
        <span class="q-ob-banner-txt">${escapeIconless(label)}</span>
        <span class="q-ob-banner-go">${L('3 步说明', '3-step guide')} ${qIcon('chevR', 13)}</span>
      </button>
      <button class="q-ob-banner-close" id="q-ob-dismiss" type="button" aria-label="${L('关闭新手提示', 'Dismiss guide banner')}">${qIcon('x', 14)}</button>
    </div>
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

// 引导文案均为本模块内固定常量，不含用户输入，此处仅做基本 HTML 安全占位（避免引入 components.js 的循环依赖）。
function escapeIconless(str) {
  return String(str ?? '');
}
