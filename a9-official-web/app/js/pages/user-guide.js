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
    ['pass', L('通关', 'Passed'), L('退 100% 本金', '100% principal back'), L('20% 奖金秒提，80% 在 14 天内逐秒解锁。', '20% of rewards available now. The other 80% unlocks over 14 days.')],
    ['miss', L('未通关', 'Missed'), L('退 95% 或 90% 本金', '95% or 90% principal back'), L('头矿 6H 锁仓退 95%，普通时段退 90%。', '95% for the first 6 hours, 90% for later locks.')],
    ['halt', L('异常中止', 'Aborted'), L('可领回 100% 本金', '100% principal refundable'), L('轮次 7 天未结算时，可发起中止并取回全部本金。', 'After 7 days without settlement, you can end the round and reclaim all principal.')],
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
    <header class="guide-hero">
      <h1>${L('规则与透明', 'Rules & Transparency')}</h1>
      ${config.isDemo || !store.fundsEnabled ? `<small>${config.isDemo
        ? L('演示模式 · 使用模拟数据', 'Demo mode · simulated data')
        : L('实盘只读 · 资金操作暂未开放', 'Live read-only · fund actions unavailable')}</small>` : ''}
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
      <h2>${L('通关条件', 'How to Pass')}</h2>
      <ol class="guide-track">
        <li><strong>24H</strong><span>${L('锁仓', 'Lock')}</span><small>${L('最低 100 A9', 'From 100 A9')}</small></li>
        <li><strong>12H</strong><span>${L('冲价', 'Price push')}</span><small>${L('封盘禁进禁出', 'Positions locked')}</small></li>
        <li><strong>${L('结算', 'Settle')}</strong><span>${L('金库查结果', 'Results in Vault')}</span></li>
      </ol>
      <div class="guide-stamp-board">
        <strong>${L('12 个时段，至少 8 个达标', 'At least 8 of 12 slots must qualify')}</strong>
        <small>${L('每段 1 小时，均价达到目标价即达标。', 'An hour qualifies if its average price reaches the target.')}</small>
      </div>
      <p>${L('每 1 A9 算 1 份，单轮奖金封顶 5×。锁仓期提前解押退 85% 本金，销毁 15%。', 'Each A9 counts equally. Rewards cap at 5× principal. Early exit returns 85% of principal and burns 15%.')}</p>
    </section>

    <section class="card guide-panel">
      <h2>${L('结算结果', 'Settlement Outcomes')}</h2>
      <div class="guide-outcomes">
        ${outcomes.map(([tone, status, amount, caption]) => `
          <div class="guide-result ${tone}"><span>${status}</span><div><strong>${amount}</strong><small>${caption}</small></div></div>
        `).join('')}
      </div>
      <p>${L('3 折急提只处理尚未解锁的奖金，这部分领 30%，销毁 70%。', 'Instant cashout applies to still-locked rewards. Receive 30% of that portion and burn 70%.')}</p>
      <a class="btn btn-secondary btn-sm" href="#/rewards">${L('前往金库', 'Open Vault')} ›</a>
    </section>

    <section class="card guide-panel" id="guide-quest-card-fusion">
      <h2>${L('冲关卡阶梯合成', 'Quest Card Stepped Forge')}</h2>
      ${fusionRowsHtml ? `<dl class="guide-fees">${fusionRowsHtml}</dl>` : `<p>${L('合成配方暂不可用，请刷新后重试。', 'Fusion recipes are unavailable. Refresh and try again.')}</p>`}
      <p>${L('10 张同档卡合成 1 张高一档卡。', 'Fuse 10 cards of the same tier into 1 card of the next tier.')}</p>
      <ul class="guide-list">
        <li>${L('合成费以 A9 支付，另付链上网络费。', 'Pay the fusion fee in A9 and the network fee separately.')}</li>
        <li>${L('同档同属性才能合成，严禁混用可交易卡与绑定卡。', 'Only cards of the same tier and tradability can be fused—never mix tradable and bound cards.')}</li>
        <li>${L('新人绑定 T1 合出的绑定 T2 不可挂售、不可继续合成 T3；冲关使用时需自带 1,000 A9 本金，并占总 3 槽中的 1 槽（不占免费槽）。', 'Bound T2 forged from newbie bound T1 is non-listable and cannot forge to T3; staking requires 1,000 A9 of your own principal and uses 1 of 3 total slots (not the free slot).')}</li>
      </ul>
      <a class="btn btn-secondary btn-sm" href="#/market?tab=fuse">${L('前往阶梯合成台', 'Open Card Forge')} ›</a>
    </section>

    <section class="card guide-panel">
      <h2>${L('签名前看费用', 'Fees before you sign')}</h2>
      <h3>${L('链上操作 · 网络手续费（多退）', 'On-chain actions · network fee (refundable excess)')}</h3>
      <dl class="guide-fees">${feeRows(attachedFees)}</dl>
      <p>${L('扣除链上费用和必要留存后，可退余量原路返回。', 'Refundable excess returns after network fees and required reserves.')}</p>
      <h3>${L('宝箱固定费用', 'Fixed chest fees')}</h3>
      <dl class="guide-fees">${feeRows(fixedFees)}</dl>
      <p>${L('配送费计入订单总价，配送完成后不按实际成本退差。钱包网络费另计。', 'Delivery is added to the chest price. Once delivered, the fixed fee is final. Wallet network fees are separate.')}</p>
    </section>

    <section class="card guide-panel">
      <h2>${L('战队与推广奖励', 'Squad & referral rewards')}</h2>
      <ul class="guide-list">
        <li>${L('好友购箱或通关可获得冲关卡返佣，按渠道、按卡档限量，发放后在「金库」查看；可交易卡也可在市场卖出。', 'Earn Quest Cards (capped per channel and tier) when invited friends buy chests or pass a round. View cards in Vault and sell tradable cards on the Market.')}</li>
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
      auditDetails.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }
  }
  if (matrixDetails) {
    matrixDetails.addEventListener('toggle', () => {
      if (matrixDetails.open) ensureMatrix();
    });
    if (matrixDetails.open) {
      ensureMatrix();
      matrixDetails.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }
  }
  const retryBtn = root.querySelector('#guide-retry-sync');
  if (retryBtn) {
    retryBtn.onclick = () => window.dispatchEvent(new Event('a9:force-sync'));
  }
}
