/**
 * Tab 2 · 金库（#/rewards 及别名 #/claim）— A9 Quest 视图层
 *
 * 硬性约束：
 * - 顶部蓝色主卡汇总所有未结清票据可领取总额与每秒解锁增速（本地平滑插值仅作视觉跳动）；
 * - 发起链上「领取」或「3 折急提」严格按单张票据逐张签名（tonConnect.sendV15TicketClaim(ticketAddress, queryId, { instantDiscount })），
 *   严禁自行拼装多票据批量消息；
 * - 打开确认弹层与发起签名前，必须以服务端 fetchUserPortfolio 返回的真实字段核对展示；
 * - 急提价值曲线明确区分「本金 100% 不打折」、「80% 线性锁定奖金（30% → 100%）」与「整笔总奖金（44% → 100%）」口径；
 * - 支持未通关止损退本、aborted 100% 退本，以及历史推广余额和旧单只读查询。
 */

import { loadDemoModule, peekDemoModule } from '../demo-loader.js';
import { store } from '../store.js';
import { config } from '../config.js';
import { A9Haptic } from '../tma.js';
import { escapeHtml, escapeCssAttr, formatNum, showToast, closeModal } from '../components.js';
import { L } from '../i18n.js';
import { tonConnect, canonicalWalletKey, LIVE_READONLY_REASON } from '../tonconnect.js';
import { pendingTxManager } from '../tx-ux.js';
import { deriveRoundUiState } from '../round-state.js';
import {
  PROTOCOL_SPECS,
  serverNowMs,
  rawToA9,
  formatRoundA9,
  formatEstimatedA9,
  getWalletSession,
  fetchUserPortfolio,
  fetchPromoBalance,
  fetchPromoClaim,
  fetchWarmupRewards,
  claimWarmupReward,
} from '../data.js';
import {
  qIcon,
  finiteOrNull,
  fmtExactA9,
  fmtRawGramOrDash,
  openQuestSheet,
} from './quest-ui.js';
import { mountVaultQuestCardsSection } from './quest-cards-ui.js';
import { createVaultActivity } from './vault-activity.js';

let vaultViewSeq = 0;

export const VAULT_HISTORY_PAGE_SIZE = 8;

/** 计算下一批待查询的更早轮次区间（每次最多 8 轮，严格不超过后端 10 轮/次限制） */
export function computeEarlierRoundRange(scannedFromRound, pageSize = VAULT_HISTORY_PAGE_SIZE) {
  if (!Number.isInteger(scannedFromRound) || scannedFromRound <= 1) return null;
  const size = Number.isInteger(pageSize) && pageSize > 0 ? Math.min(pageSize, 10) : VAULT_HISTORY_PAGE_SIZE;
  const toRound = scannedFromRound - 1;
  const fromRound = Math.max(1, toRound - size + 1);
  return { fromRound, toRound };
}

/** 按票据地址/轮次合并去重并按轮次降序排列（新查回数据覆盖旧快照） */
export function mergeVaultTickets(existingTickets = [], incomingTickets = []) {
  const byKey = new Map();
  const keyOf = (t) => (t?.ticketAddress ? `addr:${t.ticketAddress}` : `round:${t?.roundId ?? ''}`);
  for (const t of Array.isArray(existingTickets) ? existingTickets : []) {
    if (!t || typeof t !== 'object') continue;
    byKey.set(keyOf(t), t);
  }
  for (const t of Array.isArray(incomingTickets) ? incomingTickets : []) {
    if (!t || typeof t !== 'object') continue;
    byKey.set(keyOf(t), t);
  }
  return [...byKey.values()].sort((a, b) => Number(b?.roundId || 0) - Number(a?.roundId || 0));
}

/** 基于已加载且去重后的票据重算精确 BigInt 可领与待解锁总额 */
export function sumVaultTicketTotals(tickets = []) {
  let claimableBi = 0n;
  let lockedBi = 0n;
  for (const t of Array.isArray(tickets) ? tickets : []) {
    if (/^\d+$/.test(String(t?.claimableTotalRaw ?? ''))) claimableBi += BigInt(String(t.claimableTotalRaw));
    if (/^\d+$/.test(String(t?.lockedRemainingRaw ?? ''))) lockedBi += BigInt(String(t.lockedRemainingRaw));
  }
  return { claimableRaw: claimableBi.toString(), lockedRaw: lockedBi.toString() };
}

