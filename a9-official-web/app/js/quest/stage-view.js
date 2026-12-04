import { canShowProvisionalPrice, racePriceChart } from './price-chart.js';
/**
 * Tab 1 · 冲关（#/round）— A9 Quest 视图层
 *
 * 完备覆盖 round-state.js 全部 9 种规范阶段（warmup / stake / sealed / charge / settling / passed / failed / aborted / unknown），
 * 严守 serverNowMs() 驱动、倒计时 <= 0 不显 00:00:00、stage !== 'passed' 严禁提前显示「已通关」、
 * 缺值 null 严禁经 Number(null) 伪造为 0、Live 模式零假销毁统计。
 */

import { loadDemoModule, peekDemoModule } from '../demo-loader.js';
import { store } from '../store.js';
import { config } from '../config.js';
import { A9Haptic } from '../tma.js';
import { A9Audio } from '../audio.js';
import { escapeHtml, formatNum, showToast, closeModal, copyText } from '../components.js';
import { L } from '../i18n.js';
import { tonConnect, LIVE_READONLY_REASON } from '../tonconnect.js';
import { pendingTxManager } from '../tx-ux.js';
import { deriveRoundUiState, deriveTicketClaimEligibility } from '../round-state.js';
import { hasSeenOnboarding, markOnboardingSeen, renderOnboardingBanner, renderOnboardingCard } from './onboarding.js';
import { deriveQuestHomeAction, formatRoundBudgetPresentation, getUsableQuestCards, shouldShowStarterChestGuide } from './home-guidance.js';
import {
  PROTOCOL_SPECS,
  serverNowMs,
  rawToA9,
  formatRoundA9,
  formatEstimatedA9,
  parseA9InputToRaw,
  calculateStakePreview,
  fetchUserPortfolio,
  stakeTicketAmount,
  getEffectiveUserId,
  fetchWarmupCurrent,
  fetchWarmupRewards,
  registerWarmup,
  cancelWarmup,
  fetchRoundReport,
  createHistoricalRoundLoader,
  fetchMyQuestCards,
  createQuestCardStakeIntent,
  prepareQuestCardStakeSigning,
  verifyQuestCardStakeIntent,
  cancelQuestCardStakeIntent,
} from '../data.js';
import { openRoundReportShareSheet, formatShareSnapshotTime } from '../share.js';
import {
  qIcon,
  finiteOrNull,
  fmtIntOrDash,
  fmtUsdOrDash,
  fmtStageCountdown,
  openQuestSheet,
} from './quest-ui.js';
import {
  QUEST_CARD_TIER_META,
  formatSerial,
  mountStakeCardSlots,
  mountNewbieCardPackBanner,
  computeRoundSlotUsage,
  describeCardBlockReason,
  describeCardLoadError,
} from './quest-cards-ui.js';

let stageViewSeq = 0;
const historicalRoundLoader = createHistoricalRoundLoader(fetchRoundReport);

function pad2(n) {
  const v = finiteOrNull(n);
  return v === null ? '--' : String(Math.floor(v)).padStart(2, '0');
}

