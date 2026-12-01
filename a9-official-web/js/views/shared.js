// 视图共用片段：阶段标签、只读动作按钮、缺数据提示、同步状态。
import { t } from '../i18n.js';
import { escapeHtml } from '../format.js';
import { badge, emptyBlock, staleBadge } from '../ui.js';

export const PHASES = {
  STAKING_OPEN: { zh: '24H 锁仓中', en: '24H lock', tone: 'green' },
  LOCK_CLOSED: { zh: '封盘中', en: 'Sealed', tone: 'amber' },
  OBSERVING: { zh: '12H 冲价中', en: '12H push', tone: 'red' },
  SUCCEEDED: { zh: '已通关', en: 'Passed', tone: 'green' },
  FAILED: { zh: '未通关', en: 'Missed', tone: 'red' },
  ABORTED: { zh: '异常中止', en: 'Aborted', tone: 'neutral' },
  PENDING: { zh: '等待开轮', en: 'Pending', tone: 'neutral' },
};

export function phaseBadge(state, lang) {
  const meta = PHASES[state] || null;
  if (!meta) return badge(t('phaseUnknown'), 'neutral');
  return badge(lang === 'en' ? meta.en : meta.zh, meta.tone);
}

/** 只读动作按钮：带明确关闭原因，点击不触发任何请求。 */
export function closedAction(label, reason) {
  // 可点击 + 明确原因：按钮本身不休眠，点击只会解释为什么现在是关闭的，不产生任何请求。
  return `<button type="button" class="a9-btn a9-btn-primary is-closed" data-action="explain-closed"
    data-reason="${escapeHtml(reason)}" aria-label="${escapeHtml(`${label}：${reason}`)}">
    ${escapeHtml(label)}<span class="a9-lock-note">${escapeHtml(t('actionClosed'))}</span>
  </button>`;
}

export function closedReasonLine(reason) {
  return `<p class="a9-hint" id="a9-closed-reason">${escapeHtml(reason)}</p>`;
}

export function guestBlock(message = null) {
  return `<div class="a9-guest">
    <p>${escapeHtml(message || t('guestHint'))}</p>
    <button type="button" class="a9-btn a9-btn-primary" data-action="connect-wallet">${escapeHtml(t('connect'))}</button>
  </div>`;
}

export function privateState({ loading, error, data, empty, fetchedAt, lang, retryAction = 'retry' }) {
  if (loading && !data) return `<div class="a9-state is-loading"><span class="a9-spinner"></span><p>${escapeHtml(t('loading'))}</p></div>`;
  if (error && !data) {
    return `<div class="a9-state is-error" role="alert"><p>${escapeHtml(error)}</p>
      <button type="button" class="a9-btn a9-btn-ghost" data-action="${escapeHtml(retryAction)}">${escapeHtml(t('retry'))}</button></div>`;
  }
  if (!data) return emptyBlock(empty);
  return `<div class="a9-data-head">${staleBadge(fetchedAt, lang)}</div>`;
}

export function unavailableLine(text) {
  return `<p class="a9-unavailable">${escapeHtml(text)}</p>`;
}