function vaultTickerParts(raw) {
  if (!/^\d+$/.test(String(raw ?? ''))) return null;
  const amount = BigInt(raw);
  const whole = (amount / 1000000000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (amount % 1000000000n).toString().padStart(9, '0');
  return { whole, fraction: '.' + fraction };
}

/** 解析单张票据精确 BigInt 账目：严格区分已结清额度、实际到账与急提销毁 */
export function resolveTicketAccounting(ticket) {
  const isDigits = (v) => typeof v === 'string' && /^\d+$/.test(v);
  const rawOrZero = (v) => (/^\d+$/.test(String(v ?? '')) ? BigInt(String(v)) : 0n);
  const principalRaw = rawOrZero(ticket?.amountRaw);
  const claimPrincipalRaw = rawOrZero(ticket?.claimablePrincipalRaw);
  const claimRewardRaw = rawOrZero(ticket?.claimableRewardRaw);
  const claimTotalRaw = rawOrZero(ticket?.claimableTotalRaw);
  const lockedRemainingRaw = rawOrZero(ticket?.lockedRemainingRaw);
  const instantTotalRaw = rawOrZero(ticket?.instantCashoutTotalRaw);
  const instantBonusRaw = rawOrZero(ticket?.instantCashoutBonusRaw);
  const instantBurnRaw = rawOrZero(ticket?.instantCashoutBurnRaw);
  const burnedPrincipalRaw = rawOrZero(ticket?.burnedPrincipalRaw);
  const settledLockedQuotaRaw = rawOrZero(ticket?.settledLockedQuotaRaw ?? ticket?.lockedClaimedRaw ?? ticket?.rewardClaimedRaw);

  let immediateClaimedRaw = 0n;
  if (isDigits(ticket?.immediateClaimedRaw)) {
    immediateClaimedRaw = BigInt(ticket.immediateClaimedRaw);
  } else if (ticket?.immediateClaimed === true) {
    if (isDigits(ticket?.immediateRewardRaw)) {
      immediateClaimedRaw = BigInt(ticket.immediateRewardRaw);
    } else if (isDigits(ticket?.totalRewardRaw) && isDigits(ticket?.vestingPrincipalRaw)) {
      const tot = BigInt(ticket.totalRewardRaw);
      const vest = BigInt(ticket.vestingPrincipalRaw);
      immediateClaimedRaw = tot > vest ? (tot - vest) : 0n;
    } else if (isDigits(ticket?.vestingPrincipalRaw)) {
      immediateClaimedRaw = BigInt(ticket.vestingPrincipalRaw) / 4n;
    }
  }

  const settledQuotaTotalRaw = isDigits(ticket?.settledQuotaTotalRaw)
    ? BigInt(ticket.settledQuotaTotalRaw)
    : (immediateClaimedRaw + settledLockedQuotaRaw);

  const forfeited = Boolean(ticket?.forfeited);
  let historicalCashoutUnknown = Boolean(ticket?.historicalCashoutUnknown);
  let actualLockedReceivedRaw = settledLockedQuotaRaw.toString();
  let actualRewardReceivedRaw = settledQuotaTotalRaw.toString();
  let actualBurnedLockedRaw = '0';

  if (forfeited) {
    const trustedBurn = isDigits(ticket?.cashoutBurnedRaw)
      ? ticket.cashoutBurnedRaw
      : (isDigits(ticket?.actualBurnedLockedRaw)
          ? ticket.actualBurnedLockedRaw
          : (isDigits(ticket?.burnedLockedRaw) && BigInt(ticket.burnedLockedRaw) > 0n ? ticket.burnedLockedRaw : null));
    const trustedPaid = isDigits(ticket?.actualRewardReceivedRaw)
      ? ticket.actualRewardReceivedRaw
      : (isDigits(ticket?.cashoutPaidRaw)
          ? ticket.cashoutPaidRaw
          : (isDigits(ticket?.totalRewardClaimedRaw) && ticket?.historicalCashoutUnknown === false ? ticket.totalRewardClaimedRaw : null));
    if (trustedBurn !== null) {
      const burnedBi = BigInt(trustedBurn);
      const lockedRecvBi = settledLockedQuotaRaw > burnedBi ? (settledLockedQuotaRaw - burnedBi) : 0n;
      const totalRecvBi = trustedPaid !== null ? BigInt(trustedPaid) : (immediateClaimedRaw + lockedRecvBi);
      actualLockedReceivedRaw = lockedRecvBi.toString();
      actualRewardReceivedRaw = totalRecvBi.toString();
      actualBurnedLockedRaw = burnedBi.toString();
      historicalCashoutUnknown = false;
    } else if (trustedPaid !== null) {
      const totalRecvBi = BigInt(trustedPaid);
      const lockedRecvBi = totalRecvBi > immediateClaimedRaw ? (totalRecvBi - immediateClaimedRaw) : 0n;
      const burnedBi = settledLockedQuotaRaw > lockedRecvBi ? (settledLockedQuotaRaw - lockedRecvBi) : 0n;
      actualLockedReceivedRaw = lockedRecvBi.toString();
      actualRewardReceivedRaw = totalRecvBi.toString();
      actualBurnedLockedRaw = burnedBi.toString();
      historicalCashoutUnknown = false;
    } else {
      historicalCashoutUnknown = true;
      actualLockedReceivedRaw = null;
      actualRewardReceivedRaw = null;
      actualBurnedLockedRaw = null;
    }
  }

  return {
    forfeited,
    historicalCashoutUnknown,
    principalRaw: principalRaw.toString(),
    claimPrincipalRaw: claimPrincipalRaw.toString(),
    claimRewardRaw: claimRewardRaw.toString(),
    claimTotalRaw: claimTotalRaw.toString(),
    lockedRemainingRaw: lockedRemainingRaw.toString(),
    immediateClaimedRaw: immediateClaimedRaw.toString(),
    lockedClaimedRaw: settledLockedQuotaRaw.toString(),
    settledLockedQuotaRaw: settledLockedQuotaRaw.toString(),
    settledQuotaTotalRaw: settledQuotaTotalRaw.toString(),
    actualLockedReceivedRaw,
    actualRewardReceivedRaw,
    totalRewardClaimedRaw: actualRewardReceivedRaw,
    instantTotalRaw: instantTotalRaw.toString(),
    instantBonusRaw: instantBonusRaw.toString(),
    instantBurnRaw: instantBurnRaw.toString(),
    burnedPrincipalRaw: burnedPrincipalRaw.toString(),
    burnedLockedRaw: actualBurnedLockedRaw,
  };
}

// Advance each ticket using its own settlement date and integer contract units.
export function vestingDeltaRaw(ticket, nowSec) {
  const { vestingStartAt, vestingSeconds, vestingPrincipalRaw, lockedRemainingRaw } = ticket;
  if (!Number.isSafeInteger(vestingStartAt) || vestingStartAt <= 0 ||
      !Number.isSafeInteger(vestingSeconds) || vestingSeconds <= 0 ||
      !/^\d+$/.test(vestingPrincipalRaw) || !/^\d+$/.test(lockedRemainingRaw)) return 0n;
  const total = BigInt(vestingPrincipalRaw);
  const remaining = BigInt(lockedRemainingRaw);
  if (remaining > total || remaining === 0n) return 0n;
  const elapsed = Math.max(0, Math.min(vestingSeconds, Math.floor(nowSec) - vestingStartAt));
  const delta = total * BigInt(elapsed) / BigInt(vestingSeconds) - (total - remaining);
  return delta > 0n ? delta : 0n;
}

/** 按所选票据精确试算「今天 / 第 7 天 / 第 14 天」急提结果（扣除已领取部分，严格区分今日实得与未来试算） */
export function simulateTicketCashoutAtDay(ticket, dayPreset = 'today', nowSec = Math.floor(serverNowMs() / 1000)) {
  if (!ticket || ticket.forfeited) return null;
  const acc = resolveTicketAccounting(ticket);
  const rawOrZero = (v) => (/^\d+$/.test(String(v ?? '')) ? BigInt(String(v)) : 0n);
  const vestingSec = Number.isSafeInteger(ticket.vestingSeconds) && ticket.vestingSeconds > 0
    ? ticket.vestingSeconds
    : PROTOCOL_SPECS.linearVestingDays * 86400;
  const vestingStartAt = Number.isSafeInteger(ticket.vestingStartAt) && ticket.vestingStartAt > 0
    ? ticket.vestingStartAt
    : null;
  const vestingPrincipal = rawOrZero(ticket.vestingPrincipalRaw);
  const lockedRemaining = rawOrZero(acc.lockedRemainingRaw);
  const todayPayout = rawOrZero(acc.instantTotalRaw);
  const todayBurn = rawOrZero(acc.instantBurnRaw);
  const claimPrincipal = rawOrZero(acc.claimPrincipalRaw);
  const claimReward = rawOrZero(acc.claimRewardRaw);
  const lockedClaimed = rawOrZero(acc.lockedClaimedRaw);

  let currentElapsed = 0;
  if (vestingStartAt !== null) {
    currentElapsed = Math.max(0, Math.min(vestingSec, Math.floor(nowSec) - vestingStartAt));
  } else if (vestingPrincipal > 0n) {
    const vestedNow = vestingPrincipal > lockedRemaining ? (vestingPrincipal - lockedRemaining) : 0n;
    currentElapsed = Math.floor(Number((vestedNow * BigInt(vestingSec)) / vestingPrincipal));
  }
  const currentDay = (currentElapsed / vestingSec) * 14;

  if (dayPreset === 'today') {
    return {
      preset: 'today',
      isFuture: false,
      disabled: false,
      day: currentDay,
      payoutRaw: todayPayout.toString(),
      burnRaw: todayBurn.toString(),
      extraSavedRaw: '0',
    };
  }

  const targetDay = Number(dayPreset) === 7 ? 7 : 14;
  const targetElapsed = Math.round((vestingSec * targetDay) / 14);
  if (currentElapsed >= targetElapsed || vestingPrincipal <= 0n || lockedRemaining <= 0n) {
    return {
      preset: targetDay,
      isFuture: true,
      disabled: true,
      day: targetDay,
      payoutRaw: todayPayout.toString(),
      burnRaw: todayBurn.toString(),
      extraSavedRaw: '0',
    };
  }

  // 未领的 20% 即时奖励 = 当前可领奖金中扣除「当前已线性解锁但未领」的部分
  const vestedNow = vestingPrincipal > lockedRemaining ? (vestingPrincipal - lockedRemaining) : 0n;
  const claimableLinearNow = vestedNow > lockedClaimed ? (vestedNow - lockedClaimed) : 0n;
  const unclaimedImm = claimReward > claimableLinearNow ? (claimReward - claimableLinearNow) : 0n;

  const targetVested = (vestingPrincipal * BigInt(targetElapsed)) / BigInt(vestingSec);
  const unvestedAtTarget = vestingPrincipal > targetVested ? (vestingPrincipal - targetVested) : 0n;
  const claimableLinearAtTarget = targetVested > lockedClaimed ? (targetVested - lockedClaimed) : 0n;
  const instantBonusAtTarget = (unvestedAtTarget * 3000n) / 10000n;
  const burnAtTarget = unvestedAtTarget - instantBonusAtTarget;
  const payoutAtTarget = claimPrincipal + unclaimedImm + claimableLinearAtTarget + instantBonusAtTarget;
  const extraSaved = payoutAtTarget > todayPayout ? (payoutAtTarget - todayPayout) : 0n;

  return {
    preset: targetDay,
    isFuture: true,
    disabled: false,
    day: targetDay,
    payoutRaw: payoutAtTarget.toString(),
    burnRaw: burnAtTarget.toString(),
    extraSavedRaw: extraSaved.toString(),
  };
}

function buildInstantCurveSvg(currentDay = null, previewDay = null) {
  const x = day => 34 + 294 * day / 14;
  const y = pct => 104 - (pct - 20);
  const levels = [30, 65, 100].map(pct => `
    <line x1="34" x2="328" y1="${y(pct)}" y2="${y(pct)}" stroke="var(--q-line)"/>
    <text class="q-ch-lbl" x="29" y="${y(pct) + 4}" text-anchor="end">${pct}%</text>`).join('');
  const days = [0, 7, 14].map(day => `
    <text class="q-ch-lbl" x="${x(day)}" y="118" text-anchor="${day === 14 ? 'end' : 'middle'}">${L(`第 ${day} 天`, `Day ${day}`)}</text>`).join('');
  const validDay = typeof currentDay === 'number' && Number.isFinite(currentDay) && currentDay >= 0 && currentDay <= 14 ? currentDay : null;
  const lockedToday = validDay !== null ? 30 + (70 * validDay / 14) : null;
  const totalToday = validDay !== null ? 44 + (56 * validDay / 14) : null;
  const marker = validDay !== null ? `
    <line x1="${x(validDay).toFixed(1)}" x2="${x(validDay).toFixed(1)}" y1="24" y2="104" stroke="var(--q-red)" stroke-width="1.5" stroke-dasharray="3 3"/>
    <circle cx="${x(validDay).toFixed(1)}" cy="${y(lockedToday).toFixed(1)}" r="4.5" fill="var(--q-yellow-ink)" stroke="var(--q-surface)" stroke-width="1.5"/>
    <circle cx="${x(validDay).toFixed(1)}" cy="${y(totalToday).toFixed(1)}" r="4.5" fill="var(--q-blue)" stroke="var(--q-surface)" stroke-width="1.5"/>` : '';
  const validPreview = typeof previewDay === 'number' && Number.isFinite(previewDay) && previewDay >= 0 && previewDay <= 14 ? previewDay : null;
  const previewMarker = validPreview !== null ? `
    <line x1="${x(validPreview).toFixed(1)}" x2="${x(validPreview).toFixed(1)}" y1="24" y2="104" stroke="var(--q-blue-ink)" stroke-width="2" stroke-dasharray="2 2"/>
    <circle cx="${x(validPreview).toFixed(1)}" cy="${y(44 + 56 * validPreview / 14).toFixed(1)}" r="5" fill="var(--q-surface)" stroke="var(--q-blue-ink)" stroke-width="2"/>` : '';
  const markers = [0, 7, 14].map(day => `
    <line x1="${x(day)}" x2="${x(day)}" y1="24" y2="104" stroke="var(--q-line)"/>
    <circle cx="${x(day)}" cy="${y(30 + 70 * day / 14)}" r="3" fill="var(--q-yellow-ink)"/>
    <circle cx="${x(day)}" cy="${y(44 + 56 * day / 14)}" r="3" fill="var(--q-blue)"/>`).join('');
  const label = L('第 0、7、14 天急提的累计可得比例。锁定奖金为 30%、65%、100%。整笔奖金为 44%、72%、100%。', 'Cumulative cashout share on days 0, 7 and 14. Locked reward: 30%, 65%, 100%. Total reward: 44%, 72%, 100%.');
  const selection = validPreview !== null ? L(`试算选中第 ${validPreview} 天。`, ` Forecast selected: day ${validPreview}.`) : '';
  return `<svg role="img" viewBox="0 0 340 124" aria-label="${escapeHtml(label + selection)}">
    ${levels}${days}
    <path d="M34 ${y(30)} L328 ${y(100)} V104 H34Z" fill="var(--q-yellow)" opacity=".14"/>
    <path d="M34 ${y(30)} L328 ${y(100)}" stroke="var(--q-yellow-ink)" stroke-width="3"/>
    <path d="M34 ${y(44)} L328 ${y(100)}" stroke="var(--q-blue)" stroke-width="3" stroke-dasharray="5 4"/>
    ${markers}
    ${marker}
    ${previewMarker}
    </svg>`;
}

/** 构建单票据 3 折急提报价快照（字段缺失绝不按零销毁处理，成熟票据引导普通领取） */
export function buildInstantCashoutQuote(ticket) {
  if (!ticket || !ticket.ticketAddress) return { valid: false, reason: 'MISSING_TICKET' };
  if (ticket.pending === true || ticket.forfeited === true || ticket.exited === true) return { valid: false, reason: 'UNACTIONABLE' };
  const isDigits = (v) => typeof v === 'string' && /^\d+$/.test(v);
  const lockedRaw = ticket.lockedRemainingRaw;
  const claimTotalRaw = ticket.claimableTotalRaw;
  if (isDigits(lockedRaw) && BigInt(lockedRaw) === 0n) {
    if (ticket.canClaim && isDigits(claimTotalRaw) && BigInt(claimTotalRaw) > 0n) {
      return { valid: false, reason: 'MATURED_USE_NORMAL_CLAIM' };
    }
    return { valid: false, reason: 'UNACTIONABLE' };
  }
  if (!ticket.canInstantCashout) {
    if (ticket.canClaim && isDigits(claimTotalRaw) && BigInt(claimTotalRaw) > 0n) {
      return { valid: false, reason: 'MATURED_USE_NORMAL_CLAIM' };
    }
    return { valid: false, reason: 'UNACTIONABLE' };
  }
  const reqFields = [
    ticket.instantCashoutTotalRaw,
    ticket.instantCashoutBurnRaw,
    ticket.lockedRemainingRaw,
    ticket.claimablePrincipalRaw,
    ticket.claimableRewardRaw,
  ];
  if (!reqFields.every(isDigits)) {
    return { valid: false, reason: 'MISSING_FIELDS' };
  }
  const lockedBi = BigInt(ticket.lockedRemainingRaw);
  const totalBi = BigInt(ticket.instantCashoutTotalRaw);
  const burnBi = BigInt(ticket.instantCashoutBurnRaw);
  if (lockedBi <= 0n || totalBi <= 0n || burnBi <= 0n) {
    return { valid: false, reason: 'MISSING_FIELDS' };
  }
  const principalRaw = ticket.claimablePrincipalRaw;
  const claimRewardRaw = ticket.claimableRewardRaw;
  const normalClaimBi = BigInt(principalRaw) + BigInt(claimRewardRaw);
  const bonusBi = isDigits(ticket.instantCashoutBonusRaw)
    ? BigInt(ticket.instantCashoutBonusRaw)
    : (lockedBi > burnBi ? (lockedBi - burnBi) : 0n);
  const waitExtraRaw = burnBi.toString();
  const quoteKey = `${ticket.ticketAddress}|${ticket.instantCashoutTotalRaw}|${bonusBi.toString()}|${ticket.instantCashoutBurnRaw}|${ticket.lockedRemainingRaw}|${principalRaw}|${claimRewardRaw}`;
  return {
    valid: true,
    reason: 'OK',
    ticketAddress: ticket.ticketAddress,
    roundId: ticket.roundId ?? '—',
    normalClaimRaw: normalClaimBi.toString(),
    instantBonusRaw: bonusBi.toString(),
    instantTotalRaw: ticket.instantCashoutTotalRaw,
    claimPrincipalRaw: principalRaw,
    claimRewardRaw,
    lockedRemainingRaw: ticket.lockedRemainingRaw,
    instantBurnRaw: ticket.instantCashoutBurnRaw,
    waitExtraRaw,
    quoteKey,
  };
}

// Time alone moves rewards from locked to claimable, without changing the ticket's total entitlement.
export function cashoutQuoteStillApplies(ticket, quote, latestTicket, latestQuote) {
  if (!latestQuote?.valid || !latestTicket) return false;
  const stableFields = [
    'ticketAddress', 'roundId', 'roundState', 'amountRaw', 'dynamicVesting', 'vestingSeconds',
    'vestingPrincipalRaw', 'principalDone', 'immediateClaimed', 'lockedClaimedRaw',
  ];
  if (stableFields.some(key => ticket[key] !== latestTicket[key])) return false;
  if (ticket.dynamicVesting !== false && ticket.vestingStartAt !== latestTicket.vestingStartAt) return false;
  if (latestQuote.quoteKey === quote.quoteKey) return true;
  const released = BigInt(quote.lockedRemainingRaw) - BigInt(latestQuote.lockedRemainingRaw);
  const remaining = BigInt(latestQuote.lockedRemainingRaw);
  const reducedPayout = remaining * 3000n / 10000n;
  return released > 0n && latestQuote.claimPrincipalRaw === quote.claimPrincipalRaw &&
    BigInt(latestQuote.claimRewardRaw) - BigInt(quote.claimRewardRaw) === released &&
    BigInt(latestQuote.instantBurnRaw) <= BigInt(quote.instantBurnRaw) &&
    BigInt(latestQuote.instantTotalRaw) >= BigInt(quote.instantTotalRaw) &&
    BigInt(latestQuote.instantBurnRaw) === remaining - reducedPayout &&
    BigInt(latestQuote.instantTotalRaw) + BigInt(latestQuote.instantBurnRaw) ===
      BigInt(quote.instantTotalRaw) + BigInt(quote.instantBurnRaw);
}

/** 渲染 Tab 2 · 金库主视图 */
function legacyPromoClaimStatus(status) {
  switch (status) {
    case 'PENDING_FEE': return L('未收到手续费', 'Fee not received');
    case 'FEE_CONFIRMED': return L('手续费已确认 · 待人工核查', 'Fee confirmed · manual review');
    case 'PAYOUT_SENT': return L('已提交出账 · 待核查到账', 'Payout submitted · delivery unverified');
    case 'COMPLETED': return L('已完成', 'Completed');
    case 'NEEDS_REVIEW': return L('待人工核查', 'Manual review required');
    case 'FAILED': return L('失败', 'Failed');
    case 'EXPIRED': return L('已过期', 'Expired');
    default: return L('状态待核查', 'Status unverified');
  }
}

export function renderVaultView(root, _navigate, _param = null, query = {}) {
  const seq = ++vaultViewSeq;
  const activity = createVaultActivity(root, { preview: true });
  const isLive = !config.isDemo;
  const selectedTicket = query?.ticket || null;
  const activeTx = pendingTxManager.getActive();
  const requestedClaimId = query?.claimId || (activeTx?.kind === 'promo' ? activeTx.refId : '');
  const initialClaimId = /^[a-f0-9]{12}$/i.test(requestedClaimId) ? requestedClaimId.toLowerCase() : '';
  const showLegacyPanel = query?.panel === 'legacy' || Boolean(initialClaimId);
  let legacyPanelPositioned = false;

  const state = {
    loading: isLive && Boolean(store.state.user.connected && store.state.user.address),
    portfolio: null,
    portfolioError: null,
    scannedFromRound: null,
    scannedToRound: null,
    currentRoundId: null,
    loadingEarlier: false,
    earlierError: null,
    earlierMerged: false,
    promo: null,
    promoError: null,
    promoNeedsVerification: false,
    warmupRewards: [],
    warmupRewardsError: null,
    warmupRewardsLoading: false,
    warmupRewardsBusy: null,
    busyTicket: null,
    legacyClaimId: initialClaimId,
    legacyClaimStatus: null,
    legacyClaimError: null,
    legacyClaimLoading: false,
    selectedTicketAddr: selectedTicket,
    curvePreset: 'today',
    curveExpanded: false,
    ticketFilter: 'all',
    lastWallet: store.state.user.connected ? store.state.user.address : null,
    fetchedAtMs: serverNowMs(),
  };

  let tickerTimer = null;
  let loadSeq = 0;
  let claimLookupSeq = 0;

  const getTicketsAndTotals = () => {
    const u = store.state.user;
    if (!isLive) {
      const isEmpty = u.profileMode === 'empty';
      const demoMod = peekDemoModule();
      const nowSec = Math.floor(serverNowMs() / 1000);
      const tickets = (!isEmpty && demoMod?.demoBuildVaultTickets)
        ? demoMod.demoBuildVaultTickets(store.state, nowSec)
        : [];
      const promoClaimable = isEmpty ? 0 : (finiteOrNull(u.promoClaimableA9) ?? 0);
      let claimableBi = 0n;
      let lockedBi = 0n;
      let receivedBi = 0n;
      let receivedUnknown = false;
      let perSec = 0;
      let totalLinear = 0n;
      let vestedLinear = 0n;
      for (const ticket of tickets) {
        const acc = resolveTicketAccounting(ticket);
        if (/^\d+$/.test(String(ticket.claimableTotalRaw ?? ''))) claimableBi += BigInt(ticket.claimableTotalRaw);
        if (/^\d+$/.test(String(ticket.lockedRemainingRaw ?? ''))) lockedBi += BigInt(ticket.lockedRemainingRaw);
        if (acc.actualRewardReceivedRaw === null) receivedUnknown = true;
        else receivedBi += BigInt(acc.actualRewardReceivedRaw);
        if (ticket.forfeited || !/^\d+$/.test(String(ticket.vestingPrincipalRaw ?? '')) ||
            !/^\d+$/.test(String(ticket.lockedRemainingRaw ?? '')) || !(ticket.vestingSeconds > 0)) continue;
        const total = BigInt(ticket.vestingPrincipalRaw);
        const remaining = BigInt(ticket.lockedRemainingRaw);
        if (remaining > total) continue;
        totalLinear += total;
        vestedLinear += total - remaining;
        if (ticket.dynamicVesting === true && remaining > 0n) perSec += rawToA9(total.toString()) / ticket.vestingSeconds;
      }
      return {
        hasWallet: true,
        tickets,
        claimableRaw: isEmpty ? '0' : claimableBi.toString(),
        lockedRaw: isEmpty ? '0' : lockedBi.toString(),
        receivedRaw: isEmpty ? '0' : (receivedUnknown ? null : receivedBi.toString()),
        receivedUnknown: !isEmpty && receivedUnknown,
        promoClaimableRaw: null,
        promoClaimable,
        perSec: isEmpty ? 0 : perSec,
        avgProgress: totalLinear > 0n ? Number(vestedLinear * 10000n / totalLinear) / 10000 : null,
      };
    }

    const hasWallet = Boolean(u.connected && u.address);
    const ready = Boolean(!state.portfolioError && state.portfolio?.ticketsAvailable === true);
    const tickets = ready && Array.isArray(state.portfolio?.tickets) ? [...state.portfolio.tickets] : [];
    if (selectedTicket) {
      tickets.sort((a, b) => Number(b.ticketAddress === selectedTicket) - Number(a.ticketAddress === selectedTicket));
    }
    const claimableRaw = ready ? state.portfolio.claimableRaw : null;
    const lockedRaw = ready ? state.portfolio.lockedRaw : null;
    const promoClaimableRaw = state.promo && !state.promoError ? state.promo.claimableRaw ?? state.promo.availableRaw : null;

    let receivedBi = 0n;
    let receivedUnknown = false;
    let perSec = 0;
    let totalLinear = 0n;
    let vestedLinear = 0n;
    for (const ticket of tickets) {
      const acc = resolveTicketAccounting(ticket);
      if (acc.actualRewardReceivedRaw === null) receivedUnknown = true;
      else receivedBi += BigInt(acc.actualRewardReceivedRaw);
      if (ticket.forfeited || !/^\d+$/.test(ticket.vestingPrincipalRaw) ||
          !/^\d+$/.test(ticket.lockedRemainingRaw) || !(ticket.vestingSeconds > 0)) continue;
      const total = BigInt(ticket.vestingPrincipalRaw);
      const remaining = BigInt(ticket.lockedRemainingRaw);
      if (remaining > total) continue;
      totalLinear += total;
      vestedLinear += total - remaining;
      if (remaining > 0n) perSec += rawToA9(total.toString()) / ticket.vestingSeconds;
    }

    return {
      hasWallet,
      tickets,
      claimableRaw,
      lockedRaw,
      receivedRaw: ready ? (receivedUnknown ? null : receivedBi.toString()) : null,
      receivedUnknown: ready && receivedUnknown,
      promoClaimableRaw,
      promoClaimable: rawToA9(promoClaimableRaw),
      perSec,
      avgProgress: totalLinear > 0n ? Number(vestedLinear * 10000n / totalLinear) / 10000 : null,
    };
  };

  const readFreshTicket = async (wallet, selected) => {
    const range = { fromRound: selected.roundId, toRound: selected.roundId, fresh: true };
    const portfolio = await fetchUserPortfolio(wallet, range);
    return portfolio?.ticketsAvailable === true
      ? portfolio.tickets?.find((t) => t.ticketAddress === selected.ticketAddress) || null
      : null;
  };

  const readFreshDemoTicket = async (selected, nowSec) => {
    const demoMod = peekDemoModule() || await loadDemoModule();
    return demoMod?.demoBuildVaultTickets?.(store.state, nowSec)
      ?.find((t) => t.ticketAddress === selected.ticketAddress) || null;
  };

  const executeTicket = async (selected, instantDiscount = false, lockedQuote = null) => {
    if (!selected?.ticketAddress || state.busyTicket || pendingTxManager.isLocked() || !store.fundsEnabled) return;
    const wallet = store.state.user.address;
    const actionNowSec = lockedQuote?.quotedAtSec ?? Math.floor(serverNowMs() / 1000);
    state.busyTicket = selected.ticketAddress;
    paint();
    try {
      let ticket = selected;
      let quote = lockedQuote;
      if (instantDiscount) {
        if (!quote) {
          ticket = isLive ? await readFreshTicket(wallet, selected) : await readFreshDemoTicket(selected, actionNowSec);
          quote = buildInstantCashoutQuote(ticket);
        }
        if (wallet !== store.state.user.address || !ticket || !quote?.valid) {
          if (quote?.reason === 'MATURED_USE_NORMAL_CLAIM') {
            showToast(L('该票据已满期解锁，请直接使用普通领取，无需急提销毁', 'Ticket is fully vested; use normal Claim with zero burn'), 'amber');
            void loadAll({ fresh: true });
            return;
          }
          throw new Error(L('急提报价字段缺失或票据状态已更新，已中止并请刷新重试', 'Cashout quote incomplete or ticket changed. Refresh and retry.'));
        }
      } else {
        ticket = isLive ? await readFreshTicket(wallet, selected) : await readFreshDemoTicket(selected, actionNowSec);
        if (wallet !== store.state.user.address || !ticket || ticket.pending || !ticket.canClaim) {
          throw new Error(L('票据状态已更新，请刷新后重试', 'Ticket changed. Refresh and try again.'));
        }
      }
      const payout = formatRoundA9(instantDiscount ? quote.instantTotalRaw : ticket.claimableTotalRaw);
      const gas = instantDiscount ? PROTOCOL_SPECS.dualClaimGasGram : PROTOCOL_SPECS.claimGasGram;
      const action = instantDiscount ? L('3 折急提', 'Instant cashout') : L('领取', 'Claim');
      const accepted = await tonConnect.confirmBeforeSign({
        title: L(`第 ${ticket.roundId} 关 · ${action}`, `Stage ${ticket.roundId} · ${action}`),
        contractLabel: 'Round Ticket',
        targetAddress: ticket.ticketAddress,
        principalText: payout,
        gasText: `${gas.toFixed(2)} GRAM`,
        totalText: `${gas.toFixed(2)} GRAM`,
        note: instantDiscount
          ? L(
              `现在多拿 +${formatRoundA9(quote.instantBonusRaw)}｜永久销毁 ${formatRoundA9(quote.instantBurnRaw)}。本次实得合计 ${payout}（含普通可领 ${formatRoundA9(quote.normalClaimRaw)}，其中本金 ${formatRoundA9(quote.claimPrincipalRaw)} 100% 不打折）。继续解锁只会增加实得、减少销毁，金额以结算为准。`,
              `Extra now +${formatRoundA9(quote.instantBonusRaw)} | Permanently burned ${formatRoundA9(quote.instantBurnRaw)}. Total payout ${payout} (incl. normal claim ${formatRoundA9(quote.normalClaimRaw)}, principal ${formatRoundA9(quote.claimPrincipalRaw)} 100% intact). Final amounts are calculated at settlement.`
            )
          : L(`普通领取实得 ${payout}（可领本金 ${formatRoundA9(ticket.claimablePrincipalRaw)}，奖金 ${formatRoundA9(ticket.claimableRewardRaw)}），零销毁。`, `Normal claim ${payout} (principal ${formatRoundA9(ticket.claimablePrincipalRaw)}, reward ${formatRoundA9(ticket.claimableRewardRaw)}), zero burn.`),
      });
      if (!accepted || wallet !== store.state.user.address || pendingTxManager.isLocked() || !store.fundsEnabled) return;
      if (instantDiscount) {
        const latestTicket = isLive
          ? await readFreshTicket(wallet, ticket)
          : await readFreshDemoTicket(ticket, Math.floor(serverNowMs() / 1000));
        const latestQuote = buildInstantCashoutQuote(latestTicket);
        if (seq !== vaultViewSeq || !root.isConnected || wallet !== store.state.user.address ||
            pendingTxManager.isLocked() || !store.fundsEnabled ||
            !cashoutQuoteStillApplies(ticket, quote, latestTicket, latestQuote)) {
          const msg = latestQuote.reason === 'MATURED_USE_NORMAL_CLAIM'
            ? L('该票据已满期解锁，请直接普通领取', 'Ticket matured. Use normal Claim.')
            : L('票据状态或急提报价已失效，请刷新后确认', 'Ticket or cashout quote changed. Refresh and confirm.');
          showToast(msg, 'amber');
          void loadAll({ fresh: true });
          return;
        }
        if (isLive) ticket = latestTicket;
      }
      if (!isLive) {
        const demoMod = await loadDemoModule();
        const paid = instantDiscount
          ? demoMod.demoInstantClaim(store.state, ticket.ticketAddress, actionNowSec)
          : demoMod.demoFundsClaim(store.state, ticket.ticketAddress, actionNowSec);
        if (paid != null && paid > 0) {
          store.notify();
          showToast(L(`演示到账 ${fmtExactA9(paid)}`, `Demo credited ${fmtExactA9(paid)}`));
        }
        return;
      }
      const walletResult = await tonConnect.sendV15TicketClaim(ticket.ticketAddress, BigInt(Date.now()), { instantDiscount, roundId: ticket.roundId });
      const tx = pendingTxManager.start({ txId: walletResult?.pendingTxId, kind: instantDiscount ? 'claim_instant' : 'claim',
        title: `第 ${ticket.roundId} 关 · ${action}`, titleEn: `Stage ${ticket.roundId} claim`,
        amountText: payout, explorerAddress: ticket.ticketAddress, targetRoute: '/rewards' });
      void pendingTxManager.pollUntilConfirmed({
        txId: tx.id,
        checkFn: async () => {
          const next = await readFreshTicket(wallet, ticket);
          if (!next || next.pending) return false;
          if (instantDiscount) return next.forfeited === true;
          return (!ticket.principalDone && next.principalDone) || (!ticket.immediateClaimed && next.immediateClaimed) ||
            BigInt(next.lockedClaimedRaw ?? 0) > BigInt(ticket.lockedClaimedRaw ?? 0);
        },
        onConfirmed: () => { if (root.isConnected) void loadAll({ fresh: true }); },
      });
      showToast(L('交易已提交，等待链上确认', 'Transaction submitted. Awaiting confirmation.'));
    } catch (error) {
      showToast(error.message || L('读取或签名失败，请重试', 'Read or signing failed. Please retry.'), 'error');
    } finally {
      state.busyTicket = null;
      paint();
    }
  };

  /** 第一层急提损益账单弹层：固定同一张票据、同一份报价快照，与第二层签名前确认严格一致 */
  const openInstantCashoutSheet = async (selected) => {
    if (!selected?.ticketAddress || state.busyTicket || pendingTxManager.isLocked() || !store.fundsEnabled) return;
    const wallet = store.state.user.address;
    const quotedAtSec = Math.floor(serverNowMs() / 1000);
    let freshTicket = selected;
    if (isLive) {
      state.busyTicket = selected.ticketAddress;
      paint();
      try {
        freshTicket = await readFreshTicket(wallet, selected);
      } catch (e) {
        showToast(e?.message || L('读取票据最新报价失败，请重试', 'Failed to read latest ticket quote'), 'error');
        state.busyTicket = null;
        paint();
        return;
      } finally {
        state.busyTicket = null;
        paint();
      }
    } else {
      freshTicket = (await readFreshDemoTicket(selected, quotedAtSec)) || selected;
    }
    if (seq !== vaultViewSeq || !root.isConnected || wallet !== store.state.user.address) return;
    const quote = buildInstantCashoutQuote(freshTicket);
    if (quote.reason === 'MATURED_USE_NORMAL_CLAIM') {
      openQuestSheet(
        L(`第 ${freshTicket?.roundId ?? '—'} 关 · 已满期解锁`, `Stage ${freshTicket?.roundId ?? '—'} · Fully Vested`),
        `
          <div class="q-notice blue" style="margin-bottom:10px;">
            ${qIcon('shield', 16)}
            <span>${L('奖金已全部解锁，普通领取全额到账、零销毁。', 'Rewards are fully vested. Claim all with zero burn.')}</span>
          </div>
        `,
        {
          footHtml: `<button type="button" class="q-btn q-btn-blue q-btn-block" id="q-matured-normal-claim">${L('改用普通领取（零销毁）', 'Claim Normally (0 Burn)')}</button>`,
        }
      );
      const normalBtn = document.getElementById('q-matured-normal-claim');
      if (normalBtn) {
        normalBtn.onclick = () => {
          closeModal();
          void executeTicket(freshTicket, false);
        };
      }
      return;
    }
    if (!quote.valid) {
      showToast(L('急提报价字段不完整或票据状态已变更，请刷新后重试', 'Cashout quote unavailable or ticket updated; please refresh'), 'error');
      void loadAll({ fresh: true });
      return;
    }

    const burnStr = formatRoundA9(quote.instantBurnRaw);
    const extraNowStr = formatRoundA9(quote.instantBonusRaw);
    const normalClaimStr = formatRoundA9(quote.normalClaimRaw);
    const totalStr = formatRoundA9(quote.instantTotalRaw);
    const principalStr = formatRoundA9(quote.claimPrincipalRaw);
    const waitExtraStr = formatRoundA9(quote.waitExtraRaw);
    const waitTotalStr = formatRoundA9(BigInt(quote.normalClaimRaw) + BigInt(quote.lockedRemainingRaw));
    const gasStr = `${PROTOCOL_SPECS.dualClaimGasGram.toFixed(2)} GRAM`;

    openQuestSheet(
      L(`第 ${quote.roundId} 关 · 3 折急提损益账单`, `Stage ${quote.roundId} · Instant Cashout Bill`),
      `
        <div id="q-instant-cashout-sheet" data-quote-key="${escapeHtml(quote.quoteKey)}">
          <div class="q-cashout-summary" id="q-cashout-side-by-side">
            <div class="q-cashout-now">
              <small>${L('现在急提 · 预计实得', 'Cash out now · Estimated payout')}</small>
              <b class="q-num" id="q-cashout-payout">${escapeHtml(totalStr)}</b>
              <span>${L(`普通可领 ${normalClaimStr} + 未解锁奖金的 30%`, `${normalClaimStr} claimable + 30% of unvested rewards`)}</span>
            </div>
            <div class="q-cashout-wait">
              <small>${L('满 14 天 · 普通领取', 'Day 14 · Standard claim')}</small>
              <b class="q-num">${escapeHtml(waitTotalStr)}</b>
              <span>${L('以这张票据当前剩余金额计算', 'Based on the current remaining ticket amount')}</span>
            </div>
          </div>
          <div class="q-kv"><span>${L('急提多领（未解锁奖金的 30%）', 'Extra now (30% of unvested rewards)')}</span><b class="q-num" id="q-cashout-extra-now">+${escapeHtml(extraNowStr)}</b></div>
          <div class="q-kv"><span>${L('永久销毁（未解锁奖金的 70%）', 'Permanently burned (70% of unvested rewards)')}</span><b class="q-num red" id="q-cashout-burn">${escapeHtml(burnStr)}</b></div>
          <div class="q-kv"><span>${L('其中本金（100% 不打折）', 'Principal (100% Intact)')}</span><b class="q-num" id="q-cashout-principal">${escapeHtml(principalStr)}</b></div>
          <div class="q-kv"><span>${L('等到满 14 天还能多领', 'Wait Until Day 14 for Extra')}</span><b class="q-num green" id="q-cashout-wait-extra">+${escapeHtml(waitExtraStr)}</b></div>
          <div class="q-kv"><span>${L('急提预付网络费', 'Attached gas for cashout')}</span><b class="q-num">${escapeHtml(gasStr)}</b></div>
          ${(() => {
            const s7 = simulateTicketCashoutAtDay(freshTicket, 7, quotedAtSec);
            const s14 = simulateTicketCashoutAtDay(freshTicket, 14, quotedAtSec);
            if (!s7 && !s14) return '';
            return `<div class="q-grid2" style="margin-top:8px;">
              <div class="q-stat"><small>${L('等到第 7 天急提', 'Wait to Day 7')}</small><b class="q-num q-gain">${s7 && !s7.disabled ? escapeHtml(formatEstimatedA9(s7.payoutRaw)) : '—'}</b><span>${s7 && !s7.disabled ? L(`比今天多保 ${formatEstimatedA9(s7.extraSavedRaw)}`, `Save +${formatEstimatedA9(s7.extraSavedRaw)}`) : L('已过第 7 天', 'Past Day 7')}</span></div>
              <div class="q-stat"><small>${L('等到第 14 天满期', 'Wait to Day 14')}</small><b class="q-num q-gain">${s14 && !s14.disabled ? escapeHtml(formatEstimatedA9(s14.payoutRaw)) : '—'}</b><span>${L('零销毁 100% 全领', '0 burn · 100% payout')}</span></div>
            </div>`;
          })()}
        </div>
      `,
      {
        footHtml: `
          <div class="q-btn-row">
            <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="q-cancel-instant-burn">${L('取消', 'Cancel')}</button>
            <button type="button" class="q-btn q-btn-danger q-btn-sm q-grow" id="q-confirm-instant-burn">${L(`下一步 · 销毁 ${burnStr}`, `Next · Burn ${burnStr}`)}</button>
          </div>
        `,
      }
    );

    const cancelBtn = document.getElementById('q-cancel-instant-burn');
    if (cancelBtn) cancelBtn.onclick = () => closeModal();
    const confirmBtn = document.getElementById('q-confirm-instant-burn');
    if (confirmBtn) {
      confirmBtn.onclick = async () => {
        if (confirmBtn.disabled || state.busyTicket || pendingTxManager.isLocked()) return;
        confirmBtn.disabled = true;
        try {
          await executeTicket(freshTicket, true, { ...quote, quotedAtSec });
        } finally {
          if (confirmBtn.isConnected) confirmBtn.disabled = Boolean(state.busyTicket || pendingTxManager.isLocked());
        }
      };
    }
  };

  /** 多票据时打开单票据选择器（绝不拼装多票据批量消息） */
  const openTicketPicker = (tickets, mode) => {
    const isInstant = mode === 'instant';
    openQuestSheet(
      isInstant ? L('选择单张票据发起 3 折急提', 'Select One Ticket for Instant Cashout') : L('选择单张票据发起领取', 'Select One Ticket to Claim'),
      `
        ${tickets.map((t) => {
          const amount = formatRoundA9(isInstant ? t.instantCashoutTotalRaw : t.claimableTotalRaw);
          return `
            <div class="q-tk" style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
              <div>
                <b>${L(`第 ${t.roundId ?? '—'} 关`, `Stage ${t.roundId ?? '—'}`)}</b>
                <div class="q-small q-muted">${isInstant ? L('预计秒到', 'Est. Instant') : L('当前可领', 'Claimable')} <b style="color:var(--q-ink);">${escapeHtml(amount)}</b></div>
              </div>
              <button type="button" class="q-btn ${isInstant ? 'q-btn-danger' : 'q-btn-red'} q-btn-sm" data-pick-ticket="${escapeHtml(t.ticketAddress)}">${isInstant ? L('急提此张', 'Cashout') : L('领取此张', 'Claim')}</button>
            </div>
          `;
        }).join('')}
      `
    );
    document.querySelectorAll('[data-pick-ticket]').forEach((btn) => {
      btn.onclick = () => {
        if (state.busyTicket || pendingTxManager.isLocked()) return;
        const hit = tickets.find((item) => item.ticketAddress === btn.dataset.pickTicket);
        closeModal();
        if (hit) {
          if (isInstant) void openInstantCashoutSheet(hit);
          else void executeTicket(hit);
        }
      };
    });
  };

  const paint = ({ preserveCards = false } = {}) => {
    if (seq !== vaultViewSeq || !root.isConnected) return;
    const previousCardsHost = preserveCards ? root.querySelector('#q-vault-quest-cards-card') : null;
    const focused = preserveCards && root.contains?.(document.activeElement) ? document.activeElement : null;
    const focusId = focused?.id || null;
    const focusAttribute = focused && [
      'data-q-tk-filter', 'data-q-curve-preset', 'data-q-select-curve', 'data-q-open-curve',
      'data-q-tk-claim', 'data-q-tk-instant', 'data-warmup-claim',
    ].find(attribute => focused.hasAttribute?.(attribute));
    const focusValue = focusAttribute ? focused.getAttribute(focusAttribute) : null;
    const summaryDetailsId = focused?.tagName === 'SUMMARY' ? focused.parentElement?.id : null;
    const selection = focused && typeof focused.selectionStart === 'number'
      ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null;
    const curveDetailsOpen = preserveCards ? root.querySelector('#q-instant-curve-card details')?.open : undefined;
    if (tickerTimer) {
      clearInterval(tickerTimer);
      tickerTimer = null;
    }

    const d = getTicketsAndTotals();
    const claimableTickets = d.tickets.filter((t) => Boolean(t.canClaim) && !t.pending && (rawToA9(t.claimableTotalRaw) ?? 0) > 0);
    const user = store.state.user;
    const showLegacyClaims = isLive && user.connected && Boolean(user.address) && user.address === state.lastWallet;
    const isReadOnlyLive = isLive && !store.fundsEnabled;
    const isBusyAny = Boolean(state.busyTicket) || pendingTxManager.isLocked();

    const claimableParts = vaultTickerParts(d.claimableRaw);
    const promoAmount = isLive ? formatRoundA9(d.promoClaimableRaw) : fmtExactA9(d.promoClaimable);
    const vestingProgress = d.avgProgress === null ? null : d.avgProgress * 100;
    const rateText = d.perSec < 1e-9 ? '< 0.000000001' : `≈ +${formatNum(d.perSec, d.perSec < 0.0001 ? 9 : 4)}`;
    const vestingTickets = d.tickets.filter((t) => !t.forfeited && (rawToA9(t.lockedRemainingRaw) ?? 0) > 0);
    const curveTicket = (state.selectedTicketAddr && d.tickets.find((t) => t.ticketAddress === state.selectedTicketAddr))
      || vestingTickets[0]
      || d.tickets[0]
      || null;
    const curveAcc = curveTicket ? resolveTicketAccounting(curveTicket) : null;
    let currentCurveDay = null;
    if (curveTicket && !curveTicket.forfeited) {
      if (Number.isSafeInteger(curveTicket.vestingStartAt) && curveTicket.vestingStartAt > 0 && Number.isSafeInteger(curveTicket.vestingSeconds) && curveTicket.vestingSeconds > 0) {
        const elapsed = Math.max(0, Math.min(curveTicket.vestingSeconds, Math.floor(serverNowMs() / 1000) - curveTicket.vestingStartAt));
        currentCurveDay = (elapsed / curveTicket.vestingSeconds) * 14;
      } else if (/^\d+$/.test(curveTicket.vestingPrincipalRaw) && /^\d+$/.test(curveTicket.lockedRemainingRaw)) {
        const total = BigInt(curveTicket.vestingPrincipalRaw);
        const remaining = BigInt(curveTicket.lockedRemainingRaw);
        if (total > 0n && remaining <= total) currentCurveDay = Number((total - remaining) * 14000n / total) / 1000;
      }
    }

    const showCurveBody = state.curveExpanded;
    const openTicketDetails = new Set();
    for (const details of root.querySelectorAll('[data-ticket-addr] details[open]')) {
      const address = details.closest('[data-ticket-addr]')?.dataset.ticketAddr;
      if (address) openTicketDetails.add(`${address}:${details.classList.contains('q-tk-details') ? 'accounting' : 'cashout'}`);
    }

    root.innerHTML = `
      <div class="q-view" id="quest-vault-view">
        <section class="q-hero q-hero--green q-vault-overview">
          <span class="q-corner-badge">${qIcon('vault', 21)}</span>
          <div class="q-hero-top">
            <span class="q-cart-tag">${L('个人金库', 'VAULT')}</span>
            ${d.perSec > 0 ? `<span class="q-phase-pill"><i class="q-live-dot"></i>${L('逐秒解锁中', 'Vesting')}</span>` : ''}
          </div>
          <div class="q-vault-lcd">
            <div class="q-hero-label">${L('现在可领', 'Claimable now')}</div>
            ${claimableParts ? `
              <div class="q-ticker">
                <b id="q-vault-int">${escapeHtml(claimableParts.whole)}</b><span id="q-vault-dec">${escapeHtml(claimableParts.fraction)}</span><em>A9</em>
              </div>
            ` : `<div class="q-ticker q-ticker-empty">${state.loading ? L('加载中…', 'Loading…') : '—'}</div>`}
            ${claimableParts && d.perSec > 0 ? `<div class="q-v-rate"><span id="q-vault-rate">${escapeHtml(rateText)}</span> A9 / ${L('秒', 's')}</div>` : ''}
          </div>
          <div class="q-v-strip" id="q-vault-overview-strip">
            <div data-vault-bucket="claimable"><small>${L('现在可领', 'Claimable now')}</small><b id="q-vault-strip-claimable">${escapeHtml(formatRoundA9(d.claimableRaw))}</b></div>
            <div data-vault-bucket="unvested"><small>${L('待解锁', 'Unvested')}</small><b id="q-vault-strip-unvested">${escapeHtml(formatRoundA9(d.lockedRaw))}</b>${vestingProgress === null ? '' : `<div class="q-v-progress" aria-hidden="true"><i style="width:${vestingProgress}%"></i></div>`}</div>
            <div data-vault-bucket="received"><small>${L('已到账奖金', 'Rewards received')}</small><b id="q-vault-strip-received">${d.receivedUnknown ? L('待核验', 'Unverified') : escapeHtml(formatRoundA9(d.receivedRaw))}</b></div>
          </div>
          <div class="q-hero-ctas">
            ${!d.hasWallet ? `
              <button class="q-btn q-btn-white is-green q-btn-block" id="q-vault-connect" type="button">${qIcon('wallet', 18)} ${L('连接钱包', 'Connect Wallet')}</button>
            ` : `
              <button class="q-btn q-btn-white is-green q-btn-block" id="q-vault-claim-hero" type="button" ${isReadOnlyLive || isBusyAny || claimableTickets.length === 0 ? 'disabled' : ''}>
                ${qIcon('unlock', 18)} ${isReadOnlyLive ? L('只读 · 暂不可领', 'Read-Only') : isBusyAny ? L('核验中…', 'Verifying…') : claimableTickets.length > 1 ? L('选择要领取的轮次', 'Choose a round to claim') : L('领取奖金', 'Claim rewards')}
              </button>
            `}
          </div>
        </section>

        ${state.portfolioError ? `
          <div class="q-notice red">
            ${qIcon('info', 16)}
            <span class="q-grow">${escapeHtml(state.portfolioError)}</span>
            <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="q-vault-retry">${L('重试', 'Retry')}</button>
          </div>
        ` : ''}

        <section class="q-card" id="q-tickets-card">
          <div class="q-card-h">
            <h3>${qIcon('book', 18)} ${L('轮次票据', 'Round Tickets')}</h3>
            ${d.hasWallet && !state.loading && !state.portfolioError ? `<span class="q-chip">${d.tickets.length} ${L('张', d.tickets.length === 1 ? 'Ticket' : 'Tickets')}</span>` : ''}
          </div>
          ${(() => {
            const hasValidRange = isLive && d.hasWallet && !state.loading && !state.portfolioError && Number.isInteger(state.scannedFromRound) && Number.isInteger(state.scannedToRound);
            const nextEarlier = hasValidRange ? computeEarlierRoundRange(state.scannedFromRound) : null;
            const hasMoreEarlier = Boolean(nextEarlier);
            const allRoundsScanned = hasValidRange && state.scannedFromRound === 1;
            const rangeLabel = hasValidRange
              ? (state.scannedFromRound === state.scannedToRound
                  ? L(`第 ${state.scannedFromRound} 关`, `Stage ${state.scannedFromRound}`)
                  : L(`第 ${state.scannedFromRound}–${state.scannedToRound} 关`, `Stages ${state.scannedFromRound}–${state.scannedToRound}`))
              : null;
            const historyFooterHtml = hasMoreEarlier
              ? `
                <div id="q-tickets-history-bar" data-scanned-from="${state.scannedFromRound}" data-scanned-to="${state.scannedToRound}" data-has-more="1" style="margin-top:10px;">
                  <div class="q-small q-muted" style="margin-bottom:6px;">${L(`已查 ${rangeLabel}`, `Checked ${rangeLabel}`)}</div>
                  ${state.earlierError ? `<div class="q-small" style="color:var(--nt-red-ink);margin-bottom:6px;">${escapeHtml(state.earlierError)}</div>` : ''}
                  <button type="button" class="q-btn q-btn-ghost q-btn-sm q-btn-block" id="q-load-earlier-tickets" ${state.loadingEarlier ? 'disabled' : ''}>
                    ${state.loadingEarlier
                      ? L('加载更早凭证中…', 'Loading earlier passes…')
                      : L(`加载更早凭证（第 ${nextEarlier.fromRound}–${nextEarlier.toRound} 关）`, `Load earlier passes (Stages ${nextEarlier.fromRound}–${nextEarlier.toRound})`)}
                  </button>
                </div>
              `
              : (allRoundsScanned && (d.tickets.length > 0 || state.earlierMerged)
                  ? `<div id="q-tickets-history-bar" class="q-small q-muted" data-scanned-from="1" data-scanned-to="${state.scannedToRound}" data-has-more="0" style="margin-top:10px;">${L(`已查全部轮次（${rangeLabel}）`, `All historical rounds scanned (${rangeLabel})`)}</div>`
                  : '');

            if (!d.hasWallet) {
              return `<div class="q-small q-muted">${L('连接钱包后查看票据。', 'Connect your wallet to view tickets.')}</div>`;
            }
            if (state.loading || state.portfolioError) {
              return `<div class="q-small q-muted">${state.loading
                ? L('读取票据中…', 'Loading tickets…')
                : L('票据状态暂不可用，重试后查看。', 'Ticket status is unavailable. Retry to view tickets.')}</div>`;
            }
            if (d.tickets.length === 0) {
              if (hasMoreEarlier) {
                return `<div class="q-small q-muted" id="q-tickets-empty-unchecked">${L(`暂无票据`, `No tickets`)}</div>${historyFooterHtml}`;
              }
              if (allRoundsScanned) {
                return `<div class="q-small q-muted" id="q-tickets-empty-checked">${L(`已查全部轮次（${rangeLabel}），暂无票据。`, `All rounds scanned (${rangeLabel}); no tickets.`)}</div>`;
              }
              return `<div class="q-small q-muted">${L('暂无票据', 'No tickets')}</div>`;
            }
            const enriched = d.tickets.map((t) => {
              const st = deriveRoundUiState({ detail: { rawState: t.roundState }, user: { connected: true }, serverNowMs: serverNowMs() }).stage;
              const acc = resolveTicketAccounting(t);
              const canClaim = Boolean(t.canClaim) && !t.pending && BigInt(acc.claimTotalRaw) > 0n;
              const canInstant = Boolean(t.canInstantCashout) && !t.pending && BigInt(acc.lockedRemainingRaw) > 0n;
              const isCleared = Boolean(!canClaim && !canInstant && (t.exited || t.forfeited || (t.principalDone && BigInt(acc.lockedRemainingRaw) <= 0n)));
              return { t, st, acc, canClaim, canInstant, isCleared };
            });
            const actionableCount = enriched.filter((x) => !x.isCleared).length;
            const clearedCount = enriched.filter((x) => x.isCleared).length;
            const activeFilter = d.tickets.length > 1 ? state.ticketFilter : 'all';
            const visible = activeFilter === 'actionable'
              ? enriched.filter((x) => !x.isCleared)
              : activeFilter === 'cleared'
                ? enriched.filter((x) => x.isCleared)
                : enriched;
            const filterHtml = d.tickets.length > 1 ? `
              <div class="q-tk-filters" id="q-ticket-filters" role="group" aria-label="${L('票据筛选', 'Filter tickets')}">
                <button type="button" data-q-tk-filter="all" class="${activeFilter === 'all' ? 'is-active' : ''}" aria-pressed="${activeFilter === 'all' ? 'true' : 'false'}">${L(`全部 (${enriched.length})`, `All (${enriched.length})`)}</button>
                <button type="button" data-q-tk-filter="actionable" class="${activeFilter === 'actionable' ? 'is-active' : ''}" aria-pressed="${activeFilter === 'actionable' ? 'true' : 'false'}">${L(`可操作 (${actionableCount})`, `Active (${actionableCount})`)}</button>
                <button type="button" data-q-tk-filter="cleared" class="${activeFilter === 'cleared' ? 'is-active' : ''}" aria-pressed="${activeFilter === 'cleared' ? 'true' : 'false'}">${L(`已结清 (${clearedCount})`, `Cleared (${clearedCount})`)}</button>
              </div>
            ` : '';
            if (visible.length === 0) {
              return `${filterHtml}<div class="q-small q-muted">${L('当前筛选下暂无票据。', 'No tickets match this filter.')}</div>${historyFooterHtml}`;
            }
            return `${filterHtml}${visible.map(({ t, st, acc, canClaim, canInstant, isCleared }) => {
              const isBusy = state.busyTicket === t.ticketAddress;
              const isSelected = curveTicket?.ticketAddress === t.ticketAddress;
              const cashoutQuote = canInstant ? buildInstantCashoutQuote(t) : null;
              const statusChip = isCleared
                ? `<span class="q-chip">${L('已结清', 'Cleared')}</span>`
                : st === 'passed'
                  ? `<span class="q-chip q-chip-green">${L('已通关', 'Passed')}</span>`
                  : st === 'failed'
                    ? `<span class="q-chip">${L('未达标 · 止损退本', 'Missed · Stop-Loss')}</span>`
                    : st === 'aborted'
                      ? `<span class="q-chip q-chip-yellow">${L('异常中止 · 100% 退本', 'Aborted · 100% Refund')}</span>`
                      : `<span class="q-chip q-chip-blue">${L('进行中', 'Active')}</span>`;
              const claimLabel = st === 'failed'
                ? L('可领取止损退本', 'Claim Stop-Loss')
                : st === 'aborted'
                  ? L('可领取 100% 本金', 'Refund 100%')
                  : st === 'passed'
                    ? escapeHtml(L(`领取第 ${t.roundId ?? '—'} 关`, `Claim Stage ${t.roundId ?? '—'}`))
                    : L('领取已解锁本金', 'Claim Unlocked Principal');
              const ledgerItems = acc.forfeited
                ? [
                    { label: L('已结清额度', 'Settled Quota'), value: formatRoundA9(acc.settledQuotaTotalRaw), cls: 'is-wide' },
                    { label: L('实际到账', 'Actual Received'), value: acc.actualRewardReceivedRaw !== null ? formatRoundA9(acc.actualRewardReceivedRaw) : L('待核验', 'Unverified'), cls: acc.actualRewardReceivedRaw !== null ? 'is-green' : '' },
                    { label: L('已销毁', 'Burned'), value: acc.burnedLockedRaw !== null ? formatRoundA9(acc.burnedLockedRaw) : L('待核验', 'Unverified'), cls: acc.burnedLockedRaw !== null ? 'is-red' : '' },
                  ]
                : [
                    { label: L('秒提已领', 'Immediate claimed'), value: formatRoundA9(acc.immediateClaimedRaw), cls: '' },
                    { label: L('逐秒解锁已领', 'Vested claimed'), value: formatRoundA9(acc.actualLockedReceivedRaw), cls: '' },
                    { label: L('实际累计已领', 'Actual Claimed'), value: formatRoundA9(acc.actualRewardReceivedRaw), cls: 'is-wide' },
                  ];
              if (BigInt(acc.claimPrincipalRaw) > 0n) ledgerItems.push({ label: L('可领本金', 'Claimable Principal'), value: formatRoundA9(acc.claimPrincipalRaw), cls: '' });
              if (BigInt(acc.claimRewardRaw) > 0n) ledgerItems.push({ label: L('可领奖金', 'Claimable Reward'), value: formatRoundA9(acc.claimRewardRaw), cls: '' });
              if (canInstant) {
                ledgerItems.push({ label: L('急提后到账', 'After Cashout'), value: formatRoundA9(acc.instantTotalRaw), cls: 'is-green' });
                ledgerItems.push({ label: L('急提销毁', 'Cashout Burn'), value: formatRoundA9(acc.instantBurnRaw), cls: 'is-red' });
              }
              if (st === 'failed' && BigInt(acc.burnedPrincipalRaw) > 0n) {
                ledgerItems.push({ label: L('止损销毁', 'Stop-Loss Burn'), value: formatRoundA9(acc.burnedPrincipalRaw), cls: 'is-red' });
              }
              const gasText = canInstant
                ? `${L('预付网络费：普通领取', 'Gas: standard claim')} ${PROTOCOL_SPECS.claimGasGram.toFixed(2)} GRAM · ${L('急提', 'cashout')} ${PROTOCOL_SPECS.dualClaimGasGram.toFixed(2)} GRAM`
                : `${L('预付网络费', 'Network gas')} ${PROTOCOL_SPECS.claimGasGram.toFixed(2)} GRAM`;

              return `
                <div class="q-tk ${isSelected ? 'is-selected' : ''}" data-ticket-addr="${escapeHtml(t.ticketAddress)}">
                  <div class="q-tk-h">
                    <b>${L(`第 ${t.roundId ?? '—'} 关`, `Stage ${t.roundId ?? '—'}`)}</b>
                    ${statusChip}
                  </div>
                  <div class="q-tk-g">
                    <div>${L('本金', 'Principal')}<b class="q-num">${escapeHtml(formatRoundA9(acc.principalRaw))}</b></div>
                    <div>${L('现在可领', 'Claimable')}<b class="q-num" data-q-tk-claimable="${escapeHtml(t.ticketAddress)}">${escapeHtml(formatRoundA9(acc.claimTotalRaw))}</b></div>
                    <div>${L('尚未解锁', 'Unvested')}<b class="q-num" data-q-tk-unvested="${escapeHtml(t.ticketAddress)}">${escapeHtml(formatRoundA9(acc.lockedRemainingRaw))}</b></div>
                  </div>
                  <details class="q-details q-tk-details" ${openTicketDetails.has(`${t.ticketAddress}:accounting`) ? 'open' : ''}>
                    <summary>${L('查看账本明细 ›', 'View ledger details ›')}</summary>
                    <dl class="q-tk-ledger">${ledgerItems.map((it) => `<div class="q-tk-ledger-i ${it.cls}"><dt>${escapeHtml(it.label)}</dt><dd>${escapeHtml(it.value)}</dd></div>`).join('')}</dl>
                  </details>
                  ${canClaim || canInstant ? `<div class="q-tk-gas">${escapeHtml(gasText)}</div>` : ''}
                  <div class="q-tk-actions">
                    <button type="button" class="q-btn q-btn-outline-red q-btn-sm q-grow" data-q-tk-claim="${escapeHtml(t.ticketAddress)}" ${isReadOnlyLive || !canClaim || isBusy ? 'disabled' : ''}>
                      ${isBusy ? L('签名中…', 'Signing…') : isCleared ? L('已结清', 'Cleared') : claimLabel}
                    </button>
                  </div>
                  ${canInstant ? `
                    <details class="q-details q-vault-cashout-compare" ${openTicketDetails.has(`${t.ticketAddress}:cashout`) ? 'open' : ''}>
                      <summary>${L('对比急提与普通领取', 'Compare cashout and standard claim')}</summary>
                      ${cashoutQuote?.valid ? `
                        <div class="q-vault-cashout-lines">
                          <div><span>${L('现在急提', 'Cash out now')}</span><b>${L(`现在急提实拿 ${formatRoundA9(cashoutQuote.instantTotalRaw)}（销毁 ${formatRoundA9(cashoutQuote.instantBurnRaw)}）`, `Receive ${formatRoundA9(cashoutQuote.instantTotalRaw)} now (burn ${formatRoundA9(cashoutQuote.instantBurnRaw)})`)}</b></div>
                          <div><span>${L('满 14 天普通领取', 'Standard claim at day 14')}</span><b>${L(`等满 14 天多拿 ${formatRoundA9(cashoutQuote.waitExtraRaw)}`, `Receive ${formatRoundA9(cashoutQuote.waitExtraRaw)} more at day 14`)}</b></div>
                        </div>
                        <p class="q-vault-cashout-fees">${L('预付网络费：急提', 'Attached gas: cashout')} ${PROTOCOL_SPECS.dualClaimGasGram.toFixed(2)} GRAM · ${L('普通领取', 'standard claim')} ${PROTOCOL_SPECS.claimGasGram.toFixed(2)} GRAM</p>
                        <button type="button" class="q-btn q-btn-ghost q-btn-sm" data-q-tk-instant="${escapeHtml(t.ticketAddress)}" ${isReadOnlyLive || isBusy ? 'disabled' : ''}>${L('3 折急提', 'Instant 30%')}</button>
                        <button type="button" class="q-btn q-btn-ghost q-btn-sm" data-q-open-curve="${escapeHtml(t.ticketAddress)}">${L('查看解锁试算', 'View unlock estimate')}</button>
                      ` : `<div class="q-small q-muted">${L('急提数据待核验，暂不可操作。', 'Cashout values are unavailable; action disabled.')}</div>`}
                    </details>
                  ` : ''}
                </div>
              `;
            }).join('')}${historyFooterHtml}`;
          })()}
        </section>

        <section class="q-card" id="q-vault-quest-cards-card"></section>

        <section class="q-card" id="q-vault-warmup-rewards">
          <div class="q-card-h"><h3>${qIcon('gift', 18)} ${L('预热奖励', 'Warm-up rewards')}</h3><a class="q-chip" href="#/round?stage=warmup">${L('下关预热', 'Warm-up')} ›</a></div>
          ${!d.hasWallet ? `<p class="q-small q-muted">${L('连接钱包后查看奖励', 'Connect a wallet to view rewards')}</p>`
            : isLive && !store.state.user.walletVerified ? `<p class="q-small q-muted">${L('验证钱包后查看奖励', 'Verify your wallet to view rewards')}</p>`
            : state.warmupRewardsLoading ? `<p class="q-small q-muted">${L('正在读取…', 'Loading…')}</p>`
            : state.warmupRewardsError ? `<div class="q-row"><span class="q-small q-muted">${L('奖励读取失败', 'Rewards unavailable')}</span><button type="button" class="q-btn q-btn-ghost q-btn-sm" id="q-warmup-rewards-retry">${L('重试', 'Retry')}</button></div>`
            : state.warmupRewards.length ? state.warmupRewards.map(item => `<div class="q-kv"><span>${L(`第 ${Number(item.roundId)} 关预热`, `Stage ${Number(item.roundId)} warm-up`)}</span><span>${item.status === 'PENDING' ? L('确认中', 'Confirming') : item.cardId ? `${escapeHtml(item.tier || '—')} · ${L('已到账', 'Delivered')}` : `${escapeHtml(item.tier || '—')} · <button type="button" class="q-btn q-btn-ghost q-btn-sm" data-warmup-claim="${escapeHtml(item.eligibilityId)}" ${state.warmupRewardsBusy ? 'disabled' : ''}>${L('领取', 'Claim')}</button>`}</span></div>`).join('')
            : `<p class="q-small q-muted">${L('暂无预热奖励', 'No warm-up rewards yet')}</p>`}
        </section>

        <section class="q-card q-activity" id="q-vault-activity"></section>
        <details class="q-card q-legacy-details" id="q-promo-vault-card" ${showLegacyPanel ? '' : 'hidden'} ${(root.querySelector('#q-promo-vault-card')?.open ?? showLegacyPanel) ? 'open' : ''}>
          <summary>${L('推广奖励与历史账目', 'Referral rewards and historical records')}</summary>
          <div class="q-card-h">
            <h3>${qIcon('gift', 18)} ${L('推广奖励（冲关卡直入金库）', 'Promo Rewards (Quest Cards to Vault)')}</h3>
          </div>
          <div class="q-notice blue" id="q-promo-retired-notice" style="margin-bottom:8px;">
            ${qIcon('info', 16)}
            <span>${L('邀友与任务冲关卡见「我的冲关卡」。', 'Referral & task cards appear in My Quest Cards.')}</span>
          </div>
          ${finiteOrNull(d.promoClaimable) > 0 ? `
            <div class="q-small q-muted" id="q-promo-legacy-readonly">
              ${L(`历史推广余额（只读）：${promoAmount}`, `Historical promo balance (read-only): ${promoAmount}`)}
            </div>
          ` : ''}
          ${showLegacyClaims ? `
            ${state.promoError ? `
              <div class="q-row" role="status" style="flex-wrap:wrap;gap:6px;">
                <span class="q-small q-muted">${escapeHtml(state.promoError)}</span>
                ${state.promoNeedsVerification
                  ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm" id="q-promo-verify">${L('验证钱包', 'Verify Wallet')}</button>`
                  : `<button type="button" class="q-btn q-btn-ghost q-btn-sm" id="q-promo-retry">${L('重试', 'Retry')}</button>`}
              </div>` : ''}
            <details class="q-details" id="q-promo-legacy-orders" ${(root.querySelector('#q-promo-legacy-orders')?.open ?? Boolean(initialClaimId)) ? 'open' : ''}>
              <summary>${L('查询推广订单', 'Look up a referral order')}</summary>
              <form id="q-promo-legacy-lookup">
                <label for="q-promo-legacy-id" class="q-small q-muted">${L('订单编号（12 位）', 'Order ID (12 characters)')}</label>
                <div class="q-row" style="flex-wrap:wrap;gap:6px;">
                  <input class="input-box" id="q-promo-legacy-id" style="min-width:0;flex:1;padding:8px;" value="${escapeHtml(state.legacyClaimId)}" maxlength="12" required pattern="[a-fA-F0-9]{12}" autocomplete="off" spellcheck="false">
                  <button type="submit" class="q-btn q-btn-ghost q-btn-sm" ${state.legacyClaimLoading ? 'disabled' : ''}>${L('查询', 'Look Up')}</button>
                </div>
              </form>
              <p class="q-small q-muted" role="status">${state.legacyClaimLoading
                ? L('正在查询…', 'Looking up…')
                : escapeHtml(state.legacyClaimError || (state.legacyClaimStatus
                    ? `${legacyPromoClaimStatus(state.legacyClaimStatus.status)} · ${formatRoundA9(state.legacyClaimStatus.amountRaw)}`
                    : L('如需核对订单，请保留交易记录并联系客服。', 'The promo hot wallet has been retired. Keep the transaction record and contact support for any order that needs review.')))}</p>
            </details>
          ` : ''}
        </details>

        <section class="q-card" id="q-instant-curve-card" ${showCurveBody ? '' : 'hidden'} data-curve-ticket="${escapeHtml(curveTicket?.ticketAddress || '')}" data-curve-round="${escapeHtml(String(curveTicket?.roundId ?? ''))}" data-curve-expanded="${showCurveBody ? '1' : '0'}">
          <div class="q-card-h">
            <h3>${qIcon('bolt', 18)} ${curveTicket ? L(`急提价值曲线 · 第 ${curveTicket.roundId ?? '—'} 关`, `Cashout Curve · Stage ${curveTicket.roundId ?? '—'}`) : L('急提价值曲线', 'Instant Cashout Curve')}</h3>
            <button type="button" class="q-chip" id="q-toggle-curve" aria-expanded="${showCurveBody}" aria-controls="q-curve-body">${showCurveBody ? L('收起', 'Hide') : L('展开试算 ›', 'Expand ›')}</button>
          </div>
          <div id="q-curve-body"${showCurveBody ? '' : ' hidden'}>${showCurveBody ? `
            ${d.tickets.length > 1 ? `
              <div class="q-row" role="group" aria-label="${L('选择试算票据', 'Select a ticket for simulation')}" style="flex-wrap:wrap;gap:6px;margin-bottom:8px;">
                ${d.tickets.map((tk) => {
                  const selected = curveTicket?.ticketAddress === tk.ticketAddress;
                  return `<button type="button" class="q-chip ${selected ? 'q-chip-blue' : ''}" data-q-select-curve="${escapeHtml(tk.ticketAddress)}" aria-pressed="${selected}">${L(`第 ${tk.roundId ?? '—'} 关`, `Stage ${tk.roundId ?? '—'}`)}</button>`;
                }).join('')}
              </div>
            ` : ''}
            ${(() => {
              const canSim = Boolean(curveTicket && curveAcc && !curveAcc.forfeited && BigInt(curveAcc.lockedRemainingRaw) > 0n);
              const nowSec = Math.floor(serverNowMs() / 1000);
              const sim7 = canSim ? simulateTicketCashoutAtDay(curveTicket, 7, nowSec) : null;
              const sim14 = canSim ? simulateTicketCashoutAtDay(curveTicket, 14, nowSec) : null;
              const activePreset = (state.curvePreset === 7 && sim7 && !sim7.disabled)
                ? 7
                : (state.curvePreset === 14 && sim14 && !sim14.disabled)
                  ? 14
                  : 'today';
              const activeSim = canSim ? simulateTicketCashoutAtDay(curveTicket, activePreset, nowSec) : null;
              const previewDay = activeSim?.isFuture ? activeSim.day : null;
              return `
                <div class="q-chart">${buildInstantCurveSvg(currentCurveDay, previewDay)}</div>
                <div class="q-curve-key">
                  <span>${L('锁定奖金（80%）', 'Locked reward (80%)')}<b>30% / 65% / 100%</b></span>
                  <span>${L('整笔奖金（含 20% 秒提）', 'Total reward (incl. 20%)')}<b>44% / 72% / 100%</b></span>
                </div>
                ${canSim ? `
                  <div class="q-tk-filters" id="q-curve-presets" style="margin-top:8px;margin-bottom:6px;" role="group" aria-label="${L('急提试算切点', 'Cashout simulator day')}">
                    <button type="button" data-q-curve-preset="today" class="${activePreset === 'today' ? 'is-active' : ''}" aria-pressed="${activePreset === 'today' ? 'true' : 'false'}">${L('今天（实际）', 'Today (Actual)')}</button>
                    <button type="button" data-q-curve-preset="7" class="${activePreset === 7 ? 'is-active' : ''}" aria-pressed="${activePreset === 7 ? 'true' : 'false'}" ${sim7?.disabled ? 'disabled' : ''}>${L('第 7 天试算', 'Day 7 Est.')}</button>
                    <button type="button" data-q-curve-preset="14" class="${activePreset === 14 ? 'is-active' : ''}" aria-pressed="${activePreset === 14 ? 'true' : 'false'}" ${sim14?.disabled ? 'disabled' : ''}>${L('第 14 天试算', 'Day 14 Est.')}</button>
                  </div>
                ` : ''}
                ${curveTicket && curveAcc ? `
                  <div style="margin-top:8px;" id="q-curve-summary" data-curve-preset="${escapeHtml(String(activePreset))}">
                    ${curveAcc.forfeited ? `
                      <div class="q-kv"><span>${L(`第 ${curveTicket.roundId ?? '—'} 关 · 已结清额度`, `Stage ${curveTicket.roundId ?? '—'} · Settled Quota`)}</span><b class="q-num">${escapeHtml(formatRoundA9(curveAcc.settledQuotaTotalRaw))}</b></div>
                      <div class="q-kv"><span>${L('实际到账奖金', 'Actual Received')}</span><b class="q-num green">${curveAcc.actualRewardReceivedRaw !== null ? escapeHtml(formatRoundA9(curveAcc.actualRewardReceivedRaw)) : L('未知（链上急提实发未单存）', 'Unknown (not stored separately)')}</b></div>
                      <div class="q-kv"><span>${L('急提已销毁', 'Cashout Burned')}</span><b class="q-num red">${curveAcc.burnedLockedRaw !== null ? escapeHtml(formatRoundA9(curveAcc.burnedLockedRaw)) : L('未知（需核验链上急提事件）', 'Unknown (verify cashout event)')}</b></div>
                    ` : activeSim?.isFuture ? `
                      <div class="q-kv"><span>${L(`第 ${activeSim.day} 天试算 · 预计急提实得（扣已领）`, `Day ${activeSim.day} Est. · Cashout Payout (Net)`)}</span><b class="q-num green">${escapeHtml(formatEstimatedA9(activeSim.payoutRaw))}</b></div>
                      <div class="q-kv"><span>${L(`第 ${activeSim.day} 天试算 · 预计销毁`, `Day ${activeSim.day} Est. · Burned`)}</span><b class="q-num red">${escapeHtml(formatEstimatedA9(activeSim.burnRaw))}</b></div>
                      <div class="q-kv"><span>${L('较今天急提多保住（未来试算）', 'Saved vs Today (Forecast)')}</span><b class="q-num green">${escapeHtml(formatEstimatedA9(activeSim.extraSavedRaw, { gain: true }))}</b></div>
                    ` : `
                      <div class="q-kv"><span>${L(`第 ${curveTicket.roundId ?? '—'} 关 · 实际累计已领`, `Stage ${curveTicket.roundId ?? '—'} · Actual Claimed`)}</span><b class="q-num">${escapeHtml(formatRoundA9(curveAcc.actualRewardReceivedRaw))}（${L('即时', 'Imm')} ${escapeHtml(formatRoundA9(curveAcc.immediateClaimedRaw))} + ${L('线性', 'Lin')} ${escapeHtml(formatRoundA9(curveAcc.actualLockedReceivedRaw))}）</b></div>
                      <div class="q-kv"><span>${L('今天急提实得（扣已领）', 'Today Cashout Payout')}</span><b class="q-num green">${escapeHtml(formatRoundA9(curveAcc.instantTotalRaw))}</b></div>
                      <div class="q-kv"><span>${L('今天急提销毁（未解锁 70%）', 'Today Cashout Burn')}</span><b class="q-num red">${escapeHtml(formatRoundA9(curveAcc.instantBurnRaw))}</b></div>
                    `}
                  </div>
                ` : ''}
              `;
            })()}
            <details class="q-details">
              <summary>${L('急提规则 ›', 'Cashout rules ›')}</summary>
              <div class="q-foot-note" style="margin-top:6px;">${L('通关本金 100% 退回；未解锁奖金急提领 30%、销毁 70%。', '100% principal back on pass; unvested cashout pays 30% and burns 70%.')}</div>
            </details>
          ` : ''}</div>
        </section>
      </div>
    `;

    // 视觉逐秒插值：仅对真实按时间推进的票据按整秒 BigInt 同步更新（固定时间演示样例保持静止一致）
    if (claimableParts && d.perSec > 0) {
      tickerTimer = setInterval(() => {
        if (seq !== vaultViewSeq || !root.isConnected) {
          clearInterval(tickerTimer);
          tickerTimer = null;
          return;
        }
        const now = Math.floor(serverNowMs() / 1000);
        const pulseEl = (el, nextText) => {
          if (!el || el.textContent === nextText) return;
          el.textContent = nextText;
          if (el.classList?.remove && el.classList?.add) {
            el.classList.remove('is-ticking');
            if (typeof el.offsetWidth === 'number') void el.offsetWidth;
            el.classList.add('is-ticking');
          }
        };
        const updateTicker = (raw) => {
          const parts = vaultTickerParts(raw);
          if (!parts) return;
          // Keep both displays based on the same raw amount.
          pulseEl(root.querySelector('#q-vault-int'), parts.whole);
          pulseEl(root.querySelector('#q-vault-dec'), parts.fraction);
          pulseEl(root.querySelector('#q-vault-strip-claimable'), formatRoundA9(raw));
        };
        if (isLive) {
          const raw = d.tickets.reduce((sum, t) => sum + vestingDeltaRaw(t, now), BigInt(d.claimableRaw));
          updateTicker(raw);
          return;
        }
        const demoMod = peekDemoModule();
        if (!demoMod?.demoBuildVaultTickets) return;
        const liveTickets = demoMod.demoBuildVaultTickets(store.state, now);
        let totalRaw = 0n;
        for (const tk of liveTickets) {
          if (/^\d+$/.test(String(tk.claimableTotalRaw ?? ''))) totalRaw += BigInt(tk.claimableTotalRaw);
          const tkClaimEl = root.querySelector(`[data-q-tk-claimable="${escapeCssAttr(tk.ticketAddress)}"]`);
          const tkLockEl = root.querySelector(`[data-q-tk-unvested="${escapeCssAttr(tk.ticketAddress)}"]`);
          if (tkClaimEl) tkClaimEl.textContent = formatRoundA9(tk.claimableTotalRaw);
          if (tkLockEl) tkLockEl.textContent = formatRoundA9(tk.lockedRemainingRaw);
        }
        updateTicker(totalRaw);
      }, 1000);
    }

    const vaultCardsHost = root.querySelector('#q-vault-quest-cards-card');
    if (vaultCardsHost && previousCardsHost && typeof vaultCardsHost.replaceWith === 'function') {
      vaultCardsHost.replaceWith(previousCardsHost);
    } else if (vaultCardsHost) {
      mountVaultQuestCardsSection(vaultCardsHost, { navigate: _navigate });
    }
    activity.paint();

    const connBtn = root.querySelector('#q-vault-connect');
    if (connBtn) connBtn.onclick = () => tonConnect.openConnectModal(() => renderVaultView(root, _navigate, _param, query));

    const retryBtn = root.querySelector('#q-vault-retry');
    if (retryBtn) retryBtn.onclick = () => loadAll({ fresh: true });
    const warmupRetryBtn = root.querySelector('#q-warmup-rewards-retry');
    if (warmupRetryBtn) warmupRetryBtn.onclick = () => loadAll({ fresh: true });
    root.querySelectorAll('[data-warmup-claim]').forEach((button) => {
      button.onclick = async () => {
        const id = button.dataset.warmupClaim;
        if (state.warmupRewardsBusy) return;
        state.warmupRewardsBusy = id;
        paint();
        try {
          await claimWarmupReward(id);
          showToast(L('冲关卡已发放', 'Quest Card delivered'));
          await loadAll({ fresh: true });
        } catch (error) {
          showToast(error?.message || L('领取失败，请重试', 'Claim failed. Please retry.'), 'error');
        } finally {
          state.warmupRewardsBusy = null;
          if (root.isConnected) paint();
        }
      };
    });
    const loadEarlierBtn = root.querySelector('#q-load-earlier-tickets');
    if (loadEarlierBtn) loadEarlierBtn.onclick = () => void loadEarlierTickets();
    const promoRetryBtn = root.querySelector('#q-promo-retry');
    if (promoRetryBtn) promoRetryBtn.onclick = () => loadAll({ fresh: true });
    const promoVerifyBtn = root.querySelector('#q-promo-verify');
    if (promoVerifyBtn) promoVerifyBtn.onclick = () => tonConnect.openConnectModal(() => loadAll({ fresh: true }));
    const legacyLookupForm = root.querySelector('#q-promo-legacy-lookup');
    const legacyLookupInput = root.querySelector('#q-promo-legacy-id');
    if (legacyLookupInput) legacyLookupInput.oninput = () => { state.legacyClaimId = legacyLookupInput.value; };
    if (legacyLookupForm && legacyLookupInput) legacyLookupForm.onsubmit = (event) => {
      event.preventDefault();
      void lookupLegacyClaim(legacyLookupInput.value);
    };

    const heroClaimBtn = root.querySelector('#q-vault-claim-hero');
    if (heroClaimBtn) {
      heroClaimBtn.onclick = () => {
        if (state.busyTicket || pendingTxManager.isLocked()) return;
        if (claimableTickets.length === 1) void executeTicket(claimableTickets[0]);
        else if (claimableTickets.length > 1) openTicketPicker(claimableTickets, 'claim');
      };
    }


    const toggleCurveBtn = root.querySelector('#q-toggle-curve');
    if (toggleCurveBtn) {
      toggleCurveBtn.onclick = () => {
        A9Haptic.light();
        state.curveExpanded = !state.curveExpanded;
        paint();
        root.querySelector('#q-toggle-curve')?.focus?.({ preventScroll: true });
      };
    }

    root.querySelectorAll('[data-q-open-curve]').forEach((btn) => {
      btn.onclick = () => {
        state.selectedTicketAddr = btn.dataset.qOpenCurve;
        state.curvePreset = 'today';
        state.curveExpanded = true;
        paint();
        root.querySelector('#q-instant-curve-card')?.scrollIntoView?.({ block: 'start' });
        root.querySelector('#q-toggle-curve')?.focus?.({ preventScroll: true });
      };
    });

    root.querySelectorAll('[data-q-select-curve]').forEach((btn) => {
      btn.onclick = () => {
        A9Haptic.light();
        state.selectedTicketAddr = btn.dataset.qSelectCurve;
        state.curvePreset = 'today';
        paint();
        root.querySelector(`[data-q-select-curve="${escapeCssAttr(state.selectedTicketAddr)}"]`)?.focus?.({ preventScroll: true });
      };
    });

    root.querySelectorAll('[data-q-curve-preset]').forEach((btn) => {
      btn.onclick = () => {
        if (btn.disabled) return;
        A9Haptic.light();
        const val = btn.dataset.qCurvePreset;
        state.curvePreset = val === '7' ? 7 : val === '14' ? 14 : 'today';
        paint();
        root.querySelector(`[data-q-curve-preset="${val}"]`)?.focus?.({ preventScroll: true });
      };
    });

    root.querySelectorAll('[data-q-tk-filter]').forEach((btn) => {
      btn.onclick = () => {
        A9Haptic.light();
        state.ticketFilter = btn.dataset.qTkFilter || 'all';
        paint();
        root.querySelector(`[data-q-tk-filter="${state.ticketFilter}"]`)?.focus?.({ preventScroll: true });
      };
    });

    root.querySelectorAll('[data-q-tk-claim]').forEach((btn) => {
      btn.onclick = () => {
        const hit = d.tickets.find((t) => t.ticketAddress === btn.dataset.qTkClaim);
        if (hit) void executeTicket(hit);
      };
    });

    root.querySelectorAll('[data-q-tk-instant]').forEach((btn) => {
      btn.onclick = () => {
        const hit = d.tickets.find((t) => t.ticketAddress === btn.dataset.qTkInstant);
        if (hit) void openInstantCashoutSheet(hit);
      };
    });

    if (typeof curveDetailsOpen === 'boolean') {
      const details = root.querySelector('#q-instant-curve-card details');
      if (details) details.open = curveDetailsOpen;
    }
    if (focused) {
      const replacement = focused.isConnected ? focused
        : focusId ? Array.from(root.querySelectorAll('[id]')).find(element => element.id === focusId)
          : focusAttribute ? Array.from(root.querySelectorAll(`[${focusAttribute}]`)).find(element => element.getAttribute(focusAttribute) === focusValue)
            : summaryDetailsId ? root.querySelector(`#${summaryDetailsId} > summary`) : null;
      replacement?.focus?.({ preventScroll: true });
      if (selection && typeof replacement?.setSelectionRange === 'function') {
        try { replacement.setSelectionRange(...selection); } catch (_) {}
      }
    }

  };

  const lookupLegacyClaim = async (claimId) => {
    const wallet = store.state.user.connected ? store.state.user.address : null;
    if (!isLive || !wallet || !/^[a-f0-9]{12}$/i.test(claimId)) return;
    const lookupSeq = ++claimLookupSeq;
    const isCurrent = () => seq === vaultViewSeq && lookupSeq === claimLookupSeq && root.isConnected
      && store.state.user.connected && wallet === store.state.user.address;
    state.legacyClaimId = claimId;
    state.legacyClaimStatus = null;
    state.legacyClaimError = null;
    state.legacyClaimLoading = true;
    paint();
    try {
      const claim = await fetchPromoClaim(claimId, { fresh: true });
      if (isCurrent()) state.legacyClaimStatus = claim;
    } catch (error) {
      if (!isCurrent()) return;
      if (error?.code === 'NOT_FOUND') {
        state.legacyClaimError = L('此钱包没有这笔订单', 'No matching order for this wallet');
      } else if (error?.code === 'WALLET_NOT_VERIFIED') {
        state.legacyClaimError = L('请先在钱包面板验证钱包归属', 'Verify ownership in the wallet panel first');
      } else {
        state.legacyClaimError = L('查询失败，请重试', 'Could not read the order. Try again.');
      }
    } finally {
      if (isCurrent()) {
        state.legacyClaimLoading = false;
        paint();
      }
    }
  };

  const loadEarlierTickets = async () => {
    if (!isLive || state.loading || state.loadingEarlier || state.portfolioError) return;
    const addr = store.state.user.connected ? store.state.user.address : null;
    const nextRange = computeEarlierRoundRange(state.scannedFromRound);
    if (!addr || !nextRange) return;
    const reqLoadSeq = loadSeq;
    const retrying = Boolean(state.earlierError);
    state.loadingEarlier = true;
    state.earlierError = null;
    paint();
    try {
      const pf = await fetchUserPortfolio(addr, { fromRound: nextRange.fromRound, toRound: nextRange.toRound, fresh: retrying });
      if (seq !== vaultViewSeq || reqLoadSeq !== loadSeq || !root.isConnected || addr !== (store.state.user.connected ? store.state.user.address : null)) return;
      const rangeMatch = Boolean(
        pf?.ticketRange &&
        Number.isInteger(pf.ticketRange.fromRound) &&
        Number.isInteger(pf.ticketRange.toRound) &&
        pf.ticketRange.fromRound === nextRange.fromRound &&
        pf.ticketRange.toRound === nextRange.toRound
      );
      if (pf?.ticketsAvailable !== true || !Array.isArray(pf.tickets) || !rangeMatch) {
        state.earlierError = L('更早轮次票据回包异常，请重试', 'Earlier tickets response was incomplete or mismatched. Please retry.');
        return;
      }
      const mergedTickets = mergeVaultTickets(state.portfolio?.tickets || [], pf.tickets);
      const totals = sumVaultTicketTotals(mergedTickets);
      state.portfolio = {
        ...(state.portfolio || pf),
        ticketsAvailable: true,
        tickets: mergedTickets,
        claimableRaw: totals.claimableRaw,
        lockedRaw: totals.lockedRaw,
      };
      state.scannedFromRound = Math.min(state.scannedFromRound, pf.ticketRange.fromRound);
      state.earlierMerged = true;
      state.earlierError = null;
    } catch (_) {
      if (seq !== vaultViewSeq || reqLoadSeq !== loadSeq || !root.isConnected) return;
      state.earlierError = L('更早轮次票据读取失败，请重试', 'Failed to load earlier tickets. Please retry.');
    } finally {
      if (seq === vaultViewSeq && reqLoadSeq === loadSeq && root.isConnected) {
        state.loadingEarlier = false;
        paint();
      }
    }
  };

  const loadAll = async ({ fresh = false } = {}) => {
    const reqLoadSeq = ++loadSeq;
    const addr = store.state.user.connected ? store.state.user.address : null;
    const session = getWalletSession();
    void activity.load({ reset: true, refreshChain: true });
    if (addr !== state.lastWallet) {
      state.lastWallet = addr;
      state.portfolio = null;
      state.promo = null;
      state.warmupRewards = [];
      claimLookupSeq += 1;
      state.legacyClaimId = '';
      state.legacyClaimStatus = null;
      state.legacyClaimError = null;
      state.legacyClaimLoading = false;
      state.ticketFilter = 'all';
      state.curvePreset = 'today';
      state.selectedTicketAddr = selectedTicket;
      state.curveExpanded = false;
    }
    state.scannedFromRound = null;
    state.scannedToRound = null;
    state.currentRoundId = null;
    state.loadingEarlier = false;
    state.earlierError = null;
    state.earlierMerged = false;
    state.loading = isLive && Boolean(addr);
    state.portfolioError = null;
    state.promoError = null;
    state.promoNeedsVerification = false;
    state.warmupRewardsError = null;
    state.warmupRewardsLoading = isLive && Boolean(addr) && store.state.user.walletVerified;
    paint();

    if (!isLive && !peekDemoModule()) {
      try { await loadDemoModule(); } catch (_) {}
      paint({ preserveCards: true });
    }
    if (!isLive || !addr) {
      if (showLegacyPanel && !legacyPanelPositioned) {
        legacyPanelPositioned = true;
        root.querySelector('#q-promo-vault-card')?.scrollIntoView?.({ block: 'start' });
      }
      return;
    }
    const isCurrent = () => seq === vaultViewSeq && reqLoadSeq === loadSeq && root.isConnected
      && addr === (store.state.user.connected ? store.state.user.address : null)
      && session === getWalletSession();
    const portfolioPromise = Promise.allSettled([
      isLive && addr ? fetchUserPortfolio(addr, { fresh }) : null,
    ]).then(([pfRes]) => {
      if (!isCurrent()) return;
      state.fetchedAtMs = serverNowMs();
      if (pfRes.status === 'fulfilled') {
        state.portfolio = pfRes.value;
        if (isLive && addr && pfRes.value?.ticketsAvailable !== true) {
          state.portfolioError = L('链上票据数据暂不可用，请重试', 'On-chain ticket data unavailable');
        } else if (isLive && addr && pfRes.value?.ticketsAvailable === true) {
          const tr = pfRes.value.ticketRange;
          if (tr && Number.isInteger(tr.fromRound) && tr.fromRound >= 1 && Number.isInteger(tr.toRound) && tr.toRound >= tr.fromRound) {
            state.scannedFromRound = tr.fromRound;
            state.scannedToRound = tr.toRound;
            state.currentRoundId = Number.isInteger(tr.currentRoundId) && tr.currentRoundId >= 1 ? tr.currentRoundId : tr.toRound;
          }
        }
      } else {
        state.portfolioError = L('票据读取失败，请重试', 'Failed to load tickets. Please retry.');
      }
      state.loading = false;
      paint({ preserveCards: true });
    });
    const secondaryPromise = Promise.allSettled([
      isLive && addr ? fetchPromoBalance(addr, { fresh }) : null,
      isLive && addr && store.state.user.walletVerified ? fetchWarmupRewards() : { items: [] },
    ]).then(([prRes, warmupRes]) => {
      if (!isCurrent()) return;
      if (prRes.status === 'fulfilled') state.promo = prRes.value;
      else if (prRes.reason?.code === 'WALLET_NOT_VERIFIED') {
        state.promoNeedsVerification = true;
        state.promoError = L('请在钱包面板验证钱包归属，再查看推广余额', 'Verify ownership in the wallet panel to view your promo balance');
      } else state.promoError = L('推广余额读取失败，请重试', 'Failed to load promo balance. Please retry.');
      if (warmupRes.status === 'fulfilled') state.warmupRewards = warmupRes.value?.items || [];
      else { state.warmupRewards = []; state.warmupRewardsError = true; }
      state.warmupRewardsLoading = false;
      paint({ preserveCards: true });
    });
    await Promise.all([portfolioPromise, secondaryPromise]);
    if (!isCurrent()) return;
    if (showLegacyPanel && !legacyPanelPositioned) {
      legacyPanelPositioned = true;
      root.querySelector('#q-promo-vault-card')?.scrollIntoView?.({ block: 'start' });
    }
  };

  void loadAll();
  if (initialClaimId) void lookupLegacyClaim(initialClaimId);
}
