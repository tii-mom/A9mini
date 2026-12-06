/**
 * Tab 3 · 宝箱（#/market 及别名 #/internal/market）— A9 Quest 视图层
 *
 * 硬性约束：
 * - 付费购箱开关：同时满足 /api/config 的 presaleHotWallet.open === true 与前端实盘总闸（Demo 放行，Live 只读拦截并提示 LIVE_READONLY_REASON）；
 * - 免费开箱开关：独立读取 /api/config 的 chestMall.openEnabled === true；
 * - Live 模式严格读取 /api/config 下发的 chestMall.skus 与 chestMall.critTiers，缺失时渲染 #live-chest-skus-unavailable，绝不回退演示 SKU；
 * - Live 购箱签名后严禁假开箱：先展示「链上支付确认与热钱包发币中」在途等待态，轮询 fetchPresaleOrders / fetchMyChests 直到订单变为 COMPLETED 且拿到服务端真实结算保底与加赠金额后，才触发开箱剧场动画。
 */

import { store } from '../store.js';
import { config } from '../config.js';
import { loadDemoModule } from '../demo-loader.js';
import { A9Haptic, A9TMA, isReducedMotion } from '../tma.js';
import { A9Audio } from '../audio.js';
import { escapeHtml, formatNum, showToast, closeModal, copyText } from '../components.js';
import { L } from '../i18n.js';
import { tonConnect, canonicalWalletKey, LIVE_READONLY_REASON } from '../tonconnect.js';
import { pendingTxManager } from '../tx-ux.js';
import { deriveRoundUiState } from '../round-state.js';
import { openViralPosterSheet } from '../share.js';
import {
  PROTOCOL_SPECS,
  serverNowMs,
  rawToA9,
  formatRoundA9,
  formatQuestCardReward,
  getWalletSession,
  fetchPublicConfig,
  requestChestPurchaseIntent,
  fetchPresaleOrders,
  cancelPresaleOrder,
  fetchMyChests,
  openChestById,
} from '../data.js';
import {
  qIcon,
  chestArtSvg,
  CHEST_TIER_PALETTE,
  finiteOrNull,
  fmtExactA9,
  fmtIntOrDash,
  fmtRawGramOrDash,
  openQuestSheet,
} from './quest-ui.js';
import {
  mountQuestCardMarketPanel,
  mountQuestCardFusionPanel,
  openQuestCardSupplySheet,
  renderSupplyLedgerEntry,
  createSupplyTransparencyLoader,
} from './quest-cards-ui.js';

let chestViewSeq = 0;
const shownCompletedOrders = new Set();
/** 仅内存保存本会话内「明确未发送」的待支付订单（跨会话/重开/换设备天然为空，严禁落盘） */
const confirmedUnsentOrders = new Map();

export function isExplicitWalletRejection(err) {
  return err?.code === 'USER_REJECTED';
}

export function isFixedA9ChestSku(sku) {
  const baseA9 = finiteOrNull(sku?.baseA9);
  const maxBoostA9 = finiteOrNull(sku?.maxBoostA9);
  const maxA9Provided = sku?.maxA9 !== null && sku?.maxA9 !== undefined && sku?.maxA9 !== '';
  const maxA9 = maxA9Provided ? finiteOrNull(sku.maxA9) : null;
  return baseA9 !== null && baseA9 > 0 && maxBoostA9 === 0 && (!maxA9Provided || maxA9 === baseA9);
}

export function validateFixedA9ChestCatalog(skus) {
  if (!Array.isArray(skus) || skus.some((sku) => !isFixedA9ChestSku(sku))) return [];
  return skus;
}

export function evaluatePresaleOrderResume({
  order,
  wallet,
  network = config.network,
  confirmedUnsent = false,
  fundsEnabled = false,
  presaleOpen = false,
  isLocked = false,
  nowMs = Date.now(),
} = {}) {
  if (!order) return { allowed: false, reason: 'NO_ORDER' };
  const status = normalizePresaleOrderStatus(order);
  if (status !== 'PENDING_PAYMENT' || order.inboundTxHash || order.payoutTxHash || order.refundTxHash) return { allowed: false, reason: 'NOT_PENDING' };
  if (!fundsEnabled || !presaleOpen) return { allowed: false, reason: 'GATE_CLOSED' };
  if (isLocked) return { allowed: false, reason: 'TX_LOCKED' };
  if (!confirmedUnsent) return { allowed: false, reason: 'AMBIGUOUS_CHECK_ONLY' };
  const orderWallet = order.walletAddress || order.wallet || '';
  if (!orderWallet || !wallet || canonicalWalletKey(orderWallet) !== canonicalWalletKey(wallet)) {
    return { allowed: false, reason: 'WALLET_MISMATCH' };
  }
  if (order.network && network && String(order.network).toLowerCase() !== String(network).toLowerCase()) {
    return { allowed: false, reason: 'NETWORK_MISMATCH' };
  }
  const expSec = Number(order.expiresAt);
  if (!Number.isSafeInteger(expSec) || expSec <= 0) return { allowed: false, reason: 'INCOMPLETE_ORDER' };
  if (expSec * 1000 <= nowMs + 30_000) {
    return { allowed: false, reason: 'EXPIRED' };
  }
  const payNano = String(order.payTonNano ?? '').trim();
  const orderId = order.orderId || order.id;
  if (!order.payTo || !orderId || order.memo !== `buy:${orderId}` || !/^\d+$/.test(payNano) || BigInt(payNano) <= 0n) {
    return { allowed: false, reason: 'INCOMPLETE_ORDER' };
  }
  return { allowed: true, reason: 'CONFIRMED_UNSENT' };
}

function catalogTotalGram(sku, price, fee) {
  if (sku.totalPayGram != null) return sku.totalPayGram;
  if (price === null || fee === null) return null;
  return (Math.round(price * 1e9) + Math.round(fee * 1e9)) / 1e9;
}

function formatCatalogGram(value, minimumFractionDigits = 0) {
  const n = finiteOrNull(value);
  if (n === null || n <= 0) return null;
  return n.toLocaleString('en-US', { minimumFractionDigits, maximumFractionDigits: 9 });
}

function getOrderTxExplorerUrl(txHash) {
  const h = String(txHash || '').trim();
  if (!h) return '';
  const isTest = config.network === 'testnet' || String(store.state.round?.protocolConfig?.network || '').toLowerCase() === 'testnet';
  return `${isTest ? 'https://testnet.tonviewer.com/transaction/' : 'https://tonviewer.com/transaction/'}${encodeURIComponent(h)}`;
}

/** 对齐 worker/src/presale-hotwallet.mjs 的 normalizeOrderStatus */
export function normalizePresaleOrderStatus(order) {
  const raw = String(order?.statusCode || order?.status || '').trim().toUpperCase();
  if (!raw) return 'UNKNOWN';
  switch (raw) {
    case 'PENDING_TON':
    case 'AWAITING_PAYMENT':
      return 'PENDING_PAYMENT';
    case 'PAID_A9':
      return order?.payoutTxHash ? 'PAYOUT_SENT' : 'NEEDS_REVIEW';
    case 'REFUNDED_FREE':
    case 'REFUNDED_MINUS_FEE':
      return 'REFUNDED';
    case 'PAYMENT_CONFIRMING':
    case 'CONFIRMING':
      return 'PAYMENT_CONFIRMED';
    case 'PAID':
    case 'PAYING':
      return 'PAYOUT_PENDING';
    case 'BROADCASTED':
      return 'PAYOUT_SENT';
    default:
      return raw;
  }
}

/** 统一订单状态分类、横幅与中英文标签（覆盖 Worker PRESALE_STATUS 全枚举） */
export function describePresaleOrderStatus(order) {
  const status = normalizePresaleOrderStatus(order);
  const table = {
    PENDING_PAYMENT: { group: 'unpaid', inFlight: false, zh: '待支付', en: 'Awaiting Payment', bannerZh: '你有待支付宝箱订单，完成链上转账后将自动进入发币队列。', bannerEn: 'You have an unpaid chest order; transfer GRAM to enter the payout queue.' },
    PAYMENT_CONFIRMED: { group: 'payout', inFlight: true, zh: '支付已确认 · 排队发币', en: 'Payment Confirmed · Queuing A9', bannerZh: '支付已确认，A9 正在排队发往钱包。冲关卡发放进度可在订单详情查看。', bannerEn: 'Payment confirmed. A9 is queued for your wallet. Check card delivery in the order details.' },
    PAYOUT_PENDING: { group: 'payout', inFlight: true, zh: '发币排队中', en: 'Payout Queued', bannerZh: '付款已确认，A9 等待发送至钱包。', bannerEn: 'Payment confirmed. Your A9 is queued for delivery.' },
    PAYOUT_SENT: { group: 'payout', inFlight: true, zh: '发币已发送 · 等待确认', en: 'Payout Sent · Confirming', bannerZh: '热钱包已发送 A9，正在核验链上最终确认，到账后自动开箱。', bannerEn: 'A9 payout sent; awaiting on-chain finality before opening chest.' },
    PAYOUT_RETRY: { group: 'payout', inFlight: true, zh: '发币重试中', en: 'Payout Retrying', bannerZh: '热钱包发币正在自动重试确认中，请耐心等待（绝不重复扣款）。', bannerEn: 'Hot-wallet payout is retrying automatically; awaiting confirmation.' },
    COMPLETED: { group: 'completed', inFlight: false, zh: '已到账', en: 'Completed' },
    PAYMENT_EXCEPTION: { group: 'review', inFlight: false, zh: '支付异常 · 待人工核查', en: 'Payment Exception · Review' },
    NEEDS_REVIEW: { group: 'review', inFlight: false, zh: '待人工核查', en: 'Needs Manual Review' },
    REFUND_PENDING: { group: 'refund', inFlight: false, zh: '退款处理中', en: 'Refund Pending' },
    REFUND_SENT: { group: 'refund', inFlight: false, zh: '退款已发送', en: 'Refund Sent' },
    REFUNDED: { group: 'refund', inFlight: false, zh: '已退款', en: 'Refunded' },
    EXPIRED: { group: 'terminal', inFlight: false, zh: '已过期', en: 'Expired' },
    CANCELLED: { group: 'terminal', inFlight: false, zh: '已取消', en: 'Cancelled' },
    DUST_IGNORED: { group: 'terminal', inFlight: false, zh: '小额粉尘已忽略', en: 'Dust Ignored' },
    FAILED: { group: 'terminal', inFlight: false, zh: '失败', en: 'Failed' },
  };
  const meta = table[status] || { group: 'unknown', inFlight: false, zh: '状态待核实', en: status || 'Pending' };
  return { status, ...meta, label: L(meta.zh, meta.en) };
}

// The payout receipt and the card fulfillment job settle independently.
function cardDeliveryLabel(order) {
  switch (order.cardDeliveryStatus) {
    case 'DONE': {
      const cards = formatQuestCardReward(order.issuedCards);
      return [L('已发至金库', 'Delivered to Vault'), cards].filter(Boolean).join(' · ');
    }
    case 'PENDING': return L('发卡处理中', 'Card delivery in progress');
    case 'NEEDS_REVIEW': return L('发卡待人工核查', 'Card delivery under review');
    default:
      return L('发放状态待核验', 'Delivery unverified');
  }
}

/** 校验并计算宝箱随机加赠数学期望（严格校验权重和 = 100%） */
export function computeChestOddsSummary(critTiers = []) {
  const rows = (Array.isArray(critTiers) ? critTiers : []).filter((o) => {
    const values = [o?.weight, o?.minRatio, o?.maxRatio];
    return values.every((v) => typeof v === 'number' && Number.isFinite(v)) &&
      o.weight >= 0 && o.weight <= 100 && o.minRatio >= 0 && o.maxRatio <= 1 && o.minRatio <= o.maxRatio;
  });
  if (!rows.length) return { rows: [], valid: false, invalidWeight: false, meanMaxRatio: null };
  const weightSum = rows.reduce((s, o) => s + o.weight, 0);
  if (Math.abs(weightSum - 100) >= 0.01) {
    return { rows, valid: false, invalidWeight: true, meanMaxRatio: null };
  }
  const meanMaxRatio = rows.reduce((s, o) => s + (o.weight / 100) * ((o.minRatio + o.maxRatio) / 2), 0);
  return { rows, valid: true, invalidWeight: false, meanMaxRatio };
}

export function computeSkuExpectedStats(sku, critTiers = []) {
  const odds = computeChestOddsSummary(critTiers);
  const baseA9 = finiteOrNull(sku?.baseA9) ?? 0;
  const maxBoostA9 = finiteOrNull(sku?.maxBoostA9) ?? 0;
  if (!odds.valid || odds.meanMaxRatio === null || maxBoostA9 <= 0) {
    return { valid: false, approxBonusA9: null, approxTotalA9: null, pctOfMaxBoost: null, pctOfBase: null };
  }
  const approxBonusA9 = maxBoostA9 * odds.meanMaxRatio;
  const approxTotalA9 = baseA9 + approxBonusA9;
  const pctOfMaxBoost = odds.meanMaxRatio * 100;
  const pctOfBase = baseA9 > 0 ? (approxBonusA9 / baseA9) * 100 : null;
  return { valid: true, approxBonusA9, approxTotalA9, pctOfMaxBoost, pctOfBase };
}

function fmtApproxA9(val) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
  const n = Number(val);
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? formatNum(rounded, 0) : formatNum(rounded, 1);
}

export function settledChestAmounts(order) {
  if (normalizePresaleOrderStatus(order) !== 'COMPLETED') return null;
  const { baseA9Raw, bonusA9Raw, totalA9Raw } = order;
  if (![baseA9Raw, bonusA9Raw, totalA9Raw].every(v => typeof v === 'string' && /^\d+$/.test(v))) return null;
  if (BigInt(baseA9Raw) <= 0n || BigInt(baseA9Raw) + BigInt(bonusA9Raw) !== BigInt(totalA9Raw)) return null;
  return { baseA9Raw, bonusA9Raw, totalA9Raw };
}

