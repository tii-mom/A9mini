import { formatRoundA9 } from '../data.js';
import { escapeHtml } from '../components.js';
import { L } from '../i18n.js';

function isValidTrade(t, tier) {
  if (!t || t.tier !== tier) return false;
  if (t.status) {
    const st = String(t.status).toUpperCase();
    if (st !== 'FILLED' && st !== 'COMPLETED') return false;
  }
  return Number.isSafeInteger(t.filledAt) && t.filledAt > 0
    && typeof t.askA9Raw === 'string' && /^\d+$/.test(t.askA9Raw) && BigInt(t.askA9Raw) > 0n;
}

/** 仅提取指定档位、服务端已确认成交的有效记录，按成交时间升序排列。 */
export function getTierConfirmedTrades(history, tier) {
  if (!Array.isArray(history) || !tier) return [];
  return history
    .filter((t) => isValidTrade(t, tier))
    .sort((a, b) => (a.filledAt - b.filledAt) || String(a.listingId || '').localeCompare(String(b.listingId || '')));
}

/** 生成单档位紧凑行情摘要数据（绝不混入其他档位或未确认挂单）。 */
export function getTierMarketSummary(history, tier, floorA9Raw = null) {
  const known = Array.isArray(history);
  const trades = known ? getTierConfirmedTrades(history, tier) : [];
  const last = trades.length ? trades[trades.length - 1] : null;
  return {
    tier,
    known,
    count: trades.length,
    lastFillRaw: last ? last.askA9Raw : null,
    lastFillAt: last ? last.filledAt : null,
    floorA9Raw: floorA9Raw && /^\d+$/.test(String(floorA9Raw)) ? String(floorA9Raw) : null,
    trades,
  };
}

export function formatTradeUtc(sec) {
  if (!Number.isSafeInteger(sec) || sec <= 0) return '—';
  const date = new Date(sec * 1000);
  if (!Number.isFinite(date.getTime())) return '—';
  return date.toISOString().slice(0, 16).replace('T', ' ');
}

function formatAxisPrice(raw) {
  const formatted = formatRoundA9(raw);
  return formatted.replace(/\s*A9$/, '');
}

/**
 * 稀疏友好且诚实的成交行情渲染：
 * - 0 笔：一行说明，收起绘图区；
 * - 1 笔：单条成交小票（档位、价格、时间），不留单点大画布；
 * - 2 笔及以上：按实际成交时间定位的散点图 + 可读价格刻度 + 逐笔可点详情 + 逐笔列表。
 * 始终在标题与逐笔详情标明 Demo 演示标识，并写清「最近 120 笔全市场成交中，该档共 X 笔」。
 */
