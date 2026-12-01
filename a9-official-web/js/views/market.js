// 市场页：宝箱 / 交易（买卡·卖卡·订单）/ 合成。
import { t } from '../i18n.js';
import { formatA9, formatGram, formatTime, escapeHtml, shortAddress } from '../format.js';
import { badge, card, emptyBlock, errorBlock, errorText, kv, loadingBlock, sectionHead, table } from '../ui.js';
import { closedAction, closedReasonLine, guestBlock } from './shared.js';

const TABS = ['chests', 'trade', 'fusion'];
const SUB_TABS = ['buy', 'sell', 'orders'];

function tabBar(active) {
  return `<div class="a9-tabs" role="tablist" aria-label="${escapeHtml(t('marketTitle'))}">
    ${TABS.map((tab) => `<button type="button" role="tab" id="tab-${tab}" data-action="market-tab" data-tab="${tab}"
      class="a9-tab${tab === active ? ' is-active' : ''}" aria-selected="${tab === active}" aria-controls="market-panel"
      tabindex="${tab === active ? '0' : '-1'}">${escapeHtml(t(`tab${tab[0].toUpperCase()}${tab.slice(1)}`))}</button>`).join('')}
  </div>`;
}

function subBar(active) {
  return `<div class="a9-subtabs" role="tablist" aria-label="${escapeHtml(t('tabTrade'))}">
    ${SUB_TABS.map((tab) => `<button type="button" role="tab" id="sub-${tab}" data-action="market-subtab" data-sub="${tab}"
      class="a9-subtab${tab === active ? ' is-active' : ''}" aria-selected="${tab === active}" aria-controls="market-panel"
      tabindex="${tab === active ? '0' : '-1'}">${escapeHtml(t(`sub${tab[0].toUpperCase()}${tab.slice(1)}`))}</button>`).join('')}
  </div>`;
}

function chestPanel(ctx) {
  const { lang, config } = ctx;
  const mall = config?.data?.chestMall || null;
  if (!mall) return loadingBlock();
  const skus = Array.isArray(mall.skus) ? mall.skus : [];
  const openEnabled = Boolean(mall.openEnabled);
  return `${openEnabled ? '' : `<div class="a9-banner is-amber">${escapeHtml(t('chestClosed'))}</div>`}
    <div class="a9-sku-grid">
      ${skus.map((sku) => `<article class="a9-sku">
        <header><h3>${escapeHtml(lang === 'en' ? sku.en : sku.zh)}</h3><span class="mono a9-sku-price">${escapeHtml(String(sku.priceGram))} GRAM</span></header>
        <dl>
          ${kv(t('chestA9'), formatA9(sku.baseA9Raw, { maxFrac: 0, suffix: true }), { mono: true })}
          ${kv('保底卡 / Guaranteed', lang === 'en' ? sku.guaranteedCardsEn : sku.guaranteedCardsZh, { mono: false })}
          ${kv('稀有掉落 / Rare', lang === 'en' ? sku.rareDropEn : sku.rareDropZh, { mono: false })}
        </dl>
        ${closedAction(t('chestOpen'), openEnabled ? t('reasonLiveFundsOff') : t('chestClosed'))}
      </article>`).join('')}
    </div>
    <p class="a9-hint">${escapeHtml(t('chestFee'))} ${escapeHtml(String(mall.deliveryFeeGram))} GRAM · ${escapeHtml(t('chestRefundFee'))} ${escapeHtml(String(mall.refundFeeGram))} GRAM</p>`;
}

function listingRows(listings, lang) {
  return listings.map((l) => [
    badge(l.tier || '—', 'neutral'),
    `<span class="mono">${escapeHtml(formatA9(l.askA9Raw, { maxFrac: 2 }))}</span>`,
    `<span class="mono">${escapeHtml(formatA9(l.faceValueRaw, { maxFrac: 0 }))}</span>`,
    `<span class="mono">${escapeHtml(shortAddress(l.sellerWalletAddress || '', { head: 5, tail: 4 }))}</span>`,
    `<span class="mono">${escapeHtml(formatTime(Number(l.createdAt || 0) * 1000, lang))}</span>`,
  ]);
}