function toMs(ts) {
  const n = finiteOrNull(ts);
  if (n === null || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
}

function clamp01(v) {
  return Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
}

function calcTrackSegments(r, nowMs) {
  const openMs = toMs(r.stakeOpenAt);
  const closeMs = toMs(r.stakeCloseAt);
  const earlySec = finiteOrNull(r.earlyWindowSeconds) ?? (PROTOCOL_SPECS.first6hHours * 3600);
  const earlyEndMs = toMs(r.earlyCloseAt) ?? (openMs !== null ? openMs + earlySec * 1000 : null);
  const obsSec = finiteOrNull(r.protocolConfig?.observationSeconds) ?? (PROTOCOL_SPECS.pushHours * 3600);
  const obsEndMs = toMs(r.observationEndAt) ?? (closeMs !== null ? closeMs + obsSec * 1000 : null);

  if (openMs === null || closeMs === null || earlyEndMs === null || obsEndMs === null) {
    return { s1: 0, s2: 0, s3: 0 };
  }
  const s1 = clamp01((nowMs - openMs) / Math.max(1, earlyEndMs - openMs)) * 100;
  const s2 = clamp01((nowMs - earlyEndMs) / Math.max(1, closeMs - earlyEndMs)) * 100;
  const s3 = clamp01((nowMs - closeMs) / Math.max(1, obsEndMs - closeMs)) * 100;
  return { s1, s2, s3 };
}

/** 派生 12 面旗底部状态条文案（硬规则：stage !== 'passed' 时严禁出现「已通关」）。 */
export function buildChargeFlagStatusText(uiStage, r) {
  const total = PROTOCOL_SPECS.passTotal;
  const minQ = finiteOrNull(r.minQualifiedCandles) ?? PROTOCOL_SPECS.passRequired;
  const q = finiteOrNull(r.qualifiedCandles);
  const candles = Array.isArray(r.candles) ? r.candles : [];
  const failed = candles.filter((c) => c.status === 'closed' && c.bull === false).length;
  const maxMiss = total - minQ;

  if (uiStage === 'warmup' || uiStage === 'stake' || uiStage === 'sealed') {
    return {
      tone: '',
      text: L(`封盘后 12H 冲价：每小时均价 ≥ 目标价记 1 旗，满 ${minQ} 旗通关`, `12H push after close: hourly avg ≥ target = 1 flag; ${minQ}/${total} passes.`),
    };
  }
  if (uiStage === 'passed') {
    return {
      tone: 'win',
      text: config.isDemo || r.source === 'fixture'
        ? L('模拟结算通关', 'Passed in the simulation')
        : L('链上已结算通关', 'Passed and settled on-chain'),
    };
  }
  if (uiStage === 'failed') {
    return {
      tone: 'lose',
      text: L('未达标 · 已结算止损', 'Missed · stop-loss settled'),
    };
  }
  if (uiStage === 'aborted') {
    return {
      tone: '',
      text: L('异常中止 · 金库可退 100% 本金', 'Aborted · 100% principal refundable in Vault'),
    };
  }
  if (uiStage === 'settling') {
    return {
      tone: '',
      text: L('等待链上结算', 'Awaiting on-chain settlement'),
    };
  }
  if (uiStage === 'charge') {
    if (String(r.rawState || '').toUpperCase() === 'ORACLE_PAUSED') {
      return {
        tone: '',
        text: L('等待预言机恢复采样', 'Awaiting oracle samples'),
      };
    }
    if (q !== null && q >= minQ) {
      return {
        tone: 'win',
        text: L(`已达 ${minQ}/${total} 门槛 · 等待链上结算`, `${minQ}/${total} threshold met · awaiting settlement`),
      };
    }
    if (failed > maxMiss) {
      return {
        tone: 'lose',
        text: L(`已失误 ${failed} 段 · 结算后自动止损退本`, `${failed} slots missed · auto stop-loss refunds after settlement`),
      };
    }
    if (q !== null) {
      const need = Math.max(0, minQ - q);
      const remainMiss = Math.max(0, maxMiss - failed);
      return {
        tone: '',
        text: L(`还差 ${need} 段达标 · 可容错 ${remainMiss} 段`, `${need} more needed · ${remainMiss} misses left`),
      };
    }
  }
  return {
    tone: '',
    text: L('正在读取时段结果…', 'Loading hourly results…'),
  };
}

/** 将 BigInt 最小单位精确转为无尾零十进制输入字符串（最多 9 位小数，供「全部」按钮使用） */
export function rawToPlainDecimal(rawVal) {
  if (rawVal === null || rawVal === undefined) return '';
  try {
    const bi = typeof rawVal === 'bigint' ? rawVal : BigInt(String(rawVal));
    if (bi <= 0n) return '0';
    const whole = bi / 1_000_000_000n;
    const frac = (bi % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '');
    return frac ? `${whole.toString()}.${frac}` : whole.toString();
  } catch (_) {
    return '';
  }
}

function formatSlotTimeRange(periodStart, periodEnd) {
  const startMs = toMs(periodStart);
  const endMs = toMs(periodEnd);
  if (startMs === null || endMs === null) return L('时间待确认', 'Time pending');
  const s = new Date(startMs);
  const e = new Date(endMs);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return L('时间待确认', 'Time pending');
  const p2 = (v) => String(v).padStart(2, '0');
  const sHm = `${p2(s.getHours())}:${p2(s.getMinutes())}`;
  const eHm = `${p2(e.getHours())}:${p2(e.getMinutes())}`;
  const sameDay = s.getFullYear() === e.getFullYear() && s.getMonth() === e.getMonth() && s.getDate() === e.getDate();
  const md = `${p2(s.getMonth() + 1)}-${p2(s.getDate())}`;
  return sameDay ? `${md} ${sHm}–${eHm}` : `${md} ${sHm} – ${p2(e.getMonth() + 1)}-${p2(e.getDate())} ${eHm}`;
}

/** 派生 12 面旗单个时段的完整核验详情（时间范围、目标价、该格均价、确认状态、判定结果） */
export function describeCandleSlotDetail(candle, targetPrice, { roundState = '' } = {}) {
  const idx = finiteOrNull(candle?.index) ?? 1;
  const st = String(candle?.status || 'pending').toLowerCase();
  const isPaused = String(roundState || '').toUpperCase() === 'ORACLE_PAUSED';
  const priceText = st === 'closed' || st === 'active' ? fmtUsdOrDash(candle?.p) : '—';
  const targetText = fmtUsdOrDash(targetPrice);
  const timeRangeText = formatSlotTimeRange(candle?.periodStart, candle?.periodEnd);
  const coverageText = finiteOrNull(candle?.coverageBps) !== null
    ? `${(Number(candle.coverageBps) / 100).toFixed(1)}%`
    : null;
  if (st === 'closed' && candle?.bull === true) {
    return {
      index: idx, statusText: L('达标', 'Met'), confirmLabel: L('已确认', 'Confirmed'),
      badgeText: L('已确认 · 达标', 'Confirmed · Met'),
      resultLabel: L('达标', 'Met'), tone: 'win', priceText, targetText, timeRangeText, coverageText,
    };
  }
  if (st === 'closed' && candle?.bull === false) {
    return {
      index: idx, statusText: L('未达标', 'Missed'), confirmLabel: L('已确认', 'Confirmed'),
      badgeText: L('已确认 · 未达标', 'Confirmed · Missed'),
      resultLabel: L('未达标', 'Missed'), tone: 'lose', priceText, targetText, timeRangeText, coverageText,
    };
  }
  if (isPaused && (st === 'active' || st === 'unknown')) {
    return {
      index: idx, statusText: L('暂停（预言机保护）', 'Paused (Oracle)'), confirmLabel: L('暂停', 'Paused'),
      badgeText: L('暂停 · 预言机保护', 'Paused · Oracle'),
      resultLabel: L('暂缓判定', 'On hold'), tone: 'paused', priceText, targetText, timeRangeText, coverageText,
    };
  }
  if (st === 'active') {
    return {
      index: idx, statusText: L('采集中', 'Live'), confirmLabel: L('暂定', 'Provisional'),
      badgeText: L('暂定 · 采集中', 'Provisional · Live'),
      resultLabel: candle?.bull ? L('暂定达标', 'Provisional met') : L('暂定未达标', 'Provisional below'),
      tone: 'active', priceText, targetText, timeRangeText, coverageText,
    };
  }
  if (st === 'unknown') {
    return {
      index: idx, statusText: L('缺采样', 'Missing sample'), confirmLabel: L('缺采样', 'Missing sample'),
      badgeText: L('缺采样 · 待确认', 'Missing sample · Pending'),
      resultLabel: L('待确认', 'Pending'), tone: 'missing', priceText, targetText, timeRangeText, coverageText,
    };
  }
  return {
    index: idx, statusText: L('待同步', 'Pending'), confirmLabel: L('待采样', 'Pending'),
    badgeText: L('待采样 · 待同步', 'Pending'),
    resultLabel: L('未开始', 'Not started'), tone: 'idle', priceText, targetText, timeRangeText, coverageText,
  };
}

/**
 * 派生固定轮次战报的 5 类核心结果态（硬约束：达到 8/12 但尚未结算时绝不能提前写成链上已通关）。
 */
export function describeRoundOutcomeSummary(uiStage, r) {
  const total = finiteOrNull(r?.protocolConfig?.candleCount) ?? PROTOCOL_SPECS.passTotal;
  const minQ = finiteOrNull(r?.minQualifiedCandles) ?? PROTOCOL_SPECS.passRequired;
  const q = finiteOrNull(r?.qualifiedCandles);
  const rawState = String(r?.rawState || '').toUpperCase();
  const simulated = config.isDemo || r?.source === 'fixture';
  const awaitingSettlement = simulated ? L('待模拟结算', 'Awaiting simulated settlement') : L('待链上结算', 'Awaiting on-chain settlement');
  if (uiStage === 'passed') {
    return {
      kind: 'settled_passed',
      heroCls: 'q-hero--green',
      badge: L('已结算通关', 'Passed & Settled'),
      headline: simulated ? L('模拟结算通关', 'Passed in the simulation') : L('链上已结算通关', 'Passed and settled on-chain'),
      sub: L('本金全退，通关奖金按 20% 秒提 + 14 天逐秒解锁释放。', 'Full principal back; rewards unlock 20% instantly + 14-day linear vesting.'),
    };
  }
  if (uiStage === 'failed') {
    return {
      kind: 'settled_failed',
      heroCls: 'q-hero--gray',
      badge: L('已结算未通关', 'Missed & Settled'),
      headline: simulated ? L('模拟结算未通关', 'Missed in the simulation') : L('已结算未通关 · 自动止损退本', 'Missed & settled · auto stop-loss'),
      sub: L('头矿 6H 退 95% 本金，普通时段退 90% 本金。', 'First 6H refunds 95% principal; Standard refunds 90%.'),
    };
  }
  if (uiStage === 'aborted') {
    return {
      kind: 'aborted',
      heroCls: 'q-hero--gray',
      badge: L('异常中止', 'Aborted'),
      headline: L('本轮异常中止 · 可退回 100% 本金', 'Round aborted · 100% principal refundable'),
      sub: L('异常中止轮次无任何止损销毁，可在金库领回 100% 本金。', 'No stop-loss burn; reclaim 100% principal in Vault.'),
    };
  }
  if ((uiStage === 'charge' || uiStage === 'settling') && q !== null && q >= minQ) {
    return {
      kind: 'threshold_met_unsettled',
      heroCls: 'q-hero--ink',
      badge: L(`已达 ${minQ}/${total} 门槛 · 待结算`, `${minQ}/${total} Met · Unsettled`),
      headline: L(`已达门槛 · ${awaitingSettlement}`, `Threshold met · ${awaitingSettlement}`),
      sub: L('已达通关门槛，结算后可查看最终结果。', 'The threshold has been met. The final result is available after settlement.'),
    };
  }
  if (uiStage === 'charge' && rawState === 'ORACLE_PAUSED') {
    return {
      kind: 'paused',
      heroCls: 'q-hero--ink',
      badge: L('判定暂停', 'Paused'),
      headline: L('预言机采样暂停 · 待恢复', 'Oracle sampling paused'),
      sub: L('已确认时段保留，恢复后继续采集。', 'Confirmed slots stay locked; paused slot resumes on recovery.'),
    };
  }
  if (uiStage === 'settling') {
    return {
      kind: 'settling_below_threshold',
      heroCls: 'q-hero--ink',
      badge: L('未达门槛 · 待结算', 'Below Threshold · Settling'),
      headline: q !== null
        ? L(`冲价结束（${q}/${total}）· 未达 ${minQ}/${total} 门槛 · 待结算`, `Push ended (${q}/${total}) · below ${minQ}/${total} · settling`)
        : L(`冲价已结束 · ${awaitingSettlement}`, `Push ended · ${awaitingSettlement}`),
      sub: L('12 小时冲价已结束，结算后可查看最终结果。', 'The 12-hour push has ended. The final result is available after settlement.'),
    };
  }
  if (uiStage === 'charge') {
    const need = q !== null ? Math.max(0, minQ - q) : null;
    return {
      kind: 'in_progress',
      heroCls: 'q-hero--ink',
      badge: L(`冲价中 · ${q ?? '—'}/${total}`, `Push Live · ${q ?? '—'}/${total}`),
      headline: need !== null && need > 0
        ? L(`已确认 ${q}/${total} 格 · 还差 ${need} 格达标`, `${q}/${total} confirmed · ${need} more needed`)
        : L('达标时段待确认', 'Qualifying slots pending'),
      sub: L(`12 时段满 ${minQ} 格达标即可通关。`, `Reach ${minQ} of ${total} hourly slots to pass.`),
    };
  }
  return {
    kind: 'other',
    heroCls: 'q-hero--gray',
    badge: L('待确认', 'Pending'),
    headline: L('轮次状态同步中', 'Round status pending'),
    sub: L('点开时段查看明细。', 'Tap a slot for details.'),
  };
}

/** A3: 区分未连接 / 读取中 / 读取失败 / 仅扫描部分历史 / 已完整查空 / 已持有票据，仅 verified_empty 可展示「未持有本轮票据」。 */
export function deriveRoundTicketQueryState({ connected = false, isLive = true, roundId = null, portfolio = null, portfolioStatus = 'ready', ticket = null } = {}) {
  if (!connected) return 'disconnected';
  if (ticket) return 'found';
  if (!isLive) return 'verified_empty';
  if (portfolioStatus === 'loading' || portfolioStatus === 'idle') return 'loading';
  if (portfolioStatus === 'error' || !portfolio || portfolio.ticketsAvailable !== true) return 'error';
  const rid = finiteOrNull(roundId);
  const scanFrom = finiteOrNull(portfolio.scannedFromRound ?? portfolio.fromRound);
  const scanTo = finiteOrNull(portfolio.scannedToRound ?? portfolio.toRound);
  const outOfRange = rid !== null && ((scanFrom !== null && rid < scanFrom) || (scanTo !== null && rid > scanTo));
  if (outOfRange || portfolio.partialHistory === true || (portfolio.hasMore === true && scanFrom !== null && rid !== null && rid <= scanFrom)) {
    return 'partial';
  }
  return 'verified_empty';
}

/** 渲染 Tab 1 · 冲关主视图 */
export function renderStageView(root, navigate, _param = null, query = {}) {
  const seq = ++stageViewSeq;
  const isLive = !config.isDemo;
  const pendingDl = store.state.referral?.pendingDeepLink || null;
  if (pendingDl) store.state.referral.pendingDeepLink = null;
  const rawDlType = String(query?.dl || pendingDl?.type || '').trim().toLowerCase();
  const rawDlRound = query?.round ?? pendingDl?.roundId ?? '';
  const dlRoundId = /^\d{1,6}$/.test(String(rawDlRound)) ? Number(rawDlRound) : null;

  const local = {
    portfolio: null,
    portfolioLoading: false,
    portfolioStatus: isLive ? 'loading' : 'ready',
    portfolioError: null,
    cardsMine: null,
    cardsLoading: true,
    cardsError: null,
    warmup: null,
    warmupLoading: false,
    warmupError: null,
    warmupRewards: null,
    warmupBusy: false,
    selectedFlagIdx: null,
    claimedPackWallet: null,
    onboardStep: 0,
    onboardDismissed: hasSeenOnboarding(),
    starterGuideDismissed: false,
    autoAction: String(query?.action || '').trim().toLowerCase(),
    autoCardId: String(query?.cardId || '').trim() || null,
    autoStakeOpened: false,
    dlType: (rawDlType === 'bet' || rawDlType === 'round' || rawDlType === 'burn') ? rawDlType : (dlRoundId !== null ? 'round' : ''),
    dlRoundId,
    deepLinkApplied: false,
    historyState: dlRoundId !== null ? 'loading' : 'idle',
    historyReport: null,
  };

  let auxSeq = 0;

  const certAmountRaw = (c) => {
    if (typeof c?.amountRaw === 'string' && /^\d+$/.test(c.amountRaw)) return BigInt(c.amountRaw);
    const n = finiteOrNull(c?.stakeTon);
    if (n === null || n <= 0) return 0n;
    return parseA9InputToRaw(n.toFixed(9)) ?? 0n;
  };

  const getCurrentRoundTicket = () => {
    const r = store.state.round;
    const rid = finiteOrNull(r.currentRound);
    if (!isLive) {
      const certs = Array.isArray(store.state.certificates) ? store.state.certificates : [];
      const active = certs.filter(c => finiteOrNull(c.round) === rid && c.status === 'observation');
      const hit = active[0];
      let totalRaw = 0n;
      let earlyRaw = 0n;
      for (const c of active) {
        const amt = certAmountRaw(c);
        totalRaw += amt;
        if (c.isFirst6h !== false) earlyRaw += amt;
      }
      const lateRaw = totalRaw > earlyRaw ? (totalRaw - earlyRaw) : 0n;
      if (!hit || totalRaw <= 0n) return null;
      return {
        ticketAddress: hit.id || `demo-ticket-r${rid}`,
        roundId: rid,
        amountRaw: totalRaw.toString(),
        earlyAmountRaw: earlyRaw.toString(),
        lateAmountRaw: lateRaw.toString(),
        canEarlyExit: true,
        exited: false,
      };
    }
    const tickets = Array.isArray(local.portfolio?.tickets) ? local.portfolio.tickets : [];
    return tickets.find((t) => finiteOrNull(t.roundId) === rid && !t.exited) || null;
  };

  const openStakePreviewSheet = (ui, restoredAmount = null, { previewOnly = false, calculator = false, preselectCardId = null, restoreCardIds = [], autoSelectCards = false } = {}) => {
    const r = store.state.round;
    const u = store.state.user;
    if (!previewOnly && !calculator && (getCurrentRoundTicket() || computeRoundSlotUsage(local.cardsMine, r.currentRound).consumedInRoundCount > 0)) {
      showToast(L('本轮已有锁仓或待核验订单，每轮只能参与一次', 'This round already has an entry or pending order; one entry per round'), 'amber');
      return;
    }
    if (!u.connected && !previewOnly) {
      tonConnect.openConnectModal(() => renderStageView(root, navigate, _param, query));
      return;
    }
    let activeFirst6h = Boolean(ui.inFirst6h);
    let sheetWallet = u.address || null;
    let sheetRoundId = r.currentRound ?? null;
    let cardsLoadError = null;
    let cardsReady = false;
    let selectionValid = false;
    let submittedOrder = null;
    let balanceRequest = 0;
    let availRefreshing = false;
    let activeStep = calculator ? 2 : 1; // 示例账单直接看核对页；真实选卡先选卡再核对。

    const readDemoAvailRaw = () => {
      const demoMod = peekDemoModule();
      if (demoMod?.demoGetAvailableRaw) return demoMod.demoGetAvailableRaw(u);
      if (typeof u.a9AvailableRaw === 'string' && /^\d+$/.test(u.a9AvailableRaw)) return BigInt(u.a9AvailableRaw);
      const n = finiteOrNull(u.a9Available);
      return n !== null && n >= 0 ? (parseA9InputToRaw(n.toFixed(9)) ?? 0n) : null;
    };
    let availRaw = previewOnly && !u.connected
      ? null
      : (isLive
        ? (/^\d+$/.test(String(local.portfolio?.a9BalanceRaw ?? '')) ? BigInt(local.portfolio.a9BalanceRaw) : null)
        : readDemoAvailRaw());
    const minRaw = BigInt(PROTOCOL_SPECS.minStakeA9) * 1_000_000_000n;
    const defaultVal = restoredAmount ?? PROTOCOL_SPECS.minStakeA9;

    const readAmount = (value) => {
      const text = String(value ?? '').trim();
      const grouped = /^\d{1,3}(,\d{3})+(\.\d{1,9})?$/.test(text);
      return parseA9InputToRaw(grouped ? text.replace(/,/g, '') : text);
    };
    const formatAmount = (raw) => formatRoundA9(raw).replace(/ A9$/, '');

    const renderBillHtml = (calc) => {
      const hasExisting = BigInt(calc.existing.principalRaw) > 0n;
      const amounts = hasExisting ? calc.combined : calc.addition;
      const rewardRaw = hasExisting ? amounts.winRewardRaw : amounts.newShareRewardRaw;
      const ready = calc.status === 'ok' && rewardRaw !== null;
      const principal = BigInt(amounts.principalRaw);
      const rewardPerA9 = ready && principal > 0n ? BigInt(rewardRaw) * 1_000_000_000n / principal : null;
      const winValText = ready ? formatEstimatedA9(rewardRaw, { gain: true }) : '—';
      const winSubText = ready
        ? L('本金全退 · 奖金以结算为准', 'Full principal back · Reward estimate')
        : calc.status === 'stale' || calc.status === 'unready'
          ? L('奖金估算待同步', 'Reward estimate pending')
          : L('输入数量查看预估', 'Enter an amount to estimate');
      const loseValText = principal > 0n ? L(`退 ${formatRoundA9(amounts.failRefundRaw)}`, `Refund ${formatRoundA9(amounts.failRefundRaw)}`) : '—';
      const loseSubText = principal > 0n
        ? L(`止损销毁 ${formatRoundA9(amounts.failBurnRaw)}`, `Stop-loss burn ${formatRoundA9(amounts.failBurnRaw)}`)
        : '—';
      const addLabel = calc.addition.inFirst6h ? L('本次新增（头矿 5%）', 'This addition (First 6H · 5%)') : L('本次新增（普通 10%）', 'This addition (Standard · 10%)');
      const breakdownHtml = hasExisting ? `
        <div class="q-stake-breakdown-box">
          <div class="q-sb-row"><span>${L('已有仓位', 'Existing')}</span><b class="q-num">${escapeHtml(formatRoundA9(calc.existing.principalRaw))}</b><small>${L(`未通关退 ${formatRoundA9(calc.existing.failRefundRaw)} / 销毁 ${formatRoundA9(calc.existing.failBurnRaw)}`, `Miss: refund ${formatRoundA9(calc.existing.failRefundRaw)} / burn ${formatRoundA9(calc.existing.failBurnRaw)}`)}</small></div>
          <div class="q-sb-row"><span>${addLabel}</span><b class="q-num">${escapeHtml(formatRoundA9(calc.addition.principalRaw))}</b><small>${BigInt(calc.addition.principalRaw) > 0n ? L(`未通关退 ${formatRoundA9(calc.addition.failRefundRaw)} / 销毁 ${formatRoundA9(calc.addition.failBurnRaw)}`, `Miss: refund ${formatRoundA9(calc.addition.failRefundRaw)} / burn ${formatRoundA9(calc.addition.failBurnRaw)}`) : '—'}</small></div>
          <div class="q-sb-row is-total"><span>${L('追加后合计', 'Combined total')}</span><b class="q-num">${escapeHtml(formatRoundA9(calc.combined.principalRaw))}</b><small>${L(`未通关退 ${formatRoundA9(calc.combined.failRefundRaw)} / 销毁 ${formatRoundA9(calc.combined.failBurnRaw)}`, `Miss: refund ${formatRoundA9(calc.combined.failRefundRaw)} / burn ${formatRoundA9(calc.combined.failBurnRaw)}`)}</small></div>
        </div>
      ` : '';
      const summaryRows = `
        <div class="q-kv q-bill-principal"><span>${L('本次锁仓', 'Lock amount')}</span><b class="q-num">${escapeHtml(formatRoundA9(calc.addition.principalRaw))}</b></div>
        <div class="q-kv"><span>${L('网络费', 'Network fee')}</span><b class="q-num">${PROTOCOL_SPECS.stakeGasGram.toFixed(2)} GRAM</b></div>
      `;
      const rewardRows = `
        <div class="q-kv"><span>${L('预计每 1 A9 可分', 'Est. reward per 1 A9')}</span><b class="q-num">${escapeHtml(formatEstimatedA9(rewardPerA9))}</b></div>
        <div class="q-kv"><span>${L('20% 秒提', '20% available now')}</span><b class="q-num">${ready ? escapeHtml(formatEstimatedA9(amounts.winImmediateRaw)) : '—'}</b></div>
        <div class="q-kv"><span>${L('80% 分 14 天逐秒解锁', '80% unlocks over 14 days, second by second')}</span><b class="q-num">${ready ? escapeHtml(formatEstimatedA9(amounts.winLinearRaw)) : '—'}</b></div>
      `;
      return { winValText, winSubText, loseValText, loseSubText, breakdownHtml, summaryRows, rewardRows, hasExisting };
    };

    const initCalc = calculateStakePreview({
      view: r,
      existingTicket: getCurrentRoundTicket(),
      addAmountRaw: calculator ? readAmount(defaultVal) ?? 0n : 0n,
      inFirst6h: activeFirst6h,
    });
    const initBill = renderBillHtml(initCalc);
    const openBlock = !previewOnly ? describeCardBlockReason('stakeEnabled') : {
      blocked: true,
      code: 'PREVIEW_ONLY',
      reason: L(LIVE_READONLY_REASON, 'Live mode is read-only. You can connect a wallet and view records.'),
      nextStep: L('当前为只读账单预览，可核对额度、奖金与止损比例。', 'Read-only bill preview; inspect quota, reward estimate, and stop-loss terms.'),
    };
    const canFunds = store.fundsEnabled && !previewOnly && !openBlock.blocked;

    const stakeDeadlineText = () => {
      const remaining = toMs(r.stakeCloseAt) - serverNowMs();
      return remaining > 0
        ? L(`距封盘 ${fmtStageCountdown(remaining)} · 封盘后禁进禁出`, `Closes in ${fmtStageCountdown(remaining)} · No entry or exit after close`)
        : L('封盘后禁进禁出', 'No entry or exit after close');
    };

    openQuestSheet(
      L(`锁仓参赛 · 第 ${r.currentRound ?? '—'} 关`, `Lock A9 · Stage ${r.currentRound ?? '—'}`),
      `
        <div class="q-stake-content">
        <div class="q-stake-stepbar" role="tablist" aria-label="${L('锁仓步骤', 'Lock steps')}">
          <button type="button" id="q-stake-step-1" role="tab" aria-controls="q-stake-pane-1" aria-selected="${activeStep === 1}" tabindex="${activeStep === 1 ? 0 : -1}" data-q-stake-step="1" class="${activeStep === 1 ? 'is-active' : ''}"><span class="q-stake-step-no">1</span> ${calculator ? L('输入金额', 'Amount') : L('选卡', 'Cards')}</button>
          <button type="button" id="q-stake-step-2" role="tab" aria-controls="q-stake-pane-2" aria-selected="${activeStep === 2}" tabindex="${activeStep === 2 ? 0 : -1}" data-q-stake-step="2" class="${activeStep === 2 ? 'is-active' : ''}"><span class="q-stake-step-no">2</span> ${L('核对账单', 'Review')}</button>
        </div>
        <div id="q-stake-pane-1" class="q-stake-pane" role="tabpanel" aria-labelledby="q-stake-step-1" ${activeStep === 1 ? '' : 'hidden'}>
        <div class="q-notice ${activeFirst6h ? 'red' : 'gray'}" id="q-stake-phase-notice">
          ${qIcon('clock', 16)}
          <span id="q-stake-phase-text">${escapeHtml(stakeDeadlineText())}</span>
        </div>

        <div id="q-stake-submitted-box"></div>
        ${calculator ? '' : '<div id="qc-stake-slots-host"></div>'}

        ${calculator ? '' : `<div class="q-qchips q-stake-card-presets" role="group" aria-label="${L('锁仓快捷金额', 'Quick lock amounts')}">
          ${[100, 1000, 10000].map((v) => `<button type="button" data-card-preset="${v}" disabled>${formatNum(v, 0)} A9</button>`).join('')}
          <button type="button" data-card-preset="all" disabled>${L('全部可用', 'All available')}</button>
        </div>`}

        <div class="q-amt-box${calculator ? '' : ' q-amt-summary'}">
          ${calculator ? '' : `<label for="q-stake-input">${L('锁仓本金 · 自备 A9 与 GRAM', 'Principal · Supply your own A9 and GRAM')}</label>`}
          <input id="q-stake-input" ${calculator ? '' : 'readonly'} placeholder="${L('请选择冲关卡', 'Select cards')}" inputmode="decimal" autocomplete="off" value="${!calculator ? '' : escapeHtml(readAmount(defaultVal) === null ? String(defaultVal) : formatAmount(readAmount(defaultVal)))}" aria-label="${L('锁仓数量 A9', 'Lock amount A9')}" />
          <span>A9</span>
        </div>

        <div class="q-row q-between q-small q-muted" style="margin-inline:2px;">
          <span>${L('可用', 'Available')}: <b id="q-stake-avail" class="q-num" style="color:var(--q-ink);">${availRaw !== null ? formatRoundA9(availRaw.toString()) : L('余额未知', 'Unknown')}</b></span>
          <span id="q-stake-err" style="color:var(--q-red-ink);font-weight:700;"></span>
        </div>
        <div id="q-stake-avail-unknown"></div>
        <div id="q-stake-zero-cta"></div>

        ${calculator ? `<div class="q-qchips">
          ${[100, 1000, 10000, 50000].map((v) => {
            const over = availRaw !== null && (BigInt(v) * 1_000_000_000n > availRaw);
            return `<button type="button" data-q-chip="${v}" ${over ? 'disabled' : ''}>${formatNum(v, 0)}</button>`;
          }).join('')}
          <button type="button" data-q-chip="${availRaw !== null ? escapeHtml(rawToPlainDecimal(availRaw)) : ''}" data-q-chip-max="1" ${availRaw === null || availRaw < minRaw ? 'disabled' : ''}>${L('全部', 'Max')}</button>
        </div>

        <input class="q-stake-slider" id="q-stake-slider" type="range" min="0" max="1000" value="0"
          aria-label="${L('调整锁仓数量', 'Adjust lock amount')}" ${availRaw === null || availRaw <= minRaw ? 'disabled' : ''} />` : ''}

        </div>
        <div id="q-stake-pane-2" class="q-stake-pane" role="tabpanel" aria-labelledby="q-stake-step-2" tabindex="0" ${activeStep === 2 ? '' : 'hidden'}>
        <div class="q-bill-cards" id="q-stake-bill-cards"></div>
        <div id="q-stake-summary">${initBill.summaryRows}</div>
        <div id="q-stake-breakdown">${initBill.breakdownHtml}</div>

        <div class="q-ocs">
          <div class="q-oc q-oc-win">
            <small id="q-oc-win-label">${qIcon('trophy', 14)} ${initBill.hasExisting ? L('通关 · 合计', 'Pass · Combined') : L('通关预估奖金', 'Est. reward on pass')}</small>
            <b id="q-oc-win-val" class="q-num">${escapeHtml(initBill.winValText)}</b>
            <span id="q-oc-win-sub">${escapeHtml(initBill.winSubText)}</span>
          </div>
          <div class="q-oc q-oc-lose">
            <small id="q-oc-lose-label">${qIcon('shield', 14)} ${initBill.hasExisting ? L('未通关 · 合计', 'Miss · Combined') : L('未通关', 'If the stage fails')}</small>
            <b id="q-oc-lose-val" class="q-num">${escapeHtml(initBill.loseValText)}</b>
            <span id="q-oc-lose-sub">${escapeHtml(initBill.loseSubText)}</span>
          </div>
        </div>

        <p class="q-foot-note">${L('每轮限一次，参赛后冲关卡即消耗。', 'One entry per round. Entering consumes the selected cards.')}</p>
        <div class="q-kv q-bill-exit"><span>${L('封盘前提前解押', 'Early exit before close')}</span><b>${L('退 85% · 销毁 15%', '85% returned · 15% burned')}</b></div>
        <details class="q-details" id="q-stake-bill-details">
          <summary>${L('奖金明细', 'Reward breakdown')} ${qIcon('chevR', 14)}</summary>
          <div id="q-stake-reward-rows">${initBill.rewardRows}</div>
          <p class="q-foot-note">${L('最低锁仓 100 A9，单轮奖金最高为本金的 5 倍。', 'Minimum lock 100 A9. Round reward capped at 5× principal.')}</p>
        </details>
        ${openBlock.blocked ? `
          <div class="q-notice yellow" id="q-stake-block-notice">
            ${qIcon('info', 16)}
            <div class="q-grow">
              <div>${escapeHtml(openBlock.reason)}</div>
              <div class="q-small" style="opacity:0.86;margin-top:2px;">${escapeHtml(openBlock.nextStep)}</div>
            </div>
          </div>
        ` : ''}
        </div>
        </div>
      `,
      {
        wide: true,
        badgeHtml: `<span class="q-chip ${activeFirst6h ? 'q-chip-red' : ''}" id="q-stake-phase-badge">${activeFirst6h ? L('头矿 5% 止损', 'First 6H · 5%') : L('普通 10% 止损', 'Standard · 10%')}</span>`,
        footHtml: `
          <p class="q-stake-bill-error" id="q-stake-bill-error" role="status" hidden></p>
          <div class="q-stake-foot-row">
            <button class="q-btn q-btn-ghost q-grow" id="q-stake-back" type="button" ${activeStep === 2 ? '' : 'hidden'}>${calculator ? L('修改金额', 'Edit amount') : L('修改选卡', 'Edit cards')}</button>
            <button class="q-btn q-btn-red q-grow" id="q-stake-next" type="button" ${activeStep === 1 ? '' : 'hidden'}>${L('核对账单', 'Review bill')} ${qIcon('chevR', 17)}</button>
            <button class="q-btn q-btn-red q-grow" id="q-stake-submit" type="button" ${!canFunds || activeStep !== 2 ? 'disabled' : ''} ${activeStep === 2 ? '' : 'hidden'}>${qIcon('lock', 18)} ${canFunds ? (config.isDemo ? L('模拟锁仓', 'Simulate lock') : L('确认锁仓', 'Confirm Lock')) : L('只读预览', 'Read-only preview')}</button>
          </div>`,
      }
    );

    const inp = document.getElementById('q-stake-input');
    const slider = document.getElementById('q-stake-slider');
    const submittedBox = document.getElementById('q-stake-submitted-box');
    const availUnknownEl = document.getElementById('q-stake-avail-unknown');
    let selectedCardSlots = [];
    let slotsCtrl = null;

    const step1Tab = document.getElementById('q-stake-step-1');
    const step2Tab = document.getElementById('q-stake-step-2');
    const pane1 = document.getElementById('q-stake-pane-1');
    const pane2 = document.getElementById('q-stake-pane-2');
    const nextBtn = document.getElementById('q-stake-next');
    const backBtn = document.getElementById('q-stake-back');
    const reviewError = document.getElementById('q-stake-bill-error');
    const paintSteps = () => {
      for (const [step, tab] of [[1, step1Tab], [2, step2Tab]]) {
        if (!tab) continue;
        const selected = activeStep === step;
        tab.classList.toggle('is-active', selected);
        tab.setAttribute?.('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
      }
      if (pane1) pane1.hidden = activeStep !== 1;
      if (pane2) pane2.hidden = activeStep !== 2;
      if (nextBtn) nextBtn.hidden = activeStep !== 1;
      if (backBtn) backBtn.hidden = activeStep !== 2;
      if (submitBtn) submitBtn.hidden = activeStep !== 2;
      syncPreview();
    };
    const goStep = (next) => {
      if (next === 2) {
        if (!calculator && !selectedCardSlots.length) {
          const message = cardsLoadError
            ? L('卡片读取失败，请重试', 'Could not load cards. Try again.')
            : cardsReady
              ? L('请选择至少 1 张冲关卡', 'Select at least 1 Quest Card')
              : L('正在读取冲关卡', 'Loading Quest Cards');
          showToast(message, 'amber');
          return;
        }
        const changed = sheetWallet !== store.state.user.address || sheetRoundId !== store.state.round.currentRound;
        if (changed) {
          showToast(L('钱包或轮次已变化，请重新选卡并核对', 'Wallet or round changed; select cards again'), 'amber');
          activeStep = 1;
          paintSteps();
          return;
        }
      }
      activeStep = next;
      paintSteps();
      const activeTab = next === 1 ? step1Tab : step2Tab;
      activeTab?.closest?.('.q-sheet-body')?.scrollTo?.({ top: 0 });
      activeTab?.focus?.({ preventScroll: true });
    };
    if (step1Tab) step1Tab.onclick = () => goStep(1);
    if (step2Tab) step2Tab.onclick = () => goStep(2);
    for (const tab of [step1Tab, step2Tab]) {
      if (!tab) continue;
      tab.onkeydown = (event) => {
        let step;
        switch (event.key) {
          case 'Home': step = 1; break;
          case 'End': step = 2; break;
          case 'ArrowLeft':
          case 'ArrowRight': step = activeStep === 1 ? 2 : 1; break;
          default: return;
        }
        event.preventDefault();
        goStep(step);
      };
    }
    if (nextBtn) nextBtn.onclick = () => goStep(2);
    if (backBtn) backBtn.onclick = () => goStep(1);

    const refreshLiveBalance = async () => {
      if (!isLive || !store.state.user.connected || !store.state.user.address || availRefreshing) return;
      const request = ++balanceRequest;
      const reqWallet = store.state.user.address;
      const reqRound = store.state.round.currentRound;
      availRefreshing = true;
      syncPreview();
      try {
        const pf = await fetchUserPortfolio(reqWallet, { fromRound: reqRound, toRound: reqRound, fresh: true });
        if (!inp?.isConnected || request !== balanceRequest || reqWallet !== store.state.user.address || reqRound !== store.state.round.currentRound) return;
        if (pf) local.portfolio = pf;
        const freshStr = String(pf?.a9BalanceRaw ?? '');
        if (/^\d+$/.test(freshStr)) {
          availRaw = BigInt(freshStr);
          const availEl = document.getElementById('q-stake-avail');
          if (availEl) availEl.textContent = formatRoundA9(availRaw.toString());
        }
      } catch (_) {
        showToast(L('余额刷新失败，请检查网络后重试', 'Failed to refresh balance; check network and retry'), 'error');
      } finally {
        if (request === balanceRequest) availRefreshing = false;
        if (inp && inp.isConnected) syncPreview();
      }
    };

    const renderSubmittedOrderBox = ({ intentId, amountA9Raw, wallet, roundId, verified = false }) => {
      if (!submittedBox?.isConnected || wallet !== store.state.user.address || roundId !== store.state.round.currentRound) return;
      submittedOrder = intentId;
      submittedBox.innerHTML = verified ? `
        <div class="q-notice blue" id="q-stake-verified-banner">
          ${qIcon('check', 16)}
          <div class="q-grow">
            <div>${L(`原单已核验上链（${formatRoundA9(amountA9Raw)}）`, `Original order verified on-chain (${formatRoundA9(amountA9Raw)})`)}</div>
            <div class="q-btn-row" style="margin-top:6px;">
              <button type="button" class="q-btn q-btn-ghost q-btn-sm q-grow" id="q-stake-goto-records">${L('查看记录 ›', 'View Records ›')}</button>
            </div>
          </div>
        </div>
      ` : `
        <div class="q-notice yellow" id="q-stake-reverify-banner" data-intent-id="${escapeHtml(intentId || '')}">
          ${qIcon('clock', 16)}
          <div class="q-grow">
            <div>${L(`交易已提交（${formatRoundA9(amountA9Raw)}），正在核验原单，请勿重复签名`, `Transaction submitted (${formatRoundA9(amountA9Raw)}). Verifying original order — do not re-sign.`)}</div>
            <div class="q-btn-row" style="margin-top:6px;">
              <button type="button" class="q-btn q-btn-ghost q-btn-sm q-grow" id="q-stake-reverify-btn">${L('再次核验原单', 'Verify Original Order')}</button>
              <button type="button" class="q-btn q-btn-ghost q-btn-sm q-grow" id="q-stake-goto-records">${L('查看记录 ›', 'View Records ›')}</button>
            </div>
          </div>
        </div>
      `;
      const recBtn = document.getElementById('q-stake-goto-records');
      if (recBtn) recBtn.onclick = () => { A9Haptic.light(); closeModal(); navigate('/records'); };
      const revBtn = document.getElementById('q-stake-reverify-btn');
      if (revBtn && intentId) {
        revBtn.onclick = async () => {
          revBtn.disabled = true;
          revBtn.textContent = L('核验中…', 'Verifying…');
          try {
            await verifyQuestCardStakeIntent({
              intentId,
              stakeTxHash: null,
              onchainStakeRaw: amountA9Raw,
              walletAddress: wallet,
            });
            A9Haptic.success();
            showToast(L('原单核验通过，冲关卡已核销', 'Original order verified; Quest Cards consumed'));
            renderSubmittedOrderBox({ intentId, amountA9Raw, wallet, roundId, verified: true });
            void loadAuxData();
            if (slotsCtrl) void slotsCtrl.reload({ roundId, resetSelection: true });
          } catch (err) {
            showToast(err?.message || L('链上仍在确认中，请稍后再次核验原单', 'Still confirming on-chain; verify again shortly'), 'amber');
            if (revBtn.isConnected) {
              revBtn.disabled = false;
              revBtn.textContent = L('再次核验原单', 'Verify Original Order');
            }
          }
        };
      }
    };

    const errEl = document.getElementById('q-stake-err');
    const submitBtn = document.getElementById('q-stake-submit');
    const winValEl = document.getElementById('q-oc-win-val');
    const winSubEl = document.getElementById('q-oc-win-sub');
    const loseValEl = document.getElementById('q-oc-lose-val');
    const loseSubEl = document.getElementById('q-oc-lose-sub');
    const summaryEl = document.getElementById('q-stake-summary');
    const phaseNoticeEl = document.getElementById('q-stake-phase-notice');
    const phaseTextEl = document.getElementById('q-stake-phase-text');
    const phaseBadgeEl = document.getElementById('q-stake-phase-badge');

    const syncPhaseUi = (nowFirst6h) => {
      activeFirst6h = Boolean(nowFirst6h);
      if (phaseNoticeEl) {
        phaseNoticeEl.className = `q-notice ${activeFirst6h ? 'red' : 'gray'}`;
      }
      if (phaseTextEl) phaseTextEl.textContent = stakeDeadlineText();
      if (phaseBadgeEl) {
        phaseBadgeEl.className = `q-chip ${activeFirst6h ? 'q-chip-red' : ''}`;
        phaseBadgeEl.textContent = activeFirst6h ? L('头矿 5% 止损', 'First 6H · 5%') : L('普通 10% 止损', 'Standard · 10%');
      }
    };

    const syncPreview = (fromSlider = false) => {
      const curPhase = deriveRoundUiState({ detail: store.state.round, serverNowMs: serverNowMs() });
      if (curPhase.stage === 'stake' && Boolean(curPhase.inFirst6h) !== activeFirst6h) {
        syncPhaseUi(curPhase.inFirst6h);
      }
      const addRaw = readAmount(inp?.value);
      const calc = calculateStakePreview({
        view: store.state.round,
        existingTicket: getCurrentRoundTicket(),
        addAmountRaw: addRaw ?? 0n,
        inFirst6h: activeFirst6h,
      });
      const bill = renderBillHtml(calc);
      const billCards = document.getElementById('q-stake-bill-cards');
      if (billCards) {
        if (calculator) {
          billCards.textContent = L('账单示例', 'Bill preview');
        } else {
          const chips = Object.values(QUEST_CARD_TIER_META).map((meta) => {
            const cards = selectedCardSlots.filter((card) => card.tier === meta.tier);
            if (!cards.length) return '';
            const serials = cards.map((card) => formatSerial(card.serialNo)).filter(Boolean).join(' · ');
            return `<span class="qc-selected-chip ${meta.cls}">${meta.tier} × ${cards.length}${serials ? ` · ${escapeHtml(serials)}` : ''}</span>`;
          }).join('');
          billCards.innerHTML = chips ? `<span>${L('所选冲关卡', 'Selected cards')}</span> ${chips}` : L('待选卡', 'Select cards');
        }
      }
      for (const [id, icon, label] of [
        ['q-oc-win-label', 'trophy', bill.hasExisting ? L('通关 · 合计', 'Pass · Combined') : L('通关预估奖金', 'Est. reward on pass')],
        ['q-oc-lose-label', 'shield', bill.hasExisting ? L('未通关 · 合计', 'Miss · Combined') : L('未通关', 'If the stage fails')],
      ]) {
        const title = document.getElementById(id);
        if (title) title.innerHTML = `${qIcon(icon, 14)} ${label}`;
      }
      const breakdownEl = document.getElementById('q-stake-breakdown');
      if (breakdownEl) breakdownEl.innerHTML = bill.breakdownHtml;
      if (slider) {
        const span = availRaw === null ? 0n : availRaw - minRaw;
        const raw = addRaw ?? minRaw;
        const position = span <= 0n || raw <= minRaw ? 0n : raw >= availRaw ? 1000n : (raw - minRaw) * 1000n / span;
        slider.disabled = span <= 0n;
        if (!fromSlider) slider.value = String(position);
        slider.style.setProperty('--q-slider-fill', `${Number(slider.value) / 10}%`);
        slider.setAttribute('aria-valuetext', formatRoundA9(addRaw));
      }
      if (winValEl) winValEl.textContent = bill.winValText;
      if (winSubEl) winSubEl.textContent = bill.winSubText;
      if (loseValEl) loseValEl.textContent = bill.loseValText;
      if (loseSubEl) loseSubEl.textContent = bill.loseSubText;
      if (summaryEl) summaryEl.innerHTML = bill.summaryRows;
      const rewardRowsEl = document.getElementById('q-stake-reward-rows');
      if (rewardRowsEl) rewardRowsEl.innerHTML = bill.rewardRows;
      let errMsg = '';
      if (cardsLoadError) {
        errMsg = L('冲关卡读取失败，请先重试读取', 'Card load failed; tap Retry above');
      } else if (addRaw === null && String(inp?.value || '').trim() !== '') {
        errMsg = L('请输入有效 A9 数量（最多 9 位小数）', 'Enter a valid A9 amount (max 9 decimals)');
      } else if (addRaw !== null && addRaw > 0n && addRaw < minRaw) {
        errMsg = L(`最低锁仓 ${PROTOCOL_SPECS.minStakeA9} A9`, `Minimum ${PROTOCOL_SPECS.minStakeA9} A9`);
      } else if (availRaw !== null && addRaw !== null && addRaw > availRaw) {
        errMsg = L(`还差 ${formatRoundA9((addRaw - availRaw).toString())}`, `Short by ${formatRoundA9((addRaw - availRaw).toString())}`);
      } else if (isLive && !calculator && availRaw === null && store.state.user.connected) {
        errMsg = L('余额未知，请先刷新余额', 'Balance unknown; refresh balance first');
      }
      if (errEl) errEl.textContent = errMsg;
      if (reviewError) {
        const visibleError = activeStep === 2 ? errMsg : '';
        reviewError.hidden = !visibleError;
        if (reviewError.textContent !== visibleError) reviewError.textContent = visibleError;
      }
      if (availUnknownEl) {
        if (isLive && !calculator && availRaw === null && store.state.user.connected) {
          availUnknownEl.innerHTML = `
            <div class="q-notice yellow" id="q-stake-avail-unknown-notice">
              ${qIcon('info', 16)}
              <div class="q-grow">
                <div>${L('当前 A9 可用余额未知，暂不可发起锁仓。', 'Your A9 available balance is currently unknown; locking is paused.')}</div>
                <div class="q-small" style="opacity:0.86;margin-top:2px;">${L('请点击“刷新余额”重新核验钱包持仓。', 'Tap Refresh Balance to re-verify your wallet balance.')}</div>
              </div>
              <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="q-stake-refresh-avail" ${availRefreshing ? 'disabled' : ''}>${availRefreshing ? L('刷新中…', 'Refreshing…') : L('刷新余额', 'Refresh Balance')}</button>
            </div>
          `;
          const refAvailBtn = document.getElementById('q-stake-refresh-avail');
          if (refAvailBtn) refAvailBtn.onclick = () => void refreshLiveBalance();
        } else {
          availUnknownEl.innerHTML = '';
        }
      }
      const zeroCtaEl = document.getElementById('q-stake-zero-cta');
      if (zeroCtaEl) {
        if (availRaw !== null && availRaw < minRaw) {
          zeroCtaEl.innerHTML = `<div class="q-zero-a9-cta"><span>${L('A9 不足 100，可先去宝箱补币', 'Need 100+ A9? Top up in Chest Mall')}</span><button type="button" class="q-btn q-btn-ghost q-btn-sm" id="q-goto-chest-topup">${L('去补币 ›', 'Top up ›')}</button></div>`;
          const topupBtn = document.getElementById('q-goto-chest-topup');
          if (topupBtn) topupBtn.onclick = () => { A9Haptic.light(); closeModal(); navigate('/market?from=stake'); };
        } else {
          zeroCtaEl.innerHTML = '';
        }
      }
      document.querySelectorAll('[data-q-chip]').forEach((btn) => {
        const isMax = btn.dataset?.qChipMax === '1';
        if (isMax && availRaw !== null) {
          btn.dataset.qChip = rawToPlainDecimal(availRaw);
        }
        const chipRaw = parseA9InputToRaw(btn.dataset?.qChip ?? '');
        const disabled = isMax
          ? (availRaw === null || availRaw < minRaw)
          : (availRaw !== null && chipRaw !== null && chipRaw > availRaw);
        btn.disabled = disabled;
        const active = !disabled && addRaw !== null && chipRaw !== null && addRaw === chipRaw;
        btn.classList?.toggle?.('is-active', active);
        btn.setAttribute?.('aria-pressed', active ? 'true' : 'false');
      });
      if (submitBtn) {
        const balanceBlocked = isLive && !calculator && availRaw === null && store.state.user.connected;
        submitBtn.disabled = activeStep !== 2 || !canFunds || !cardsReady || !selectionValid || submittedOrder || Boolean(cardsLoadError) || balanceBlocked || addRaw === null || addRaw < minRaw || (availRaw !== null && addRaw > availRaw) || pendingTxManager.isLocked('stake');
      }
    };

    const slotsHost = document.getElementById('qc-stake-slots-host');
    if (slotsHost) {
      slotsCtrl = mountStakeCardSlots(slotsHost, {
        inputEl: inp,
        roundId: sheetRoundId,
        preselectCardId,
        restoreCardIds,
        autoSelect: autoSelectCards,
        balanceRaw: availRaw?.toString() ?? null,
        navigate,
        onSlotsChanged: (res) => {
          selectionValid = res?.valid === true;
          selectedCardSlots = Array.isArray(res?.slots) ? res.slots : [];
          syncPreview();
        },
        onStateChanged: (st) => {
          cardsReady = st?.loaded === true;
          cardsLoadError = st?.loadError || null;
          document.querySelectorAll('[data-card-preset]').forEach((button) => { button.disabled = !cardsReady || Boolean(cardsLoadError); });
          syncPreview();
        },
      });
    }
    document.querySelectorAll('[data-card-preset]').forEach((button) => {
      button.onclick = () => {
        if (!slotsCtrl || !cardsReady || cardsLoadError) return;
        A9Haptic.light();
        if (button.dataset.cardPreset === 'all') slotsCtrl.selectAll();
        else slotsCtrl.selectAmount(Number(button.dataset.cardPreset));
      };
    });
    paintSteps();

    // 切换钱包或轮次时自动重新核验卡槽与余额
    const unsubscribeSheet = typeof store.subscribe === 'function' ? store.subscribe(() => {
      if (!inp || !inp.isConnected) {
        unsubscribeSheet();
        return;
      }
      const nextWallet = store.state.user.address || null;
      const nextRound = store.state.round.currentRound ?? null;
      if (nextWallet !== sheetWallet || nextRound !== sheetRoundId) {
        sheetWallet = nextWallet;
        sheetRoundId = nextRound;
        selectedCardSlots = [];
        selectionValid = false;
        cardsReady = false;
        submittedOrder = null;
        activeStep = 1;
        paintSteps();
        if (submittedBox) submittedBox.innerHTML = '';
        ++balanceRequest;
        availRefreshing = false;
        local.portfolio = null;
        availRaw = isLive ? null : readDemoAvailRaw();
        const availEl = document.getElementById('q-stake-avail');
        if (availEl) availEl.textContent = availRaw !== null ? formatRoundA9(availRaw.toString()) : L('余额未知', 'Unknown');
        showToast(L('检测到钱包或轮次切换，正在重新核验卡槽与余额…', 'Wallet or stage changed; re-verifying card slots and balance…'), 'info');
        if (slotsCtrl) void slotsCtrl.reload({ roundId: sheetRoundId, resetSelection: true });
        if (isLive && nextWallet) void refreshLiveBalance();
        else syncPreview();
      }
    }) : () => {};

    if (inp) {
      inp.oninput = () => syncPreview();
      inp.onblur = () => {
        const raw = readAmount(inp.value);
        if (raw !== null) inp.value = formatAmount(raw);
      };
    }
    if (slider) slider.oninput = () => {
      if (slider.disabled || !inp || availRaw === null) return;
      const step = BigInt(slider.value);
      const raw = minRaw + (availRaw - minRaw) * step / 1000n;
      inp.value = formatAmount(step === 1000n ? availRaw : raw / 1_000_000_000n * 1_000_000_000n);
      syncPreview(true);
    };
    document.querySelectorAll('[data-q-chip]').forEach((btn) => {
      btn.onclick = () => {
        if (btn.disabled) return;
        if (inp) inp.value = formatAmount(parseA9InputToRaw(btn.dataset.qChip));
        syncPreview();
      };
    });
    syncPreview();
    if (isLive && availRaw === null && u.connected && u.address) {
      void refreshLiveBalance();
    }

    if (submitBtn) {
      submitBtn.onclick = async () => {
        const submittedAmount = inp?.value ?? '';
        const addRaw = readAmount(submittedAmount);
        if (!canFunds || !cardsReady || !selectionValid || submittedOrder || cardsLoadError || addRaw === null || addRaw < minRaw) return;
        const livePhaseBefore = deriveRoundUiState({ detail: store.state.round, serverNowMs: serverNowMs() });
        if (livePhaseBefore.stage !== 'stake') {
          showToast(L('当前已离开锁仓期，无法提交锁仓', 'Locking window has closed'), 'amber');
          paint();
          return;
        }
        if (Boolean(livePhaseBefore.inFirst6h) !== activeFirst6h) {
          syncPhaseUi(livePhaseBefore.inFirst6h);
          syncPreview();
          showToast(L('头矿 6 小时窗口已结束，已更新为 10% 止损账单，请核对后再次确认', 'First 6H ended; updated to 10% stop-loss terms. Please review and confirm again.'), 'amber');
          return;
        }
        const snapshotFirst6h = activeFirst6h;
        const roundController = store.state.round.protocolConfig?.contracts?.roundController || '';
        const wallet = store.state.user.address;
        const roundId = store.state.round.currentRound;
        const range = { fromRound: roundId, toRound: roundId };
        let baseline = null;
        let userJettonWallet = '';
        let freshTicket = getCurrentRoundTicket();
        if (isLive) {
          const origSubmitHtml = submitBtn.innerHTML;
          submitBtn.disabled = true;
          submitBtn.innerHTML = `${qIcon('lock', 18)} ${L('正在核验余额…', 'Checking balance…')}`;
          try {
            // A1: 签发前必须绕过 8s 短缓存，读取链上最新余额与票据（决定账单与签发）。
            const portfolio = await fetchUserPortfolio(wallet, { ...range, fresh: true });
            local.portfolio = portfolio;
            baseline = stakeTicketAmount(portfolio, roundId);
            userJettonWallet = portfolio?.jettonWallet || '';
            freshTicket = Array.isArray(portfolio?.tickets) ? (portfolio.tickets.find((t) => finiteOrNull(t.roundId) === finiteOrNull(roundId) && !t.exited) || null) : null;
            if (baseline === null || !userJettonWallet) throw new Error(L('票据或钱包信息待同步，请重试', 'Ticket or wallet unavailable. Please retry.'));
            const freshAvailStr = String(portfolio?.a9BalanceRaw ?? '');
            const availEl = document.getElementById('q-stake-avail');
            if (!/^\d+$/.test(freshAvailStr)) {
              availRaw = null;
              if (availEl) availEl.textContent = L('余额未知', 'Unknown');
              throw new Error(L('可用余额待同步，请重试', 'Available balance unavailable. Please retry.'));
            }
            availRaw = BigInt(freshAvailStr);
            if (availEl) availEl.textContent = formatRoundA9(availRaw.toString());
            if (addRaw > availRaw) {
              throw new Error(L(`还差 ${formatRoundA9((addRaw - availRaw).toString())}`, `Short by ${formatRoundA9((addRaw - availRaw).toString())}`));
            }
          } catch (error) {
            showToast(error.message, 'error');
            submitBtn.innerHTML = origSubmitHtml;
            syncPreview();
            return;
          }
          submitBtn.innerHTML = origSubmitHtml;
        }
        const confirmCalc = calculateStakePreview({
          view: store.state.round,
          existingTicket: freshTicket,
          addAmountRaw: addRaw,
          inFirst6h: snapshotFirst6h,
        });
        const hasEx = BigInt(confirmCalc.existing.principalRaw) > 0n;
        const estRewardText = hasEx
          ? (confirmCalc.combined.winRewardRaw !== null ? formatEstimatedA9(confirmCalc.combined.winRewardRaw) : '—')
          : (confirmCalc.addition.newShareRewardRaw !== null ? formatEstimatedA9(confirmCalc.addition.newShareRewardRaw) : '—');
        const failRefText = formatRoundA9(hasEx ? confirmCalc.combined.failRefundRaw : confirmCalc.addition.failRefundRaw);
        const failBurnText = formatRoundA9(hasEx ? confirmCalc.combined.failBurnRaw : confirmCalc.addition.failBurnRaw);
        const exitRefText = formatRoundA9(hasEx ? confirmCalc.combined.earlyExitRefundRaw : confirmCalc.addition.earlyExitRefundRaw);
        let confirmDismissReason = null;
        const confirmNote = hasEx
          ? L(
              `已有 ${formatRoundA9(confirmCalc.existing.principalRaw)} · 未通关退 ${formatRoundA9(confirmCalc.existing.failRefundRaw)} / 销毁 ${formatRoundA9(confirmCalc.existing.failBurnRaw)}\n新增 ${formatRoundA9(confirmCalc.addition.principalRaw)} · ${snapshotFirst6h ? '头矿 5% 止损' : '普通 10% 止损'} · 未通关退 ${formatRoundA9(confirmCalc.addition.failRefundRaw)} / 销毁 ${formatRoundA9(confirmCalc.addition.failBurnRaw)}\n合计 ${formatRoundA9(confirmCalc.combined.principalRaw)} · 未通关退 ${failRefText} / 销毁 ${failBurnText}\n通关预估奖金 ${estRewardText} · 以结算为准\n提前解押退 ${exitRefText}`,
              `Existing ${formatRoundA9(confirmCalc.existing.principalRaw)} · miss: ${formatRoundA9(confirmCalc.existing.failRefundRaw)} returned / ${formatRoundA9(confirmCalc.existing.failBurnRaw)} burned\nNew ${formatRoundA9(confirmCalc.addition.principalRaw)} · ${snapshotFirst6h ? 'First 6H 5% stop-loss' : 'Standard 10% stop-loss'} · miss: ${formatRoundA9(confirmCalc.addition.failRefundRaw)} returned / ${formatRoundA9(confirmCalc.addition.failBurnRaw)} burned\nTotal ${formatRoundA9(confirmCalc.combined.principalRaw)} · miss: ${failRefText} returned / ${failBurnText} burned\nEstimated pass reward ${estRewardText} · final amount at settlement\nEarly exit returns ${exitRefText}`
            )
          : L(
              `${snapshotFirst6h ? '头矿 6 小时 · 5% 止损' : '普通时段 · 10% 止损'}\n通关预估奖金 ${estRewardText} · 以结算为准\n未通关退 ${failRefText} / 销毁 ${failBurnText}\n提前解押退 ${exitRefText}`,
              `${snapshotFirst6h ? 'First 6H · 5% stop-loss' : 'Standard · 10% stop-loss'}\nEstimated pass reward ${estRewardText} · final amount at settlement\nMiss: ${failRefText} returned / ${failBurnText} burned\nEarly exit returns ${exitRefText}`
            );
        const accepted = await tonConnect.confirmBeforeSign({
          title: L(`确认锁仓第 ${roundId ?? '—'} 关`, `Confirm Stage ${roundId ?? '—'} Lock`),
          contractLabel: 'RoundController',
          targetAddress: roundController || (isLive ? '' : 'EQD_DEMO_ROUND_CONTROLLER'),
          principalText: formatRoundA9(confirmCalc.addition.principalRaw),
          gasText: `${PROTOCOL_SPECS.stakeGasGram.toFixed(2)} GRAM`,
          totalText: `${formatRoundA9(confirmCalc.addition.principalRaw)} + ${PROTOCOL_SPECS.stakeGasGram.toFixed(2)} GRAM`,
          note: confirmNote,
          insufficientReason: !store.fundsEnabled
            ? LIVE_READONLY_REASON
            : (isLive && (!roundController || !userJettonWallet)
              ? L('缺少 A9 JettonWallet 或 RoundController 合约地址，请刷新持仓后重试', 'Missing JettonWallet or RoundController address; refresh and retry')
              : ''),
          onDismiss: (reason) => { confirmDismissReason = reason; },
        });
        if (!accepted) {
          const modalRoot = typeof document !== 'undefined' ? document.getElementById('modal-root') : null;
          const modalOpen = Boolean(modalRoot && modalRoot.classList && !modalRoot.classList.contains('hidden'));
          const stayedInDrawer = Boolean(modalOpen && document.getElementById('q-sheet-track'));
          const sameContext = seq === stageViewSeq && root.isConnected && wallet === store.state.user.address && roundId === store.state.round.currentRound;
          if (confirmDismissReason === 'user_cancel' && sameContext) {
            const cancelPhase = deriveRoundUiState({ detail: store.state.round, serverNowMs: serverNowMs() });
            if (cancelPhase.stage === 'stake') {
              if (stayedInDrawer) {
                if (Boolean(cancelPhase.inFirst6h) !== snapshotFirst6h) {
                  syncPhaseUi(cancelPhase.inFirst6h);
                  showToast(L('头矿 6 小时窗口已结束，已为你保留输入并更新为 10% 止损账单', 'First 6H ended; kept your input and updated to 10% stop-loss bill'), 'amber');
                }
                syncPreview();
              } else if (!modalOpen) {
                openStakePreviewSheet(cancelPhase, submittedAmount, { restoreCardIds: selectedCardSlots.map((card) => card.cardId) });
                if (Boolean(cancelPhase.inFirst6h) !== snapshotFirst6h) {
                  showToast(L('头矿 6 小时窗口已结束，已为你保留输入并更新为 10% 止损账单', 'First 6H ended; kept your input and updated to 10% stop-loss bill'), 'amber');
                }
              }
            }
          } else {
            syncPreview();
          }
          return;
        }

        // 最终确认后，Demo 与 Live 统一按当前服务端时间、钱包、轮次和在途锁重新复核
        if (wallet !== store.state.user.address || roundId !== store.state.round.currentRound || pendingTxManager.isLocked()) {
          showToast(L('钱包、轮次或交易状态已变更，请重新确认', 'Wallet, round, or tx state changed. Please confirm again.'), 'amber');
          syncPreview();
          return;
        }
        const postRound = store.state.round;
        const postPhase = deriveRoundUiState({ detail: postRound, serverNowMs: serverNowMs() });
        if (postPhase.stage !== 'stake') {
          showToast(L('当前已离开锁仓期，操作已取消', 'Locking window has closed; action cancelled.'), 'amber');
          paint();
          return;
        }
        if (Boolean(postPhase.inFirst6h) !== snapshotFirst6h) {
          if (!isLive) store.state.round.inFirst6h = Boolean(postPhase.inFirst6h);
          openStakePreviewSheet(postPhase, submittedAmount, { restoreCardIds: selectedCardSlots.map((card) => card.cardId) });
          showToast(L('头矿 6 小时窗口已结束，已切换为普通仓（10% 止损），请核对新账单后重新确认', 'First 6H ended; switched to Standard (10% stop-loss). Review the updated bill and confirm again.'), 'amber');
          return;
        }

        if (!isLive) {
          let cert;
          try {
            cert = store.stakeTon(rawToPlainDecimal(addRaw), {
              inFirst6h: snapshotFirst6h, amountRaw: addRaw.toString(),
              cardIds: selectedCardSlots.map((card) => card.cardId),
            });
          } catch (error) {
            showToast(error.message, 'amber');
            if (slotsCtrl) void slotsCtrl.reload({ roundId, resetSelection: true });
            return;
          }
          if (cert) {
            A9Haptic.success();
            A9Audio.confirm();
            showToast(L(`[演示模式] 已锁仓 ${formatRoundA9(addRaw.toString())}，可在「记录」查看流水`, `[Demo] Locked ${formatRoundA9(addRaw.toString())}; view in Records`));
            void loadAuxData();
            paint();
          }
          return;
        }

        let createdIntentId = null;
        let txSubmitted = false;
        let signingStarted = false;
        try {
          const amountA9Raw = addRaw.toString();
          if (!postRound.stakingEnabled || postRound.stale || postRound.detailStale || postRound.detailLoading) {
            throw new Error(L('锁仓条件已更新，请刷新后确认', 'Lock conditions changed. Refresh and confirm again.'));
          }
          // A1 退修：确认后、调用钱包发送前再次新鲜读取最新余额与票据，余额不足/未知/状态变更/请求失败一律阻止发送（0 次调用）。
          let postPortfolio;
          try {
            postPortfolio = await fetchUserPortfolio(wallet, { ...range, fresh: true });
          } catch (_) {
            throw new Error(L('发送前核验余额与票据失败，已取消发起锁仓', 'Failed to re-verify balance and ticket before signing; lock cancelled.'));
          }
          if (wallet !== store.state.user.address || roundId !== store.state.round.currentRound || pendingTxManager.isLocked()) {
            throw new Error(L('钱包、轮次或交易状态已变更，请重新确认', 'Wallet, round, or tx state changed. Please confirm again.'));
          }
          const recheckPhase = deriveRoundUiState({ detail: store.state.round, serverNowMs: serverNowMs() });
          if (recheckPhase.stage !== 'stake' || Boolean(recheckPhase.inFirst6h) !== snapshotFirst6h) {
            throw new Error(L('锁仓窗口已变化，请重新核对账单后确认', 'Lock window changed; review the updated bill and confirm again.'));
          }
          if (!postPortfolio) {
            throw new Error(L('最新持仓数据不可用，已取消发起锁仓', 'Latest portfolio unavailable; lock cancelled.'));
          }
          local.portfolio = postPortfolio;
          if ((postPortfolio.tickets || []).some((ticket) => Number(ticket.roundId) === Number(roundId))) {
            throw new Error(L('本轮已参与，不可追加或再次锁仓', 'Already entered this round; no additional entry allowed'));
          }
          const postAvailStr = String(postPortfolio.a9BalanceRaw ?? '');
          const availElPost = document.getElementById('q-stake-avail');
          if (postPortfolio.balanceAvailable === false || !/^\d+$/.test(postAvailStr)) {
            availRaw = null;
            if (availElPost) availElPost.textContent = L('余额未知', 'Unknown');
            syncPreview();
            throw new Error(L('最新可用余额未知，已取消发起锁仓', 'Latest available balance unknown; lock cancelled.'));
          }
          const postAvailRaw = BigInt(postAvailStr);
          availRaw = postAvailRaw;
          if (availElPost) availElPost.textContent = formatRoundA9(postAvailRaw.toString());
          if (addRaw > postAvailRaw) {
            syncPreview();
            throw new Error(L(`最新可用余额不足（当前可用 ${formatRoundA9(postAvailRaw.toString())}），已取消发起锁仓`, `Insufficient latest A9 balance (${formatRoundA9(postAvailRaw.toString())} available); lock cancelled.`));
          }
          const postBaseline = stakeTicketAmount(postPortfolio, roundId);
          const postJettonWallet = postPortfolio.jettonWallet || '';
          if (postBaseline === null || !postJettonWallet || postBaseline !== baseline) {
            syncPreview();
            throw new Error(L('持仓票据或钱包信息已变化，请刷新后重新确认', 'Ticket or wallet state changed; refresh and confirm again.'));
          }
          userJettonWallet = postJettonWallet;
          const cardIdsToLock = selectedCardSlots.map((card) => card?.cardId).filter(Boolean);
          if (!store.state.round?.protocolConfig?.questCards?.stakeEnabled || cardIdsToLock.length < 1 || cardIdsToLock.length > 3) {
            throw new Error(L('选好 1–3 张可用冲关卡后再锁仓', 'Select 1–3 available Quest Cards before locking.'));
          }
          const intentRes = await createQuestCardStakeIntent({ roundId, cardIds: cardIdsToLock, walletAddress: wallet });
          createdIntentId = intentRes?.intentId || null;
          if (!createdIntentId || BigInt(intentRes.requiredStakeA9Raw ?? '0') !== BigInt(amountA9Raw)) {
            if (createdIntentId) {
              await cancelQuestCardStakeIntent(createdIntentId).catch(() => {});
              createdIntentId = null;
            }
            throw new Error(L('锁仓金额与冲关卡不一致，请重新选卡', 'The lock amount does not match the selected cards.'));
          }
          const signing = await prepareQuestCardStakeSigning(createdIntentId, wallet);
          signingStarted = true;
          const walletResult = await tonConnect.sendV15StakeA9({
            userJettonWallet,
            roundController,
            userAddress: wallet,
            amountA9Raw,
            roundId,
            queryId: BigInt(intentRes.stakeQueryId),
            expiresAt: signing.expiresAt,
          });
          txSubmitted = true;
          A9Haptic.success();
          renderSubmittedOrderBox({ intentId: createdIntentId, amountA9Raw, wallet, roundId, verified: false });
          const tx = pendingTxManager.start({ txId: walletResult?.pendingTxId,
            kind: 'stake',
            title: `第 ${roundId ?? '—'} 关锁仓`,
            titleEn: `Stage ${roundId ?? '—'} Lock`,
            amountText: formatRoundA9(amountA9Raw),
            explorerAddress: roundController,
            targetRoute: '/round',
          });
          pendingTxManager.pollUntilConfirmed({
            txId: tx?.id,
            checkFn: async () => {
              // A1: 链上确认轮询必须读最新链上状态，禁止命中 8s 浏览缓存。
              const pf = await fetchUserPortfolio(wallet, { ...range, fresh: true });
              if (stakeTicketAmount(pf, roundId) === baseline + BigInt(amountA9Raw)) {
                local.portfolio = pf;
                return { confirmed: true, detail: '锁仓已链上确认，票据已生效。', detailEn: 'Lock confirmed on-chain.' };
              }
              return false;
            },
            onConfirmed: async () => {
              if (createdIntentId) {
                try {
                  await verifyQuestCardStakeIntent({
                    intentId: createdIntentId,
                    stakeTxHash: null,
                    onchainStakeRaw: amountA9Raw,
                    walletAddress: wallet,
                  });
                  renderSubmittedOrderBox({ intentId: createdIntentId, amountA9Raw, wallet, roundId, verified: true });
                } catch (_) {
                  // 核销网络瞬态失败时，保留原单核验按钮支持再次核验
                }
              }
              showToast(L('锁仓已确认上链！', 'Lock confirmed on-chain!'));
              void loadAuxData();
              paint();
            },
          });
          showToast(L('锁仓交易已提交，正在核验链上回执…', 'Lock transaction sent, awaiting finality…'));
        } catch (e) {
          A9Haptic.error();
          if (createdIntentId && !txSubmitted) {
            if (!signingStarted || e?.code === 'USER_REJECTED') {
              try {
                await cancelQuestCardStakeIntent(createdIntentId);
                showToast(e?.code === 'USER_REJECTED'
                  ? L('已取消签名并释放冲关卡槽，可继续调整选卡', 'Signature cancelled and card slots released')
                  : (e?.message || L('发起锁仓失败，请重试', 'Lock request failed; retry')), 'amber');
              } catch {
                showToast(L('释放状态待核验，请刷新原单', 'Release pending verification; refresh original order'), 'amber');
              }
            } else {
              activeStep = 1;
              paintSteps();
              renderSubmittedOrderBox({ intentId: createdIntentId, amountA9Raw: addRaw.toString(), wallet, roundId });
              showToast(L('钱包响应中断，已回到选卡页，请核验原单', 'Wallet response interrupted; back to card step. Verify the original order'), 'amber');
            }
            if (slotsCtrl) void slotsCtrl.reload({ roundId, resetSelection: false });
          } else {
            showToast(e?.message || L('发起锁仓失败，请重试', 'Lock transaction failed'), 'error');
          }
          if (submitBtn.isConnected) syncPreview();
        }
      };
    }
  };

  function quoteEarlyExit(ticket, r) {
    const calc = calculateStakePreview({ view: r, existingTicket: ticket, addAmountRaw: 0n, inFirst6h: false });
    const principalRaw = calc.existing.principalRaw;
    const refundRaw = /^\d+$/.test(String(ticket.earlyExitRefundRaw ?? '')) && BigInt(ticket.earlyExitRefundRaw) > 0n
      ? String(ticket.earlyExitRefundRaw)
      : calc.existing.earlyExitRefundRaw;
    const burnRaw = /^\d+$/.test(String(ticket.earlyExitBurnRaw ?? '')) && BigInt(ticket.earlyExitBurnRaw) > 0n
      ? String(ticket.earlyExitBurnRaw)
      : calc.existing.earlyExitBurnRaw;
    const consistent = String(ticket.amountRaw) === principalRaw &&
      refundRaw === calc.existing.earlyExitRefundRaw && burnRaw === calc.existing.earlyExitBurnRaw;
    return { calc, principalRaw, refundRaw, burnRaw, consistent };
  }

  const openEarlyExitSheet = (ticket) => {
    if (!ticket?.ticketAddress) return;
    const r = store.state.round;
    const wallet = store.state.user.address;
    // A1: 操作前核验——弹层打开即发起一次新鲜票据读取（绕过 8s 浏览缓存）。
    // 若票据已转待确认/退出/无权限，立即撤销入口并提示；真正签发前在 confirm 里再次核验。
    if (isLive && wallet) {
      void fetchUserPortfolio(wallet, { fromRound: ticket.roundId, toRound: ticket.roundId, fresh: true })
        .then((pf) => {
          const freshOne = pf?.ticketsAvailable === true && Array.isArray(pf.tickets)
            ? pf.tickets.find(t => t.ticketAddress === ticket.ticketAddress && finiteOrNull(t.roundId) === finiteOrNull(ticket.roundId))
            : null;
          if (!freshOne || freshOne.canEarlyExit !== true || freshOne.pending || freshOne.exited) {
            showToast(L('票据状态已变化，已取消提前解押', 'Ticket state changed; early exit cancelled.'), 'amber');
            closeModal();
            void loadAuxData();
          }
        })
        .catch(() => {});
    }
    const { calc, principalRaw, refundRaw, burnRaw, consistent } = quoteEarlyExit(ticket, r);
    if (!consistent) {
      showToast(L('票据金额尚未同步，请刷新仓位再试', 'Ticket amounts are out of sync. Refresh your position and try again.'), 'amber');
      void loadAuxData();
      return;
    }
    const winRewardRaw = calc.existing.winRewardRaw;
    const missRefundRaw = calc.existing.failRefundRaw;
    const missBurnRaw = calc.existing.failBurnRaw;
    const extraSavedRaw = BigInt(missRefundRaw) > BigInt(refundRaw) ? (BigInt(missRefundRaw) - BigInt(refundRaw)).toString() : '0';
    const hasPrincipal = BigInt(principalRaw) > 0n;
    const canFunds = store.fundsEnabled && ticket.canEarlyExit !== false;

    openQuestSheet(
      L('提前解押（仅限 24 小时锁仓期）', 'Early Exit (24H Lock Window Only)'),
      `
        <div class="q-notice yellow" style="margin-bottom:12px;">
          ${qIcon('info', 16)}
          <span>${L('封盘进入 12 小时冲价后合约自动禁止提前解押；提前解押扣除 15% 永久销毁且不可撤销。', 'Contract blocks early exit once 12H push begins; 15% burn is permanent.')}</span>
        </div>
        <div class="q-kv"><span>${L('当前锁仓本金', 'Locked Principal')}</span><b class="q-num">${escapeHtml(formatRoundA9(principalRaw))}</b></div>
        <div class="q-kv"><span>${L('退回 85% 本金', '85% Refund')}</span><b class="q-num green">${escapeHtml(formatRoundA9(refundRaw))}</b></div>
        <div class="q-kv"><span>${L('扣除 15% 销毁', '15% Burned')}</span><b class="q-num red">${escapeHtml(formatRoundA9(burnRaw))}</b></div>
        <div class="q-kv"><span>${L('预付网络费', 'Attached Gas')}</span><b class="q-num">${PROTOCOL_SPECS.dualClaimGasGram.toFixed(2)} GRAM</b></div>
        ${hasPrincipal ? `
          <div class="q-sec-t" style="margin-top:12px;">${L('坚持到结算会怎样', 'If You Hold Until Settlement')}</div>
          <div class="q-ocs" style="margin-top:6px;">
            <div class="q-oc q-oc-win">
              <small>${qIcon('trophy', 14)} ${L('若达标（≥ 8/12）', 'If Passed (≥ 8/12)')}</small>
              <b class="q-num">${winRewardRaw !== null ? escapeHtml(formatEstimatedA9(winRewardRaw, { gain: true })) : '—'}</b>
              <span>${L(`本金 ${formatRoundA9(principalRaw)} 全退（按当前全轮锁仓估算）`, `100% principal (${formatRoundA9(principalRaw)}) back`)}</span>
            </div>
            <div class="q-oc q-oc-lose">
              <small>${qIcon('shield', 14)} ${L('若未达标', 'If Missed')}</small>
              <b class="q-num">${L(`退 ${escapeHtml(formatEstimatedA9(missRefundRaw))}`, `Refund ${escapeHtml(formatEstimatedA9(missRefundRaw))}`)}</b>
              <span>${BigInt(extraSavedRaw) > 0n
                ? L(`仍比提前解押多保 ${escapeHtml(formatEstimatedA9(extraSavedRaw))}（止损烧 ${escapeHtml(formatEstimatedA9(missBurnRaw))}）`, `Preserves ${escapeHtml(formatEstimatedA9(extraSavedRaw))} more than early exit (burn ${escapeHtml(formatEstimatedA9(missBurnRaw))})`)
                : L(`止损 ${escapeHtml(formatEstimatedA9(missBurnRaw))} 销毁`, `Stop-loss ${escapeHtml(formatEstimatedA9(missBurnRaw))} burned`)}</span>
            </div>
          </div>
        ` : ''}
      `,
      {
        footHtml: `
          <div class="q-btn-row">
            <button class="q-btn q-btn-ghost q-grow" id="q-exit-cancel" type="button">${L('再想想', 'Cancel')}</button>
            <button class="q-btn q-btn-outline-red q-grow" id="q-exit-confirm" type="button" ${!canFunds ? 'disabled' : ''}>${L('确认解押', 'Confirm Exit')}</button>
          </div>
        `,
      }
    );

    const cancelBtn = document.getElementById('q-exit-cancel');
    if (cancelBtn) cancelBtn.onclick = () => closeModal();
    let exiting = false;
    const confirmBtn = document.getElementById('q-exit-confirm');
    if (confirmBtn) {
      confirmBtn.onclick = async () => {
        if (exiting || pendingTxManager.isLocked() || ticket.canEarlyExit === false) return;
        exiting = true;
        const origConfirmText = confirmBtn.textContent;
        confirmBtn.disabled = true;
        confirmBtn.textContent = L('正在核验票据…', 'Verifying ticket…');
        const origRoundId = finiteOrNull(ticket.roundId);
        const origTicketAddr = ticket.ticketAddress;
        try {
          const ok = await tonConnect.confirmBeforeSign({
            title: L('确认提前解押', 'Confirm Early Exit'),
            contractLabel: 'Round Ticket',
            targetAddress: origTicketAddr,
            principalText: `${formatRoundA9(refundRaw)}（${L('销毁', 'Burn')} ${formatRoundA9(burnRaw)}）`,
            gasText: `${PROTOCOL_SPECS.dualClaimGasGram.toFixed(2)} GRAM`,
            totalText: `${PROTOCOL_SPECS.dualClaimGasGram.toFixed(2)} GRAM`,
            insufficientReason: !store.fundsEnabled ? LIVE_READONLY_REASON : '',
          });
          if (!ok || wallet !== store.state.user.address || pendingTxManager.isLocked() ||
              finiteOrNull(store.state.round.currentRound) !== origRoundId ||
              deriveRoundUiState({ detail: store.state.round, serverNowMs: serverNowMs() }).stage !== 'stake') {
            if (ok) showToast(L('轮次、钱包或交易状态已变更，已取消提前解押', 'Round, wallet, or lock state changed; early exit cancelled.'), 'amber');
            return;
          }
          let freshTicket;
          if (isLive) {
            // A1: 签发前重新核验票据权限与状态，绕过 8s 浏览缓存防止旧票据放行。
            const pf = await fetchUserPortfolio(wallet, { fromRound: origRoundId, toRound: origRoundId, fresh: true });
            freshTicket = pf?.ticketsAvailable === true && Array.isArray(pf.tickets)
              ? pf.tickets.find(t => t.ticketAddress === origTicketAddr && finiteOrNull(t.roundId) === origRoundId)
              : null;
          } else {
            freshTicket = getCurrentRoundTicket();
          }
          if (wallet !== store.state.user.address || pendingTxManager.isLocked() ||
              finiteOrNull(store.state.round.currentRound) !== origRoundId ||
              deriveRoundUiState({ detail: store.state.round, serverNowMs: serverNowMs() }).stage !== 'stake' ||
              !freshTicket || freshTicket.ticketAddress !== origTicketAddr || finiteOrNull(freshTicket.roundId) !== origRoundId ||
              freshTicket.canEarlyExit !== true || freshTicket.pending || freshTicket.exited ||
              !(/^\d+$/.test(String(freshTicket.amountRaw ?? '')) && BigInt(freshTicket.amountRaw) > 0n)) {
            showToast(L('票据权限或轮次状态已变更，已拦截提前解押', 'Ticket permission or round state changed; early exit blocked.'), 'amber');
            void loadAuxData();
            return;
          }
          const updated = quoteEarlyExit(freshTicket, store.state.round);
          if (!updated.consistent || updated.principalRaw !== principalRaw || updated.refundRaw !== refundRaw || updated.burnRaw !== burnRaw) {
            openEarlyExitSheet(freshTicket);
            showToast(L('仓位金额已变化，请核对新的解押账单', 'Position changed. Review the updated early exit amounts.'), 'amber');
            return;
          }
          if (!isLive) {
            const refund = (await loadDemoModule()).demoEarlyExit(store.state, origRoundId);
            if (refund === null) return;
            store.notify();
            showToast(L('[演示模式] 已模拟完成提前解押', '[Demo] Simulated Early Exit completed'));
            paint();
            return;
          }
          const walletResult = await tonConnect.sendV17TicketEarlyExit(origTicketAddr);
          A9Haptic.success();
          const tx = pendingTxManager.start({ txId: walletResult?.pendingTxId,
            kind: 'early_exit',
            title: `第 ${ticket.roundId ?? '—'} 关提前解押`,
            titleEn: `Stage ${ticket.roundId ?? '—'} Early Exit`,
            amountText: formatRoundA9(refundRaw),
            explorerAddress: ticket.ticketAddress,
            targetRoute: '/round',
          });
          void pendingTxManager.pollUntilConfirmed({
            txId: tx.id,
            checkFn: async () => {
              // A1: 提前解押链上确认轮询读最新链上状态。
              const pf = await fetchUserPortfolio(wallet, { fromRound: ticket.roundId, toRound: ticket.roundId, fresh: true });
              if (pf?.ticketsAvailable !== true || !Array.isArray(pf.tickets)) return false;
              const after = pf.tickets.find(t => t.ticketAddress === ticket.ticketAddress);
              return after ? after.exited === true && !after.pending : BigInt(ticket.amountRaw) > 0n;
            },
            onConfirmed: () => { if (root.isConnected) void loadAuxData(); },
          });
          showToast(L('提前解押交易已提交，正在核验链上确认…', 'Early Exit sent, awaiting finality…'));
          void loadAuxData();
        } catch (e) {
          A9Haptic.error();
          showToast(e?.message || L('发起提前解押失败', 'Early Exit failed'), 'error');
        } finally {
          exiting = false;
          if (confirmBtn.isConnected) {
            confirmBtn.textContent = origConfirmText;
            confirmBtn.disabled = !store.fundsEnabled || ticket.canEarlyExit === false;
          }
        }
      };
    }
  };

  const goToCurrentRound = () => {
    A9Haptic.light();
    historicalRoundLoader.cancel();
    try {
      if (typeof window !== 'undefined' && window.history?.pushState) {
        const url = new URL(window.location.href);
        if (url.searchParams.has('startapp')) {
          url.searchParams.delete('startapp');
          window.history.pushState(null, '', `${url.pathname}${url.search}#/round`);
        }
      }
    } catch (_) {}
    navigate('/round');
  };

  const isHistoricalTarget = () => {
    const curId = finiteOrNull(store.state.round?.currentRound);
    return Boolean(local.dlRoundId !== null && (curId === null || local.dlRoundId !== curId));
  };

  const loadHistoricalReport = async (fresh = false) => {
    if (!isHistoricalTarget()) {
      local.historyState = 'idle';
      local.historyReport = null;
      return;
    }
    const targetId = local.dlRoundId;
    local.historyState = 'loading';
    paint();
    const res = await historicalRoundLoader.load(targetId, {
      fresh,
      protocolConfig: store.state.round?.protocolConfig,
      currentRoundId: finiteOrNull(store.state.round?.currentRound),
      rounds: store.state.round?.rounds,
    });
    if (res.ignored || seq !== stageViewSeq || !root.isConnected) return;
    local.historyReport = res.result;
    local.historyState = res.result?.status || 'error';
    paint();
  };

  const renderHistoricalReportView = () => {
    const curRoundId = finiteOrNull(store.state.round?.currentRound);
    const reqId = local.dlRoundId;
    const curBtnLabel = curRoundId !== null
      ? L(`查看当前关（第 ${curRoundId} 关）`, `View Current Stage (Stage ${curRoundId})`)
      : L('查看当前关', 'View Current Stage');

    if (local.historyState === 'loading') {
      root.innerHTML = `
        <div class="q-view" id="quest-stage-view" data-report-mode="historical" data-requested-round="${escapeHtml(String(reqId))}" data-history-status="loading">
          <section class="q-hero q-hero--ink">
            <div class="q-hero-top">
              <span class="q-cart-tag">${L(`第 ${pad2(reqId)} 关 · 战报`, `STAGE ${pad2(reqId)} · REPORT`)}</span>
              <span class="q-phase-pill">${L('读取中…', 'Loading…')}</span>
            </div>
            <div class="q-hero-label">${L(`正在读取第 ${reqId} 关历史战报…`, `Loading Stage ${reqId} report…`)}</div>
            <div class="q-hero-ctas">
              <button class="q-btn q-btn-white q-btn-block" id="q-view-current-round" type="button">${qIcon('chevR', 16)} ${escapeHtml(curBtnLabel)}</button>
            </div>
          </section>
        </div>
      `;
      const curBtn = root.querySelector('#q-view-current-round');
      if (curBtn) curBtn.onclick = goToCurrentRound;
      return;
    }

    const rep = local.historyReport;
    if (!rep || !rep.ok || !rep.view) {
      const st = rep?.status || 'error';
      const errors = {
        not_found: [
          L(`未找到第 ${reqId} 关战报`, `Stage ${reqId} report not found`),
          L('请核对分享链接中的关卡编号，或查看当前关。', 'Check the stage number in the shared link or open the current stage.'),
        ],
        round_mismatch: [
          L(`第 ${reqId} 关战报尚未核实`, `Stage ${reqId} report could not be verified`),
          L('收到的记录属于其他关卡，请重新读取本关战报。', 'The record belongs to a different stage. Try loading this report again.'),
        ],
        invalid_id: [
          L('关卡编号无效', 'Invalid stage number'),
          L('请重新打开完整的分享链接，或查看当前关。', 'Open the full shared link or go to the current stage.'),
        ],
        error: [
          L(`第 ${reqId} 关战报暂不可用`, `Stage ${reqId} report is unavailable`),
          L('稍后可重新读取这份战报。', 'Try loading this report again in a moment.'),
        ],
      };
      const [title, description] = errors[st] || errors.error;
      const retryable = st === 'error' || st === 'round_mismatch';
      root.innerHTML = `
        <div class="q-view" id="quest-stage-view" data-report-mode="historical" data-requested-round="${escapeHtml(String(reqId))}" data-returned-round="${escapeHtml(String(rep?.returnedRoundId ?? ''))}" data-current-round="${escapeHtml(String(curRoundId ?? ''))}" data-history-status="${escapeHtml(st)}">
          <section class="q-card" id="q-history-report-error">
            <div class="q-card-h"><h3>${qIcon('info', 18)} ${escapeHtml(title)}</h3></div>
            <p class="q-report-meta" role="status">${escapeHtml(description)}</p>
            <div class="q-btn-row q-report-actions">
              ${retryable ? `<button class="q-btn q-btn-red q-grow" id="q-history-retry" type="button">${qIcon('refresh', 15)} ${L('重试读取', 'Retry')}</button>` : ''}
              <button class="q-btn ${retryable ? 'q-btn-ghost' : 'q-btn-red'} q-grow" id="q-view-current-round" type="button">${escapeHtml(curBtnLabel)}</button>
            </div>
          </section>
        </div>
      `;
      const retryBtn = root.querySelector('#q-history-retry');
      if (retryBtn) retryBtn.onclick = () => void loadHistoricalReport(true);
      const curBtn = root.querySelector('#q-view-current-round');
      if (curBtn) curBtn.onclick = goToCurrentRound;
      return;
    }

    const hr = rep.view;
    const nowMs = serverNowMs();
    const ui = deriveRoundUiState({ detail: hr, user: null, serverNowMs: nowMs });
    const outcome = describeRoundOutcomeSummary(ui.stage, hr);
    const slotCount = finiteOrNull(hr.protocolConfig?.candleCount) ?? PROTOCOL_SPECS.passTotal;
    const threshold = finiteOrNull(hr.minQualifiedCandles) ?? PROTOCOL_SPECS.passRequired;
    const qualified = finiteOrNull(hr.qualifiedCandles);
    const updatedAtMs = hr.settledAt ?? hr.lastConfirmedCandleAt ?? hr.lastValidPriceAt ?? hr.syncedAt ?? null;
    const updatedAtText = formatShareSnapshotTime(updatedAtMs) || L('待确认', 'Pending');
    const candles = Array.isArray(hr.candles) && hr.candles.length === slotCount
      ? hr.candles
      : Array.from({ length: slotCount }, (_, idx) => ({ index: idx + 1, status: 'unknown' }));
    const pickedCandle = local.selectedFlagIdx !== null
      ? (candles.find((c) => Number(c.index) === Number(local.selectedFlagIdx)) || null)
      : null;
    const flagsHtml = candles.map((c) => {
      const isPicked = pickedCandle !== null && Number(c.index) === Number(pickedCandle.index);
      const d = describeCandleSlotDetail(c, hr.targetPrice, { roundState: hr.rawState });
      const aria = escapeHtml(L(`第 ${c.index} 小时 · ${d.statusText}`, `Hour ${c.index} · ${d.statusText}`));
      const stateClass = { win: 'pass', lose: 'fail', active: 'now', paused: 'missing', missing: 'missing', idle: 'idle' }[d.tone] || 'idle';
      const marker = `<span class="q-flag-number">${c.index}</span>${d.tone === 'win' ? qIcon('check', 13, 3) : d.tone === 'lose' ? qIcon('x', 13, 3) : ''}`;
      return `<button type="button" class="q-flag ${stateClass}${isPicked ? ' is-picked' : ''}" data-q-flag-idx="${c.index}" aria-pressed="${isPicked}" aria-label="${aria}">${marker}</button>`;
    }).join('');
    const flagDetailHtml = pickedCandle ? (() => {
      const d = describeCandleSlotDetail(pickedCandle, hr.targetPrice, { roundState: hr.rawState });
      return `
        <div class="q-flag-detail" id="q-flag-detail" data-flag-index="${d.index}" data-confirm-status="${escapeHtml(d.tone)}">
          <div style="display:flex;flex-direction:column;gap:4px;min-width:0;">
            <span><b>${L(`第 ${d.index} 小时`, `Hour ${d.index}`)}</b> · ${escapeHtml(d.timeRangeText)}</span>
            <span>${d.tone === 'active' ? L('暂定均价', 'Provisional avg') : L('小时均价', 'Hourly avg')} <b class="q-num">${escapeHtml(d.priceText)}</b> · ${L('目标价', 'Target')} <b class="q-num">${escapeHtml(d.targetText)}</b>${d.coverageText ? ` · ${L('覆盖率', 'Coverage')} ${escapeHtml(d.coverageText)}` : ''}</span>
          </div>
          <span class="q-fd-badge ${escapeHtml(d.tone)}">${escapeHtml(d.badgeText || d.statusText)}</span>
        </div>
      `;
    })() : `<div class="q-small q-muted" id="q-flag-tap-hint" style="margin-top:8px;">${L('点选上方时段查看均价与确认状态。', 'Tap any slot to inspect hourly avg & status.')}</div>`;
    const proof = hr.finalityProof || {};
    const settledAtText = formatShareSnapshotTime(proof.settledAt) || L('待确认', 'Pending');
    const isDemoReport = Boolean(config.isDemo || hr.source === 'fixture');

    root.innerHTML = `
      <div class="q-view" id="quest-stage-view" data-stage="${escapeHtml(ui.stage)}" data-report-mode="historical" data-requested-round="${escapeHtml(String(reqId))}" data-returned-round="${escapeHtml(String(hr.returnedRoundId ?? reqId))}" data-current-round="${escapeHtml(String(curRoundId ?? ''))}" data-outcome-kind="${escapeHtml(outcome.kind)}">
        <section class="q-card q-report-result" id="q-history-hero" aria-labelledby="q-report-round-tag">
          <div class="q-card-h">
            <h2 id="q-report-round-tag">${L(`第 ${pad2(reqId)} 关 · 战报`, `STAGE ${pad2(reqId)} · REPORT`)}</h2>
            ${isDemoReport ? `<span class="q-chip" id="q-history-demo-notice">${L('演示战报', 'Demo report')}</span>` : ''}
          </div>
          <div class="q-report-summary">
            <div class="q-report-score" id="q-report-score"><strong class="q-num">${qualified ?? '—'}</strong><span class="q-num"> / ${slotCount}</span></div>
            <p class="q-report-meta">${L('已确认达标时段', 'Confirmed qualifying slots')} · ${L('通关门槛', 'Pass threshold')} ${threshold}/${slotCount}</p>
          </div>
          <div class="q-report-status">
            <h3 id="q-report-headline">${escapeHtml(outcome.headline)}</h3>
            <p class="q-report-meta" id="q-report-updated">${L('数据更新于', 'Data as of')} <b class="q-num">${escapeHtml(updatedAtText)}</b></p>
          </div>
          <div class="q-btn-row q-report-actions">
            <button class="q-btn q-btn-red q-grow" id="q-share-round-report" type="button">${qIcon('share', 16)} ${L('分享战报', 'Share report')}</button>
            <button class="q-btn q-btn-ghost q-grow" id="q-report-verify" type="button" aria-controls="q-report-proof-card">${qIcon('shield', 16)} ${isDemoReport ? L('查看判定依据', 'View evidence') : L('核验战报', 'Verify report')}</button>
          </div>
        </section>

        ${rep.hasMissingSamples ? `<div class="q-notice yellow" id="q-history-missing-notice">${qIcon('info', 16)}<span>${L(`第 ${reqId} 关存在 ${rep.missingSlotCount} 个时段缺少价格数据。`, `Stage ${reqId} has ${rep.missingSlotCount} hourly slots with missing price data.`)}</span></div>` : ''}
        <section class="q-card" id="q-race-card">
          <div class="q-card-h">
            <h3><span class="q-badge red">${qIcon('flag', 16)}</span> ${L(`第 ${reqId} 关 · 12 时段判定`, `Stage ${reqId} · 12-Slot Verification`)}</h3>
            <span class="q-chip q-num ${qualified !== null && qualified >= threshold ? 'q-chip-green' : ''}">${qualified !== null ? L(`${qualified} / ${slotCount} 达标`, `${qualified} / ${slotCount} met`) : L('待确认', 'Pending')}</span>
          </div>
          <div id="q-race-plot">${racePriceChart(hr, isDemoReport, pickedCandle ? Number(pickedCandle.index) : null, { quotesOnly: true })}</div>
          <div class="q-race-period-heading"><b>${L('12H 冲价', '12H push')}</b><span>${qualified !== null ? L(`已确认 ${qualified} / ${slotCount} 达标`, `${qualified} / ${slotCount} confirmed`) : L('等待确认', 'Awaiting confirmation')}</span></div>
          <div class="q-flags" role="group" aria-label="${L(`第 ${reqId} 关 12 个冲价时段`, `Stage ${reqId} hourly slots`)}">${flagsHtml}</div>
          ${flagDetailHtml}
          <p class="q-foot-note">${escapeHtml(outcome.sub)}</p>
        </section>

        <section class="q-card" id="q-report-proof-card" tabindex="-1" aria-labelledby="q-report-proof-title">
          <div class="q-card-h">
            <h3 id="q-report-proof-title">${qIcon('shield', 18)} ${isDemoReport ? L('演示判定依据', 'Simulation evidence') : L('结算凭据', 'Settlement evidence')}</h3>
          </div>
          <div class="q-kv"><span>${L('战报轮号', 'Report Stage')}</span><b class="q-num">#${escapeHtml(String(reqId))}</b></div>
          <div class="q-kv"><span>${L('目标价', 'Target Price')}</span><b class="q-num">${escapeHtml(fmtUsdOrDash(hr.targetPrice))}</b></div>
          <div class="q-kv"><span>${L('基准参考价', 'Baseline Price')}</span><b class="q-num">${escapeHtml(fmtUsdOrDash(hr.roundBasePrice))}</b></div>
          <div class="q-kv"><span>${L('数据更新于', 'Data Updated')}</span><b class="q-num">${escapeHtml(updatedAtText)}</b></div>
          <div class="q-kv"><span>${L('最终结算时间', 'Settled At')}</span><b class="q-num">${escapeHtml(settledAtText)}</b></div>
          <div class="q-kv"><span>${L('12 格数据摘要', 'Candle Hash')}</span><b class="q-num" style="word-break:break-all;">${escapeHtml(proof.candleHash || L('待确认', 'Pending'))}</b></div>
          ${isDemoReport ? '' : `<div class="q-kv"><span>${L('链上结算凭据', 'Settlement transaction')}</span><b class="q-num" style="word-break:break-all;">${escapeHtml(proof.txHash || L('待确认', 'Pending'))}</b></div>`}
        </section>
        <button class="q-btn q-btn-ghost q-btn-block" id="q-view-current-round" type="button">${escapeHtml(curBtnLabel)} ${qIcon('chevR', 16)}</button>
      </div>
    `;

    const curBtn = root.querySelector('#q-view-current-round');
    if (curBtn) curBtn.onclick = goToCurrentRound;
    const verifyBtn = root.querySelector('#q-report-verify');
    if (verifyBtn) verifyBtn.onclick = () => {
      const proofCard = root.querySelector('#q-report-proof-card');
      proofCard?.focus?.({ preventScroll: true });
      proofCard?.scrollIntoView?.({ block: 'start' });
    };
    const shareBtn = root.querySelector('#q-share-round-report');
    if (shareBtn) shareBtn.onclick = () => openRoundReportShareSheet(hr);
    const pickSlot = (idx, selector) => {
      A9Haptic.light();
      local.selectedFlagIdx = local.selectedFlagIdx === idx ? null : idx;
      paint();
      root.querySelector(`[${selector}="${idx}"]`)?.focus?.({ preventScroll: true });
    };
    root.querySelectorAll('[data-q-flag-idx]').forEach((btn) => {
      btn.onclick = () => pickSlot(Number(btn.dataset.qFlagIdx), 'data-q-flag-idx');
    });
    const racePlot = root.querySelector('#q-race-plot');
    if (racePlot) racePlot.onclick = (event) => {
      const marker = event.target.closest?.('[data-race-point]');
      if (marker) pickSlot(Number(marker.dataset.racePoint), 'data-race-point');
    };
  };

  const paint = () => {
    if (seq !== stageViewSeq || !root.isConnected) return;
    if (isHistoricalTarget()) {
      renderHistoricalReportView();
      return;
    }
    const r = store.state.round;
    const u = store.state.user;
    const nowMs = serverNowMs();
    const ui = deriveRoundUiState({ detail: r, user: u, rewards: local.portfolio, serverNowMs: nowMs });
    const roundId = finiteOrNull(r.currentRound);
    const previousRiskDetails = root.querySelector('#quest-stage-view .q-how-to[open]');
    const riskDetailsOpen = roundId !== null && previousRiskDetails?.dataset?.roundId === String(roundId);
    const cdText = fmtStageCountdown(ui.countdownMs, ui.countdownLabel);
    const track = calcTrackSegments(r, nowMs);
    const myTicket = getCurrentRoundTicket();
    const myStakeA9 = myTicket ? rawToA9(myTicket.amountRaw) : null;
    const ctaSlotUsage = computeRoundSlotUsage(local.cardsMine, roundId);
    const usableCards = getUsableQuestCards(local.cardsMine, {
      remainingSlots: ctaSlotUsage.remainingSlots,
      newbieUsedInRound: ctaSlotUsage.newbieUsedInRound,
    });
    const cardsKnown = !local.cardsLoading && !local.cardsError;
    const currentAvailRaw = (() => {
      if (!u.connected) return null;
      if (isLive) {
        const raw = String(local.portfolio?.a9BalanceRaw ?? '');
        return /^\d+$/.test(raw) ? BigInt(raw) : null;
      }
      const demoMod = peekDemoModule();
      if (demoMod?.demoGetAvailableRaw) return demoMod.demoGetAvailableRaw(u);
      if (typeof u.a9AvailableRaw === 'string' && /^\d+$/.test(u.a9AvailableRaw)) return BigInt(u.a9AvailableRaw);
      const available = finiteOrNull(u.a9Available);
      return available !== null && available >= 0 ? (parseA9InputToRaw(available.toFixed(9)) ?? null) : null;
    })();
    const stakeCloseMs = toMs(r.stakeCloseAt);
    const canEarlyExitNow = Boolean(
      ui.stage === 'stake' &&
      myTicket &&
      !myTicket.exited &&
      !myTicket.pending &&
      (myTicket.canEarlyExit === false
        ? false
        : (myTicket.canEarlyExit === true || (!isLive && stakeCloseMs !== null && nowMs < stakeCloseMs)))
    );
    const ticketVaultHref = myTicket?.ticketAddress
      ? `#/rewards?ticket=${encodeURIComponent(myTicket.ticketAddress)}`
      : '#/rewards';

    const heroThemeByStage = {
      warmup: 'q-hero--amber',
      stake: '',
      sealed: 'q-hero--ink',
      charge: 'q-hero--ink',
      settling: 'q-hero--ink',
      passed: 'q-hero--green',
      failed: 'q-hero--gray',
      aborted: 'q-hero--gray',
      unknown: 'q-hero--gray',
    };
    const heroCls = heroThemeByStage[ui.stage] ?? 'q-hero--gray';
    const isLivePulse = ui.stage === 'stake' || ui.stage === 'charge' || ui.stage === 'warmup';

    // 主卡 CTA 区块（每卡最多 1 个主白按钮）
    let heroCtaHtml = '';
    if (ui.stage === 'unknown') {
      heroCtaHtml = `<div class="q-hero-ctas"><button class="q-btn q-btn-white q-btn-block" id="q-stage-retry" type="button">${qIcon('refresh', 18)} ${L('重试同步', 'Retry Sync')}</button></div>`;
    } else if (ui.stage === 'warmup') {
      const wu = local.warmup;
      const isRes = Boolean(wu?.isReserved);
      heroCtaHtml = `
        <div class="q-hero-ctas">
          <button class="q-btn q-btn-white q-grow" id="q-wu-action" type="button" ${local.warmupBusy || !wu || !wu.open ? 'disabled' : ''}>
            ${qIcon(isRes ? 'check' : 'bolt', 18)}
            ${isRes ? L('已预约 · 取消预约', 'Reserved · Cancel') : L('零门槛预约下轮', 'Reserve Next Stage')}
          </button>
        </div>
      `;
    } else if (ui.stage === 'stake') {
      const action = deriveQuestHomeAction({
        stage: ui.stage,
        connected: Boolean(u.connected),
        balanceRaw: currentAvailRaw?.toString() ?? null,
        cardsReady: cardsKnown,
        usableCardCount: cardsKnown ? usableCards.length : null,
        fundsEnabled: store.fundsEnabled,
        participated: Boolean(myTicket || ctaSlotUsage.participated),
      });
      const actionHtml = action.kind === 'connect'
        ? `<button class="q-btn q-btn-white q-btn-block" id="q-stage-connect" type="button">${qIcon('wallet', 18)} ${escapeHtml(action.label)}</button>`
        : action.kind === 'starter_chest'
          ? `<button class="q-btn q-btn-white q-btn-block" id="q-stage-starter-box" type="button">${qIcon('chest', 18)} ${escapeHtml(action.label)}</button>`
          : action.kind === 'participated' && ctaSlotUsage.pendingIntents.length > 0 && !myTicket
            ? `<button class="q-btn q-btn-white q-btn-block" id="q-open-stake" type="button">${qIcon('refresh', 18)} ${L('核验本轮原单 · 不重复锁仓', 'Verify existing entry · No new stake')}</button>`
          : action.kind === 'loading' || action.kind === 'participated'
            ? `<button class="q-btn q-btn-white q-btn-block" id="q-stage-data-pending" type="button" disabled>${qIcon('clock', 18)} ${escapeHtml(action.label)}</button>`
            : `<button class="q-btn q-btn-white q-btn-block" id="q-open-stake" type="button">
                ${qIcon('lock', 18)} ${escapeHtml(action.label)}
                ${action.note ? `<span class="q-sub">${escapeHtml(action.note)}</span>` : ''}
              </button>`;
      heroCtaHtml = `<div class="q-hero-ctas">${actionHtml}</div>`;
    } else if (ui.stage === 'sealed') {
      heroCtaHtml = `<div class="q-hero-note">${qIcon('lock', 17)}<span>${L('锁仓与解押已关闭', 'Entries and exits closed')}</span></div>`;
    } else if (ui.stage === 'charge') {
      heroCtaHtml = `<div class="q-hero-note">${qIcon('chart', 17)}<span>${myTicket && /^\d+$/.test(String(myTicket.amountRaw ?? '')) && BigInt(myTicket.amountRaw) > 0n
        ? L(`我的锁仓 ${formatRoundA9(myTicket.amountRaw)}`, `My lock ${formatRoundA9(myTicket.amountRaw)}`)
        : L('参赛已封盘', 'Entries closed')}</span></div>`;
    } else if (ui.stage === 'passed' || ui.stage === 'failed' || ui.stage === 'aborted') {
      // A3: 区分未连接 / 读取中 / 读取失败 / 部分历史 / 已完整查空 / 已持有票据，仅 verified_empty 才可提示「未持有本轮票据」。
      const ticketQueryState = deriveRoundTicketQueryState({
        connected: Boolean(u.connected && u.address),
        isLive,
        roundId,
        portfolio: local.portfolio,
        portfolioStatus: local.portfolioStatus,
        ticket: myTicket,
      });
      const elig = deriveTicketClaimEligibility(myTicket, {
        connected: Boolean(u.connected && u.address),
        fundsEnabled: store.fundsEnabled,
      });
      const verifiedEmptyNote = ui.stage === 'passed'
        ? L('本轮已结算通关；你未持有本轮票据，可在金库查看历史票据。', 'Stage settled as Passed; you have no ticket for this round.')
        : ui.stage === 'failed'
          ? L('本轮未达标已按止损结算；你未持有本轮票据。', 'Stage missed target and settled; you have no ticket for this round.')
          : L('本轮已异常中止；你未持有本轮票据。', 'Stage aborted; you have no ticket for this round.');
      const statusNoteByState = {
        loading: L('正在核验你的本轮票据，请稍候…', 'Checking your ticket for this round…'),
        error: L('本轮票据读取失败，暂无法确认持票状态，请前往金库或刷新重试。', 'Failed to load this round ticket; refresh or check Vault to retry.'),
        partial: L('当前仅扫描部分历史轮次，暂无法确认本轮是否持票，请前往金库核验。', 'Only partial history scanned; open Vault to verify this round ticket.'),
        verified_empty: verifiedEmptyNote,
      };
      const iconName = elig.kind === 'claim' ? 'vault' : elig.kind === 'receipt' ? 'receipt' : elig.kind === 'connect' ? 'wallet' : 'shield';
      const isClaimCta = elig.kind === 'claim';
      heroCtaHtml = ticketQueryState === 'disconnected'
        ? `<div class="q-hero-note" data-ticket-query-state="disconnected">${qIcon('wallet', 17)}<span>${L('连接钱包查看本轮结算结果', 'Connect wallet to view this round result')}</span></div>`
        : ticketQueryState === 'found'
          ? `<div class="q-hero-ctas" data-ticket-query-state="found"><a class="q-btn q-btn-white ${isClaimCta ? 'is-green' : ''} q-btn-block" href="${elig.href || ticketVaultHref}">${qIcon(iconName, 18)} ${escapeHtml(myTicket?.canClaim === true && /^\d+$/.test(String(myTicket?.claimableTotalRaw || '')) && BigInt(myTicket.claimableTotalRaw) > 0n ? L('一键领取已解锁收益', 'Claim unlocked rewards') : L(elig.label, elig.labelEn))}${elig.kind === 'readonly' ? `<span class="q-sub">${L('当前只读 · 前往金库查看金额', 'Read-only · View amount in Vault')}</span>` : ''}</a></div>`
          : `<div class="q-hero-note" data-ticket-query-state="${escapeHtml(ticketQueryState)}">${qIcon(ticketQueryState === 'loading' ? 'clock' : 'info', 17)}<span>${escapeHtml(statusNoteByState[ticketQueryState] || statusNoteByState.error)}</span></div>`;
    }

    // 12 面旗（支持点击查看单时段判定均价、目标价与状态）
    const slotCount = PROTOCOL_SPECS.passTotal;
    const threshold = finiteOrNull(r.minQualifiedCandles) ?? PROTOCOL_SPECS.passRequired;
    const qualified = finiteOrNull(r.qualifiedCandles);
    const showProvisional = canShowProvisionalPrice(r);
    const candlesByIndex = new Map((Array.isArray(r.candles) ? r.candles : []).map(c => [Number(c.index), c]));
    const candles = Array.from({ length: slotCount }, (_, idx) => {
      const index = idx + 1;
      const slot = candlesByIndex.get(index);
      if (slot?.status === 'active' && !showProvisional) return { index, status: 'unknown' };
      return slot || { index, status: 'pending' };
    });
    const showSlots = ['charge', 'settling', 'passed', 'failed', 'aborted'].includes(ui.stage) ||
      candles.some(candle => candle.status === 'closed' || candle.status === 'active');
    const pickedCandle = showSlots && local.selectedFlagIdx !== null
      ? (candles.find((c) => Number(c.index) === Number(local.selectedFlagIdx)) || null)
      : null;
    const flagsHtml = candles.map((c) => {
      const isPicked = pickedCandle !== null && Number(c.index) === Number(pickedCandle.index);
      const { tone, statusText } = describeCandleSlotDetail(c, r.targetPrice, { roundState: r.rawState });
      const aria = escapeHtml(L(`第 ${c.index} 小时 · ${statusText}`, `Hour ${c.index} · ${statusText}`));
      const stateClass = { win: 'pass', lose: 'fail', active: 'now', paused: 'missing', missing: 'missing', idle: 'idle' }[tone] || 'idle';
      const marker = `<span class="q-flag-number">${c.index}</span>${tone === 'win' ? qIcon('check', 13, 3) : tone === 'lose' ? qIcon('x', 13, 3) : ''}`;
      return `<button type="button" class="q-flag ${stateClass}${isPicked ? ' is-picked' : ''}" data-q-flag-idx="${c.index}" aria-pressed="${isPicked}" aria-label="${aria}" ${showSlots ? '' : 'disabled'}>${marker}</button>`;
    }).join('');
    const flagDetailHtml = pickedCandle ? (() => {
      const d = describeCandleSlotDetail(pickedCandle, r.targetPrice, { roundState: r.rawState });
      return `
        <div class="q-flag-detail" id="q-flag-detail" data-flag-index="${d.index}" data-confirm-status="${escapeHtml(d.tone)}">
          <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
            <span><b>${L(`第 ${d.index} 小时`, `Hour ${d.index}`)}</b> · ${escapeHtml(d.timeRangeText)}</span>
            <span>${d.tone === 'active' ? L('暂定均价', 'Provisional avg') : L('均价', 'Avg')} <b class="q-num">${escapeHtml(d.priceText)}</b> · ${L('目标', 'Target')} <b class="q-num">${escapeHtml(d.targetText)}</b></span>
          </div>
          <span class="q-fd-badge ${escapeHtml(d.tone)}">${escapeHtml(d.badgeText || d.statusText)}</span>
        </div>
      `;
    })() : '';
    const flagStatus = buildChargeFlagStatusText(ui.stage, r);

    // 份额比例可以用近似小数，预算与余额展示保留原始精度。
    const totalStakedA9 = rawToA9(r.totalStakedRaw);
    const budgetA9 = rawToA9(r.rewardBudgetRaw);
    const poolRemRaw = r.poolState?.dataAvailable === true ? r.poolState.poolRemainingRaw : null;
    const carryA9 = rawToA9(r.nextRoundCarryRaw);
    const estPer1A9 = (budgetA9 !== null && budgetA9 >= 0 && totalStakedA9 !== null && totalStakedA9 > 0)
      ? Math.min(budgetA9 / totalStakedA9, PROTOCOL_SPECS.maxRewardMultiplier)
      : null;
    const multPct = estPer1A9 !== null ? Math.min(100, (estPer1A9 / PROTOCOL_SPECS.maxRewardMultiplier) * 100) : 0;

    // 预热模块（warmup 阶段或 query.stage === 'warmup' 时展示）
    const showWarmupCard = ui.stage === 'warmup' || query?.stage === 'warmup';
    const wu = local.warmup;
    const warmupCardHtml = showWarmupCard ? `
      <section class="q-card" id="q-warmup-card">
        <div class="q-card-h">
          <h3>${qIcon('gift', 18)} ${wu?.rewardCampaign && !wu?.myWarmupChest ? L('下轮预热 · 邀请奖励', 'Warm-up · Invite rewards') : L('下轮预热 · 预约宝箱', 'Next-Stage Warm-Up')}</h3>
          <span class="q-chip q-chip-yellow">${wu?.roundId ? L(`目标第 ${wu.roundId} 关`, `Stage ${wu.roundId}`) : L('预热同步中', 'Syncing')}</span>
        </div>
        ${local.warmupError ? `
          <div class="q-notice red">${qIcon('info', 16)}<span>${escapeHtml(local.warmupError)}</span></div>
        ` : `
          <div class="q-grid2">
            <div class="q-stat">
              <small>${L('已预约人数', 'Reserved Players')}</small>
              <b class="q-num">${fmtIntOrDash(wu?.stats?.totalRegistered)}</b>
              <span>${wu?.stats?.targetUsers !== null && wu?.stats?.targetUsers !== undefined ? `${L('目标', 'Target')} ${fmtIntOrDash(wu.stats.targetUsers)}` : L('目标待公布', 'Target TBA')}</span>
            </div>
            <div class="q-stat">
              <small>${L('我的预约状态', 'My Status')}</small>
              <b>${!wu ? L('待同步', 'Pending') : wu.isReserved ? L('已预约', 'Reserved') : L('未预约', 'Not Reserved')}</b>
              <span>${L('奖励以实际发放为准', 'Rewards are subject to issuance')}</span>
            </div>
          </div>
          ${wu?.rewardCampaign && !wu?.myWarmupChest ? `<p class="q-small q-muted">${wu.rewardCampaign.enabled ? L(`可交易 T1–T4 · 奖励名额剩余 ${fmtIntOrDash(wu.rewardCampaign.remainingSlots)}`, `Tradable T1–T4 · ${fmtIntOrDash(wu.rewardCampaign.remainingSlots)} rewards left`) : L('邀请奖励暂未开放', 'Invite rewards are not open')}</p>` : ''}
          ${wu?.rewardCampaign && wu?.isReserved && !wu?.myWarmupChest ? `<div class="q-kv"><span>${L('本关奖励资格', 'Stage reward entries')}</span><a href="#/rewards">${Array.isArray(local.warmupRewards) ? `${local.warmupRewards.filter(item => Number(item.roundId) === Number(wu.roundId)).length} / ${fmtIntOrDash(wu.rewardCampaign.perRoundLimit)}` : L('待同步', 'Pending')} ›</a></div>` : ''}
          ${ui.stage !== 'warmup' ? `<button class="q-btn q-btn-red q-btn-block" id="q-wu-action" type="button" ${local.warmupBusy || !wu || !wu.open ? 'disabled' : ''}>${wu?.isReserved ? L('已预约 · 取消预约', 'Reserved · Cancel') : L('预约下关', 'Reserve next stage')}</button>` : ''}
          ${wu?.isReserved && wu.inviteDeepLink ? `<button class="q-btn q-btn-ghost q-btn-block" id="q-wu-invite" type="button">${qIcon('share', 16)} ${L('复制预热邀请链接', 'Copy warm-up invite')}</button>` : ''}
        `}
      </section>
    ` : '';

    const isHistoricalDl = Boolean(local.dlType && local.dlRoundId !== null && roundId !== null && local.dlRoundId !== roundId);
    let pendingScrollSelector = null;
    if (!local.deepLinkApplied && local.dlType) {
      local.deepLinkApplied = true;
      if (isHistoricalDl) {
        pendingScrollSelector = '#q-stage-history-card';
      } else if (local.dlType === 'bet') {
        pendingScrollSelector = '#q-race-card';
      } else if (local.dlType === 'burn') {
        pendingScrollSelector = '#q-flag-status';
      } else if (local.dlType === 'round') {
        pendingScrollSelector = '#q-race-card';
      }
    }
    const matchedHistRound = isHistoricalDl && Array.isArray(r.rounds)
      ? r.rounds.find((item) => finiteOrNull(item.roundId) === local.dlRoundId)
      : null;
    const histStatusText = matchedHistRound
      ? (String(matchedHistRound.state || '').toUpperCase() === 'SUCCEEDED'
        ? L(`已通关 ${matchedHistRound.qualifiedCandles ?? '—'}/12`, `Passed ${matchedHistRound.qualifiedCandles ?? '—'}/12`)
        : String(matchedHistRound.state || '').toUpperCase() === 'FAILED_PERMANENT'
          ? L(`未达标 ${matchedHistRound.qualifiedCandles ?? '—'}/12`, `Missed ${matchedHistRound.qualifiedCandles ?? '—'}/12`)
          : String(matchedHistRound.state || '').toUpperCase() === 'TECHNICAL_ABORTED'
            ? L('已中止', 'Aborted')
            : L('历史轮次', 'Historical'))
      : L('历史轮次', 'Historical');
    const deepLinkBannerHtml = !local.dlType ? '' : isHistoricalDl ? `
      <div class="q-notice yellow" id="q-deeplink-banner" data-deeplink-type="${escapeHtml(local.dlType)}" data-deeplink-round="${escapeHtml(String(local.dlRoundId))}" data-deeplink-historical="1">
        ${qIcon('clock', 16)}
        <span>${L(`链接指向历史第 ${local.dlRoundId} 关（${histStatusText}），当前展示第 ${roundId ?? '—'} 关。`, `Link targets historical Stage ${local.dlRoundId} (${histStatusText}); showing current Stage ${roundId ?? '—'}.`)}</span>
      </div>
    ` : (local.dlType === 'burn' && ui.stage !== 'failed') ? `
      <div class="q-notice blue" id="q-deeplink-banner" data-deeplink-type="burn" data-deeplink-round="${escapeHtml(String(local.dlRoundId ?? roundId ?? ''))}" data-deeplink-historical="0">
        ${qIcon('info', 16)}
        <span>${L(`当前第 ${roundId ?? '—'} 关处于「${ui.badgeLabel}」阶段，下方为 12H 冲价与结算进度。`, `Stage ${roundId ?? '—'} is currently in ${ui.badgeLabel}; see 12H push & settlement below.`)}</span>
      </div>
    ` : '';
    // 当前关卡已有主卡。历史只展示有结算结果的轮次。
    const settledRounds = (Array.isArray(r.rounds) ? r.rounds : [])
      .filter((item) => Number.isSafeInteger(item?.roundId) && item.roundId > 0 &&
        ['SUCCEEDED', 'FAILED_PERMANENT', 'TECHNICAL_ABORTED'].includes(item.state))
      .sort((a, b) => b.roundId - a.roundId)
      .slice(0, 8);
    const successCount = Number.isSafeInteger(r.successCount) && r.successCount >= 0 ? r.successCount : null;
    const historyOpen = root.querySelector('#q-stage-history-card')?.open === true;
    const historyHtml = settledRounds.length || successCount > 0 ? `
      <details class="q-card q-history" id="q-stage-history-card" ${historyOpen ? 'open' : ''}>
        <summary class="q-history-summary">
          <span class="q-history-title">${qIcon('clock', 18)} ${L('关卡记录', 'Stage History')}</span>
          ${successCount === null ? '' : `<span class="q-chip ${successCount > 0 ? 'q-chip-green' : ''}">${L(`累计通关 ${formatNum(successCount)} 次`, `${formatNum(successCount)} passes total`)}</span>`}
          <span class="q-history-chevron" aria-hidden="true">${qIcon('chevR', 15)}</span>
        </summary>
        ${settledRounds.length ? `
          <ul class="q-history-list">
            ${settledRounds.map((item) => {
              const passed = item.state === 'SUCCEEDED';
              const aborted = item.state === 'TECHNICAL_ABORTED';
              const label = aborted ? L('已中止', 'Aborted') : passed ? L('已通关', 'Passed') : L('未达标', 'Missed');
              const seen = item.qualifiedCandles;
              const hasScore = !aborted && Number.isInteger(seen) && seen >= 0 && seen <= slotCount;
              const id = formatNum(item.roundId);
              return `<li><a class="q-history-link" href="#/round?dl=round&round=${encodeURIComponent(String(item.roundId))}" data-history-round="${encodeURIComponent(String(item.roundId))}" style="display:flex;justify-content:space-between;align-items:center;width:100%;text-decoration:none;color:inherit;"><span>${L(`第 ${id} 关`, `Stage ${id}`)}</span><b class="${passed ? 'is-passed' : ''}">${label}${hasScore ? ` · ${seen} / ${slotCount}` : ''} ›</b></a></li>`;
            }).join('')}
          </ul>
        ` : `<p class="q-small q-muted">${L('历史结算明细暂未同步。', 'Past settlement details have not synced yet.')}</p>`}
      </details>
    ` : '';

    const stepClass = (key) => {
      if (key === 'lock' && (ui.stage === 'stake' || ui.stage === 'warmup')) return 'on';
      if (key === 'push' && (ui.stage === 'sealed' || ui.stage === 'charge' || ui.stage === 'settling')) return 'on ink';
      if (key === 'win' && ui.stage === 'passed') return 'on green';
      if (key === 'win' && (ui.stage === 'failed' || ui.stage === 'aborted')) return 'on ink';
      return '';
    };

    const raceCardHtml = `
        <section class="q-card" id="q-race-card">
          <div class="q-card-h">
            <h3><span class="q-badge red">${qIcon('flag', 16)}</span> ${L('冲价赛程', 'Push Schedule')}</h3>
            <div class="q-row" style="gap:6px;">
              <span class="q-chip q-num ${qualified !== null && qualified >= threshold ? 'q-chip-green' : ''}">
                ${showSlots && qualified !== null ? L(`${qualified} / ${slotCount} 达标`, `${qualified} / ${slotCount} met`) : L(`≥ ${threshold} / ${slotCount} 通关`, `≥ ${threshold} / ${slotCount} to pass`)}
              </span>
              ${roundId !== null ? `<button type="button" class="q-chip" id="q-share-round-report" style="border:0;cursor:pointer;">${qIcon('share', 12)} ${L('分享战报', 'Share')}</button>` : ''}
            </div>
          </div>
          <div id="q-race-plot">${racePriceChart(r, config.isDemo, pickedCandle ? Number(pickedCandle.index) : null, { quotesOnly: true })}</div>
          <div class="q-race-period-heading"><b>${L('12H 冲价', '12H push')}</b><span>${showSlots && qualified !== null ? L(`已确认 ${qualified} / ${slotCount} 达标`, `${qualified} / ${slotCount} confirmed`) : L(`满 ${threshold} / ${slotCount} 达标通关`, `${threshold} / ${slotCount} to pass`)}</span></div>
          <div class="q-flags" role="group" aria-label="${L('冲价时段', 'Hourly periods')}">${flagsHtml}</div>
          ${flagDetailHtml}
          <div class="q-flag-status ${flagStatus.tone}" id="q-flag-status">
            ${qIcon(flagStatus.tone === 'win' ? 'trophy' : flagStatus.tone === 'lose' ? 'shield' : 'info', 17)}
            <span>${escapeHtml(flagStatus.text)}</span>
          </div>
        </section>
    `;

    const estimateText = estPer1A9 === null ? '—'
      : estPer1A9 > 0 && estPer1A9 < 0.01 ? '&lt; 0.01 A9' : `${formatNum(estPer1A9, 2)} A9`;
    const poolCardHtml = `
        <section class="q-card" id="q-pool-card">
          <div class="q-card-h">
            <h3>${qIcon('trophy', 18)} ${L('本关奖池', 'Stage Pool')}</h3>
            <a class="q-chip" href="#/rules" style="text-decoration:none;">${qIcon('info', 13)} ${L('规则', 'Rules')}</a>
          </div>
          <div class="q-grid2">
            <div class="q-stat">
              <small>${L('奖池预算', 'Pool Budget')} · A9</small>
              <b class="q-num">${escapeHtml(formatRoundA9(r.rewardBudgetRaw).replace(/ A9$/, ''))}</b>
            </div>
            <div class="q-stat">
              <small>${L('总锁仓', 'Total Locked')} · A9</small>
              <b class="q-num">${escapeHtml(formatRoundA9(r.totalStakedRaw).replace(/ A9$/, ''))}</b>
              <span>${finiteOrNull(r.stakerCount) !== null ? `${fmtIntOrDash(r.stakerCount)} ${L('人次', 'entries')}` : L('人数待同步', 'Entries pending')}</span>
            </div>
          </div>
          <div class="q-mult">
            <div class="q-mult-top">
              <div>
                <small>${L('每锁 1 A9 预计奖励', 'Est. Reward per 1 A9')}</small>
                <b class="q-num">${estimateText}</b>
              </div>
              <span class="q-chip q-chip-yellow">${L('单人封顶 5×', '5× Cap')}</span>
            </div>
            ${estPer1A9 !== null ? `<div class="q-bar" aria-hidden="true"><i style="width:${multPct.toFixed(1)}%"></i></div>` : ''}
          </div>
          <div class="q-race-pool-balances">
            <div class="q-kv"><span>${L('主奖池链上余额', 'On-chain Pool Balance')}</span><b class="q-num">${escapeHtml(formatRoundA9(poolRemRaw))}</b></div>
            ${carryA9 !== null && carryA9 > 0 ? `<div class="q-kv"><span>${L('下轮已确认滚存', 'Confirmed Carry-over')}</span><b class="q-num">${escapeHtml(formatRoundA9(r.nextRoundCarryRaw))}</b></div>` : ''}
          </div>
          <div class="q-foot-note">${L('超出封顶的奖励滚存下一关', 'Rewards above the cap carry over')}</div>
        </section>
    `;

    const hasExistingPos = Boolean(myTicket && /^\d+$/.test(String(myTicket.amountRaw ?? '')) && BigInt(myTicket.amountRaw) > 0n);
    const sharedPosCalc = hasExistingPos
      ? calculateStakePreview({ view: r, existingTicket: myTicket, addAmountRaw: 0n, inFirst6h: Boolean(ui.inFirst6h) })
      : null;

    const myPosHtml = hasExistingPos && sharedPosCalc ? (() => {
      const ex = sharedPosCalc.existing;
      const splitNote = ex.splitSource === 'legacy_standard'
        ? L('这笔本金按普通时段计算，未通关退回 90%。', 'This principal follows the standard rate: 90% back if the round misses.')
        : ex.splitIncomplete
          ? L('本金明细不完整，金额以链上结算为准。', 'Principal details are incomplete. Check the final settlement for the amount.')
          : '';
      const phaseRuleNote = ui.stage === 'stake' && !ui.inFirst6h && BigInt(ex.earlyRaw) > 0n
        ? L('头矿仓仍按 5% 止损（退 95%），新增仓按 10% 止损（退 90%）。', 'First-6H lock keeps 5% stop-loss (95% refund); new lock uses 10% (90%).')
        : '';
      return `
        <section class="q-card" id="q-my-pos-card" data-split-source="${escapeHtml(ex.splitSource)}">
          <div class="q-card-h">
            <h3>${qIcon('user', 18)} ${L('我的本关仓位', 'My Stage Position')}</h3>
            <span class="q-chip q-chip-red q-num">${escapeHtml(formatRoundA9(ex.principalRaw))}</span>
          </div>
          <div class="q-position-grid">
            <div class="q-position-item">
              <small>${L('头矿仓位 · 5% 止损', 'First 6H · 5%')}</small>
              <b class="q-num">${escapeHtml(formatRoundA9(ex.earlyRaw))}</b>
            </div>
            <div class="q-position-item">
              <small>${L('普通仓位 · 10% 止损', 'Standard · 10%')}</small>
              <b class="q-num">${escapeHtml(formatRoundA9(ex.lateRaw))}</b>
            </div>
            <div class="q-position-item q-position-win">
              <small>${qIcon('trophy', 14)} ${L('已有仓位若达标（≥ 8/12）· 预估', 'If passed (≥ 8/12) · Est.')}</small>
              <b class="q-num">${ex.winRewardRaw !== null ? escapeHtml(formatEstimatedA9(ex.winRewardRaw, { gain: true })) : '—'}</b>
            </div>
            <div class="q-position-item q-position-miss">
              <small>${qIcon('shield', 14)} ${L('已有仓位若未达标', 'If not passed')}</small>
              <b class="q-num">${L(`退 ${escapeHtml(formatRoundA9(ex.failRefundRaw))}`, `Refund ${escapeHtml(formatRoundA9(ex.failRefundRaw))}`)}</b>
            </div>
          </div>
          ${phaseRuleNote ? `<div class="q-foot-note" id="q-my-pos-phase-note">${escapeHtml(phaseRuleNote)}</div>` : ''}
          ${splitNote ? `<div class="q-foot-note" id="q-my-pos-split-note">${escapeHtml(splitNote)}</div>` : ''}
          ${canEarlyExitNow ? `<div style="text-align:right;"><button class="q-link-subtle" id="q-open-early-exit" type="button">${qIcon('exit', 13)} ${L('封盘前提前解押（扣 15% 销毁）', 'Early Exit before close (15% burn)')}</button></div>` : ''}
        </section>
      `;
    })() : '';

    const currentLockLabel = `<span class="q-how-current">${L('当前时段', 'Current window')}</span>`;

    // 主卡收益与未通关退本预览：有仓位时与仓位卡共用同一份 sharedPosCalc，严禁按当前时段比例覆盖已有分仓结果。
    let heroStatPreviewHtml = '';
    if (ui.stage === 'stake') {
      if (hasExistingPos && sharedPosCalc) {
        const ex = sharedPosCalc.existing;
        const winText = sharedPosCalc.status === 'ok' && ex.winRewardRaw !== null
          ? formatEstimatedA9(ex.winRewardRaw, { gain: true })
          : '—';
        heroStatPreviewHtml = `
          <div class="q-hero-divider"></div>
          <div class="q-hero-datarow" id="q-hero-pos-preview">
            <div class="q-hero-dcell">
              <small>${L(`已有 ${formatRoundA9(ex.principalRaw)} · 若通关`, `Existing ${formatRoundA9(ex.principalRaw)} · Pass`)}</small>
              <b class="q-num">${escapeHtml(winText)}</b>
            </div>
            <div class="q-hero-dcell end">
              <small>${L('已有仓位 · 若未通关', 'Existing · If missed')}</small>
              <b class="q-num">${L(`退 ${escapeHtml(formatRoundA9(ex.failRefundRaw))}`, `Refund ${escapeHtml(formatRoundA9(ex.failRefundRaw))}`)}</b>
              <span class="q-hero-dsub q-num">${L(`销毁 ${escapeHtml(formatRoundA9(ex.failBurnRaw))}`, `Burn ${escapeHtml(formatRoundA9(ex.failBurnRaw))}`)}</span>
            </div>
          </div>
        `;
      } else {
        const exampleCalc = calculateStakePreview({
          view: r,
          existingTicket: null,
          addAmountRaw: BigInt(PROTOCOL_SPECS.minStakeA9) * 1_000_000_000n,
          inFirst6h: Boolean(ui.inFirst6h),
        });
        if (exampleCalc.status === 'ok' && exampleCalc.addition.newShareRewardRaw !== null) {
          const add = exampleCalc.addition;
          heroStatPreviewHtml = `
            <div class="q-how-example" id="q-hero-pos-preview">
              <h4>${L('100 A9 示例', 'Example for 100 A9')} <span>${ui.inFirst6h ? L('头矿锁仓', 'First 6H lock') : L('普通锁仓', 'Standard lock')}</span></h4>
              <dl class="q-how-example-values">
                <div>
                  <dt>${L('通关预计奖金', 'Estimated reward on a pass')}</dt>
                  <dd class="q-num">${escapeHtml(formatEstimatedA9(add.newShareRewardRaw, { gain: true }))}<small>${L('另退 100 A9 本金', 'Plus 100 A9 principal back')}</small></dd>
                </div>
                <div>
                  <dt>${L('未通关退本', 'Principal back on a miss')}</dt>
                  <dd class="q-num">${L(`退 ${formatRoundA9(add.failRefundRaw)}`, `Return ${formatRoundA9(add.failRefundRaw)}`)}<small>${L(`销毁 ${formatRoundA9(add.failBurnRaw)}`, `Burn ${formatRoundA9(add.failBurnRaw)}`)}</small></dd>
                </div>
              </dl>
            </div>
          `;
        }
      }
    } else if (ui.stage === 'charge' || ui.stage === 'settling') {
      const failedCount = candles.filter((c) => c.status === 'closed' && c.bull === false).length;
      const maxMiss = slotCount - threshold;
      const remainNeed = qualified !== null ? Math.max(0, threshold - qualified) : null;
      const tensionLabel = qualified !== null && qualified >= threshold
        ? L(`已达 ${threshold}/${slotCount} 门槛 · 待结算`, `${threshold}/${slotCount} met · settling`)
        : failedCount > maxMiss
          ? L(`已失误 ${failedCount} 段 · 待结算`, `${failedCount} missed · settling`)
          : remainNeed !== null
            ? L(`距 ${threshold}/${slotCount} 门槛还差 ${remainNeed} 面`, `${remainNeed} more to ${threshold}/${slotCount}`)
            : L(`满 ${threshold}/${slotCount} 达标`, `${threshold}/${slotCount} to qualify`);
      const pipsHtml = candles.map((c) => {
        const { tone } = describeCandleSlotDetail(c, r.targetPrice, { roundState: r.rawState });
        const cls = tone === 'win' ? 'pass' : tone === 'lose' ? 'fail' : tone === 'active' ? 'now' : 'idle';
        return `<span class="q-fm-pip ${cls}"${Number(c.index) === threshold ? ' data-gate="1"' : ''}></span>`;
      }).join('');
      heroStatPreviewHtml = `
        <div class="q-finish-meter" id="q-hero-finish-meter" data-qualified="${qualified ?? ''}" data-threshold="${threshold}">
          <div class="q-fm-head">
            <span>${L('冲线进度', 'Finish Line')} <b class="q-num">${qualified !== null ? `${qualified} / ${slotCount}` : `— / ${slotCount}`}</b></span>
            <small>${escapeHtml(tensionLabel)}</small>
          </div>
          <div class="q-fm-pips" aria-hidden="true">${pipsHtml}</div>
        </div>
      `;
    }

    const minStakeRaw = BigInt(PROTOCOL_SPECS.minStakeA9) * 1_000_000_000n;
    const showStarterGuide = Boolean(!local.starterGuideDismissed && shouldShowStarterChestGuide({
      connected: u.connected,
      balanceRaw: currentAvailRaw === null ? null : currentAvailRaw.toString(),
      cardsKnown,
      usableCardCount: usableCards.length,
    }));
    const roundBudget = formatRoundBudgetPresentation(r, { isDemo: config.isDemo });
    const showZeroA9StageStrip = Boolean(
      ui.stage === 'stake' &&
      u.connected &&
      !showStarterGuide &&
      !hasExistingPos &&
      !(isLive && !store.fundsEnabled) &&
      currentAvailRaw !== null &&
      currentAvailRaw < minStakeRaw
    );

    const openOnboardingSheet = (startStep = local.onboardStep) => {
      local.onboardStep = Math.max(0, Math.min(2, startStep));
      const renderSheet = () => {
        openQuestSheet(
          L('新手 3 步说明（100 A9 示例）', '3-Step Guide (100 A9 Example)'),
          renderOnboardingCard(local.onboardStep, { isLive, fundsEnabled: store.fundsEnabled })
        );
        const nextBtn = document.getElementById('q-ob-next');
        if (nextBtn) {
          nextBtn.onclick = () => {
            A9Haptic.light();
            if (local.onboardStep >= 2) {
              local.onboardDismissed = true;
              markOnboardingSeen();
              closeModal();
              paint();
            } else {
              local.onboardStep += 1;
              renderSheet();
            }
          };
        }
        const skipBtn = document.getElementById('q-ob-skip');
        if (skipBtn) {
          skipBtn.onclick = () => {
            A9Haptic.light();
            local.onboardDismissed = true;
            markOnboardingSeen();
            closeModal();
            paint();
          };
        }
        const billBtn = document.getElementById('q-ob-bill-example');
        if (billBtn) {
          billBtn.onclick = () => {
            A9Haptic.light();
            local.onboardDismissed = true;
            markOnboardingSeen();
            openStakePreviewSheet(ui, PROTOCOL_SPECS.minStakeA9, { previewOnly: isLive && !store.fundsEnabled });
          };
        }
        const rulesLink = document.getElementById('q-ob-rules');
        if (rulesLink) {
          rulesLink.onclick = () => {
            local.onboardDismissed = true;
            markOnboardingSeen();
            closeModal();
          };
        }
      };
      renderSheet();
    };

    root.innerHTML = `
      <div class="q-view" id="quest-stage-view" data-stage="${escapeHtml(ui.stage)}" data-deeplink-type="${escapeHtml(local.dlType)}">
        ${deepLinkBannerHtml}
        ${showStarterGuide ? `
          <section class="q-starter-guide" id="q-starter-guide" aria-labelledby="q-starter-guide-title">
            <button class="q-starter-guide-close" id="q-starter-guide-dismiss" type="button" aria-label="${L('关闭新人引导', 'Close starter guide')}">${qIcon('x', 14)}</button>
            <div class="q-starter-guide-copy">
              <b id="q-starter-guide-title">${L('新手起步：0.99 GRAM 体验宝箱', 'Starter: 0.99 GRAM Bronze Chest')}</b>
            </div>
            <div class="q-starter-guide-actions">
              <button class="q-btn q-btn-red q-btn-sm" id="q-starter-guide-buy" type="button">${L('查看青铜箱', 'View Bronze Chest')}</button>
              <button class="q-btn q-btn-ghost q-btn-sm" id="q-starter-guide-cards" type="button">${L('市场买卡', 'Buy Cards')}</button>
            </div>
          </section>
        ` : ''}
        <section class="q-hero ${heroCls}" data-lock-phase="${ui.stage === 'stake' ? (ui.inFirst6h ? 'first6h' : 'standard') : ''}">
          ${r.confirmedUnopened ? `
            <div class="q-hero-label">${L('尚未开轮', 'Not open yet')}</div>
            <div class="q-hero-ctas"><a class="q-btn q-btn-white q-btn-block" href="#/rules">${L('先看规则', 'Read Rules')}</a></div>
            <a class="q-next-warmup" href="#/round?stage=warmup"><span><strong>${L('下关预热', 'Next-stage warm-up')}</strong><small>${local.warmupError ? L('暂时无法读取', 'Temporarily unavailable') : local.warmup ? (local.warmup.open ? L('预约中', 'Open') : L('预约已结束', 'Closed')) : L('正在同步', 'Loading')}</small></span>${qIcon('chevR', 16)}</a>
          ` : `
          <span class="q-corner-badge">${qIcon(ui.stage === 'passed' ? 'trophy' : ui.stage === 'failed' || ui.stage === 'aborted' ? 'shield' : 'lock', 21)}</span>
          <div class="q-hero-top">
            <span class="q-cart-tag">${L(`第 ${pad2(roundId)} 关`, `STAGE ${pad2(roundId)}`)}</span>
            <span class="q-phase-pill">${isLivePulse ? '<i class="q-live-dot"></i>' : ''}${escapeHtml(ui.badgeLabel)}</span>
          </div>
          <div class="q-hero-count q-num" id="${ui.inFirst6h ? 'early-window-cd' : 'round-cd'}">${ui.inFirst6h ? fmtStageCountdown(ui.earlyCountdownMs) : escapeHtml(cdText)}</div>
          ${['stake', 'charge'].includes(ui.stage) ? '' : `<div class="q-hero-sub">${escapeHtml(ui.subtitle)}</div>`}
          <a class="q-next-warmup" href="#/round?stage=warmup">
            <span><strong>${local.warmup?.roundId ? L(`第 ${local.warmup.roundId} 关预热`, `Stage ${local.warmup.roundId} warm-up`) : L('下关预热', 'Next-stage warm-up')}</strong><small>${local.warmupError ? L('暂时无法读取', 'Temporarily unavailable') : local.warmup ? (local.warmup.open ? (local.warmup.isReserved ? L('已预约', 'Reserved') : L('预约中', 'Open')) : L('预约已结束', 'Closed')) : L('正在同步', 'Loading')}</small></span>${qIcon('chevR', 16)}
          </a>
          <details class="q-how-to" data-round-id="${roundId ?? ''}"${riskDetailsOpen ? ' open' : ''}>
            <summary>${L('玩法与风险说明', 'How it works and risks')}${qIcon('chevR', 16)}</summary>
            <div class="q-how-panel">
              ${ui.inFirst6h || roundBudget ? `
              <dl class="q-how-round">
                ${ui.inFirst6h ? `<div><dt>${L('距封盘', 'Lock closes in')}</dt><dd class="q-num" id="round-cd">${escapeHtml(cdText)}</dd></div>` : ''}
                ${roundBudget ? `<div><dt>${escapeHtml(roundBudget.label)}</dt><dd class="q-num">${escapeHtml(roundBudget.amount)}</dd></div>` : ''}
              </dl>` : ''}
              <div class="q-how-columns">
                <div>
                  <h3>${L('怎么通关', 'How to pass')}</h3>
                  <ol class="q-how-steps">
                    <li><strong>${L('24 小时锁仓期', '24-hour lock window')}</strong><span>${L('用冲关卡选额度，锁入等额 A9。', 'Choose your quota with Quest Cards and lock the matching A9.')}</span></li>
                    <li><strong>${L('冲价 12 小时', '12-hour price push')}</strong><span>${L(`封盘后不能加入或退出。每小时均价达到目标价记 1 次，至少 ${threshold}/${slotCount} 次达标通关。`, `Entries and exits close. An hour qualifies if its average price reaches the target. Pass with ${threshold} of ${slotCount} or more.`)}</span></li>
                    <li><strong>${L('通关后领本金和奖金', 'Claim after a pass')}</strong><span>${L('退 100% 本金，奖金按锁仓份额分配。20% 奖金可立即领，余下 80% 分 14 天逐秒解锁。', 'Get 100% of principal back and a reward based on your share of the total locked. Claim 20% at settlement. The other 80% unlocks every second for 14 days.')}</span></li>
                  </ol>
                </div>
                <div>
                  <h3>${L('本金退回多少', 'How much principal comes back')}</h3>
                  <dl class="q-how-refunds">
                    <div>
                      <dt>${L('头矿未通关', 'Missed · First 6H lock')}${ui.stage === 'stake' && ui.inFirst6h ? currentLockLabel : ''}<small>${L('前 6 小时锁入，销毁 5%', 'Locked in the first 6 hours. 5% burned.')}</small></dt>
                      <dd class="q-num">95%</dd>
                    </div>
                    <div>
                      <dt>${L('普通时段未通关', 'Missed · Standard lock')}${ui.stage === 'stake' && !ui.inFirst6h ? currentLockLabel : ''}<small>${L('6 小时后锁入，销毁 10%', 'Locked after the first 6 hours. 10% burned.')}</small></dt>
                      <dd class="q-num">90%</dd>
                    </div>
                    <div>
                      <dt>${L('主动提前解押', 'Early exit')}<small>${L('仅限锁仓期，销毁 15%', 'During locking only. 15% burned.')}</small></dt>
                      <dd class="q-num">85%</dd>
                    </div>
                  </dl>
                  <p class="q-how-note">${L('比例按锁入的 A9 数量计算。网络费另计，A9 价格会波动。', 'Percentages apply to the A9 locked. Network fees are separate, and A9 prices can change.')}</p>
                </div>
              </div>
              ${ui.stage === 'stake' && !hasExistingPos ? heroStatPreviewHtml : ''}
              <a class="q-how-link" href="#/rules">${L('查看完整规则与费用', 'View full rules and fees')}${qIcon('chevR', 14)}</a>
            </div>
          </details>
          ${(ui.stage === 'stake' || ui.stage === 'sealed' || ui.stage === 'charge') ? `
            <div class="q-track">
              <div class="q-seg" style="flex:6"><i style="width:${track.s1.toFixed(1)}%"></i></div>
              <div class="q-seg" style="flex:18"><i style="width:${track.s2.toFixed(1)}%"></i></div>
              <div class="q-seg" style="flex:12"><i style="width:${track.s3.toFixed(1)}%"></i></div>
            </div>
            <div class="q-track-labels">
              <span style="flex:6">${L('头矿 6 小时', 'First 6H')}</span>
              <span style="flex:18">${L('锁仓 18 小时', 'Lock 18H')}</span>
              <span style="flex:12">${L('冲价 12 小时', 'Push 12H')}</span>
            </div>
          ` : ''}
          ${ui.stage === 'stake' && !hasExistingPos ? '' : heroStatPreviewHtml}
          `}
        </section>
        ${warmupCardHtml}
        <div class="q-stage-workspace">
          <aside class="q-stage-side">
            <section class="q-card q-stage-action-card" id="q-stage-action-card" aria-label="${L('我的参赛', 'My participation')}">
              <div class="q-stage-action-heading"><h3>${L('我的参赛', 'My participation')}</h3>
              ${(!isLive || store.state.user.walletVerified) && !local.cardsError && (local.cardsMine || !local.cardsLoading)
                ? `<a href="#/records" class="q-stage-records-link" id="qc-stage-goto-records">${L('参赛记录', 'Stage records')} ›</a>`
                : ''}</div>
              <p class="q-small q-muted">${L('参赛需自备等额 A9 和 GRAM。', 'Cards set entry quota; bring matching A9 & GRAM.')}</p>
              ${(() => {
                if (ui.stage !== 'stake' || (isLive && !store.state.user.walletVerified) || local.cardsError || !local.cardsMine) return '';
                const { usedSlots, maxSlots, remainingSlots, participated } = computeRoundSlotUsage(local.cardsMine, roundId);
                return `<div class="qc-stage-slot-links q-small q-muted q-stage-slots-desktop" id="qc-stage-slot-summary">
                  <span>${L(`本轮卡槽：已用 ${usedSlots}/${maxSlots} · 剩余 ${remainingSlots}`, `Round slots: ${usedSlots}/${maxSlots} used · ${remainingSlots} left`)}</span>
                  ${participated ? `<span>${L('每轮限一次 · 本轮已参与或待核验', 'Once per round · Entered or pending')}</span>` : ''}
                </div>`;
              })()}
              ${heroCtaHtml}
            </section>
            ${poolCardHtml}
          </aside>
          <div class="q-stage-main">
            ${raceCardHtml}
            ${myPosHtml}
          </div>
        </div>
        ${showZeroA9StageStrip ? `
          <div class="q-zero-a9-cta" id="q-stage-zero-a9-strip">
            <span>${L(`当前可用 ${formatRoundA9(currentAvailRaw.toString())}（不足 100 A9 门槛）`, `Available ${formatRoundA9(currentAvailRaw.toString())} (below 100 A9 min)`)}</span>
            <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="q-stage-goto-topup">${L('去宝箱补币 ›', 'Top up in Chest ›')}</button>
          </div>
        ` : ''}
        <div id="qc-stage-newbie-host">${renderOnboardingBanner({ isLive, fundsEnabled: store.fundsEnabled, state: 'loading' })}</div>
        ${(() => {
          if (isLive && !store.state.user.walletVerified) return '';
          if (local.cardsError) {
            return `
              <div class="q-notice red" id="qc-stage-slot-error">
                ${qIcon('info', 16)}
                <div class="q-grow">
                  <div>${escapeHtml(local.cardsError.reason)}</div>
                  <div class="q-small" style="opacity:0.86;margin-top:2px;">${escapeHtml(local.cardsError.nextStep)}</div>
                </div>
                <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-stage-cards-retry">${L('重试读取', 'Retry')}</button>
              </div>
            `;
          }
          return '';
        })()}


        <div class="q-steps3" role="group" aria-label="${L('冲关流程', 'Quest timeline')}">
          <button type="button" class="q-st ${stepClass('lock')}" data-q-step="lock">${qIcon('lock', 17)}${L('锁仓 24 小时', '24H Lock')}<small>${L('头矿止损 5%', 'First 6H 5%')}</small></button>
          <span class="q-arrow">${qIcon('chevR', 15)}</span>
          <button type="button" class="q-st ${stepClass('push')}" data-q-step="push">${qIcon('chart', 17)}${L('冲价 12 小时', '12H Push')}<small>${L('8 / 12 达标', '8 / 12 Met')}</small></button>
          <span class="q-arrow">${qIcon('chevR', 15)}</span>
          <button type="button" class="q-st ${stepClass('win')}" data-q-step="win">${qIcon('trophy', 17)}${L('达标分奖', 'Split Pool')}<small>${L('单人封顶 5×', '5× Cap')}</small></button>
        </div>

        ${historyHtml}
      </div>
    `;

    const riskDetails = root.querySelector('.q-how-to');
    const actionCard = root.querySelector('#q-stage-action-card');
    if (riskDetails && actionCard) actionCard.appendChild(riskDetails);

    const newbieHost = root.querySelector('#qc-stage-newbie-host');
    if (newbieHost) mountNewbieCardPackBanner(newbieHost, {
      navigate,
      showClaimed: Boolean(u.address && local.claimedPackWallet === u.address),
      onShowGuide: () => openOnboardingSheet(local.onboardStep),
      onClaimed: () => {
        local.claimedPackWallet = u.address;
        void loadAuxData();
      },
    });
    const starterDismiss = root.querySelector('#q-starter-guide-dismiss');
    if (starterDismiss) starterDismiss.onclick = () => { local.starterGuideDismissed = true; paint(); };
    const starterBoxBtn = root.querySelector('#q-starter-guide-buy');
    if (starterBoxBtn) starterBoxBtn.onclick = () => navigate('/market?tab=chests&sku=chest_bronze');
    const starterCardsBtn = root.querySelector('#q-starter-guide-cards');
    if (starterCardsBtn) starterCardsBtn.onclick = () => navigate('/market?tab=cards');
    const stageCardsRetry = root.querySelector('#qc-stage-cards-retry');
    if (stageCardsRetry) stageCardsRetry.onclick = () => void loadAuxData();
    root.querySelectorAll('#qc-stage-goto-records').forEach((link) => {
      link.onclick = (e) => { e.preventDefault(); navigate('/records'); };
    });
    if (pendingScrollSelector) {
      root.querySelector(pendingScrollSelector)?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    }
    const obOpenBtn = root.querySelector('#q-ob-open');
    if (obOpenBtn) {
      obOpenBtn.onclick = () => {
        A9Haptic.light();
        openOnboardingSheet(local.onboardStep);
      };
    }
    const obDismissBtn = root.querySelector('#q-ob-dismiss');
    if (obDismissBtn) {
      obDismissBtn.onclick = () => {
        A9Haptic.light();
        local.onboardDismissed = true;
        markOnboardingSeen();
        paint();
      };
    }
    const stepExplainText = {
      lock: L('锁仓 24H（最低 100 A9）：头矿 6H 未通关退 95%（烧 5%），普通时段退 90%（烧 10%），封盘前提前解押退 85%（烧 15%）；按 A9 计，不含 Gas 与币价波动。', '24H lock (min 100 A9): First 6H refunds 95% if missed (-5%), Standard 90% (-10%), early exit 85% (-15%). In A9 units, excl. gas & price changes.'),
      push: L('封盘后 12H 冲价（禁进禁出）：每小时均价 ≥ 目标价记 1 旗，满 8/12 旗通关。', '12H push after close (no entry/exit): hourly avg ≥ target = 1 flag; 8/12 passes.'),
      win: L('通关：全退本金，奖金 20% 秒提、80% 14 天逐秒解锁（封顶 5×）。未通关退 95%/90%，提前解押退 85%（按 A9 计，不含 Gas 与币价波动）。', 'On a pass, get 100% of principal back and 20% of rewards immediately. The other 80% unlocks every second for 14 days (5× reward cap). A miss returns 95% or 90%. Early exit returns 85%. All figures are in A9 before gas and price changes.'),
    };
    const stepTitleText = {
      lock: L('锁仓 24 小时', '24H Lock'),
      push: L('冲价 12 小时', '12H Push'),
      win: L('达标分奖', 'Split Pool'),
    };
    root.querySelectorAll('[data-q-step]').forEach((btn) => {
      btn.onclick = () => {
        A9Haptic.light();
        const key = btn.dataset.qStep;
        openQuestSheet(
          stepTitleText[key] || L('冲关流程', 'Quest Timeline'),
          `<div class="q-small" style="line-height:1.6;">${escapeHtml(stepExplainText[key] || '')}</div>`,
          { footHtml: `<a class="q-btn q-btn-ghost q-btn-block" href="#/rules">${L('查看完整规则', 'View full rules')}</a>` }
        );
      };
    });
    const retryBtn = root.querySelector('#q-stage-retry');
    if (retryBtn) retryBtn.onclick = () => window.dispatchEvent(new Event('a9:force-sync'));

    const pickSlot = (idx, selector) => {
      A9Haptic.light();
      local.selectedFlagIdx = local.selectedFlagIdx === idx ? null : idx;
      paint();
      root.querySelector(`[${selector}="${idx}"]`)?.focus?.({ preventScroll: true });
    };
    root.querySelectorAll('[data-q-flag-idx]').forEach((btn) => {
      btn.onclick = () => pickSlot(Number(btn.dataset.qFlagIdx), 'data-q-flag-idx');
    });
    const racePlot = root.querySelector('#q-race-plot');
    if (racePlot) racePlot.onclick = (event) => {
      const marker = event.target.closest?.('[data-race-point]');
      if (marker) pickSlot(Number(marker.dataset.racePoint), 'data-race-point');
    };

    const shareBtn = root.querySelector('#q-share-round-report');
    if (shareBtn) shareBtn.onclick = () => openRoundReportShareSheet(r);

    const connBtn = root.querySelector('#q-stage-connect');
    if (connBtn) connBtn.onclick = () => tonConnect.openConnectModal(() => {
      renderStageView(root, navigate, _param, query);
      if (store.state.user.connected && ui.stage === 'stake' && store.fundsEnabled) {
        const freshUi = deriveRoundUiState({ detail: store.state.round, user: store.state.user, serverNowMs: serverNowMs() });
        if (freshUi.stage === 'stake') openStakePreviewSheet(freshUi, null, { autoSelectCards: true });
      }
    });

    const billExampleBtn = root.querySelector('#q-open-bill-example');
    if (billExampleBtn) billExampleBtn.onclick = () => openStakePreviewSheet(ui, PROTOCOL_SPECS.minStakeA9, { previewOnly: true, calculator: true });

    const stageTopupBtn = root.querySelector('#q-stage-goto-topup');
    if (stageTopupBtn) stageTopupBtn.onclick = () => { A9Haptic.light(); navigate('/market?from=stake'); };

    const stakeBtn = root.querySelector('#q-open-stake');
    if (stakeBtn) stakeBtn.onclick = () => openStakePreviewSheet(ui, null, { previewOnly: isLive && !store.fundsEnabled, autoSelectCards: true });

    const stageStarterBoxBtn = root.querySelector('#q-stage-starter-box');
    if (stageStarterBoxBtn) stageStarterBoxBtn.onclick = () => navigate('/market?tab=chests&sku=chest_bronze');

    const exitBtn = root.querySelector('#q-open-early-exit');
    if (exitBtn && myTicket) exitBtn.onclick = () => openEarlyExitSheet(myTicket);

    if (local.autoAction === 'stake' && !local.autoStakeOpened && ui.stage === 'stake' && u.connected) {
      const modalRoot = typeof document !== 'undefined' ? document.getElementById('modal-root') : null;
      const modalOpen = Boolean(modalRoot && modalRoot.classList && !modalRoot.classList.contains('hidden'));
      if (!modalOpen) {
        local.autoStakeOpened = true;
        const preselectCardId = local.autoCardId;
        local.autoCardId = null;
        try {
          if (typeof window !== 'undefined' && window.history?.replaceState && String(window.location.hash || '').includes('action=stake')) {
            window.history.replaceState(null, '', '#/round');
            if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
              window.dispatchEvent(new CustomEvent('a9:location-synced'));
            }
          }
        } catch (_) {}
        openStakePreviewSheet(ui, null, { previewOnly: isLive && !store.fundsEnabled, preselectCardId, autoSelectCards: !preselectCardId });
      }
    }

    const wuBtn = root.querySelector('#q-wu-action');
    if (wuBtn) {
      wuBtn.onclick = async () => {
        if (local.warmupBusy) return;
        const uid = getEffectiveUserId(u);
        local.warmupBusy = true;
        paint();
        try {
          if (local.warmup?.isReserved) {
            await cancelWarmup({ roundId: local.warmup.roundId, walletAddress: u.address, userId: uid });
            store.update((s) => { s.user.warmupRegistered = false; });
            showToast(L('已取消本轮预约', 'Warm-up reservation cancelled'));
          } else {
            await registerWarmup({ roundId: local.warmup?.roundId, walletAddress: u.address, userId: uid, referrerId: store.state.referral.referrerId });
            store.update((s) => { s.user.warmupRegistered = true; });
            showToast(L('预约成功！开轮后将推送提醒', 'Reserved! You will be notified at launch'));
          }
          local.warmup = await fetchWarmupCurrent(local.warmup?.roundId || null);
        } catch (e) {
          showToast(e?.message || L('预约操作失败，请重试', 'Warm-up action failed'), 'error');
        } finally {
          local.warmupBusy = false;
          paint();
        }
      };
    }

    const wuInvite = root.querySelector('#q-wu-invite');
    if (wuInvite) wuInvite.onclick = () => copyText(local.warmup.inviteDeepLink, L('已复制预热邀请链接', 'Warm-up invite copied'));

  };

  const loadAuxData = async () => {
    if (isHistoricalTarget()) {
      await loadHistoricalReport(false);
      return;
    }
    const reqAuxSeq = ++auxSeq;
    const r = store.state.round;
    const u = store.state.user;
    const reqWallet = u.connected ? u.address : null;
    const reqRound = r.currentRound;
    const ui = deriveRoundUiState({ detail: r, user: u, serverNowMs: serverNowMs() });
    const needWarmup = true;

    if (isLive && reqWallet) {
      local.portfolioLoading = true;
      if (!local.portfolio) local.portfolioStatus = 'loading';
      local.portfolioError = null;
    } else if (!reqWallet) {
      local.portfolio = null;
      local.portfolioLoading = false;
      local.portfolioStatus = 'idle';
      local.portfolioError = null;
    }
    local.cardsLoading = true;
    local.cardsError = null;
    const tasks = [
      (isLive && reqWallet) ? fetchUserPortfolio(reqWallet) : Promise.resolve(null),
      needWarmup ? fetchWarmupCurrent(null) : Promise.resolve(null),
      (!isLive || store.state.user.walletVerified) ? fetchMyQuestCards() : Promise.resolve(null),
    ];
    tasks.push(isLive && reqWallet && u.walletVerified ? fetchWarmupRewards() : Promise.resolve(null));
    const [pfRes, wuRes, cardsRes, warmupRewardsRes] = await Promise.allSettled(tasks);
    const curWallet = store.state.user.connected ? store.state.user.address : null;
    if (seq !== stageViewSeq || reqAuxSeq !== auxSeq || !root.isConnected) return;
    if (isLive && reqWallet !== curWallet) return;
    if (reqRound !== store.state.round.currentRound) return;

    if (isLive && reqWallet) {
      local.portfolioLoading = false;
      if (pfRes.status === 'fulfilled' && pfRes.value) {
        local.portfolio = pfRes.value;
        local.portfolioStatus = 'ready';
        local.portfolioError = null;
      } else {
        local.portfolioStatus = 'error';
        local.portfolioError = pfRes.status === 'rejected' ? (pfRes.reason?.message || 'LOAD_FAILED') : 'EMPTY_PAYLOAD';
      }
    }
    local.cardsLoading = false;
    if (cardsRes.status === 'fulfilled') {
      local.cardsMine = cardsRes.value;
      local.cardsError = null;
    } else {
      local.cardsMine = null;
      local.cardsError = describeCardLoadError(cardsRes.reason);
    }
    if (needWarmup) {
      if (wuRes.status === 'fulfilled') {
        local.warmup = wuRes.value;
        local.warmupError = null;
      } else {
        local.warmupError = wuRes.reason?.message || L('预热数据暂不可用', 'Warm-up data unavailable');
      }
    }
    local.warmupRewards = warmupRewardsRes.status === 'fulfilled' && Array.isArray(warmupRewardsRes.value?.items)
      ? warmupRewardsRes.value.items : null;
    paint();
  };

  paint();
  void loadAuxData();
}
