// 金库页：冲关卡、锁仓与解锁记录、商城订单入口。
import { t } from '../i18n.js';
import { formatA9, formatGram, formatTime, escapeHtml, shortAddress } from '../format.js';
import { badge, card, emptyBlock, errorBlock, errorText, kv, loadingBlock, sectionHead, table } from '../ui.js';
import { closedAction, closedReasonLine, guestBlock, phaseBadge } from './shared.js';

const TIERS = ['T1', 'T2', 'T3', 'T4', 'T5'];

function tierSummary(summaryByTier) {
  if (!summaryByTier || typeof summaryByTier !== 'object') return emptyBlock();
  const rows = TIERS.filter((tier) => summaryByTier[tier]).map((tier) => {
    const s = summaryByTier[tier];
    return [
      `<span class="mono">${escapeHtml(tier)}</span>`,
      `<span class="mono">${escapeHtml(String(s.owned ?? 0))}</span>`,
      `<span class="mono">${escapeHtml(String(s.tradableOwned ?? 0))}</span>`,
      `<span class="mono">${escapeHtml(String(s.fusableOwned ?? 0))}</span>`,
      `<span class="mono">${escapeHtml(String(s.listed ?? 0))}</span>`,
    ];
  });
  if (!rows.length) return emptyBlock(t('cardsEmpty'));
  return table([t('cardTier'), t('cardOwned'), t('cardTradable'), '可合成', t('cardListed')], rows);
}

function cardRows(cards, lang) {
  return cards.slice(0, 24).map((c) => [
    `<span class="mono">${escapeHtml(c.tier || '—')}</span>`,
    `<span>${escapeHtml(lang === 'en' ? (c.labelEn || '') : (c.labelZh || ''))}</span>`,
    `<span class="mono">${escapeHtml(formatA9(c.faceValueRaw, { maxFrac: 0 }))}</span>`,
    badge(c.status === 'LISTED' ? t('cardListed') : c.status === 'STAKED' ? t('cardStaked') : t('cardOwned'), c.status === 'OWNED' ? 'green' : 'neutral'),
    `<span>${c.tradable ? escapeHtml(t('cardTradable')) : escapeHtml(t('cardBound'))}</span>`,
  ]);
}

const ORDER_STATUS_KEY = {
  PENDING_PAYMENT: 'orderPending',
  PENDING_TON: 'orderPending',
  PAYMENT_CONFIRMED: 'orderPaid',
  PAYOUT_PENDING: 'orderPaying',
  PAYOUT_RETRY: 'orderPaying',
  PAYOUT_SENT: 'orderPaying',
  COMPLETED: 'orderCompleted',
  REFUND_PENDING: 'orderRefunded',
  REFUND_SENT: 'orderRefunded',
  REFUNDED: 'orderRefunded',
  PAYMENT_EXCEPTION: 'orderException',
  EXPIRED: 'orderExpired',
  CANCELLED: 'orderExpired',
};

function orderStatusCell(status) {
  const key = ORDER_STATUS_KEY[String(status || '').toUpperCase()];
  const tone = key === 'orderCompleted' ? 'green' : key === 'orderPending' ? 'amber' : key === 'orderException' ? 'red' : 'neutral';
  return badge(key ? t(key) : String(status || '—'), tone);
}

function orderRows(orders, lang) {
  return (orders || []).slice(0, 20).map((o) => [
    `<span class="mono">${escapeHtml(shortAddress(o.orderId, { head: 8, tail: 6 }))}</span>`,
    `<span>${escapeHtml(o.skuId || '—')}</span>`,
    `<span class="mono">${escapeHtml(formatGram(o.tonNano ?? o.payTonNano ?? null))}</span>`,
    orderStatusCell(o.status),
    `<span class="mono">${escapeHtml(formatTime(Number(o.createdAt || 0) * 1000, lang))}</span>`,
  ]);
}

