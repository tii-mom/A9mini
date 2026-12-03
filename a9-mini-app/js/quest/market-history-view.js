import { config } from '../config.js';
import { escapeHtml } from '../components.js';
import { fetchQuestCardTradeHistory, formatRoundA9 } from '../data.js';
import { L } from '../i18n.js';
import { formatTradeUtc, getTierConfirmedTrades, renderTradeHistory } from './trade-history.js';

const TIERS = ['T1', 'T2', 'T3', 'T4', 'T5'];

export function renderMarketHistory(root, _navigate, _param, query = {}) {
  let tier = TIERS.includes(query.tier) ? query.tier : 'T1';
  let period = '7d';
  let page = null;
  let loading = false;
  let error = false;
  let selectedTradeId = null;
  let sequence = 0;
  const usedCursors = new Set();

  async function load(more = false) {
    const focusedControl = document.activeElement;
    const restorePaginationFocus = focusedControl?.matches('[data-history-more], [data-history-retry]')
      && root.contains(focusedControl);
    const current = ++sequence;
    if (!more) usedCursors.clear();
    loading = true;
    error = false;
    paint();
    try {
      const result = await fetchQuestCardTradeHistory({ tier, period, cursor: more ? page.nextCursor : null });
      if (current !== sequence || !root.isConnected) return;
      if (more) {
        const seen = new Set(page.items.map(item => item.listingId));
        const previous = page.items.at(-1);
        const first = result.items[0];
        if (result.rangeStart !== page.rangeStart || result.rangeEnd !== page.rangeEnd
            || result.items.some(item => seen.has(item.listingId))
            || (result.hasMore && (result.nextCursor === page.nextCursor || usedCursors.has(result.nextCursor)))
            || (previous && first && (first.filledAt > previous.filledAt
              || (first.filledAt === previous.filledAt && first.listingId >= previous.listingId)))) {
          throw new Error('Inconsistent trade history page');
        }
        usedCursors.add(page.nextCursor);
      }
      page = more ? { ...result, items: [...page.items, ...result.items] } : result;
    } catch {
      if (current === sequence) error = true;
    } finally {
      if (current === sequence && root.isConnected) {
        loading = false;
        paint();
        // The clicked button may have been replaced by Retry or the final result count.
        if (restorePaginationFocus && document.activeElement === document.body) {
          const nextControl = root.querySelector('[data-history-more], [data-history-retry]')
            || root.querySelector('.qc-hist-scope');
          nextControl?.focus({ preventScroll: true });
        }
      }
    }
  }

  function paint() {
    const trades = page ? getTierConfirmedTrades(page.items, tier) : [];
    const selectedIndex = selectedTradeId === null ? null : trades.findIndex(trade => trade.listingId === selectedTradeId);
    const detailsOpen = Boolean(root.querySelector('.qc-hist-details')?.open);
    const focused = root.contains(document.activeElement) ? document.activeElement : null;
    const focusAttribute = ['data-history-tier', 'data-history-period', 'data-history-refresh', 'data-qc-trade-idx']
      .find(attribute => focused?.hasAttribute(attribute));
    const focusValue = focusAttribute ? focused.getAttribute(focusAttribute) : null;
    const focusTag = focused?.tagName;
    const scope = page?.hasMore
      ? L(`已加载 ${trades.length} 笔，继续加载可查看更早成交`, `${trades.length} fills loaded. Load more for earlier fills.`)
      : L(`已加载 ${trades.length} 笔已确认成交`, `${trades.length} confirmed fills loaded`);
    const prices = trades.map(trade => BigInt(trade.askA9Raw));
    const low = prices.length ? prices.reduce((a, b) => a < b ? a : b) : null;
    const high = prices.length ? prices.reduce((a, b) => a > b ? a : b) : null;
    root.innerHTML = `
      <div class="qc-market-history-page">
        <div class="qc-market-history-heading">
          <div><h2>${L('冲关卡成交行情', 'Quest Card Trade History')}</h2><p>${L('按成交确认时间显示 · UTC', 'By confirmation time · UTC')}</p></div>
          <button type="button" class="qc-history-refresh" data-history-refresh aria-label="${L('刷新成交行情', 'Refresh trade history')}" title="${L('刷新成交行情', 'Refresh trade history')}">↻</button>
        </div>
        <div class="qc-history-controls">
          <div class="qc-tier-tabs" role="group" aria-label="${L('选择档位', 'Select tier')}">
            ${TIERS.map(item => `<button type="button" class="qc-tier-tab${tier === item ? ' is-active' : ''}" data-history-tier="${item}" aria-pressed="${tier === item}">${item}</button>`).join('')}
          </div>
          <div class="qc-history-period" role="group" aria-label="${L('选择时间范围', 'Select period')}">
            <button type="button" data-history-period="today" aria-pressed="${period === 'today'}">${L('今天', 'Today')}</button>
            <button type="button" data-history-period="7d" aria-pressed="${period === '7d'}">${L('近 7 天', 'Last 7 days')}</button>
          </div>
        </div>
        <section class="qc-market-history-content" aria-live="polite" aria-busy="${loading}">
          ${!page && loading ? `<p class="qc-history-message">${L('正在读取成交记录…', 'Loading fills…')}</p>` : ''}
          ${prices.length ? `<div class="qc-history-range"><span>${L('最低成交', 'Low')} <b class="q-num">${escapeHtml(formatRoundA9(low))}</b></span><span>${L('最高成交', 'High')} <b class="q-num">${escapeHtml(formatRoundA9(high))}</b></span>${page.hasMore ? `<small>${L('基于已加载成交', 'Loaded fills only')}</small>` : ''}</div>` : ''}
          ${page ? renderTradeHistory(page.items, tier, config.isDemo, { selectedIndex, scopeLabel: scope, showFloor: false, showAxisLabels: false }) : ''}
          ${error ? `<div class="qc-history-error" role="alert"><span>${L('成交记录读取失败', 'Could not load fills')}</span><button type="button" data-history-retry>${L('重试', 'Retry')}</button></div>` : ''}
          ${page?.hasMore && !error ? `<button type="button" class="qc-history-more" data-history-more ${loading ? 'disabled' : ''}>${loading ? L('读取中…', 'Loading…') : L('加载更多成交', 'Load more fills')}</button>` : ''}
        </section>
        <p class="qc-history-window">${period === 'today' ? L('今天：UTC 00:00 至查询时间', 'Today: 00:00 UTC to query time') : L('近 7 天：查询时间前 168 小时', 'Last 7 days: 168 hours before query time')}${page ? `<br>${L('查询时间', 'Queried at')} ${escapeHtml(formatTradeUtc(page.rangeEnd))} UTC · ${L('刷新获取最新成交', 'Refresh for latest fills')}` : ''}</p>
      </div>`;

    const details = root.querySelector('.qc-hist-details');
    if (details && detailsOpen) details.open = true;
    if (focusAttribute) {
      const focusTarget = [...root.querySelectorAll(`[${focusAttribute}]`)]
        .find(element => element.getAttribute(focusAttribute) === focusValue && element.tagName === focusTag);
      focusTarget?.focus({ preventScroll: true });
    }

    root.querySelectorAll('[data-history-tier]').forEach(button => {
      button.onclick = () => {
        if (tier === button.dataset.historyTier) return;
        tier = button.dataset.historyTier;
        page = null;
        selectedTradeId = null;
        void load();
      };
    });
    root.querySelectorAll('[data-history-period]').forEach(button => {
      button.onclick = () => {
        if (period === button.dataset.historyPeriod) return;
        period = button.dataset.historyPeriod;
        page = null;
        selectedTradeId = null;
        void load();
      };
    });
    root.querySelector('[data-history-more]')?.addEventListener('click', () => void load(true));
    root.querySelector('[data-history-refresh]')?.addEventListener('click', () => { page = null; selectedTradeId = null; void load(); });
    root.querySelector('[data-history-retry]')?.addEventListener('click', () => void load(Boolean(page?.hasMore)));
    root.querySelectorAll('[data-qc-trade-idx]').forEach(point => {
      const select = () => { selectedTradeId = trades[Number(point.dataset.qcTradeIdx)]?.listingId ?? null; paint(); };
      point.onclick = select;
      point.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(); }
      };
    });
  }

  void load();
}
