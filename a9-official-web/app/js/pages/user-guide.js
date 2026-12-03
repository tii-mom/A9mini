/**
 * 规则与透明（#/rules）：统一承接玩法说明、费用明细、链上验真（#audit）与风控矩阵（#matrix）。
 * 严格复用 system.js 导出的 renderRiskAudit 与 renderRiskMatrix，保持既有测试契约 100% 兼容。
 */
import { L } from '../i18n.js';
import { escapeHtml } from '../components.js';
import { icon } from '../icons.js';
import { config } from '../config.js';
import { PROTOCOL_SPECS } from '../data.js';
import { store } from '../store.js';
import { isReducedMotion } from '../tma.js';
import { renderRiskAudit, renderRiskMatrix } from './system.js';
import { resolveQuestCardFusionRecipes, QUEST_CARD_TIER_META } from '../quest/quest-cards-ui.js';

export function renderUserGuide(root, _navigate, _param = null, query = {}, anchor = '') {
  const hashAnchor = typeof window !== 'undefined' ? (String(window.location?.hash || '').split('#')[2] || '') : '';
  const activeAnchor = String(anchor || query?._anchor || query?.section || hashAnchor || '').toLowerCase();
  const destinations = [
    ['/round', 'navRound', 'is-red', L('冲关', 'Quest'), L('看进度和仓位', 'See slots and positions')],
    ['/market', 'chest', 'is-amber', L('宝箱', 'Chest'), L('6 档 · 直发钱包', '6 tiers · wallet delivery')],
    ['/rewards', 'trophy', 'is-blue', L('金库', 'Vault'), L('查看可领与解锁', 'Check claimable & unlocking')],
    ['/team', 'team', 'is-green', L('战队', 'Squad'), L('邀请返佣与任务箱', 'Referrals & task chests')],
  ];
  const outcomes = [
    ['pass', L('通关', 'Passed'), L('退 100% 本金', '100% principal back'), L('奖金 20% 秒提，80% 分 14 天逐秒解锁。', 'Claim 20% now. The other 80% unlocks every second for 14 days.')],
    ['miss', L('未通关', 'Missed'), L('退 95% / 90% 本金', '95% / 90% principal back'), L('头矿 6H 退 95%，普通时段退 90%。', '95% for First 6H, 90% for Standard.')],
    ['halt', L('异常中止', 'Aborted'), L('退 100% 本金', '100% principal back'), L('7 天未结算可中止并全额退本。', 'Abort after 7 days unsettled for 100% refund.')],
  ];
  const attachedFees = [
    [L('锁仓', 'Lock A9'), PROTOCOL_SPECS.stakeGasGram],
    [L('轮次领奖或退本', 'Round claim or refund'), PROTOCOL_SPECS.claimGasGram],
    [L('提前解押或 3 折急提', 'Early exit or instant cashout'), PROTOCOL_SPECS.dualClaimGasGram],
  ];
  const fixedFees = [
    [L('商城配送', 'Chest delivery'), PROTOCOL_SPECS.deliveryFeeGram, '+'],
  ];
  const fusionRecipes = resolveQuestCardFusionRecipes();
  const feeRows = rows => rows.map(([label, amount, prefix = '']) =>
    `<div class="guide-fee-row"><dt>${label}</dt><dd>${prefix}${amount.toFixed(2)} GRAM</dd></div>`
  ).join('');
  const fusionRowsHtml = fusionRecipes.map((r) => {
    const fromMeta = QUEST_CARD_TIER_META[r.fromTier];
    const toMeta = QUEST_CARD_TIER_META[r.toTier];
    const label = `${L(fromMeta.zh, fromMeta.en)} → ${L(toMeta.zh, toMeta.en)}`;
    const value = L(`${r.inputCount} 张 + ${r.feeA9Text} A9`, `${r.inputCount} cards + ${r.feeA9Text} A9`);
    return `<div class="guide-fee-row"><dt>${label}</dt><dd>${value}</dd></div>`;
  }).join('');

  const roundState = store.state.round || {};
  const isUnopened = !config.isDemo && Boolean(roundState.confirmedUnopened) && !roundState.stale && roundState.currentRound == null;
  const isUnavailable = !config.isDemo && !isUnopened && (roundState.source !== 'api' || roundState.roundAvailability === 'unavailable' || Boolean(roundState.stale));
  const statusNoticeHtml = isUnopened
    ? `<div class="q-notice" id="guide-status-notice" data-round-notice="unopened" role="status">
        <span class="q-grow">${L('首轮尚未开启。规则可离线阅读。', 'The first round has yet to open. Rules are available offline.')}</span>
        <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="guide-retry-sync">${L('刷新', 'Refresh')}</button>
      </div>`
    : isUnavailable
      ? `<div class="q-notice" id="guide-status-notice" data-round-notice="unavailable" role="status">
          <span class="q-grow">${L('暂时无法读取轮次。规则可离线阅读。', 'Round details are unavailable. Rules are available offline.')}</span>
          <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="guide-retry-sync">${L('重试', 'Retry')}</button>
        </div>`
      : '';

  root.innerHTML = `<article class="user-guide anim-page-enter">
    <header class="guide-quickstart card">
      <div class="guide-hero">
        <h1>${L('规则与透明', 'Rules & Transparency')}</h1>
        <div class="guide-pass-count q-num">≥ 8 / 12</div>
        <p>${L('达标时段即通关', 'Qualifying hours to pass')}</p>
        <div class="guide-pass-slots" aria-hidden="true">
          ${Array.from({ length: 12 }, (_, index) => `<i${index < 8 ? ' class="is-filled"' : ''}></i>`).join('')}
        </div>
      </div>
      <div class="guide-quickstart-flow">
        <h2>${L('通关条件', 'How to Pass')}</h2>
        <ol class="guide-track">
          <li><strong>24H</strong><span>${L('锁仓', 'Lock')}</span><small>${L('最低 100 A9', 'From 100 A9')}</small></li>
          <li><strong>12H</strong><span>${L('冲价', 'Price push')}</span><small>${L('封盘禁进禁出', 'Positions locked')}</small></li>
          <li><strong>${L('结算', 'Settle')}</strong><span>${L('金库查结果', 'Results in Vault')}</span></li>
        </ol>
        <p>${L('每小时均价达到目标价记 1 格。每 1 A9 算 1 份，奖金封顶 5×。锁仓期提前解押退 85%，烧 15%。', 'Each hour at or above the target counts once. 1 A9 = 1 share, with rewards capped at 5×. Early exit during locking returns 85% and burns 15%.')}</p>
        ${config.isDemo || !store.fundsEnabled ? `<p class="guide-mode-state">${config.isDemo
          ? L('演示模式 · 使用模拟数据', 'Demo mode · simulated data')
          : L('实盘只读 · 资金操作暂未开放', 'Live read-only · fund actions unavailable')}</p>` : ''}
      </div>
    </header>
    ${statusNoticeHtml}

    <nav class="guide-destinations" aria-label="${L('常用入口', 'Quick links')}">
      ${destinations.map(([route, glyph, tone, title, caption]) => `
        <a class="guide-tile" href="#${route}">
          <span class="guide-tile-icon ${tone}" aria-hidden="true">${icon(glyph, 20)}</span>
          <strong>${escapeHtml(title)}</strong><small>${escapeHtml(caption)}</small>
          <span class="guide-tile-arrow" aria-hidden="true">›</span>
        </a>`).join('')}
    </nav>

    <section class="card guide-panel">
      <h2>${L('结算结果', 'Settlement Outcomes')}</h2>
      <div class="guide-outcomes">
        ${outcomes.map(([tone, status, amount, caption]) => `
          <div class="guide-result ${tone}"><span>${status}</span><div><strong>${amount}</strong><small>${caption}</small></div></div>
        `).join('')}
      </div>
      <p>${L('3 折急提仅针对未解锁奖金：领 30%、烧 70%。', 'Instant cashout applies to unvested rewards only: 30% now, 70% burned.')}</p>
      <a class="btn btn-secondary btn-sm" href="#/rewards">${L('前往金库', 'Open Vault')} ›</a>
    </section>

    <section class="card guide-panel" id="guide-quest-card-fusion">
      <h2>${L('冲关卡阶梯合成', 'Quest Card Stepped Forge')}</h2>
      ${fusionRowsHtml ? `<dl class="guide-fees">${fusionRowsHtml}</dl>` : `<p>${L('合成配方暂不可用，请刷新重试。', 'Fusion recipes unavailable. Refresh to retry.')}</p>`}
      <ul class="guide-list">
        <li>${L('新人可领 20 张 T1，每张额度 100 A9，每轮限用 1 张。参赛需自备等额 A9 和 GRAM。', 'Claim 20 T1 cards with 100 A9 quota each. Use one per round and bring matching A9 and GRAM.')}</li>
        <li>${L('10 张同档同属性卡合 1 张高一档卡，不可混用可交易与绑定卡。', 'Fuse 10 same-tier, same-type cards into 1 higher-tier card; no mixing tradable & bound.')}</li>
        <li>${L('合成费只用 A9。实盘支付合成费时，钱包另需 GRAM 发起链上转账。', 'Fusion fees are paid in A9. Live wallets also need GRAM to send the on-chain transfer.')}</li>
        <li>${L('绑定 T2 不可售、不可再合 T3；参赛需自备 1,000 A9 并占 1 槽（不占免费槽）。', 'Bound T2 cannot be sold or forged to T3; staking requires 1,000 A9 and uses 1 of 3 slots (not the free slot).')}</li>
      </ul>
      <a class="btn btn-secondary btn-sm" href="#/market?tab=fuse">${L('前往阶梯合成台', 'Open Card Forge')} ›</a>
    </section>

    <section class="card guide-panel">
      <h2>${L('签名前看费用', 'Fees before you sign')}</h2>
      <h3>${L('链上操作 · 网络费（多退）', 'On-chain actions · network gas (excess refunded)')}</h3>
      <dl class="guide-fees">${feeRows(attachedFees)}</dl>
      <p>${L('扣除链上实耗与必要留存后，余量原路退回。', 'After network fees and any required reserve, the rest returns to your wallet.')}</p>
      <h3>${L('宝箱固定费用', 'Fixed chest fees')}</h3>
      <dl class="guide-fees">${feeRows(fixedFees)}</dl>
      <p>${L('配送费计入总价不退差，钱包网络费另计。', 'Delivery is included in total and non-refundable once delivered; wallet gas separate.')}</p>
    </section>

    <section class="card guide-panel">
      <h2>${L('战队与推广奖励', 'Squad & referral rewards')}</h2>
      <ul class="guide-list">
        <li>${L('好友购箱或通关返冲关卡（按渠道、按卡档限量），发至金库，可交易卡可挂售。', 'Friends’ chest purchases or passes earn Quest Cards (capped per channel and tier), sent to Vault; tradable cards can be sold.')}</li>
      </ul>
      <a class="btn btn-secondary btn-sm" href="#/team/invite">${L('查看邀请明细', 'View invite details')} ›</a>
    </section>

    <details class="card guide-panel" id="rules-section-audit" style="scroll-margin-top:72px;" ${activeAnchor === 'audit' ? 'open' : ''}>
      <summary>
        <span>${L('合约地址与链上参数', 'Contracts & On-Chain Parameters')}</span>
        ${icon('chevronDown', 16)}
      </summary>
      <div id="rules-audit-mount" style="margin-top:12px;"></div>
    </details>

    <details class="card guide-panel" id="rules-section-matrix" style="scroll-margin-top:72px;" ${activeAnchor === 'matrix' ? 'open' : ''}>
      <summary>
        <span>${L('常见问题与保障', 'Common Issues and Safeguards')}</span>
        ${icon('chevronDown', 16)}
      </summary>
      <div id="rules-matrix-mount" style="margin-top:12px;"></div>
    </details>
  </article>`;

  const auditHost = root.querySelector('#rules-audit-mount');
  const auditDetails = root.querySelector('#rules-section-audit');
  let auditMounted = false;
  const ensureAudit = () => {
    if (auditMounted || !auditHost) return;
    auditMounted = true;
    renderRiskAudit(auditHost);
  };

  const matrixHost = root.querySelector('#rules-matrix-mount');
  const matrixDetails = root.querySelector('#rules-section-matrix');
  let matrixMounted = false;
  const ensureMatrix = () => {
    if (matrixMounted || !matrixHost) return;
    matrixMounted = true;
    renderRiskMatrix(matrixHost);
  };

  if (auditDetails) {
    auditDetails.addEventListener('toggle', () => {
      if (auditDetails.open) ensureAudit();
    });
    if (auditDetails.open) {
      ensureAudit();
      auditDetails.scrollIntoView?.({ behavior: isReducedMotion() ? 'instant' : 'smooth', block: 'start' });
    }
  }
  if (matrixDetails) {
    matrixDetails.addEventListener('toggle', () => {
      if (matrixDetails.open) ensureMatrix();
    });
    if (matrixDetails.open) {
      ensureMatrix();
      matrixDetails.scrollIntoView?.({ behavior: isReducedMotion() ? 'instant' : 'smooth', block: 'start' });
    }
  }
  const retryBtn = root.querySelector('#guide-retry-sync');
  if (retryBtn) {
    retryBtn.onclick = () => window.dispatchEvent(new Event('a9:force-sync'));
  }
}