export function renderTradeHistory(history, tier, demo, { floorA9Raw = null, selectedIndex = null, scopeLabel = null, showFloor = true, showAxisLabels = true } = {}) {
  const modeBadge = demo ? `<span class="qc-demo-tag">${L('演示', 'Demo')}</span>` : '';
  const heading = demo
    ? L(`演示成交行情 · ${tier}`, `Demo market · ${tier}`)
    : L(`${tier} 成交行情`, `${tier} market`);
  const floorLabel = !showFloor ? '' : floorA9Raw
    ? `${L('当前最低挂单', 'Lowest ask')} <b class="q-num">${escapeHtml(formatRoundA9(floorA9Raw))}</b>`
    : `${L('当前最低挂单', 'Lowest ask')} <b>${L('暂无挂单', 'No asks')}</b>`;

  if (!Array.isArray(history)) {
    return `
      <div class="qc-hist-head">
        <h4>${escapeHtml(heading)} ${modeBadge}</h4>
        <span class="qc-hist-floor">${floorLabel}</span>
      </div>
      <div class="qc-hist-empty">${L('成交记录待同步', 'Awaiting trade history')}</div>
    `;
  }

  const trades = getTierConfirmedTrades(history, tier);
  const windowNote = scopeLabel ?? L(
    `最近 120 笔全市场成交中，${tier} 共 ${trades.length} 笔`,
    `In latest 120 market fills, ${trades.length} for ${tier}`
  );

  // 0 笔：收起绘图区，仅一行说明
  if (trades.length === 0) {
    return `
      <div class="qc-hist-head">
        <h4>${escapeHtml(heading)} ${modeBadge}</h4>
        <span class="qc-hist-floor">${floorLabel}</span>
      </div>
      <div class="qc-hist-empty" data-qc-hist-state="empty">${L(`当前记录范围内暂无 ${tier} 成交`, `No ${tier} fills in this window`)}</div>
      <small class="qc-hist-scope" tabindex="-1">${escapeHtml(windowNote)}</small>
    `;
  }

  // 1 笔：紧凑成交小票，不留单点大画布
  if (trades.length === 1) {
    const only = trades[0];
    return `
      <div class="qc-hist-head">
        <h4>${escapeHtml(heading)} ${modeBadge}</h4>
        <span class="qc-hist-floor">${floorLabel}</span>
      </div>
      <div class="qc-trade-receipt" data-qc-hist-state="single">
        <span class="qc-receipt-tier">${escapeHtml(tier)}${demo ? ` · ${L('演示', 'Demo')}` : ''}</span>
        <strong class="qc-receipt-price q-num">${escapeHtml(formatRoundA9(only.askA9Raw))}</strong>
        <span class="qc-receipt-time q-num">${escapeHtml(formatTradeUtc(only.filledAt))} UTC</span>
      </div>
      <small class="qc-hist-scope" tabindex="-1">${escapeHtml(windowNote)}</small>
    `;
  }

  // 2 笔及以上：按时间定位的散点图 + 可读价格刻度 + 点击查看单笔 + 逐笔列表
  const prices = trades.map((t) => BigInt(t.askA9Raw));
  const low = prices.reduce((a, b) => (a < b ? a : b));
  const high = prices.reduce((a, b) => (a > b ? a : b));
  const mid = (low + high) / 2n;
  const first = trades[0].filledAt;
  const last = trades[trades.length - 1].filledAt;
  const activeIdx = Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < trades.length
    ? selectedIndex
    : trades.length - 1;

  const padL = 44;
  const padR = 12;
  const padT = 12;
  const padB = 14;
  const plotW = 300 - padL - padR;
  const plotH = 96 - padT - padB;

  const points = trades.map((t, i) => {
    const baseX = first === last
      ? padL + (plotW * (i + 0.5)) / trades.length
      : padL + (plotW * (t.filledAt - first)) / (last - first);
    const y = high === low
      ? padT + plotH / 2
      : padT + plotH - Number(((prices[i] - low) * BigInt(Math.round(plotH * 100))) / (high - low)) / 100;
    return { x: Number(baseX.toFixed(1)), y: Number(y.toFixed(1)), trade: t, idx: i };
  });

  const active = trades[activeIdx];
  const activeTime = `${formatTradeUtc(active.filledAt)} UTC`;
  const activePrice = formatRoundA9(active.askA9Raw);

  return `
    <div class="qc-hist-head">
      <h4>${escapeHtml(heading)} ${modeBadge}</h4>
      <span class="qc-hist-floor">${floorLabel}</span>
    </div>
    <div class="qc-scatter-readout" id="qc-scatter-tooltip" aria-live="polite">
      <span>${escapeHtml(tier)}${demo ? ` (${L('演示', 'Demo')})` : ''} · <span class="q-num">${escapeHtml(activeTime)}</span></span>
      <strong class="q-num">${escapeHtml(activePrice)}</strong>
    </div>
    <div class="qc-scatter-wrap" data-qc-hist-state="scatter">
      <svg class="qc-scatter-svg" viewBox="0 0 300 96" role="group" aria-label="${escapeHtml(heading)}">
        <line x1="${padL}" y1="${padT}" x2="${300 - padR}" y2="${padT}" class="qc-scatter-grid" />
        <line x1="${padL}" y1="${padT + plotH / 2}" x2="${300 - padR}" y2="${padT + plotH / 2}" class="qc-scatter-grid" />
        <line x1="${padL}" y1="${padT + plotH}" x2="${300 - padR}" y2="${padT + plotH}" class="qc-scatter-grid" />
        ${showAxisLabels ? `<text x="${padL - 5}" y="${padT + 3}" text-anchor="end" class="qc-scatter-tick">${escapeHtml(formatAxisPrice(high))}</text>
        ${high !== low ? `<text x="${padL - 5}" y="${padT + plotH / 2 + 3}" text-anchor="end" class="qc-scatter-tick">${escapeHtml(formatAxisPrice(mid))}</text>` : ''}
        <text x="${padL - 5}" y="${padT + plotH + 3}" text-anchor="end" class="qc-scatter-tick">${escapeHtml(formatAxisPrice(low))}</text>` : ''}
        ${points.map((p) => {
          const isSel = p.idx === activeIdx;
          const ptLabel = `${tier} ${formatRoundA9(p.trade.askA9Raw)} ${formatTradeUtc(p.trade.filledAt)} UTC`;
          return `
            <g class="qc-scatter-pt${isSel ? ' is-selected' : ''}" data-qc-trade-idx="${p.idx}" role="button" tabindex="0" aria-pressed="${isSel}" aria-label="${escapeHtml(ptLabel)}">
              <circle cx="${p.x}" cy="${p.y}" r="9" fill="transparent" />
              <circle cx="${p.x}" cy="${p.y}" r="${isSel ? '5' : '3.5'}" class="qc-scatter-dot" />
            </g>
          `;
        }).join('')}
      </svg>
    </div>
    <small class="qc-history-axis">
      <span>${escapeHtml(formatTradeUtc(first))}</span>
      <span>${escapeHtml(formatTradeUtc(last))} UTC</span>
    </small>
    <small class="qc-hist-scope" tabindex="-1">${escapeHtml(windowNote)}</small>
    <details class="qc-hist-details">
      <summary>${L('逐笔成交', 'Filled trades')} (${trades.length}) · UTC${demo ? ` · ${L('演示', 'Demo')}` : ''}</summary>
      <div class="qc-hist-rows">
        ${trades.slice().reverse().map((t, revIdx) => {
          const origIdx = trades.length - 1 - revIdx;
          const isSel = origIdx === activeIdx;
          return `
            <button type="button" class="qc-hist-row${isSel ? ' is-selected' : ''}" data-qc-trade-idx="${origIdx}" aria-pressed="${isSel}">
              <span class="q-num">${escapeHtml(formatTradeUtc(t.filledAt))} UTC${demo ? ` · ${L('演示', 'Demo')}` : ''}</span>
              <b class="q-num">${escapeHtml(formatRoundA9(t.askA9Raw))}</b>
            </button>
          `;
        }).join('')}
      </div>
    </details>
  `;
}