/** 校验服务端 /api/presale/orders 回包结构：严格区分合法空数组与坏回包，绝不把非法回包静默当 0 笔。 */
export function validatePresaleOrdersPayload(raw) {
  if (!Array.isArray(raw)) {
    return { valid: false, errorKind: 'bad_payload', orders: null };
  }
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { valid: false, errorKind: 'bad_payload', orders: null };
    }
    const hasId = Boolean(String(item.orderId || item.id || item.memo || '').trim());
    const hasStatus = Boolean(String(item.statusCode || item.status || '').trim());
    if (!hasId || !hasStatus) {
      return { valid: false, errorKind: 'bad_payload', orders: null };
    }
  }
  return { valid: true, errorKind: null, orders: raw };
}

/** 统一归类订单读取错误：区分无权限/未验签、坏回包与网络/服务故障，绝不向用户正文暴露堆栈或内部绑定名。 */
export function classifyOrdersLoadError(err) {
  const code = String(err?.code || '').trim().toUpperCase();
  const status = Number(err?.status);
  if (
    status === 401 ||
    status === 403 ||
    code === 'UNAUTHORIZED' ||
    code === 'FORBIDDEN' ||
    code === 'WALLET_NOT_VERIFIED' ||
    code === 'WALLET_MISMATCH' ||
    code === 'IDENTITY_REQUIRED' ||
    code === 'AUTH_REQUIRED'
  ) {
    return {
      kind: 'auth',
      zh: '当前钱包尚未完成身份核验或无权查询订单，请验证钱包后重试。',
      en: 'Wallet verification or permission is required to view orders. Verify your wallet and retry.',
    };
  }
  if (code === 'BAD_RESPONSE' || err?.errorKind === 'bad_payload') {
    return {
      kind: 'bad_payload',
      zh: '订单数据格式异常，暂无法确认订单数量，请重试。',
      en: 'Malformed order response; order count cannot be confirmed. Please retry.',
    };
  }
  return {
    kind: 'failed',
    zh: '订单读取失败，暂无法确认订单数量，请稍后重试。',
    en: 'Failed to load orders; order count cannot be confirmed. Please retry.',
  };
}

/** 统一到账语义：Live 模式下只有 COMPLETED 且通过 settledChestAmounts 校验才显示「已到账」与实发金额。 */
export function getOrderSettlementMeta(order, isLive = true) {
  const desc = describePresaleOrderStatus(order);
  if (desc.status === 'COMPLETED') {
    if (!isLive) {
      return {
        ...desc,
        trustedSettled: true,
        settlement: null,
        displayLabel: desc.label,
        displayGroup: 'completed',
        amountDisplay: fmtExactA9(order?.totalA9 ?? order?.a9),
      };
    }
    const settlement = settledChestAmounts(order);
    if (!settlement) {
      return {
        ...desc,
        trustedSettled: false,
        settlement: null,
        displayLabel: L('到账金额待核验', 'Settlement Unverified'),
        displayGroup: 'review',
        amountDisplay: '—',
      };
    }
    return {
      ...desc,
      trustedSettled: true,
      settlement,
      displayLabel: desc.label,
      displayGroup: 'completed',
      amountDisplay: formatRoundA9(settlement.totalA9Raw),
    };
  }
  const amountDisplay = isLive
    ? (desc.group === 'refund'
      ? fmtRawGramOrDash(order?.refundTonNano)
      : formatRoundA9(order?.totalA9Raw ?? order?.baseA9Raw ?? order?.a9AmountRaw))
    : fmtExactA9(order?.totalA9 ?? order?.a9);
  return {
    ...desc,
    trustedSettled: false,
    settlement: null,
    displayLabel: desc.label,
    displayGroup: desc.group,
    amountDisplay,
  };
}

function fmtOrdersSyncClock(tsMs) {
  const n = Number(tsMs);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n);
  const pad = (v) => String(v).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

let activeTheaterDismiss = null;

/** 打开全屏开箱剧场（仅在 Demo 模拟完成或 Live 服务端 COMPLETED 拿到真实结算后调用）。 */
export function openQuestChestTheater({ tier = 'gold', title = '', baseA9 = 0, bonusA9 = 0, settlement = null, cardReward = '', showWalletPayout = false, label = '', note = '', remainingCount = 0, primaryAction = null, secondaryAction = null, detailsAction = null, onClose = null, onDismissAll = null } = {}) {
  if (typeof document === 'undefined') return;
  if (typeof activeTheaterDismiss === 'function') {
    activeTheaterDismiss({ silent: true });
  }
  const old = document.getElementById('q-chest-theater');
  if (old) old.remove();

  const pal = CHEST_TIER_PALETTE[String(tier || 'gold').toLowerCase()] || CHEST_TIER_PALETTE.gold;
  const total = Math.max(0, Math.round(Number(baseA9 || 0) + Number(bonusA9 || 0)));
  const amountText = settlement ? formatRoundA9(settlement.totalA9Raw) : `${formatNum(total, 0)} A9`;
  const baseText = settlement ? formatRoundA9(settlement.baseA9Raw) : formatNum(baseA9, 0);
  const bonusText = settlement ? formatRoundA9(settlement.bonusA9Raw) : formatNum(bonusA9, 0);
  const hasBonus = settlement ? BigInt(settlement.bonusA9Raw) > 0n : bonusA9 > 0;
  const rem = Number.isInteger(remainingCount) && remainingCount > 0 ? remainingCount : 0;
  const el = document.createElement('div');
  const previousFocus = document.activeElement;
  const coins = Array.from({ length: 22 }, (_, i) => {
    const angle = (i + 0.5) * Math.PI / 22;
    const distance = 88 + (i * 23 % 63);
    return `<i style="--dx:${Math.round(Math.cos(angle) * distance)}px;--dy:${-Math.round(45 + Math.sin(angle) * distance)}px;--delay:${i % 4 * 35}ms"></i>`;
  }).join('');
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', L('开箱结果', 'Chest result'));
  el.id = 'q-chest-theater';
  el.className = 'q-theater shaking';
  el.style.setProperty('--glow', pal.glow);
  el.innerHTML = `
    <div class="q-th-title">${escapeHtml(title || L('宝箱已到账', 'CHEST SETTLED'))}${rem > 0 ? ` <span class="q-chip q-chip-yellow" style="margin-left:6px;vertical-align:middle;">${L(`还有 ${rem} 个`, `${rem} more`)}</span>` : ''}</div>
    <div class="q-th-chest">${chestArtSvg(tier, 170)}<div class="q-coins" aria-hidden="true">${coins}</div></div>
    <div class="q-th-result">
      <div class="q-th-summary">
        <small>${escapeHtml(label || L('已结算到账', 'Settled'))}</small>
        <div class="q-th-amount q-num">${escapeHtml(showWalletPayout ? amountText : cardReward || amountText)}</div>
      </div>
      ${cardReward && showWalletPayout ? `<div class="q-th-split">${L('冲关卡', 'Quest Cards')} · ${escapeHtml(cardReward)}</div>` : ''}
      ${cardReward ? '' : `<div class="q-th-split">${hasBonus
        ? L(`基础额度 ${baseText} + 额外到账 ${bonusText}`, `Base amount ${baseText} + additional payout ${bonusText}`)
        : L('固定奖励', 'Fixed reward')}</div>`}
      <div class="q-th-note">${escapeHtml(note || L('A9 已直发你的钱包，冲关卡已发进金库。', 'A9 was sent to your wallet and Quest Cards were sent to your Vault.'))}</div>
      <div class="q-th-actions">
        <button class="q-btn q-btn-red q-btn-block" id="q-theater-close" type="button">${qIcon('check', 18, 3)} ${rem > 0 ? L(`收下 · 还有 ${rem} 个`, `Collect · ${rem} more`) : escapeHtml(primaryAction?.label || L('收下', 'Collect'))}</button>
        ${secondaryAction?.label ? `<button class="q-btn q-btn-ghost q-btn-block" id="q-theater-secondary" type="button">${escapeHtml(secondaryAction.label)}</button>` : ''}
        ${rem === 0 && detailsAction?.label ? `<button class="q-btn q-btn-ghost q-btn-block" id="q-theater-details" type="button">${escapeHtml(detailsAction.label)}</button>` : ''}
      </div>
    </div>
  `;
  document.body.appendChild(el);
  A9Audio.confirm();
  const reduced = Boolean(isReducedMotion() || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  let revealTimer = null;
  let closed = false;
  const closeTheater = ({ silent = false, routeLeave = false } = {}) => {
    if (closed) return;
    closed = true;
    if (revealTimer) {
      clearTimeout(revealTimer);
      revealTimer = null;
    }
    document.removeEventListener('keydown', onKeydown);
    if (typeof window !== 'undefined') window.removeEventListener('hashchange', onRouteLeave);
    if (activeTheaterDismiss === closeTheater) activeTheaterDismiss = null;
    if (el.isConnected) el.remove();
    if (!routeLeave) previousFocus?.focus?.({ preventScroll: true });
    if (routeLeave) {
      if (typeof onDismissAll === 'function') onDismissAll();
    } else if (!silent && typeof onClose === 'function') {
      onClose();
    }
  };
  const onRouteLeave = () => closeTheater({ routeLeave: true });
  const onKeydown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeTheater();
      return;
    }
    if (e.key === 'Tab') {
      const btns = ['#q-theater-close', '#q-theater-secondary', '#q-theater-details'].map(selector => el.querySelector(selector)).filter(Boolean);
      if (btns.length) {
        e.preventDefault();
        const cur = typeof document !== 'undefined' ? document.activeElement : null;
        const idx = btns.indexOf(cur);
        const nextIdx = e.shiftKey ? (idx <= 0 ? btns.length - 1 : idx - 1) : (idx === -1 || idx >= btns.length - 1 ? 0 : idx + 1);
        btns[nextIdx].focus?.({ preventScroll: true });
      }
    }
  };
  activeTheaterDismiss = closeTheater;
  document.addEventListener('keydown', onKeydown);
  if (typeof window !== 'undefined') window.addEventListener('hashchange', onRouteLeave);
  const reveal = () => {
    revealTimer = null;
    if (closed || !el.isConnected) return;
    el.classList.remove('shaking');
    el.classList.add('revealed');
    el.querySelector('#q-theater-close')?.focus?.({ preventScroll: true });
    A9Haptic.success();
  };
  if (reduced) reveal();
  else revealTimer = setTimeout(reveal, 700);
  const closeBtn = el.querySelector('#q-theater-close');
  if (closeBtn) closeBtn.onclick = () => {
    closeTheater();
    if (rem === 0 && typeof primaryAction?.onClick === 'function') primaryAction.onClick();
  };
  const secBtn = el.querySelector('#q-theater-secondary');
  if (secBtn && typeof secondaryAction?.onClick === 'function') {
    secBtn.onclick = () => {
      closeTheater({ silent: true });
      secondaryAction.onClick();
    };
  }
  const detailsBtn = el.querySelector('#q-theater-details');
  if (detailsBtn && typeof detailsAction?.onClick === 'function') {
    detailsBtn.onclick = () => {
      closeTheater();
      detailsAction.onClick();
    };
  }
}

export function showFreeChestReward(receipt) {
  const dest = String(receipt?.destination || '').toUpperCase();
  const cards = receipt?.issuedCards ?? receipt?.cards;
  if (dest === 'QUEST_CARDS' || (Array.isArray(cards) && cards.length > 0)) {
    const cardReward = formatQuestCardReward(cards);
    const rewardRaw = /^\d+$/.test(String(receipt?.totalA9Raw ?? receipt?.rewardA9Raw ?? ''))
      ? String(receipt.totalA9Raw ?? receipt.rewardA9Raw)
      : null;
    const parsedRewardA9 = rewardRaw === null ? null : rawToA9(rewardRaw);
    const rewardA9 = parsedRewardA9 !== null && parsedRewardA9 > 0 ? parsedRewardA9 : null;
    if (!cardReward) {
      showToast(L('开箱结果待同步，请刷新宝箱记录', 'Reward pending. Refresh chest history.'), 'amber');
      return;
    }
    openQuestChestTheater({
      tier: receipt.chest?.tier || 'bronze',
      title: L('任务宝箱', 'Task Chest'),
      baseA9: rewardA9 ?? 0,
      cardReward,
      showWalletPayout: rewardA9 !== null,
      label: L('冲关卡直入金库', 'Quest Cards to Vault'),
      note: cards.some((card) => card.tradable === true)
        ? L('可用于冲关锁仓。可交易卡也可去市场卖出。', 'Use the cards for staking. Tradable cards can also be sold on the Market.')
        : L('绑定卡可用于冲关锁仓。', 'Bound cards can be used for staking.'),
      primaryAction: {
        label: L('用这批卡去冲关', 'Use cards to enter'),
        onClick: () => { if (typeof window !== 'undefined') window.location.hash = '#/round?action=stake'; },
      },
      detailsAction: {
        label: L('查看金库', 'View Vault'),
        onClick: () => { if (typeof window !== 'undefined') window.location.hash = '#/rewards'; },
      },
      secondaryAction: {
        label: L('分享开箱结果', 'Share chest result'),
        onClick: () => void openViralPosterSheet({ type: 'chest', context: { totalA9Raw: rewardRaw, cardReward, tierLabel: receipt.chest?.name || receipt.chest?.tier } }),
      },
    });
    return;
  }
  if (!/^\d+$/.test(receipt?.rewardA9Raw)) {
    showToast(L('开箱结果待同步，请刷新宝箱记录', 'Reward pending. Refresh chest history.'), 'amber');
    return;
  }
  const pending = dest === 'PENDING_VAULT';
  const directWallet = dest === 'WALLET' || dest === 'DIRECT_WALLET';
  openQuestChestTheater({
    tier: receipt.chest?.tier || 'bronze',
    title: L('任务宝箱', 'TASK CHEST'),
    baseA9: rawToA9(receipt.rewardA9Raw),
    label: directWallet
      ? L('已直发钱包', 'Sent to wallet')
      : pending
        ? L('历史待核验奖励（只读）', 'Historical reward pending verification (read-only)')
        : L('历史奖励（只读）', 'Historical reward (read-only)'),
    note: directWallet
      ? L('奖励已直发至你的钱包。', 'Reward sent directly to your wallet.')
      : pending
        ? L('这笔旧奖励保留在历史记录中。', 'This legacy reward is retained in history.')
        : L('这笔历史账目仅供核对，当前奖励以冲关卡发放并进入金库。', 'This historical record is for reference. Current rewards issue Quest Cards to your Vault.'),
  });
}

