// 冲关页：当前轮、12 根 1H 判定、历史轮次与个人参与状态。
import { t } from '../i18n.js';
import { formatA9, formatCount, formatDuration, formatTime, formatUsdE8, escapeHtml } from '../format.js';
import { badge, card, emptyBlock, errorBlock, errorText, kv, loadingBlock, sectionHead, table } from '../ui.js';
import { closedAction, closedReasonLine, guestBlock, phaseBadge } from './shared.js';

function candleChart(round, lang) {
  const candles = Array.isArray(round?.candles) ? round.candles : [];
  if (!candles.length) {
    return `<div class="a9-chart-empty">${escapeHtml(t('candlesEmpty'))}</div>`;
  }
  const target = Number(round.targetPriceUsdE8 || 0);
  const prices = candles.map((c) => Number(c.twapPriceUsdE8 || 0));
  const max = Math.max(target, ...prices, 1);
  const width = 620;
  const height = 180;
  const padX = 8;
  const gap = 6;
  const barW = (width - padX * 2 - gap * (candles.length - 1)) / candles.length;
  const bars = candles.map((c, i) => {
    const price = Number(c.twapPriceUsdE8 || 0);
    const h = Math.max(2, Math.round((price / max) * (height - 28)));
    const x = padX + i * (barW + gap);
    const y = height - 20 - h;
    const tone = c.qualified ? 'hit' : 'miss';
    const label = `${String((c.candleIndex ?? i) + 1).padStart(2, '0')} · ${formatUsdE8(c.twapPriceUsdE8)} · ${c.qualified ? t('candleHit') : t('candleMiss')}`;
    return `<g class="a9-candle is-${tone}" tabindex="0" role="img" aria-label="${escapeHtml(label)}">
      <title>${escapeHtml(label)}</title>
      <rect x="${x.toFixed(1)}" y="${y}" width="${barW.toFixed(1)}" height="${h}" rx="3"></rect>
      <text x="${(x + barW / 2).toFixed(1)}" y="${height - 4}" text-anchor="middle">${(c.candleIndex ?? i) + 1}</text>
    </g>`;
  }).join('');
  const targetY = height - 20 - Math.round((target / max) * (height - 28));
  const targetLine = target > 0
    ? `<line class="a9-target-line" x1="${padX}" x2="${width - padX}" y1="${targetY}" y2="${targetY}"></line>`
    : '';
  const pending = Math.max(0, 12 - candles.length);
  return `<svg class="a9-candle-chart" viewBox="0 0 ${width} ${height}" role="group" aria-label="${escapeHtml(t('candles'))}">
    ${targetLine}${bars}
  </svg>
  <p class="a9-chart-legend">
    <span class="is-hit">${escapeHtml(t('candleHit'))}</span>
    <span class="is-miss">${escapeHtml(t('candleMiss'))}</span>
    ${pending > 0 ? `<span class="is-pending">${escapeHtml(t('candlePending'))} ${pending}</span>` : ''}
    ${target > 0 ? `<span class="is-target">${escapeHtml(t('targetPrice'))} ${escapeHtml(formatUsdE8(round.targetPriceUsdE8))}</span>` : ''}
  </p>`;
}

function roundSummary(round, lang) {
  return `<dl class="a9-kpi-grid">
    ${kv(t('targetPrice'), formatUsdE8(round?.targetPriceUsdE8))}
    ${kv(t('latestTwap'), round?.priceValid ? formatUsdE8(round.priceUsdE8) : t('empty'))}
    ${kv(t('qualified'), `${formatCount(round?.qualifiedCandles)} / 12`)}
    ${kv(t('poolBase'), formatA9(round?.rewardBudgetRaw))}
  </dl>`;
}

function ticketRows(tickets, lang) {
  return tickets.map((ticket) => [
    `<span class="mono">${escapeHtml(String(ticket.roundId ?? '—'))}</span>`,
    `<span class="mono">${escapeHtml(formatA9(ticket.amountRaw ?? ticket.stakeRaw ?? null, { maxFrac: 2 }))}</span>`,
    `<span class="mono">${escapeHtml(formatA9(ticket.claimableTotalRaw ?? null, { maxFrac: 2 }))}</span>`,
    `<span class="mono">${escapeHtml(formatA9(ticket.lockedRemainingRaw ?? null, { maxFrac: 2 }))}</span>`,
    `<span class="mono">${escapeHtml(formatTime(Number(ticket.updatedAt || 0) * (ticket.updatedAt < 1e12 ? 1000 : 1), lang))}</span>`,
  ]);
}