export function renderVault(ctx) {
  const { lang, wallet, cards, portfolio, orders } = ctx;
  const verified = wallet.status === 'verified';
  if (!verified) {
    return `${sectionHead(t('vaultTitle'), t('vaultSub'))}${card(guestBlock())}`;
  }

  const quota = portfolio?.data?.presaleQuota || null;
  const cardData = cards?.data || null;
  const cardList = Array.isArray(cardData?.cards) ? cardData.cards : [];
  const orderList = Array.isArray(orders?.data) ? orders.data : [];
  const tickets = Array.isArray(portfolio?.data?.tickets) ? portfolio.data.tickets : [];
  const unlockRows = tickets
    .filter((ticket) => Number(ticket.claimableTotalRaw || 0) > 0 || Number(ticket.lockedRemainingRaw || 0) > 0)
    .map((ticket) => [
      `<span class="mono">${escapeHtml(String(ticket.roundId ?? '—'))}</span>`,
      `<span class="mono">${escapeHtml(formatA9(ticket.claimableTotalRaw ?? null, { maxFrac: 2 }))}</span>`,
      `<span class="mono">${escapeHtml(formatA9(ticket.lockedRemainingRaw ?? null, { maxFrac: 2 }))}</span>`,
      phaseBadge(ticket.state, lang),
    ]);

  const summary = card(`${sectionHead(t('vaultTitle'), t('vaultSub'))}
    <dl class="a9-kpi-grid">
      ${kv(t('lockedTotal'), formatA9(portfolio?.data?.lockedRaw))}
      ${kv(t('claimable'), formatA9(portfolio?.data?.claimableRaw))}
      ${kv(t('questCards'), `<span class="mono">${escapeHtml(String(Array.isArray(cardList) ? cardList.length : 0))}</span>`)}
      ${kv(t('usableQuota'), quota
        ? (quota.availQuotaTon === null || quota.availQuotaTon === undefined
          ? escapeHtml(t('quotaUnlimited'))
          : escapeHtml(formatGram(Number(quota.availQuotaTon) * 1e9)))
        : escapeHtml(t('empty')))}
    </dl>
    <div class="a9-actions">
      ${closedAction(t('stakeAction'), t('reasonLiveFundsOff'))}
      <a class="a9-btn a9-btn-ghost" href="#/market">${escapeHtml(t('navMarket'))}</a>
    </div>
    ${closedReasonLine(t('reasonLiveFundsOff'))}`);

  const cardsCard = card(`${sectionHead(t('questCards'), null, `<span class="a9-stale">${escapeHtml(t('updatedAt'))}</span>`)}
    ${cards === null ? loadingBlock()
      : cards?.error && !cards?.data ? errorBlock(errorText(cards.error, lang), 'retry-vault')
        : `<h3 class="a9-subhead">${escapeHtml(t('tierSummary'))}</h3>
           ${tierSummary(cardData?.summaryByTier)}
           ${cardList.length ? `<h3 class="a9-subhead">${escapeHtml(t('cardDetail'))}</h3>
             ${table([t('cardTier'), t('cardName'), t('cardFace'), t('cardStatus'), t('cardTradable')], cardRows(cardList, lang), { className: 'a9-table-compact', hideOnMobile: [4] })}` : ''}`}`,
  { className: 'a9-cards-card' });

  const unlockCard = card(`${sectionHead(t('unlockRecords'), t('vesting'))}
    ${portfolio === null ? loadingBlock()
      : portfolio?.error && !portfolio?.data ? errorBlock(errorText(portfolio.error, lang), 'retry-vault')
        : (unlockRows.length ? table([t('colRound'), t('claimable'), t('lockedTotal'), t('cardStatus')], unlockRows) : emptyBlock(t('unlockEmpty')))}`,
  { className: 'a9-unlock-card' });

  const ordersCard = card(`${sectionHead(t('ordersEntry'))}
    ${orders === null ? loadingBlock()
      : orders?.error && !orders?.data ? errorBlock(errorText(orders.error, lang), 'retry-orders')
        : (orderList.length ? table([t('ordersEntry'), t('chestSku'), t('orderAmount'), t('orderStatus'), t('orderCreated')], orderRows(orderList, lang), { className: 'a9-table-compact', hideOnMobile: [1, 4] }) : emptyBlock(t('ordersEmpty')))}`,
  { className: 'a9-orders-card' });

  return `${summary}${cardsCard}${unlockCard}${ordersCard}`;
}