/** 判定付费购箱是否开放（双闸校验） */
export function resolveChestMallGates(roundState, fundsEnabled) {
  const cfg = roundState?.protocolConfig || {};
  const presaleOpen = Boolean(
    cfg.presaleHotWallet?.open === true || roundState?.presale?.open === true
  );
  const freeOpenEnabled = Boolean(
    roundState?.chestMall?.openEnabled === true || cfg.chestMall?.openEnabled === true
  );
  const canBuyPaid = config.isDemo ? true : Boolean(presaleOpen && fundsEnabled);
  const canOpenFree = config.isDemo ? true : Boolean(freeOpenEnabled && fundsEnabled);
  return { presaleOpen, freeOpenEnabled, canBuyPaid, canOpenFree };
}

/** 渲染 Tab 3 · 宝箱主视图（同时导出为 renderInternalMarket 兼容 router.js 与安全回归测试） */
export function renderChestView(root, navigate, _param = null, query = {}) {
  const seq = ++chestViewSeq;
  if (typeof activeTheaterDismiss === 'function') activeTheaterDismiss({ routeLeave: true });
  const isLive = !config.isDemo;
  const fromStake = String(query?.from || '').trim().toLowerCase() === 'stake';
  const rawTab = String(query?.tab || '').trim().toLowerCase();
  const initialSkuId = String(query?.sku || query?.skuId || '').trim();
  let activeSubTab = ['cards', 'trade'].includes(rawTab) ? 'cards' : ['fuse', 'fusion'].includes(rawTab) ? 'fuse' : 'mall';
  let allOrdersExpanded = false;
  let tradeSub = ['buy', 'sell', 'orders'].includes(query.sub) ? query.sub : 'buy';
  let marketInitialTier = /^T[1-5]$/.test(String(query?.tier || '').toUpperCase())
    ? String(query.tier).toUpperCase()
    : null;
  let fusionSelectedTarget = /^T[2-5]$/.test(String(query?.target || '').toUpperCase())
    ? String(query.target).toUpperCase()
    : null;
  let fusionReturnTarget = /^T[2-5]$/.test(String(query?.returnTarget || '').toUpperCase())
    ? String(query.returnTarget).toUpperCase()
    : null;
  const goBackToStake = () => {
    A9Haptic.light();
    if (typeof navigate === 'function') navigate('/round?action=stake');
    else if (typeof window !== 'undefined') window.location.hash = '#/round?action=stake';
  };
  const buildReturnToStakeAction = () => {
    return {
      label: L('马上用刚领的卡去冲关', 'Use the cards I just received'),
      onClick: () => {
        revealQueue.length = 0;
        theaterOpen = false;
        goBackToStake();
      },
    };
  };
  const buildChestPosterAction = (settlement, title, cardReward = '', totalA9 = null) => ({
    label: L('分享开箱结果', 'Share chest result'),
    onClick: () => void openViralPosterSheet({
      type: 'chest',
      context: { totalA9Raw: settlement?.totalA9Raw, totalA9, cardReward, tierLabel: title },
    }),
  });

  const getWalletSnapshot = () => {
    const connected = Boolean(store.state.user.connected && (!isLive || store.state.user.address));
    const address = connected ? String(store.state.user.address || '') : '';
    return { connected, address, key: canonicalWalletKey(address) };
  };
  const isCurrentWallet = (wallet) => {
    const targetKey = canonicalWalletKey(wallet);
    if (!targetKey) return false;
    const cur = getWalletSnapshot();
    return cur.connected && cur.key === targetKey;
  };

  const initialWallet = getWalletSnapshot();
  const activePendingPresale = pendingTxManager.getActive();
  let auxSeq = 0;
  let observedSession = getWalletSession();
  let autoSkuOpened = false;
  let ordersReqSeq = 0;
  let latestAppliedOrdersSeq = 0;
  let activeWalletKey = initialWallet.key;
  let recoveryTimer = null;
  let recoveryWalletKey = null;
  let unsubStore = null;
  const trackedOrderIds = new Set();
  const orderKey = (o) => String(o?.orderId || o?.id || o?.memo || '');
  if (activePendingPresale?.kind === 'presale' && initialWallet.connected) {
    const initId = String(activePendingPresale.refId || activePendingPresale.id || '');
    if (initId) trackedOrderIds.add(initId);
  }
  const stopRecoveryPoller = () => {
    if (recoveryTimer) {
      clearTimeout(recoveryTimer);
      recoveryTimer = null;
    }
    recoveryWalletKey = null;
  };
  let removeForegroundListeners = null;
  const cleanupIfInactive = () => {
    if (seq !== chestViewSeq || !root.isConnected) {
      stopRecoveryPoller();
      if (typeof unsubStore === 'function') {
        const fn = unsubStore;
        unsubStore = null;
        fn();
      }
      if (typeof removeForegroundListeners === 'function') {
        const rm = removeForegroundListeners;
        removeForegroundListeners = null;
        rm();
      }
      return true;
    }
    return false;
  };
  const state = {
    skus: [],
    critTiers: [],
    feed: [],
    orders: [],
    ordersStatus: isLive ? (initialWallet.connected ? 'loading' : 'disconnected') : (initialWallet.connected ? 'empty' : 'disconnected'),
    ordersWalletKey: initialWallet.key,
    ordersLastSyncedAt: null,
    ordersStale: false,
    ordersError: null,
    ordersRefreshing: false,
    myChests: null,
    buying: false,
    openingFree: false,
    waitingOrderId: activePendingPresale?.kind === 'presale' && initialWallet.connected ? (activePendingPresale.refId || activePendingPresale.id) : null,
    waitingOrder: null,
    waitingOrders: [],
  };

  const supply = createSupplyTransparencyLoader();

  const revealQueue = [];
  let theaterOpen = false;
  const flushRevealQueue = () => {
    if (theaterOpen || !revealQueue.length) return;
    if (cleanupIfInactive()) {
      revealQueue.length = 0;
      return;
    }
    const next = revealQueue.shift();
    if (!next || !isCurrentWallet(next.wallet)) {
      flushRevealQueue();
      return;
    }
    theaterOpen = true;
    openQuestChestTheater({
      ...next.opts,
      remainingCount: revealQueue.length,
      onClose: () => {
        theaterOpen = false;
        flushRevealQueue();
      },
      onDismissAll: () => {
        theaterOpen = false;
        revealQueue.length = 0;
      },
    });
  };

  const revealCompletedOrderOnce = (wallet, order, settlement, { deferFlush = false } = {}) => {
    const oid = orderKey(order);
    if (!oid || !settlement) return false;
    const dedupKey = `${canonicalWalletKey(wallet) || 'anon'}:${oid}`;
    if (shownCompletedOrders.has(dedupKey)) return false;
    shownCompletedOrders.add(dedupKey);
    const matchedSku = state.skus.find((s) => s.skuId === order.skuId);
    const tier = String(matchedSku?.tier || order.tier || 'gold').toLowerCase();
    const title = L(matchedSku?.zh || '宝箱', matchedSku?.en || 'Chest');
    revealQueue.push({
      wallet,
      opts: {
        tier,
        title: `${title.toUpperCase()} · #${oid.slice(-6)}`,
        settlement,
        showWalletPayout: true,
        label: L('已到账 · 结算明细可验', 'Settled · Receipt available'),
        note: L(`订单 ${oid} 的 A9 已到钱包。`, `A9 for order ${oid} reached your wallet.`) + (order.skuId ? ` ${L('冲关卡', 'Quest Cards')} · ${cardDeliveryLabel(order)}` : ''),
        cardReward: order.skuId ? cardDeliveryLabel(order) : '',
        primaryAction: order.skuId ? buildReturnToStakeAction() : null,
        detailsAction: {
          label: L('查看订单', 'View order'),
          onClick: () => openOrderDetailSheet(order),
        },
        secondaryAction: buildChestPosterAction(settlement, title, order.skuId ? cardDeliveryLabel(order) : ''),
      },
    });
    if (!deferFlush) flushRevealQueue();
    return true;
  };

  const resetOrdersForWallet = (nextSnap) => {
    stopRecoveryPoller();
    ordersReqSeq += 1;
    latestAppliedOrdersSeq = ordersReqSeq;
    activeWalletKey = nextSnap.key;
    allOrdersExpanded = false;
    state.orders = [];
    state.ordersWalletKey = nextSnap.key;
    state.ordersStatus = nextSnap.connected ? 'loading' : 'disconnected';
    state.ordersLastSyncedAt = null;
    state.ordersStale = false;
    state.ordersError = null;
    state.ordersRefreshing = false;
    state.myChests = null;
    state.waitingOrders = [];
    state.waitingOrder = null;
    state.waitingOrderId = null;
    trackedOrderIds.clear();
    revealQueue.length = 0;
    if (theaterOpen && typeof activeTheaterDismiss === 'function') {
      activeTheaterDismiss({ routeLeave: true });
    }
  };

  const processOrdersUpdate = (wallet, list, { skipScheduleRecovery = false } = {}) => {
    if (cleanupIfInactive() || !isCurrentWallet(wallet)) {
      stopRecoveryPoller();
      return false;
    }
    const wKey = canonicalWalletKey(wallet);
    state.orders = list;
    state.ordersWalletKey = wKey;
    state.ordersStatus = list.length > 0 ? 'ready' : 'empty';
    state.ordersStale = false;
    state.ordersError = null;
    state.ordersRefreshing = false;
    state.ordersLastSyncedAt = serverNowMs();
    const completedToReveal = [];
    const terminalNotices = [];
    const inFlightList = [];
    for (const o of list) {
      const oid = orderKey(o);
      const desc = describePresaleOrderStatus(o);
      const unsentKey = wKey && oid ? `${wKey}:${oid}` : '';
      const isConfirmedUnsent = Boolean(unsentKey && confirmedUnsentOrders.get(unsentKey)?.network === config.network);
      const isPendingConfirming = desc.status === 'PENDING_PAYMENT'
        && Boolean(oid && trackedOrderIds.has(oid))
        && !isConfirmedUnsent
        && !(Number(o.expiresAt) > 0 && Number(o.expiresAt) * 1000 <= serverNowMs());
      if (desc.inFlight || isPendingConfirming) {
        inFlightList.push(o);
        if (oid) trackedOrderIds.add(oid);
      } else if (oid && trackedOrderIds.has(oid)) {
        trackedOrderIds.delete(oid);
        const settlement = settledChestAmounts(o);
        if (settlement) {
          completedToReveal.push({ order: o, settlement });
        } else if (desc.group === 'refund' || desc.group === 'review' || desc.group === 'terminal') {
          terminalNotices.push({ oid, desc });
        }
      }
    }
    state.waitingOrders = inFlightList;
    state.waitingOrder = inFlightList[0] || null;
    state.waitingOrderId = inFlightList[0] ? orderKey(inFlightList[0]) : null;
    paint();
    for (const item of completedToReveal) {
      revealCompletedOrderOnce(wallet, item.order, item.settlement, { deferFlush: true });
    }
    if (completedToReveal.length > 0) flushRevealQueue();
    for (const notice of terminalNotices) {
      showToast(L(`订单 ${notice.oid} 状态更新：${notice.desc.zh}`, `Order ${notice.oid}: ${notice.desc.en}`), 'amber');
    }
    if (inFlightList.length > 0) {
      if (!skipScheduleRecovery) scheduleOrderRecovery(wallet);
      return true;
    }
    stopRecoveryPoller();
    return false;
  };

  /** 统一查单入口：首次加载、手动刷新、详情查单、续付核验、在途轮询共用同一五态与乱序防护语义。 */
  const syncOrdersForWallet = async (wallet, { fresh = false, reason = 'load', skipScheduleRecovery = false } = {}) => {
    if (!isLive) return { ok: true, orders: [] };
    if (cleanupIfInactive()) return { ok: false, unmounted: true };
    const wKey = canonicalWalletKey(wallet);
    if (!wKey || !isCurrentWallet(wallet)) {
      return { ok: false, staleWallet: true };
    }
    if (wKey !== activeWalletKey) {
      resetOrdersForWallet(getWalletSnapshot());
    }
    const reqSeq = ++ordersReqSeq;
    const hasPreservedRecords = state.ordersStatus === 'ready' && state.orders.length > 0 && state.ordersWalletKey === wKey;
    if (hasPreservedRecords) {
      state.ordersRefreshing = true;
    } else {
      state.ordersStatus = 'loading';
      state.ordersError = null;
      state.ordersStale = false;
      state.ordersRefreshing = false;
    }
    if (reason === 'manual' || reason === 'retry' || reason === 'wallet_switch' || (!hasPreservedRecords && reason === 'load')) {
      paint();
    }
    try {
      const raw = await fetchPresaleOrders(wallet, { fresh });
      if (cleanupIfInactive()) return { ok: false, unmounted: true };
      if (!isCurrentWallet(wallet)) return { ok: false, staleWallet: true };
      if (reqSeq < latestAppliedOrdersSeq || reqSeq !== ordersReqSeq) {
        return { ok: false, superseded: true };
      }
      const validated = validatePresaleOrdersPayload(raw);
      if (!validated.valid) {
        const badErr = new Error('Malformed presale orders payload');
        badErr.code = 'BAD_RESPONSE';
        badErr.errorKind = 'bad_payload';
        throw badErr;
      }
      latestAppliedOrdersSeq = reqSeq;
      const hasInFlight = processOrdersUpdate(wallet, validated.orders, { skipScheduleRecovery });
      return { ok: true, orders: validated.orders, hasInFlight };
    } catch (err) {
      if (cleanupIfInactive()) return { ok: false, unmounted: true };
      if (!isCurrentWallet(wallet)) return { ok: false, staleWallet: true };
      if (reqSeq < latestAppliedOrdersSeq || reqSeq !== ordersReqSeq) {
        return { ok: false, superseded: true };
      }
      latestAppliedOrdersSeq = reqSeq;
      state.ordersRefreshing = false;
      const errInfo = classifyOrdersLoadError(err);
      state.ordersError = errInfo;
      if (state.ordersStatus === 'ready' && state.orders.length > 0 && state.ordersWalletKey === wKey) {
        state.ordersStale = true;
      } else {
        allOrdersExpanded = false;
    state.orders = [];
        state.ordersStatus = 'error';
        state.ordersStale = false;
      }
      paint();
      return { ok: false, error: errInfo };
    }
  };

  const scheduleOrderRecovery = (wallet) => {
    const pollMs = Number(typeof window !== 'undefined' && window.__A9_TEST_POLL_MS__) || 3500;
    const wKey = canonicalWalletKey(wallet);
    if (!isLive || !wKey) return;
    if (recoveryTimer && recoveryWalletKey === wKey) return;
    stopRecoveryPoller();
    recoveryWalletKey = wKey;
    let attempts = 0;
    const tick = async () => {
      recoveryTimer = null;
      if (cleanupIfInactive() || !isCurrentWallet(wallet)) {
        stopRecoveryPoller();
        return;
      }
      attempts += 1;
      const res = await syncOrdersForWallet(wallet, { fresh: true, reason: 'poll' });
      if (cleanupIfInactive() || !isCurrentWallet(wallet)) {
        stopRecoveryPoller();
        return;
      }
      if (res.ok) {
        return;
      }
      const keepGoing = state.waitingOrders.length > 0 && state.ordersWalletKey === wKey;
      if (keepGoing && attempts < 24 && isCurrentWallet(wallet)) {
        recoveryTimer = setTimeout(tick, pollMs);
      } else {
        stopRecoveryPoller();
      }
    };
    recoveryTimer = setTimeout(tick, pollMs);
  };

  const resolveCatalog = async (active) => {
    if (isLive) {
      let mall = store.state.round?.chestMall || store.state.round?.protocolConfig?.chestMall;
      if (!mall) {
        try {
          mall = (await fetchPublicConfig())?.chestMall;
        } catch {
          // Missing public config uses the existing catalog retry state.
        }
        if (!active()) return;
      }
      state.skus = validateFixedA9ChestCatalog(mall?.skus);
      state.critTiers = Array.isArray(mall?.critTiers) ? mall.critTiers : [];
    } else {
      const demo = await loadDemoModule();
      state.skus = validateFixedA9ChestCatalog(demo?.DEMO_CHEST_SKUS);
      state.critTiers = demo.DEMO_PAID_CHEST_CRIT_TIERS;
    }
  };

  const openBuySheet = (sku) => {
    if (!isFixedA9ChestSku(sku)) {
      showToast(L('宝箱配置待核验，请稍后重试。', 'Chest configuration needs verification. Please retry later.'), 'amber');
      return;
    }
    const needsWallet = !store.state.user.connected;
    const gates = resolveChestMallGates(store.state.round, store.fundsEnabled);
    const tier = String(sku.tier || 'gold').toLowerCase();
    const pal = CHEST_TIER_PALETTE[tier] || CHEST_TIER_PALETTE.gold;
    const baseA9 = finiteOrNull(sku.baseA9);
    const maxBoost = finiteOrNull(sku.maxBoostA9) ?? 0;
    const isFixedA9 = !(maxBoost > 0);
    const maxTotal = baseA9 !== null ? baseA9 + maxBoost : null;
    const receiptRange = baseA9 === null ? '—' : isFixedA9 ? `${fmtIntOrDash(baseA9)} A9` : `${fmtIntOrDash(baseA9)} – ${fmtIntOrDash(maxTotal)} A9`;
    const evStats = isFixedA9 || maxTotal === null ? null : computeSkuExpectedStats(sku, state.critTiers);
    const guaranteedCards = L(sku.guaranteedCardsZh || '', sku.guaranteedCardsEn || '');
    const rareDropText = L(sku.rareDropZh || '', sku.rareDropEn || '');
    const priceGram = finiteOrNull(sku.priceGram);
    const feeGram = finiteOrNull(sku.deliveryFeeGram ?? PROTOCOL_SPECS.deliveryFeeGram);
    const totalGram = catalogTotalGram(sku, priceGram, feeGram);
    const priceText = formatCatalogGram(priceGram);
    const feeText = formatCatalogGram(feeGram);
    const totalText = formatCatalogGram(totalGram, 2);
    const title = L(sku.zh || sku.name || '宝箱', sku.en || sku.name || 'Chest');

    let blockMsg = '';
    if (isLive && !store.fundsEnabled) blockMsg = LIVE_READONLY_REASON;
    else if (isLive && !gates.presaleOpen) blockMsg = L('宝箱商城付费通道暂未开放，请等待官方开启通知。', 'Paid Chest Mall channel is currently closed.');

    openQuestSheet(
      title,
      `
        <div class="q-purchase-grid" style="--chest-spotlight:${pal.soft};">
          <div class="q-purchase-total">
            <div><span>${L('应付合计', 'Total to pay')}</span><b class="q-num" id="q-buy-total-pay">${totalText ? `${totalText} GRAM` : '—'}</b></div>
            <span class="q-purchase-art" aria-hidden="true">${chestArtSvg(tier, 84)}</span>
          </div>
          <div class="q-purchase-product q-grid2">
          <div class="q-stat"><small>${isFixedA9 ? L('固定 A9', 'Fixed A9') : L('保底', 'Guaranteed')}</small><b class="q-num">${fmtIntOrDash(baseA9)}</b>${baseA9 === null ? '' : '<span>A9</span>'}</div>
          ${isFixedA9
            ? `<div class="q-stat"><small>${L('附赠冲关卡', 'Quest Cards')}</small><b class="q-num">${escapeHtml(guaranteedCards || L('可交易冲关卡', 'Tradable Cards'))}</b>${rareDropText ? `<span>${escapeHtml(rareDropText)}</span>` : ''}</div>`
            : `<div class="q-stat"><small>${L('最高可得', 'Maximum')}</small><b class="q-num">${fmtIntOrDash(maxTotal)}</b>${maxTotal === null ? '' : `<span>A9 · +${fmtIntOrDash(maxBoost)}</span>`}</div>`}
          </div>
        </div>
        <div class="q-purchase-bill">
        <div class="q-kv"><span>${L('箱价', 'Chest Price')}</span><b class="q-num" id="q-buy-chest-price">${priceText ? `${priceText} GRAM` : '—'}</b></div>
        <div class="q-kv"><span>${L('配送费', 'Delivery Fee')}</span><b class="q-num" id="q-buy-delivery-fee">${feeText ? `${feeText} GRAM` : '—'}</b></div>
        <div class="q-kv"><span>${L('异常退款扣费', 'Refund Fee')}</span><b class="q-num">${PROTOCOL_SPECS.refundGasGram.toFixed(2)} GRAM</b></div>
        ${evStats?.valid ? `
          <details class="q-details">
            <summary>${L('平均加赠详情', 'Average bonus details')}</summary>
          <div class="q-kv"><span>${L('平均加赠', 'Avg bonus')}</span><b class="q-num">${L(`约 ${fmtApproxA9(evStats.approxBonusA9)} A9`, `~${fmtApproxA9(evStats.approxBonusA9)} A9`)}</b></div>
          <div class="q-kv"><span>${L('加赠占比', 'Bonus share')}</span><b class="q-num" style="font-size:11px;">${L(`最大加赠的 ${evStats.pctOfMaxBoost.toFixed(2)}%${evStats.pctOfBase !== null ? ` · 约占保底 ${evStats.pctOfBase.toFixed(2)}%` : ''}`, `${evStats.pctOfMaxBoost.toFixed(2)}% of max bonus${evStats.pctOfBase !== null ? ` · ~${evStats.pctOfBase.toFixed(2)}% of base` : ''}`)}</b></div>
          <div class="q-kv"><span>${L('平均到手', 'Avg total')}</span><b class="q-num">${L(`约 ${fmtApproxA9(evStats.approxTotalA9)} A9`, `~${fmtApproxA9(evStats.approxTotalA9)} A9`)}</b></div>
          </details>
        ` : ''}
        </div>
        <div class="q-foot-note">
          ${isFixedA9
            ? L('A9 直发钱包，冲关卡入金库（仅入场额度）。链上网络费另计。', 'A9 goes to your wallet. Quest Cards go to Vault and set your entry quota. Network fees are separate.')
            : L('保底与加赠合并直发钱包。链上网络费另计。', 'Base and bonus go to your wallet together. Network fees are separate.')}
        </div>
        ${blockMsg ? `<div class="q-notice yellow" style="margin-top:10px;">${qIcon('info', 16)}<span>${escapeHtml(blockMsg)}</span></div>` : ''}
      `,
      {
        wide: true,
        footHtml: `<button class="q-btn q-btn-red q-btn-block" id="q-confirm-buy-chest" type="button" ${blockMsg || state.buying || pendingTxManager.isLocked('presale') ? 'disabled' : ''}>
          ${qIcon(needsWallet && !blockMsg ? 'wallet' : 'chest', 18)} ${blockMsg ? L('暂不可下单', 'Ordering unavailable') : needsWallet ? L('连接钱包后下单', 'Connect Wallet to Order') : totalText ? L(`${config.isDemo ? '模拟支付' : '支付'} ${totalText} GRAM`, `${config.isDemo ? 'Simulate payment' : 'Pay'} ${totalText} GRAM`) : L('下单', 'Place order')}
        </button>`,
      }
    );

    const buyBtn = document.getElementById('q-confirm-buy-chest');
    if (buyBtn && !buyBtn.disabled) {
      buyBtn.onclick = async () => {
        if (!store.state.user.connected) {
          tonConnect.openConnectModal(() => {
            if (root.isConnected && store.state.user.connected) openBuySheet(sku);
          });
          return;
        }
        if (state.buying) return;
        const walletAddress = store.state.user.address;
        state.buying = true;
        buyBtn.disabled = true;
        try {
          if (!isLive) {
            const ok = await tonConnect.confirmBeforeSign({
              title: L(`确认购买 ${title}（演示）`, `Confirm ${title} (Demo)`),
              contractLabel: 'Chest Mall Hot Wallet',
              targetAddress: 'EQD_DEMO_CHEST_MALL',
              principalText: receiptRange,
              gasText: feeText ? `${feeText} GRAM` : '—',
              totalText: totalText ? `${totalText} GRAM` : '—',
            });
            if (!ok) return;
            const demo = await loadDemoModule();
            const receipt = demo.demoBuyChest(store.state, sku.skuId);
            if (receipt.error) throw new Error(receipt.error);
            store.notify();
            closeModal();
            const cardReward = formatQuestCardReward(receipt.issuedCards);
            openQuestChestTheater({
              tier,
              title: title.toUpperCase(),
              baseA9: receipt.baseA9,
              cardReward,
              showWalletPayout: true,
              label: L('演示开箱', 'Demo Chest'),
              note: L('固定 A9 已模拟到账，冲关卡已加入演示金库。', 'Fixed A9 was credited in Demo. Quest Cards are in your Demo Vault.'),
              primaryAction: cardReward ? buildReturnToStakeAction() : null,
              detailsAction: {
                label: L('查看金库', 'View Vault'),
                onClick: () => navigate('/rewards'),
              },
              secondaryAction: buildChestPosterAction(null, title, cardReward, receipt.baseA9),
            });
            return;
          }

          const order = await requestChestPurchaseIntent({
            walletAddress,
            skuId: sku.skuId,
            openMode: 'INSTANT',
            referrerId: store.state.referral.referrerId,
          });
          const unsentKey = `${canonicalWalletKey(walletAddress)}:${orderKey(order)}`;
          const orderPayment = fmtRawGramOrDash(order.payTonNano || order.tonNano);
          const orderDeliveryFee = fmtRawGramOrDash(order.deliveryFeeNano);
          let explicitlyCancelled = false;
          const ok = await tonConnect.confirmBeforeSign({
            onDismiss: reason => { explicitlyCancelled = reason === 'user_cancel'; },
            title: L(`确认支付 ${title}`, `Confirm Payment · ${title}`),
            contractLabel: 'Chest Mall Hot Wallet',
            targetAddress: order.payTo,
            principalText: receiptRange,
            gasText: orderDeliveryFee === '—' && feeText ? `${feeText} GRAM` : orderDeliveryFee,
            totalText: orderPayment,
            memo: order.memo || '',
            note: isFixedA9 ? L('A9 发往钱包，保底冲关卡发至金库，可在订单详情分别核验。', 'A9 goes to your wallet and guaranteed Quest Cards go to your Vault. Track both in order details.') : L('支付确认后需等待热钱包自动发币并结算真实加赠金额，到账后自动播放开箱剧场。', 'After signing, wait for on-chain payment confirmation and hot-wallet payout before opening theater plays.'),
          });
          if (!ok) {
            if (explicitlyCancelled && orderKey(order)) confirmedUnsentOrders.set(unsentKey, { network: config.network, at: Date.now() });
            return;
          }
          if (walletAddress !== store.state.user.address || pendingTxManager.isLocked('presale')) return;

          confirmedUnsentOrders.delete(unsentKey);
          let walletResult = null;
          try {
            walletResult = await tonConnect.sendV15PresaleTx(order);
          } catch (sendErr) {
            if (isExplicitWalletRejection(sendErr) && orderKey(order)) {
              confirmedUnsentOrders.set(unsentKey, { network: config.network, at: Date.now() });
            }
            throw sendErr;
          }
          closeModal();
          A9Haptic.success();
          const newOrderId = orderKey(order);
          if (newOrderId) trackedOrderIds.add(newOrderId);
          state.waitingOrder = order;
          state.waitingOrderId = newOrderId;
          paint();

          const tx = pendingTxManager.start({ txId: walletResult?.pendingTxId,
            kind: 'presale',
            title: `${title} 支付与发币确认`,
            titleEn: `${title} Payout Confirming`,
            amountText: orderPayment,
            explorerAddress: order.payTo,
            refId: newOrderId,
            targetRoute: '/market',
            maxAttempts: 18,
          });

          showToast(L('已提交支付，正在等待链上确认与热钱包发币…', 'Payment sent, awaiting on-chain confirmation and A9 payout…'));

          // Live 严格时序：轮询统一经 syncOrdersForWallet 更新同钱包完整订单列表，切钱包不回填、短暂失败不清空已有订单、不误停其他在途订单
          pendingTxManager.pollUntilConfirmed({
            txId: tx?.id,
            intervalMs: Number(typeof window !== 'undefined' && window.__A9_TEST_POLL_MS__) || 4000,
            maxAttempts: 18,
            checkFn: async () => {
              if (cleanupIfInactive() || !isCurrentWallet(walletAddress)) {
                return { terminal: true };
              }
              const [ordersRes] = await Promise.allSettled([
                syncOrdersForWallet(walletAddress, { fresh: true, reason: 'tx_poll', skipScheduleRecovery: true }),
                fetchMyChests(),
              ]);
              if (cleanupIfInactive() || !isCurrentWallet(walletAddress)) {
                return { terminal: true };
              }
              const syncOut = ordersRes.status === 'fulfilled' ? ordersRes.value : null;
              if (!syncOut?.ok || !Array.isArray(syncOut.orders)) {
                return false;
              }
              const list = syncOut.orders;
              const matched = list.find((o) =>
                (o.orderId && o.orderId === order.orderId) ||
                (o.id && o.id === order.id) ||
                (o.memo && order.memo && o.memo === order.memo)
              );
              const settlement = settledChestAmounts(matched);
              if (settlement) {
                return {
                  confirmed: true,
                  order: matched || order,
                  ordersList: list,
                  settlement,
                  detail: '热钱包已完成直发，正在开启宝箱。',
                  detailEn: 'Hot-wallet payout settled; opening chest.',
                };
              }
              if (matched) {
                const desc = describePresaleOrderStatus(matched);
                if (!desc.inFlight && desc.group !== 'unpaid' && desc.group !== 'completed') {
                  processOrdersUpdate(walletAddress, list);
                  return { terminal: true };
                }
              }
              return false;
            },
            onConfirmed: (res) => {
              if (cleanupIfInactive() || !isCurrentWallet(walletAddress)) return;
              const fullList = Array.isArray(res?.ordersList) ? res.ordersList : state.orders;
              processOrdersUpdate(walletAddress, fullList);
              revealCompletedOrderOnce(walletAddress, res?.order || order, res.settlement);
            },
            onTimeout: () => {
              if (!cleanupIfInactive() && isCurrentWallet(walletAddress) && state.ordersStatus === 'ready') {
                processOrdersUpdate(walletAddress, state.orders);
              }
              showToast(L('发币确认耗时较长，请稍后在下方订单记录查看最终状态', 'Payout confirmation taking longer; check your order list below'), 'amber');
            },
          });
        } catch (e) {
          A9Haptic.error();
          showToast(e?.message || L('购箱下单失败，请重试', 'Chest order failed'), 'error');
        } finally {
          state.buying = false;
          if (buyBtn && buyBtn.isConnected) buyBtn.disabled = Boolean(blockMsg || pendingTxManager.isLocked('presale'));
        }
      };
    }
  };

  const openOrderDetailSheet = (initialOrder) => {
    if (!initialOrder) return;
    const targetId = orderKey(initialOrder);
    let curOrder = initialOrder;
    let refreshing = false;
    let resuming = false;
    let cancelling = false;

    const renderDetail = () => {
      const wallet = store.state.user.address || '';
      const gates = resolveChestMallGates(store.state.round, store.fundsEnabled);
      const desc = getOrderSettlementMeta(curOrder, isLive);
      const skuHit = state.skus.find((s) => s.skuId === curOrder.skuId);
      const title = L(skuHit?.zh || '宝箱订单', skuHit?.en || 'Chest Order');
      const demoGram = !isLive ? formatCatalogGram(curOrder.ton, 2) : null;
      const payGramText = demoGram ? `${demoGram} GRAM` : fmtRawGramOrDash(curOrder.payTonNano || curOrder.tonNano);
      const a9Display = desc.status === 'COMPLETED'
        ? desc.amountDisplay
        : (isLive ? formatRoundA9(curOrder.totalA9Raw ?? curOrder.baseA9Raw ?? curOrder.a9AmountRaw) : fmtExactA9(curOrder.totalA9 ?? curOrder.a9));
      const expSec = Number(curOrder.expiresAt);
      const expText = Number.isFinite(expSec) && expSec > 0 ? new Date(expSec * 1000).toLocaleString() : '—';
      const txHash = curOrder.payoutTxHash || curOrder.refundTxHash || curOrder.txHash || curOrder.hash || '';
      const txUrl = isLive && txHash ? getOrderTxExplorerUrl(txHash) : '';
      const unsentKey = wallet && targetId ? `${canonicalWalletKey(wallet)}:${targetId}` : '';
      const unsentRecord = unsentKey ? confirmedUnsentOrders.get(unsentKey) : null;
      const resumeEval = isLive ? evaluatePresaleOrderResume({
        order: curOrder,
        wallet,
        network: config.network,
        confirmedUnsent: Boolean(unsentRecord && unsentRecord.network === config.network),
        fundsEnabled: store.fundsEnabled,
        presaleOpen: gates.presaleOpen,
        isLocked: pendingTxManager.isLocked('presale'),
        nowMs: serverNowMs(),
      }) : { allowed: false, reason: 'DEMO' };
      const isPendingPay = desc.status === 'PENDING_PAYMENT';

      const rawSupportUrl = String(store.state.round?.protocolConfig?.supportUrl || config.supportUrl || '').trim();
      const supportUrl = /^https:\/\//i.test(rawSupportUrl) ? rawSupportUrl : '';
      openQuestSheet(
        L(`订单详情 · ${title}`, `Order Detail · ${title}`),
        `
          <div id="q-chest-order-detail-sheet" data-order-id="${escapeHtml(targetId)}" data-order-status="${escapeHtml(desc.status)}" data-order-settled-trusted="${desc.trustedSettled ? '1' : '0'}" data-support-configured="${supportUrl ? '1' : '0'}">
            <div class="q-kv"><span>${L('订单编号', 'Order ID')}</span><b class="q-num" id="q-order-detail-id" style="word-break:break-all;">${escapeHtml(targetId || '—')}</b></div>
            <div class="q-kv"><span>${L('A9 付款与发币状态', 'Payment and A9 payout')}</span><b>${escapeHtml(desc.displayLabel)}</b></div>
            <div class="q-kv"><span>${L('商品与配送合计', 'Total Paid (incl. delivery)')}</span><b class="q-num">${escapeHtml(payGramText)}</b></div>
            ${desc.group === 'refund' ? `<div class="q-kv"><span>${L('退款金额', 'Refund Amount')}</span><b class="q-num">${escapeHtml(fmtRawGramOrDash(curOrder.refundTonNano))}</b></div>` : ''}
            <div class="q-kv"><span>${L('钱包对应 A9 数量', 'Wallet payout amount')}</span><b class="q-num">${escapeHtml(a9Display)}</b></div>
            ${curOrder.skuId && (desc.status === 'COMPLETED' || curOrder.cardDeliveryStatus) ? `<div class="q-kv" id="q-order-card-delivery"><span>${L('冲关卡 · 金库', 'Quest Cards · Vault')}</span><b>${escapeHtml(cardDeliveryLabel(curOrder))}</b></div>` : ''}
            ${curOrder.memo ? `<div class="q-kv"><span>Memo</span><b class="q-num" style="word-break:break-all;">${escapeHtml(curOrder.memo)}</b></div>` : ''}
            ${isPendingPay ? `<div class="q-kv"><span>${L('到期时间', 'Expires At')}</span><b class="q-num">${escapeHtml(expText)}</b></div>` : ''}
            ${txHash ? `
              <div class="q-kv">
                <span>${desc.group === 'refund' ? L('退款交易哈希', 'Refund Tx Hash') : L('链上交易哈希', 'Tx Hash')}</span>
                <b class="q-num" style="word-break:break-all;">${escapeHtml(String(txHash).slice(0, 18))}…</b>
              </div>
            ` : ''}
            ${isPendingPay && !resumeEval.allowed ? `
              <div class="q-notice yellow" id="q-order-check-only-note" style="margin-top:10px;">
                ${qIcon('shield', 16)}
              <span>${L('请查原单，勿重复付款；未付款订单到期失效。', 'Check the original order; do not pay again. Unpaid orders expire.')}</span>
              </div>
            ` : ''}
            ${isPendingPay && resumeEval.allowed ? `
              <div class="q-notice blue" id="q-order-resume-ready-note" style="margin-top:10px;">
                ${qIcon('info', 16)}
                <span>${L('订单未付款，续付前先刷新状态；不付款到期自动失效。', 'Unpaid order; status refreshes before payment. Expires automatically if unpaid.')}</span>
              </div>
            ` : ''}
            ${!isPendingPay && desc.group === 'refund' ? `
              <div class="q-notice blue" style="margin-top:10px;">
                ${qIcon('info', 16)}
                <span>${L('可在区块浏览器查看退款。', 'Check your refund on the block explorer.')}</span>
              </div>
            ` : ''}
            ${supportUrl ? `
              <div class="q-notice blue" id="q-order-support-ready" style="margin-top:10px;">
                ${qIcon('info', 16)}
                <span>${L('如需协助请复制订单编号联系支持，切勿提供私钥或助记词。', 'Copy your Order ID above to contact support. Never share private keys or seed phrases.')}</span>
              </div>
            ` : `
              <div class="q-notice yellow" id="q-order-support-pending" style="margin-top:10px;">
                ${qIcon('info', 16)}
                <span>${L('客服渠道暂未配置，请复制保留订单编号（切勿向任何人提供私钥或助记词）。', 'Support is not configured yet. Save your Order ID above (never share private keys or seed phrases).')}</span>
              </div>
            `}
          </div>
        `,
        {
          footHtml: `
            <div class="q-btn-row" style="flex-wrap:wrap;">
              ${targetId ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm" id="q-order-copy-id">${qIcon('copy', 14)} ${L('复制订单编号', 'Copy Order ID')}</button>` : ''}
              ${isLive ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm q-grow" id="q-order-refresh-btn" ${refreshing || resuming ? 'disabled' : ''}>${qIcon('refresh', 15)} ${refreshing ? L('查单中…', 'Refreshing…') : L('刷新支付状态', 'Refresh Status')}</button>` : ''}
              ${txUrl ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm" id="q-order-explorer-btn">${L('查看回执', 'Explorer')}</button>` : ''}
              ${supportUrl ? `<button type="button" class="q-btn q-btn-blue q-btn-sm" id="q-order-support-btn">${L('联系支持', 'Contact Support')}</button>` : ''}
              ${isLive && isPendingPay && !curOrder.inboundTxHash ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm" id="q-order-cancel-btn" ${refreshing || resuming || cancelling ? 'disabled' : ''}>${cancelling ? L('取消中…', 'Cancelling…') : L('取消未付款订单', 'Cancel Unpaid Order')}</button>` : ''}
              ${resumeEval.allowed ? `<button type="button" class="q-btn q-btn-red q-btn-sm q-grow" id="q-order-resume-pay-btn" ${refreshing || resuming ? 'disabled' : ''}>${resuming ? L('核验中…', 'Verifying…') : L('刷新后继续支付', 'Refresh & Pay')}</button>` : ''}
            </div>
          `,
        }
      );

      const copyIdBtn = document.getElementById('q-order-copy-id');
      if (copyIdBtn && targetId) {
        copyIdBtn.onclick = () => copyText(targetId, L(`已复制订单编号 ${targetId}`, `Copied Order ID ${targetId}`));
      }
      const supportBtn = document.getElementById('q-order-support-btn');
      if (supportBtn && supportUrl) supportBtn.onclick = () => A9TMA.openExternalLink(supportUrl);
      const expBtn = document.getElementById('q-order-explorer-btn');
      if (expBtn && txUrl) expBtn.onclick = () => A9TMA.openExternalLink(txUrl);

      const refreshBtn = document.getElementById('q-order-refresh-btn');
      if (refreshBtn && isLive) {
        refreshBtn.onclick = async () => {
          if (refreshing || !wallet) return;
          refreshing = true;
          renderDetail();
          try {
            const res = await syncOrdersForWallet(wallet, { fresh: true, reason: 'detail_refresh' });
            if (res.ok && Array.isArray(res.orders)) {
              const fresh = res.orders.find((o) => orderKey(o) === targetId);
              if (fresh) curOrder = fresh;
              showToast(L('已刷新最新订单状态', 'Order status refreshed'));
            } else if (!res.staleWallet && !res.unmounted && !res.superseded) {
              showToast(L(res.error?.zh || '刷新订单状态失败，请重试', res.error?.en || 'Failed to refresh order status'), 'error');
            }
          } finally {
            refreshing = false;
            if (document.getElementById('q-chest-order-detail-sheet') && isCurrentWallet(wallet)) renderDetail();
          }
        };
      }

      const cancelBtn = document.getElementById('q-order-cancel-btn');
      if (cancelBtn && isLive) {
        cancelBtn.onclick = async () => {
          if (cancelling || refreshing || resuming || !wallet || !targetId) return;
          // 钱包签名在途时禁止取消，避免与正在广播的付款竞争
          if (pendingTxManager.isLocked('presale')) {
            showToast(L('付款确认中，请稍后查单', 'Payment is confirming. Check the order later.'), 'amber');
            return;
          }
          cancelling = true;
          renderDetail();
          try {
            await cancelPresaleOrder(targetId);
            const res = await syncOrdersForWallet(wallet, { fresh: true, reason: 'order_cancel' });
            const fresh = res.ok && Array.isArray(res.orders) ? res.orders.find((o) => orderKey(o) === targetId) : null;
            if (fresh) curOrder = fresh;
            showToast(L('订单已取消；若该笔款项稍后到账，将按规则原路退款。', 'Order cancelled. If this payment still arrives, it will be refunded by the rules.'));
          } catch (e) {
            showToast(L(e?.code === 'ORDER_NOT_CANCELLABLE' ? '该订单已入账或已失效，请刷新查看' : '取消失败，请刷新后重试', 'Cancel failed. Refresh and retry.'), 'error');
          } finally {
            cancelling = false;
            if (document.getElementById('q-chest-order-detail-sheet') && isCurrentWallet(wallet)) renderDetail();
          }
        };
      }

      const resumeBtn = document.getElementById('q-order-resume-pay-btn');
      if (resumeBtn && isLive) {
        resumeBtn.onclick = async () => {
          if (resuming || refreshing || !wallet || pendingTxManager.isLocked('presale')) return;
          resuming = true;
          renderDetail();
          const refreshPayableOrder = async (expected) => {
            const res = await syncOrdersForWallet(wallet, { fresh: true, reason: 'resume_check' });
            if (!res.ok || !Array.isArray(res.orders) || !isCurrentWallet(wallet)) return null;
            const latest = res.orders.find(o => orderKey(o) === targetId) || null;
            if (latest) curOrder = latest;
            const gate = evaluatePresaleOrderResume({
              order: latest,
              wallet,
              confirmedUnsent: confirmedUnsentOrders.get(unsentKey)?.network === config.network,
              fundsEnabled: store.fundsEnabled,
              presaleOpen: resolveChestMallGates(store.state.round, store.fundsEnabled).presaleOpen,
              isLocked: pendingTxManager.isLocked('presale'),
              nowMs: serverNowMs(),
            });
            if (!gate.allowed || latest.payTo !== expected.payTo || latest.memo !== expected.memo ||
                latest.payTonNano !== expected.payTonNano || latest.expiresAt !== expected.expiresAt) {
              showToast(L('订单状态或支付参数已变化，请查单确认', 'Order state or payment details changed. Check the order.'), 'amber');
              return null;
            }
            return latest;
          };
          try {
            const fresh = await refreshPayableOrder(initialOrder);
            if (!fresh) return;
            const ok = await tonConnect.confirmBeforeSign({
              title: L(`继续支付 · ${title}`, `Resume Payment · ${title}`),
              contractLabel: 'Chest Mall Hot Wallet',
              targetAddress: fresh.payTo,
              principalText: formatRoundA9(fresh.totalA9Raw ?? fresh.baseA9Raw ?? fresh.a9AmountRaw),
              gasText: `${PROTOCOL_SPECS.deliveryFeeGram.toFixed(2)} GRAM`,
              totalText: fmtRawGramOrDash(fresh.payTonNano),
              memo: fresh.memo || '',
              note: L('已复核原订单状态仍为待支付且收款地址/Memo/金额一致。', 'Verified order is still pending with matching recipient, memo, and amount.'),
            });
            if (!ok) return;
            const latest = await refreshPayableOrder(fresh);
            if (!latest || !confirmedUnsentOrders.delete(unsentKey)) return;
            let walletResult = null;
            try {
              walletResult = await tonConnect.sendV15PresaleTx(latest);
            } catch (sendErr) {
              if (isExplicitWalletRejection(sendErr)) {
                confirmedUnsentOrders.set(unsentKey, { network: config.network, at: Date.now() });
              }
              throw sendErr;
            }
            closeModal();
            A9Haptic.success();
            trackedOrderIds.add(targetId);
            state.waitingOrderId = targetId;
            paint();
            const tx = pendingTxManager.start({ txId: walletResult?.pendingTxId,
              kind: 'presale',
              title: `${title} 继续支付确认`,
              titleEn: `${title} Payout Confirming`,
              amountText: fmtRawGramOrDash(latest.payTonNano),
              explorerAddress: latest.payTo,
              refId: targetId,
              targetRoute: '/market',
              maxAttempts: 18,
            });
            showToast(L('已重新发起支付，正在等待链上确认…', 'Payment sent; awaiting on-chain confirmation…'));
            pendingTxManager.pollUntilConfirmed({
              txId: tx?.id,
              intervalMs: Number(typeof window !== 'undefined' && window.__A9_TEST_POLL_MS__) || 4000,
              maxAttempts: 18,
              checkFn: async () => {
                if (cleanupIfInactive() || !isCurrentWallet(wallet)) return { terminal: true };
                const res = await syncOrdersForWallet(wallet, { fresh: true, reason: 'resume_poll', skipScheduleRecovery: true });
                if (!res?.ok || !Array.isArray(res.orders)) return false;
                const matched = res.orders.find((o) => orderKey(o) === targetId);
                const settlement = settledChestAmounts(matched);
                if (settlement) {
                  return {
                    confirmed: true,
                    order: matched || latest,
                    ordersList: res.orders,
                    settlement,
                    detail: '热钱包已完成直发，正在开启宝箱。',
                    detailEn: 'Hot-wallet payout settled; opening chest.',
                  };
                }
                if (matched) {
                  const mDesc = describePresaleOrderStatus(matched);
                  if (!mDesc.inFlight && mDesc.group !== 'unpaid' && mDesc.group !== 'completed') {
                    processOrdersUpdate(wallet, res.orders);
                    return { terminal: true };
                  }
                }
                return false;
              },
              onConfirmed: (res) => {
                if (cleanupIfInactive() || !isCurrentWallet(wallet)) return;
                const fullList = Array.isArray(res?.ordersList) ? res.ordersList : state.orders;
                processOrdersUpdate(wallet, fullList);
                revealCompletedOrderOnce(wallet, res?.order || latest, res.settlement);
              },
            });
            scheduleOrderRecovery(wallet);
          } catch (e) {
            showToast(e?.message || L('续付失败，请刷新查单确认状态', 'Resume payment failed; refresh order status'), 'error');
          } finally {
            resuming = false;
            if (document.getElementById('q-chest-order-detail-sheet')) renderDetail();
          }
        };
      }
    };

    renderDetail();
  };

  const paint = () => {
    if (seq !== chestViewSeq || !root.isConnected) return;
    const focusedTabs = root.contains?.(document.activeElement) ? document.activeElement?.dataset : null;
    const focusedTab = focusedTabs?.chestTab;
    const focusedTradeTab = focusedTabs?.qcTradeTab;
    const gates = resolveChestMallGates(store.state.round, store.fundsEnabled);
    const skus = state.skus;
    const hasCatalog = skus.length > 0;
    const hasVariableA9Sku = skus.some((s) => finiteOrNull(s.maxBoostA9) > 0);
    const orders = isLive ? state.orders : (store.state.market?.records || []).filter(o => o.skuId);

    const starterChest = Array.isArray(state.myChests?.freeChests)
      ? state.myChests.freeChests.find((c) => c.status === 'READY' || c.canOpen)
      : null;

    const starterReward = formatQuestCardReward(starterChest?.rewardCards);
    const freeBannerHtml = starterChest ? `
      <div class="q-row" style="margin-top:12px;padding:10px 12px;border-radius:14px;background:var(--q-surface-2);color:var(--q-ink);">
        <span class="q-badge gold">${qIcon('chest', 16)}</span>
        <div class="q-grow">
          <b style="display:block;font-size:13px;">${escapeHtml(L(starterChest.labelZh || '免费任务宝箱', starterChest.labelEn || 'Free Task Chest'))}</b>
          <span class="q-small q-num">${escapeHtml(starterReward || L('冲关卡奖励待同步', 'Card reward awaiting sync'))}</span>
        </div>
        <button class="q-btn q-btn-red q-btn-sm" id="q-open-free-chest" type="button" ${gates.canOpenFree ? '' : 'disabled'}>
          ${gates.canOpenFree ? L('免费开启', 'Open Free') : L('暂未开放', 'Closed')}
        </button>
      </div>
    ` : `
      <div style="margin-top:10px;">
        <a class="q-chip" href="#/team" id="q-chest-free-progress-link" style="text-decoration:none;">${L('免费宝箱进度 ›', 'View 5-Tier Free Task Chests ›')}</a>
      </div>
    `;

    const catalogHtml = !hasCatalog ? `
      <section class="q-card" id="live-chest-skus-unavailable">
        <div class="q-card-h">
          <h3>${qIcon('info', 18)} ${L('宝箱目录暂不可用', 'Chest Catalog Unavailable')}</h3>
          <span class="q-chip q-chip-red">${L('待同步', 'Pending')}</span>
        </div>
        <div class="q-small q-muted" style="line-height:1.55;margin-bottom:10px;">
          ${L('宝箱暂时无法加载，请重试。', 'Could not load chests. Try again.')}
        </div>
        <button class="q-btn q-btn-ghost q-btn-sm" id="q-chest-retry" type="button">${qIcon('refresh', 15)} ${L('重试', 'Retry')}</button>
      </section>
    ` : (() => {
      const isFixedCatalog = !hasVariableA9Sku;
      return `
      <section aria-label="${L('宝箱档位', 'Chest tiers')}" data-fixed-a9-catalog="${isFixedCatalog ? '1' : '0'}">
        ${isFixedCatalog ? '' : `<div class="q-chest-legend" aria-hidden="true"><span>${L('保底', 'Guaranteed')}</span><span>${L('随机加赠', 'Random bonus')}</span></div>`}
        <div class="q-chest-grid">
        ${skus.map((sku) => {
          const tier = String(sku.tier || 'bronze').toLowerCase();
          const pal = CHEST_TIER_PALETTE[tier] || CHEST_TIER_PALETTE.gold;
          const baseA9 = finiteOrNull(sku.baseA9);
          const maxBoost = finiteOrNull(sku.maxBoostA9) ?? 0;
          const isFixedSku = !(maxBoost > 0);
          const maxTotal = baseA9 !== null ? baseA9 + maxBoost : null;
          const priceGramNum = finiteOrNull(sku.priceGram);
          const feeGramNum = finiteOrNull(sku.deliveryFeeGram ?? PROTOCOL_SPECS.deliveryFeeGram);
          const totalGramVal = catalogTotalGram(sku, priceGramNum, feeGramNum);
          const priceGram = formatCatalogGram(priceGramNum);
          const feeGram = formatCatalogGram(feeGramNum, 2);
          const totalGram = formatCatalogGram(totalGramVal, 2);
          const baseW = !isFixedSku && maxTotal > 0 && baseA9 >= 0 ? Math.round(baseA9 / maxTotal * 100) : null;
          const title = L(sku.zh || sku.name || tier, sku.en || sku.name || tier);
          const featured = tier === 'legendary';
          const skuEv = !isFixedSku && baseW !== null ? computeSkuExpectedStats(sku, state.critTiers) : null;
          const gCards = L(sku.guaranteedCardsZh || '', sku.guaranteedCardsEn || '');
          const rDrop = L(sku.rareDropZh || '', sku.rareDropEn || '');
          return `
            <button type="button" class="q-chest-card tier-${escapeHtml(tier)}${featured ? ' featured' : ''}" data-pick-sku="${escapeHtml(sku.skuId)}" style="--tcol:${featured ? pal.trim : pal.body};--tsoft:${pal.soft};">
              <span class="q-art">${chestArtSvg(tier, 48)}</span>
              <span class="q-nm">${escapeHtml(title)}</span>
              <span class="q-pr q-num">${totalGram ? `${totalGram} <small>GRAM</small>` : (priceGram ? `${priceGram} <small>GRAM</small>` : '—')}</span>
              ${isFixedSku
                ? `<span class="q-rg q-num" data-fixed-a9="1">${fmtIntOrDash(baseA9)} A9</span>`
                : `<span class="q-rg q-num">${baseW === null ? '—' : `<span class="q-sr-only">${L('保底到最高', 'Guaranteed to maximum')}</span>${fmtIntOrDash(baseA9)} – ${fmtIntOrDash(maxTotal)} A9`}</span>`}
            </button>
          `;
        }).join('')}
        </div>
      </section>
    `;
    })();

    const oddsSummary = computeChestOddsSummary(state.critTiers);
    const oddsRows = oddsSummary.rows;
    const curWallet = getWalletSnapshot();
    const ordersStatus = isLive
      ? (!curWallet.connected ? 'disconnected' : state.ordersStatus)
      : (!curWallet.connected ? 'disconnected' : (orders.length > 0 ? 'ready' : 'empty'));
    const ordersVisible = ordersStatus === 'ready' ? [...orders].sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)) : [];
    const ordersError = isLive ? state.ordersError : null;
    const ordersStale = Boolean(isLive && ordersStatus === 'ready' && state.ordersStale && ordersError);
    const syncClock = fmtOrdersSyncClock(state.ordersLastSyncedAt);
    const waitingDesc = state.waitingOrder ? describePresaleOrderStatus(state.waitingOrder) : null;
    const unpaidOrder = !state.waitingOrderId && isLive && ordersStatus === 'ready'
      ? ordersVisible.find((o) => describePresaleOrderStatus(o).status === 'PENDING_PAYMENT') || null
      : null;

    const ordersBadgeHtml = ordersStatus === 'disconnected'
      ? `<span class="q-chip">${L('未连接', 'Disconnected')}</span>`
      : ordersStatus === 'loading'
        ? `<span class="q-chip">${L('读取中…', 'Loading…')}</span>`
        : ordersStatus === 'error'
          ? `<span class="q-chip q-chip-red">${ordersError?.kind === 'auth' ? L('需核验', 'Verify') : L('读取失败', 'Failed')}</span>`
          : ordersStatus === 'empty'
            ? `<span class="q-chip q-num">0</span>`
            : `<span class="q-chip q-num">${formatNum(ordersVisible.length)}</span>`;

    const ordersBodyHtml = ordersStatus === 'disconnected' ? `
      <div class="q-small q-muted" id="q-chest-orders-disconnected" style="line-height:1.55;margin-bottom:10px;">
        ${L('连接钱包后可查询当前钱包的购箱订单与到账状态。', 'Connect your wallet to view chest orders and payout status.')}
      </div>
      <button class="q-btn q-btn-ghost q-btn-sm" id="q-chest-orders-connect" type="button">${qIcon('wallet', 15)} ${L('连接钱包查单', 'Connect Wallet')}</button>
    ` : ordersStatus === 'loading' ? `
      <div class="q-small q-muted" id="q-chest-orders-loading" style="line-height:1.55;">
        ${L('正在读取当前钱包的购箱订单…', 'Loading chest orders for the current wallet…')}
      </div>
    ` : ordersStatus === 'error' ? `
      <div class="q-notice yellow" id="q-chest-orders-error" data-error-kind="${escapeHtml(ordersError?.kind || 'failed')}" style="margin-bottom:10px;">
        ${qIcon('info', 16)}
        <span>${escapeHtml(L(ordersError?.zh || '订单读取失败，暂无法确认订单数量，请重试。', ordersError?.en || 'Failed to load orders; order count cannot be confirmed. Please retry.'))}</span>
      </div>
      <div class="q-btn-row">
        ${ordersError?.kind === 'auth' ? `<button class="q-btn q-btn-red q-btn-sm" id="q-chest-orders-verify" type="button">${qIcon('wallet', 15)} ${L('验证钱包', 'Verify Wallet')}</button>` : ''}
        <button class="q-btn q-btn-ghost q-btn-sm" id="q-chest-orders-retry" type="button">${qIcon('refresh', 15)} ${L('重试查单', 'Retry')}</button>
      </div>
    ` : ordersStatus === 'empty' ? `
      <div class="q-row" style="justify-content:space-between;gap:8px;align-items:center;">
        <div class="q-small q-muted" id="q-chest-orders-empty">${L('当前钱包暂无订单。', 'This wallet has no orders.')}${syncClock ? ` · ${L(`更新于 ${syncClock}`, `Updated ${syncClock}`)}` : ''}</div>
        ${isLive ? `<button class="q-btn q-btn-ghost q-btn-sm" id="q-chest-orders-refresh" type="button" ${state.ordersRefreshing ? 'disabled' : ''}>${qIcon('refresh', 14)} ${state.ordersRefreshing ? L('刷新中…', 'Refreshing…') : L('刷新', 'Refresh')}</button>` : ''}
      </div>
    ` : `
      ${ordersStale ? `
        <div class="q-notice yellow" id="q-chest-orders-stale-notice" data-error-kind="${escapeHtml(ordersError?.kind || 'failed')}" style="margin-bottom:10px;">
          ${qIcon('info', 16)}
          <span class="q-grow">${escapeHtml(L('更新失败，当前保留上次成功记录。', 'Refresh failed; showing last confirmed orders.'))}${syncClock ? ` ${escapeHtml(L(`上次更新 ${syncClock}`, `Last updated ${syncClock}`))}` : ''}</span>
          <button class="q-btn q-btn-ghost q-btn-sm" id="q-chest-orders-retry" type="button" style="flex:0 0 auto;">${qIcon('refresh', 14)} ${L('重试', 'Retry')}</button>
        </div>
      ` : isLive ? `
        <div class="q-row" id="q-chest-orders-meta" style="justify-content:space-between;gap:8px;align-items:center;margin-bottom:8px;">
          <span class="q-small q-muted" id="q-chest-orders-updated">${syncClock ? L(`上次更新 ${syncClock}`, `Updated ${syncClock}`) : L('已同步当前钱包订单', 'Synced for current wallet')}</span>
          <button class="q-btn q-btn-ghost q-btn-sm" id="q-chest-orders-refresh" type="button" ${state.ordersRefreshing ? 'disabled' : ''}>${qIcon('refresh', 14)} ${state.ordersRefreshing ? L('刷新中…', 'Refreshing…') : L('刷新', 'Refresh')}</button>
        </div>
      ` : ''}
      <div class="q-feed">
        ${(allOrdersExpanded ? ordersVisible : ordersVisible.slice(0, 3)).map((o) => {
          const meta = getOrderSettlementMeta(o, isLive);
          const skuHit = skus.find(s => s.skuId === o.skuId);
          const tierName = skuHit?.tier || o.tier || 'gold';
          const oid = String(o.orderId || o.id || '');
          return `
          <div class="q-feed-i" role="button" tabindex="0" style="cursor:pointer;" data-order-id="${escapeHtml(oid)}" data-order-status="${escapeHtml(meta.status)}" data-order-group="${escapeHtml(meta.displayGroup)}" data-order-settled-trusted="${meta.trustedSettled ? '1' : '0'}">
            ${chestArtSvg(tierName, 34)}
            <div>
              <span class="q-who">${escapeHtml(L(skuHit?.zh || '宝箱', skuHit?.en || 'Chest'))}</span>
              <small>${escapeHtml(meta.trustedSettled ? L('A9 已到钱包', 'A9 delivered to wallet') : meta.displayLabel)}</small>
              ${o.skuId && meta.status === 'COMPLETED' ? `<small>${L('冲关卡', 'Quest Cards')} · ${escapeHtml(cardDeliveryLabel(o))}</small>` : ''}
            </div>
            <span class="q-amt q-num">${escapeHtml(meta.amountDisplay)} ›</span>
          </div>`;
        }).join('')}
      </div>
      ${ordersVisible.length > 3 ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm" id="q-orders-expand" aria-expanded="${allOrdersExpanded}">${allOrdersExpanded ? L('收起订单', 'Show fewer orders') : L(`查看全部 ${ordersVisible.length} 笔订单`, `View all ${ordersVisible.length} orders`)}</button>` : ''}
    `;

    root.innerHTML = `
      <div class="q-view" id="quest-chest-view" data-chest-subtab="${escapeHtml(activeSubTab)}">
        <div class="qc-subtabs" id="q-chest-subtabs" role="tablist" aria-label="${L('市场三级入口', 'Market sections')}">
          <button type="button" class="qc-subtab${activeSubTab === 'mall' ? ' is-active' : ''}" role="tab" aria-selected="${activeSubTab === 'mall' ? 'true' : 'false'}" aria-label="${L('宝箱', 'Chests')}" data-chest-tab="mall">${qIcon('chest', 15)}<span>${L('宝箱', 'Chests')}</span></button>
          <button type="button" class="qc-subtab${activeSubTab === 'cards' ? ' is-active' : ''}" role="tab" aria-selected="${activeSubTab === 'cards' ? 'true' : 'false'}" aria-label="${L('交易', 'Trade')}" data-chest-tab="cards">${qIcon('store', 15)}<span>${L('交易', 'Trade')}</span></button>
          <button type="button" class="qc-subtab${activeSubTab === 'fuse' ? ' is-active' : ''}" role="tab" aria-selected="${activeSubTab === 'fuse' ? 'true' : 'false'}" aria-label="${L('合成', 'Fusion')}" data-chest-tab="fuse">${qIcon('bolt', 15)}<span>${L('合成', 'Fusion')}</span></button>
        </div>
        ${renderSupplyLedgerEntry('qc-chest-supply', 'qc-chest-supply-open')}
        <div id="qc-chest-subtab-host"${activeSubTab === 'mall' ? ' style="display:none;"' : ''}></div>
        <div id="q-chest-mall-body"${activeSubTab !== 'mall' ? ' style="display:none;"' : ''}>
        <section class="q-mall-hero" id="q-mall-head-card">
          <div class="q-mall-hero-top">
            <span class="q-chip q-chip-ink">${hasCatalog ? (hasVariableA9Sku ? L(`${skus.length} 档直发`, `${skus.length} TIERS`) : L(`${skus.length} 档固定直发`, `${skus.length} FIXED TIERS`)) : L('待同步', 'Pending sync')}</span>
            <a class="q-chip q-mall-audit-link" href="#/rules#audit" style="text-decoration:none;">${qIcon('info', 13)} ${L('链上核验', 'On-chain audit')}</a>
          </div>
          <h2>${L('宝箱', 'Chests')}</h2>
          <p>${!hasCatalog
            ? L('正在读取宝箱。', 'Loading chests.')
            : hasVariableA9Sku
              ? L('保底 + 随机加赠直发钱包', 'Guaranteed base + random bonus')
              : L('固定 A9 额度直发 + 冲关卡', 'Fixed A9 + Quest Cards')}</p>
          <span class="q-art">${chestArtSvg('gold', 78)}</span>
          ${freeBannerHtml}
        </section>

        ${fromStake ? (() => {
          const rid = finiteOrNull(store.state.round?.currentRound);
          return `
            <div class="q-return-stake-bar" id="q-chest-return-stake-banner">
              <span>${qIcon('bolt', 15)} ${rid !== null ? L(`补齐 100+ A9 后，一键回第 ${rid} 关锁仓`, `Top up 100+ A9, then jump back to Stage ${rid}`) : L('补齐 100+ A9 后，一键回冲关锁仓', 'Top up 100+ A9, then jump back to lock')}</span>
              <button type="button" class="q-btn q-btn-red q-btn-sm" id="q-chest-back-to-stake">${L('回冲关锁仓 ›', 'Back to Lock ›')}</button>
            </div>
          `;
        })() : ''}

        ${state.waitingOrderId ? `
          <div class="q-notice blue q-sticky-order-bar" id="q-chest-waiting-banner" data-waiting-status="${escapeHtml(waitingDesc?.status || 'SUBMITTED')}" data-waiting-count="${state.waitingOrders.length || 1}">
            ${qIcon('clock', 17)}
            <span class="q-grow">${state.waitingOrders.length > 1
              ? L(`${state.waitingOrders.length} 笔订单处理中（${waitingDesc?.zh || '发币确认中'}），每笔到账后自动开箱。`, `${state.waitingOrders.length} orders in progress (${waitingDesc?.en || 'Confirming'}); each opens on settlement.`)
              : escapeHtml(waitingDesc?.bannerZh && waitingDesc.status !== 'PENDING_PAYMENT' ? L(waitingDesc.bannerZh, waitingDesc.bannerEn) : L('已提交支付，等待链上确认与热钱包发币，到账后自动开箱。', 'Payment submitted; confirming on-chain payment and hot-wallet payout…'))}</span>
            <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="q-chest-jump-orders" data-order-id="${escapeHtml(state.waitingOrderId)}" style="flex:0 0 auto;">${L('查看明细', 'Details')}</button>
          </div>
        ` : unpaidOrder ? `
          <div class="q-notice yellow" id="q-chest-unpaid-banner">
            ${qIcon('info', 16)}
            <span class="q-grow">${L('宝箱订单待支付。', 'A chest order is awaiting payment.')}</span>
            <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="q-chest-open-unpaid" style="flex:0 0 auto;">${L('查单', 'View order')}</button>
          </div>
        ` : ''}

        ${isLive && (!store.fundsEnabled || !gates.presaleOpen) ? `
          <div class="q-notice yellow" id="q-chest-gate-note">
            ${qIcon('info', 16)}
            <span>${!store.fundsEnabled
              ? L('当前只读，暂不可购买。', 'Read-only. Purchases unavailable.')
              : L('购箱暂未开放。', 'Purchases are closed.')}</span>
          </div>
        ` : ''}

        ${catalogHtml}

        <section class="q-card" id="q-chest-orders-card" data-orders-state="${escapeHtml(ordersStatus)}" data-orders-stale="${ordersStale ? '1' : '0'}" data-orders-error-kind="${escapeHtml(ordersError?.kind || '')}" data-orders-wallet="${escapeHtml(curWallet.key)}">
          <div class="q-card-h">
            <h3>${qIcon('book', 18)} ${L('购箱订单', 'Chest Orders')}</h3>
            ${ordersBadgeHtml}
          </div>
          ${ordersBodyHtml}
        </section>

        ${!hasVariableA9Sku ? '' : `
        <details class="q-card q-history" id="mall-base-receipt-strip" ${root.querySelector('#mall-base-receipt-strip')?.open ? 'open' : ''}>
          <summary class="q-history-summary">
            <span class="q-history-title">${qIcon('dice', 18)} ${L('随机加赠概率', 'Random Bonus Odds')}</span>
            <span class="q-history-chevron" aria-hidden="true">${qIcon('chevR', 15)}</span>
          </summary>
          <a class="q-chip mall-verify-link" href="#/rules#audit">${L('链上核验', 'Verify')} ›</a>
          ${oddsSummary.valid ? `<p class="q-chest-odds-note">${L(`平均加赠约为最大加赠额的 <b class="q-num">${(oddsSummary.meanMaxRatio * 100).toFixed(2)}%</b>。实发按整枚 A9 向下取整。`, `Mean bonus is ~<b class="q-num">${(oddsSummary.meanMaxRatio * 100).toFixed(2)}%</b> of the maximum. Payouts round down to whole A9.`)}</p>` : ''}
          ${!oddsRows.length ? L('概率待公布', 'Odds pending') : `
            ${oddsSummary.invalidWeight ? `<div class="q-notice yellow">${qIcon('info', 16)}<span>${L('概率权重待核验。', 'Odds weights pending verification.')}</span></div>` : ''}
            <table class="q-chest-odds" aria-label="${L('随机加赠概率', 'Random bonus odds')}">
              <thead><tr><th scope="col">${L('档位', 'Tier')}</th><th scope="col">${L('概率', 'Chance')}</th><th scope="col">${L('占最大加赠', 'Share of max bonus')}</th></tr></thead>
              <tbody>${oddsRows.map((o) => {
                const lo = Math.round(o.minRatio * 10000) / 100;
                const hi = Math.round(o.maxRatio * 10000) / 100;
                return `<tr>
                  <th scope="row">${escapeHtml(L(o.labelZh || '区间', o.labelEn || 'Tier'))}</th>
                  <td class="q-num"><b>${o.weight}%</b><span class="q-bar red" aria-hidden="true"><i style="width:${o.weight}%"></i></span></td>
                  <td class="q-num">${lo}%–${hi}%</td>
                </tr>`;
              }).join('')}</tbody>
            </table>
          `}
        </details>

        <details class="q-card q-history" id="q-bonus-feed-card" ${root.querySelector('#q-bonus-feed-card')?.open ? 'open' : ''}>
          <summary class="q-history-summary">
            <span class="q-history-title">${qIcon('eye', 18)} ${L('高额加赠记录', 'Top Bonus Feed')}</span>
            <span class="q-history-chevron" aria-hidden="true">${qIcon('chevR', 15)}</span>
          </summary>
          ${state.feed.length === 0 ? `
            <div class="q-small q-muted">${L('暂无公开记录。', 'No public records yet.')}</div>
          ` : `
            <div class="q-feed">
              ${state.feed.slice(0, 6).map((f) => {
                const who = f.actor || f.maskedWallet || f.who || '—';
                const skuName = L(f.labelZh || f.skuZh || f.name || '宝箱', f.labelEn || f.skuEn || f.name || 'Chest');
                const amount = formatRoundA9(f.boostA9Raw);
                return `
                <div class="q-feed-i">
                  ${chestArtSvg(f.tier || 'gold', 34)}
                  <div>
                    <span class="q-who">${escapeHtml(who)}</span>
                    <small>${escapeHtml(skuName)}</small>
                  </div>
                  <span class="q-amt q-num">${amount === '—' ? '—' : `+${escapeHtml(amount)}`}</span>
                </div>`;
              }).join('')}
            </div>
          `}
        </details>
        `}
        </div>
      </div>
    `;

    const subtabHost = root.querySelector('#qc-chest-subtab-host');
    const buildMarketHash = (tab, { tier = null, target = null } = {}) => {
      const currentHash = typeof window !== 'undefined' && window.location ? String(window.location.hash || '') : '';
      const params = new URLSearchParams(currentHash.includes('?') ? currentHash.slice(currentHash.indexOf('?') + 1) : '');
      if (tab === 'cards') params.set('sub', tradeSub);
      else params.delete('sub');
      if (tab === 'cards' && fusionReturnTarget) params.set('returnTarget', fusionReturnTarget);
      else params.delete('returnTarget');
      if (tab === 'mall') {
        params.delete('tab');
        params.delete('tier');
        params.delete('target');
      } else {
        params.set('tab', tab);
        if (tab === 'cards' && tier) params.set('tier', tier);
        else params.delete('tier');
        if (tab === 'fuse' && target) params.set('target', target);
        else params.delete('target');
      }
      const qs = params.toString();
      return `#/market${qs ? `?${qs}` : ''}`;
    };
    const syncHashQuery = ({ tier = marketInitialTier, target = fusionSelectedTarget } = {}) => {
      if (typeof window === 'undefined' || !window.location || !window.history?.replaceState) return;
      const currentHash = String(window.location.hash || '');
      const nextHash = buildMarketHash(activeSubTab, { tier, target });
      if (currentHash !== nextHash) {
        window.history.replaceState({ a9MarketTab: activeSubTab, tier: activeSubTab === 'cards' ? tier : null, target: activeSubTab === 'fuse' ? target : null }, '', nextHash);
        if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent('a9:location-synced'));
        }
      }
    };
    const switchSubTab = (nextTab, { tier = null, target = null } = {}) => {
      if (nextTab !== 'mall' && nextTab !== 'cards' && nextTab !== 'fuse') return;
      if (activeSubTab === nextTab && (!tier || tier === marketInitialTier)) return;
      activeSubTab = nextTab;
      A9Haptic.light();
      // 三级入口写入 hash 历史：浏览器返回可回到上一级入口；规范路径统一为 #/market?tab=...
      if (typeof window !== 'undefined' && window.location) {
        const currentHash = String(window.location.hash || '');
        const resolvedTarget = target || fusionSelectedTarget || null;
        const targetHash = buildMarketHash(nextTab, { tier, target: resolvedTarget });
        if (currentHash !== targetHash) {
          window.location.hash = targetHash;
          return;
        }
      }
      paint();
    };
    root.querySelectorAll('[data-chest-tab]').forEach((btn) => {
      if (btn.dataset.chestTab === focusedTab) btn.focus({ preventScroll: true });
      btn.onclick = () => {
        if (btn.dataset.chestTab === 'cards') {
          marketInitialTier = null;
          fusionReturnTarget = null;
        }
        switchSubTab(btn.dataset.chestTab);
      };
    });
    const supplyButton = root.querySelector('#qc-chest-supply-open');
    if (supplyButton) supplyButton.onclick = () => openQuestCardSupplySheet(supply.state, {
      onRetry: supply.load,
      roundId: store.state.round?.currentRound,
    });
    if (subtabHost && activeSubTab === 'cards') {
      void mountQuestCardMarketPanel(subtabHost, {
        navigate,
        initialTradeTab: { buy: 'hall', sell: 'list', orders: 'orders' }[tradeSub],
        onTradeTabChange: (nextTab) => {
          tradeSub = { hall: 'buy', list: 'sell', orders: 'orders' }[nextTab];
          const params = new URLSearchParams(window.location.hash.split('?')[1] || '');
          params.set('tab', 'cards');
          params.set('sub', tradeSub);
          window.location.hash = `#/market?${params}`;
        },
        initialTier: marketInitialTier,
        onTierChange: (nextTier) => {
          marketInitialTier = nextTier || null;
          syncHashQuery({ tier: marketInitialTier });
        },
        returnToFusionTarget: fusionReturnTarget,
        onReturnToFusion: () => {
          if (fusionReturnTarget) fusionSelectedTarget = fusionReturnTarget;
          fusionReturnTarget = null;
          switchSubTab('fuse', { target: fusionSelectedTarget });
        },
      });
    } else if (subtabHost && activeSubTab === 'fuse') {
      void mountQuestCardFusionPanel(subtabHost, {
        navigate,
        initialTarget: fusionSelectedTarget,
        onTargetChange: (nextTarget) => {
          fusionSelectedTarget = nextTarget;
          syncHashQuery({ target: nextTarget });
        },
        onGoMall: () => switchSubTab('mall'),
        onFindMaterials: (tier, targetTier) => {
          tradeSub = 'buy';
          fusionSelectedTarget = targetTier || fusionSelectedTarget;
          fusionReturnTarget = targetTier || fusionSelectedTarget;
          syncHashQuery({ target: fusionSelectedTarget });
          marketInitialTier = tier;
          switchSubTab('cards', { tier });
        },
        onGoMarket: (tier = 'T4') => {
          fusionReturnTarget = null;
          marketInitialTier = tier;
          switchSubTab('cards', { tier });
        },
      });
    }
    if (focusedTradeTab) {
      Array.from(subtabHost?.querySelectorAll('[data-qc-trade-tab]') || [])
        .find((button) => button.dataset.qcTradeTab === focusedTradeTab)
        ?.focus({ preventScroll: true });
    }

    const backToStakeBtn = root.querySelector('#q-chest-back-to-stake');
    if (backToStakeBtn) backToStakeBtn.onclick = goBackToStake;

    const openUnpaidBtn = root.querySelector('#q-chest-open-unpaid');
    if (openUnpaidBtn && unpaidOrder) {
      openUnpaidBtn.onclick = () => openOrderDetailSheet(unpaidOrder);
    }

    const ordersConnectBtn = root.querySelector('#q-chest-orders-connect');
    if (ordersConnectBtn) {
      ordersConnectBtn.onclick = () => tonConnect.openConnectModal();
    }

    const ordersVerifyBtn = root.querySelector('#q-chest-orders-verify');
    if (ordersVerifyBtn) {
      ordersVerifyBtn.onclick = () => tonConnect.openConnectModal();
    }

    const ordersRetryBtn = root.querySelector('#q-chest-orders-retry');
    if (ordersRetryBtn && isLive) {
      ordersRetryBtn.onclick = () => {
        const snap = getWalletSnapshot();
        if (snap.connected) void syncOrdersForWallet(snap.address, { fresh: true, reason: 'retry' });
      };
    }

    const expandOrders = root.querySelector('#q-orders-expand');
    if (expandOrders) expandOrders.onclick = () => {
      allOrdersExpanded = !allOrdersExpanded;
      paint();
      root.querySelector('#q-orders-expand')?.focus?.({ preventScroll: true });
    };
    const ordersRefreshBtn = root.querySelector('#q-chest-orders-refresh');
    if (ordersRefreshBtn && isLive) {
      ordersRefreshBtn.onclick = () => {
        const snap = getWalletSnapshot();
        if (snap.connected) return syncOrdersForWallet(snap.address, { fresh: true, reason: 'manual' });
      };
    }

    root.querySelectorAll('#q-chest-orders-card [data-order-id]').forEach((row) => {
      const openRow = () => {
        const hit = ordersVisible.find((o) => String(o.orderId || o.id || '') === row.dataset.orderId);
        if (hit) openOrderDetailSheet(hit);
      };
      row.onclick = openRow;
      row.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRow(); } };
    });

    const jumpOrdersBtn = root.querySelector('#q-chest-jump-orders');
    if (jumpOrdersBtn) {
      const targetId = jumpOrdersBtn.dataset.orderId;
      const wallet = getWalletSnapshot();
      jumpOrdersBtn.onclick = async () => {
        if (!wallet.connected || !isCurrentWallet(wallet.address)) return;
        const findOrder = () => state.orders.find(item => orderKey(item) === targetId)
          || (orderKey(state.waitingOrder) === targetId ? state.waitingOrder : null);
        if (!findOrder()) await syncOrdersForWallet(wallet.address, { fresh: true, reason: 'manual' });
        if (cleanupIfInactive() || !isCurrentWallet(wallet.address)) return;
        const order = findOrder();
        if (order) openOrderDetailSheet(order);
        else showToast(L('正在同步这笔订单，请稍后重试。', 'This order is syncing. Please retry shortly.'), 'amber');
      };
    }

    const retryBtn = root.querySelector('#q-chest-retry');
    if (retryBtn) retryBtn.onclick = () => {
      void loadAux();
      window.dispatchEvent(new Event('a9:force-sync'));
    };

    root.querySelectorAll('[data-pick-sku]').forEach((btn) => {
      btn.onclick = () => {
        A9Haptic.light();
        const hit = skus.find((s) => s.skuId === btn.dataset.pickSku);
        if (hit) openBuySheet(hit);
      };
    });

    const freeBtn = root.querySelector('#q-open-free-chest');
    if (freeBtn && starterChest) {
      freeBtn.onclick = async () => {
        if (state.openingFree) return;
        state.openingFree = true;
        freeBtn.disabled = true;
        try {
          const res = await openChestById(starterChest.chestId || starterChest.id, store.state, store.state.user.address);
          showFreeChestReward(res);
          void loadAux();
        } catch (e) {
          showToast(e?.message || L('开启免费宝箱失败', 'Failed to open free chest'), 'error');
        } finally {
          state.openingFree = false;
          if (freeBtn.isConnected) freeBtn.disabled = !gates.canOpenFree;
        }
      };
    }
  };

  if (isLive) {
    unsubStore = store.subscribe(() => {
      if (cleanupIfInactive()) return;
      const nextSnap = getWalletSnapshot();
      const nextSession = getWalletSession();
      if (nextSnap.key !== activeWalletKey || nextSession !== observedSession) {
        observedSession = nextSession;
        auxSeq += 1;
        resetOrdersForWallet(nextSnap);
        paint();
        if (nextSnap.connected) {
          void loadAux({ freshOrders: true });
        }
      }
    });
    const onForegroundResume = () => {
      if (cleanupIfInactive()) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const snap = getWalletSnapshot();
      if (!snap.connected) return;
      const activeTx = pendingTxManager.getActive();
      if (activeTx?.kind === 'presale' && activeTx.refId) {
        trackedOrderIds.add(activeTx.refId);
        if (!state.waitingOrderId) state.waitingOrderId = activeTx.refId;
      }
      if (trackedOrderIds.size > 0 || state.waitingOrderId || activeTx?.kind === 'presale') {
        void syncOrdersForWallet(snap.address, { fresh: true, reason: 'foreground_resume' });
      }
    };
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onForegroundResume);
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pageshow', onForegroundResume);
    }
    removeForegroundListeners = () => {
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onForegroundResume);
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('pageshow', onForegroundResume);
      }
    };
  }

  const loadAux = async ({ freshOrders = false } = {}) => {
    const reqAuxSeq = ++auxSeq;
    const requestedWallet = getWalletSnapshot();
    const requestedSession = getWalletSession();
    void supply.load();
    const active = () => !cleanupIfInactive() && reqAuxSeq === auxSeq;
    const catalog = resolveCatalog(active);
    if (!state.skus.length) paint();
    await catalog;
    if (cleanupIfInactive() || reqAuxSeq !== auxSeq) return;
    paint();
    if (!autoSkuOpened && initialSkuId) {
      autoSkuOpened = true;
      const sku = state.skus.find((item) => item.skuId === initialSkuId)
        || state.skus.find((item) => String(item.tier || '').toLowerCase() === 'bronze' && Number(item.priceGram) === 0.99);
      if (sku) openBuySheet(sku);
    }

    const snap = getWalletSnapshot();
    if (isLive && snap.connected) {
      void syncOrdersForWallet(snap.address, { fresh: freshOrders, reason: freshOrders ? 'wallet_switch' : 'load' });
    }

    try {
      const chests = await fetchMyChests();
      if (!active() || !chests) return;
      const wallet = getWalletSnapshot();
      if (isLive && (requestedSession !== getWalletSession() || requestedWallet.key !== wallet.key || requestedWallet.connected !== wallet.connected)) return;
      state.myChests = chests;
      paint();
    } catch {
      // The catalog and independent orders remain usable when this read fails.
    }
  };

  if (activeSubTab === 'mall') void loadAux();
  else paint();
}

export { renderChestView as renderInternalMarket };