export function renderQuest(ctx) {
  const { lang, wallet, config, rounds, portfolio } = ctx;
  if (rounds?.error && !rounds?.data) return errorBlock(errorText(rounds.error, lang));
  if (!rounds) return loadingBlock();

  const list = Array.isArray(rounds.data) ? rounds.data : [];
  const current = list.find((r) => r.roundId === (config?.data?.poolState?.currentRoundId ?? null)) || list[list.length - 1] || null;
  const history = list.filter((r) => r !== current).slice().reverse();
  const pool = config?.data?.poolState || null;
  const verified = wallet.status === 'verified';

  const hero = `<div class="a9-hero">
    <div class="a9-hero-main">
      <div class="a9-hero-top">
        <span class="a9-eyebrow mono">${escapeHtml(t('currentRound'))}</span>
        ${badge(current ? t('roundId', { id: current.roundId }) : t('phasePending'), 'red')}
        ${phaseBadge(current?.state, lang)}
      </div>
      <h1>${escapeHtml(t('questTitle'))}</h1>
      <p class="a9-hero-sub">${escapeHtml(t('questSub'))}</p>
      <dl class="a9-kpi-grid">
        ${kv(t('countdown'), current ? `<span data-countdown="${Number(current.secondsRemaining || 0)}">${formatDuration(current.secondsRemaining)}</span>` : '—')}
        ${kv(t('targetPrice'), formatUsdE8(current?.targetPriceUsdE8))}
        ${kv(t('latestTwap'), current?.priceValid ? formatUsdE8(current.priceUsdE8) : t('empty'))}
        ${kv(t('qualified'), `${formatCount(current?.qualifiedCandles)} / 12`)}
        ${kv(t('poolRemaining'), formatA9(pool?.poolRemainingRaw))}
        ${kv(t('carry'), formatA9(pool?.carryRaw))}
      </dl>
      <div class="a9-actions">
        ${verified ? '' : `<button type="button" class="a9-btn a9-btn-primary" data-action="connect-wallet">${escapeHtml(t('connect'))}</button>`}
        ${closedAction(t('stakeAction'), t('reasonLiveFundsOff'))}
        <a class="a9-btn a9-btn-ghost" href="#/vault">${escapeHtml(t('navVault'))}</a>
      </div>
      ${closedReasonLine(t('reasonLiveFundsOff'))}
    </div>
    <div class="a9-hero-art" aria-hidden="true">
      <img src="./assets/official-art/clock-tower.svg" alt="" width="180" height="198" loading="lazy" />
    </div>
  </div>`;

  const chart = card(`${sectionHead(t('candles'), current ? t('roundId', { id: current.roundId }) : null)}
    ${current ? candleChart(current, lang) : emptyBlock(t('candlesEmpty'))}`, { className: 'a9-chart-card' });

  const personal = verified
    ? card(`${sectionHead(t('participate'), null, `<span class="a9-stale">${escapeHtml(t('updatedAt'))}</span>`)}
        ${portfolio === null ? loadingBlock()
          : portfolio?.error && !portfolio?.data ? errorBlock(errorText(portfolio.error, lang))
            : (() => {
              const tickets = Array.isArray(portfolio?.data?.tickets) ? portfolio.data.tickets : [];
              if (!tickets.length) return emptyBlock(t('noTickets'));
              return `<dl class="a9-kpi-grid">
                  ${kv(t('lockedTotal'), formatA9(portfolio.data.lockedRaw))}
                  ${kv(t('claimable'), formatA9(portfolio.data.claimableRaw))}
                </dl>
                ${table([t('colRound'), t('stakeAction'), t('claimable'), t('lockedTotal'), t('updatedAt')], ticketRows(tickets, lang), { className: 'a9-table-compact' })}`;
            })()}`, { className: 'a9-personal-card' })
    : card(guestBlock());

  const historyCard = card(`${sectionHead(t('history'))}
    ${history.length
      ? table([t('colRound'), t('phaseSettled'), t('qualified'), t('targetPrice'), t('latestTwap'), t('colAction')],
        history.slice(0, 8).map((r) => [
          `<span class="mono">${escapeHtml(String(r.roundId))}</span>`,
          phaseBadge(r.state, lang),
          `<span class="mono">${escapeHtml(formatCount(r.qualifiedCandles))} / 12</span>`,
          `<span class="mono">${escapeHtml(formatUsdE8(r.targetPriceUsdE8))}</span>`,
          `<span class="mono">${escapeHtml(r.priceValid ? formatUsdE8(r.priceUsdE8) : t('empty'))}</span>`,
          `<button type="button" class="a9-btn a9-btn-ghost a9-btn-sm" data-action="open-round" data-round="${escapeHtml(String(r.roundId))}">${escapeHtml(t('viewDetail'))}</button>`,
        ]), { hideOnMobile: [4] })
      : emptyBlock(t('historyEmpty'))}`, { className: 'a9-history-card' });

  return `${hero}${chart}${personal}${historyCard}`;
}

export function renderRoundModal(round, lang) {
  return `<div class="a9-modal-round">
    <p class="a9-modal-sub">${escapeHtml(t('candles'))}</p>
    ${candleChart(round, lang)}
    ${roundSummary(round, lang)}
  </div>`;
}