function tradePanel(ctx, sub) {
  const { lang, listings, orders, cards, wallet } = ctx;
  if (sub === 'buy') {
    const data = listings?.data || null;
    const rows = Array.isArray(data?.listings) ? data.listings : [];
    return `${sectionHead(t('listings'))}
      ${listings === null ? loadingBlock()
        : listings?.error && !listings?.data ? errorBlock(errorText(listings.error, lang), 'retry-market')
          : (rows.length ? table([t('cardTier'), t('listingPrice'), t('cardFace'), t('colSeller'), t('orderCreated')], listingRows(rows, lang))
            : emptyBlock(t('listingsEmpty')))}
      ${closedAction(t('buyAction'), t('reasonLiveFundsOff'))}
      ${closedReasonLine(t('reasonLiveFundsOff'))}`;
  }
  if (sub === 'sell') {
    const mine = Array.isArray(cards?.data?.cards) ? cards.data.cards.filter((c) => c.tradable && c.status === 'OWNED') : [];
    return `${sectionHead(t('subSell'))}
      ${wallet.status !== 'verified' ? guestBlock()
        : cards === null ? loadingBlock()
          : (mine.length
            ? table([t('cardTier'), t('cardFace'), t('cardStatus')], mine.slice(0, 20).map((c) => [
              `<span class="mono">${escapeHtml(c.tier)}</span>`,
              `<span class="mono">${escapeHtml(formatA9(c.faceValueRaw, { maxFrac: 0 }))}</span>`,
              badge(t('cardOwned'), 'green'),
            ]))
            : emptyBlock(t('cardsEmpty')))}
      <p class="a9-hint">${escapeHtml(t('sellHint'))}</p>`;
  }
  const data = orders?.data || null;
  const rows = Array.isArray(data?.orders) ? data.orders : (Array.isArray(data) ? data : []);
  return `${sectionHead(t('subOrders'))}
    ${wallet.status !== 'verified' ? guestBlock()
      : orders === null ? loadingBlock()
        : orders?.error && !orders?.data ? errorBlock(errorText(orders.error, lang), 'retry-orders')
          : (rows.length ? table([t('orderSku'), t('cardTier'), t('listingPrice'), t('orderStatus')], rows.slice(0, 20).map((o) => [
            `<span class="mono">${escapeHtml(shortAddress(o.orderId || o.listingId || '', { head: 8, tail: 4 }))}</span>`,
            `<span class="mono">${escapeHtml(o.tier || '—')}</span>`,
            `<span class="mono">${escapeHtml(formatA9(o.askA9Raw || o.priceA9Raw || null, { maxFrac: 2 }))}</span>`,
            badge(o.status || '—', o.status === 'COMPLETED' ? 'green' : 'neutral'),
          ])) : emptyBlock(t('ordersEmpty')))}`;
}

function fusionPanel(ctx) {
  const { lang, config } = ctx;
  const raw = config?.data?.questCards?.fusionRecipes || null;
  const recipes = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.values(raw) : null);
  const fuseEnabled = Boolean(config?.data?.questCards?.fuseEnabled);
  const rows = Array.isArray(recipes)
    ? recipes.map((r) => [
      `<span class="mono">${escapeHtml(`${r.fromTier || r.from || '—'} → ${r.toTier || r.to || '—'}`)}</span>`,
      `<span class="mono">${escapeHtml(String(r.requiredCount ?? r.count ?? '—'))}</span>`,
      `<span class="mono">${escapeHtml(formatA9(r.feeA9Raw ?? null, { maxFrac: 0 }))}</span>`,
    ])
    : null;
  return `${sectionHead(t('fusionRecipes'), t('fusionRule'))}
    ${rows && rows.length ? table([t('cardTier'), t('fusionCount'), t('fusionFee')], rows)
      : `<dl class="a9-kpi-grid">
          ${kv('T1 → T2', '10 · 5 A9')}
          ${kv('T2 → T3', '15 · 20 A9')}
          ${kv('T3 → T4', '20 · 200 A9')}
          ${kv('T4 → T5', '25 · 1,000 A9')}
        </dl>`}
    <p class="a9-hint">${escapeHtml(t('fusionNewbie'))}</p>
    ${closedAction(t('tabFusion'), fuseEnabled ? t('reasonLiveFundsOff') : t('reasonSwitchOff'))}
    ${closedReasonLine(fuseEnabled ? t('reasonLiveFundsOff') : t('reasonSwitchOff'))}`;
}

export function renderMarket(ctx) {
  const tab = TABS.includes(ctx.route.tab) ? ctx.route.tab : 'chests';
  const sub = SUB_TABS.includes(ctx.route.sub) ? ctx.route.sub : 'buy';
  const body = tab === 'chests' ? chestPanel(ctx)
    : tab === 'fusion' ? fusionPanel(ctx)
      : `${subBar(sub)}${tradePanel(ctx, sub)}`;
  return `${sectionHead(t('marketTitle'), t('marketSub'))}
    ${tabBar(tab)}
    <div id="market-panel" role="tabpanel" aria-labelledby="tab-${tab}" class="a9-tab-panel">${body}</div>`;
}
