import { config } from '../config.js';
import { store } from '../store.js';
import { escapeHtml } from '../components.js';
import { L } from '../i18n.js';
import { fetchVaultActivity, fetchVaultChainActivity, formatNanoTokenAmount, formatRoundA9 } from '../data.js';

const categories = [
  ['all', '全部', 'All'], ['chest', '宝箱', 'Chests'],
  ['round', '冲关', 'Quest'], ['cards', '卡片与市场', 'Cards & Trade'],
];

function transactionLink(hash, label) {
  if (!/^[a-f0-9]{64}$/i.test(String(hash || ''))) return '';
  const network = String(store.state.round?.protocolConfig?.network || config.network || '').toLowerCase();
  if (network !== 'mainnet' && network !== 'testnet') return '';
  const host = network === 'testnet' ? 'testnet.tonviewer.com' : 'tonviewer.com';
  return `<a href="https://${host}/transaction/${encodeURIComponent(hash)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)} ↗</a>`;
}

function statusText(status) {
  const labels = {
    COMPLETED: ['已完成', 'Completed'], VERIFIED: ['已确认', 'Confirmed'], FILLED: ['已成交', 'Filled'],
    PENDING: ['待核验', 'Pending'], PENDING_PAYMENT: ['待付款', 'Awaiting payment'],
    OPEN: ['寄售中', 'Listed'], LOCKED: ['交易确认中', 'Confirming'],
    CANCELLED: ['已取消', 'Cancelled'], EXPIRED: ['已过期', 'Expired'],
    REFUNDED: ['已退款', 'Refunded'], REFUND_SENT: ['退款确认中', 'Refund pending'],
    REFUND_PENDING: ['退款处理中', 'Refund pending'], NEEDS_REVIEW: ['待核验', 'Under review'],
    PAYOUT_PENDING: ['发放中', 'Delivering'], PAYOUT_SENT: ['发放确认中', 'Confirming delivery'],
    PAYMENT_CONFIRMED: ['付款已确认', 'Payment confirmed'],
  };
  const pair = labels[String(status || '').toUpperCase()];
  return pair ? L(...pair) : L('处理中', 'Processing');
}

function describe(item) {
  const d = item.detail || {};
  const detail = [];
  let title = '';
  let status = '';
  let links = '';
  if (item.type === 'purchase') {
    title = L('宝箱购买', 'Chest purchase');
    status = statusText(d.status);
    if (d.paidNano != null) detail.push(L(`实付 ${formatNanoTokenAmount(d.paidNano, 'GRAM')}`, `Paid ${formatNanoTokenAmount(d.paidNano, 'GRAM')}`));
    if (d.status === 'COMPLETED' && /^\d+$/.test(String(d.baseRaw)) && BigInt(d.baseRaw) > 0n && /^\d+$/.test(String(d.bonusRaw))) {
      const total = formatRoundA9((BigInt(d.baseRaw) + BigInt(d.bonusRaw)).toString());
      detail.push(L(`到账 ${total}`, `Received ${total}`));
    }
    if (d.deliveryStatus === 'DONE') detail.push(L(`附赠 ${d.deliveredCards} 张卡`, `${d.deliveredCards} cards delivered`));
    else if (d.status === 'COMPLETED') detail.push(L('冲关卡发放待核验', 'Card delivery pending'));
    if (d.refundHash) detail.push(L(`退款 ${formatNanoTokenAmount(d.refundNano, 'GRAM')}`, `Refund ${formatNanoTokenAmount(d.refundNano, 'GRAM')}`));
    links = transactionLink(d.inboundHash, L('付款', 'Payment')) + transactionLink(d.payoutHash, L('发放交易', 'Payout transaction')) + transactionLink(d.refundHash, L('退款', 'Refund'));
  } else if (item.type === 'open') {
    title = L('开启宝箱', 'Chest opened');
    detail.push(d.tier || '');
  } else if (item.type === 'assist') {
    title = L('助力宝箱', 'Chest assist');
  } else if (item.type === 'stake') {
    title = L(`第 ${d.roundId} 关锁仓`, `Stage ${d.roundId} lock`);
    status = statusText(d.status);
    detail.push(`${d.cardCount} ${L('张卡', 'cards')}`, formatRoundA9(d.amountRaw));
    links = transactionLink(d.txHash, L('链上交易', 'Transaction'));
  } else if (item.type === 'market') {
    title = d.role === 'seller' ? L('冲关卡寄售', 'Card listing') : L('购买冲关卡', 'Card purchase');
    status = statusText(d.status);
    detail.push(d.tier || '', formatRoundA9(d.amountRaw));
    links = transactionLink(d.txHash, L('链上交易', 'Transaction'));
  } else if (item.type === 'card_payment') {
    title = d.kind === 'FUSE' ? L('合成订单', 'Fusion order') : L('官方购卡订单', 'Official card order');
    status = statusText(d.status);
    if (d.kind === 'FUSE') {
      const tierText = d.outputTier ? `${d.tier || '—'} → ${d.outputTier}` : (d.tier || '');
      detail.push(tierText, formatRoundA9(d.amountRaw), L(`${d.requiredCount} 张材料`, `${d.requiredCount} cards`));
    } else {
      detail.push(d.outputTier || d.tier || '', formatRoundA9(d.amountRaw));
    }
    links = transactionLink(d.txHash, L('链上交易', 'Transaction'));
  } else {
    let event = {};
    try { event = JSON.parse(d.detail || '{}'); } catch (_) {}
    const names = {
      FUSE: ['合成冲关卡', 'Card fusion'], OFFICIAL_CAP: ['官方购卡', 'Official card purchase'],
      REPRICE: ['修改寄售价', 'Listing price changed'], CANCEL: ['撤销寄售', 'Listing cancelled'],
    };
    title = L(...(names[item.type] || ['卡片记录', 'Card activity']));
    if (item.type === 'FUSE') {
      detail.push(`${event.fromTier || '—'} × ${event.requiredCount ?? '—'} → ${event.toTier || '—'}`);
      if (event.fusionFeeA9Raw) detail.push(formatRoundA9(event.fusionFeeA9Raw));
    } else {
      if (event.tier || d.tier) detail.push(event.tier || d.tier);
      if (event.askA9Raw || event.paidA9Raw) detail.push(formatRoundA9(event.askA9Raw || event.paidA9Raw));
    }
    links = transactionLink(event.fusionFeeTxHash || event.txHash, L('链上交易', 'Transaction'));
  }
  const stamp = Number(item.time);
  const date = Number.isFinite(stamp) && stamp > 0 ? new Date(stamp * 1000).toLocaleString(L('zh-CN', 'en-US')) : '—';
  return `<li class="q-activity-item"><div class="q-activity-top"><b class="q-activity-title">${escapeHtml(title)}</b>${status ? `<span>${escapeHtml(status)}</span>` : ''}</div>
    ${detail.filter(Boolean).length ? `<div class="q-activity-details">${detail.filter(Boolean).map((line) => `<span>${escapeHtml(line)}</span>`).join('')}</div>` : ''}
    <div class="q-activity-meta"><time>${escapeHtml(date)}</time>${links ? `<div class="q-activity-links">${links}</div>` : ''}</div></li>`;
}

function describeChainEvent(item) {
  const isExit = item.refundRaw != null;
  const isCashout = item.cashoutRaw != null;
  const title = isExit ? L('提前解押出账', 'Early exit payout') : isCashout ? L('急提出账', 'Instant cashout payout') : L('领取出账', 'Claim payout');
  const amounts = [];
  if (isExit) amounts.push(L(`退款额度 ${formatRoundA9(item.refundRaw)}`, `Refund amount ${formatRoundA9(item.refundRaw)}`));
  if (!isExit && item.principalRaw != null) amounts.push(L(`出账本金 ${formatRoundA9(item.principalRaw)}`, `Principal payout ${formatRoundA9(item.principalRaw)}`));
  if (!isExit && item.rewardRaw != null) amounts.push(L(`出账奖金 ${formatRoundA9(item.rewardRaw)}`, `Reward payout ${formatRoundA9(item.rewardRaw)}`));
  if (isCashout) amounts.push(L(`其中急提 ${formatRoundA9(item.cashoutRaw)}`, `Cashout portion ${formatRoundA9(item.cashoutRaw)}`));
  if (item.burnedRaw != null) amounts.push(L(`销毁 ${formatRoundA9(item.burnedRaw)}`, `Burn ${formatRoundA9(item.burnedRaw)}`));
  const time = Number(item.time);
  const date = Number.isFinite(time) && time > 0 ? new Date(time * 1000).toLocaleString(L('zh-CN', 'en-US')) : '—';
  return `<li class="q-activity-item"><div class="q-activity-top"><b class="q-activity-title">${escapeHtml(title)} · ${escapeHtml(L(`第 ${item.roundId} 关`, `Stage ${item.roundId}`))}</b></div>
    <div class="q-activity-details">${amounts.map(amount => `<span>${escapeHtml(amount)}</span>`).join('')}</div>
    <div class="q-activity-meta"><time>${escapeHtml(date)}</time><div class="q-activity-links">${transactionLink(item.txHash, L('链上事件', 'Chain event'))}</div></div></li>`;
}

export function createVaultActivity(root) {
  const state = { category: 'all', items: [], cursor: null, loading: false, error: false, wallet: null, seq: 0 };
  const chain = { items: [], cursor: null, status: 'idle', loading: false, seq: 0 };
  const paint = () => {
    const host = root.querySelector('#q-vault-activity');
    if (!host) return;
    const hasWallet = Boolean(store.state.user.connected && store.state.user.address);
    host.innerHTML = `<div class="q-card-h"><h3>${L('交互记录', 'Activity')}</h3></div>
      <div class="q-activity-filters" role="group" aria-label="${L('记录分类', 'Activity filters')}">${categories.map(([key, zh, en]) => `<button type="button" class="q-chip ${state.category === key ? 'q-chip-blue' : ''}" data-activity-filter="${key}" aria-pressed="${state.category === key}">${L(zh, en)}</button>`).join('')}</div>
      ${!hasWallet ? `<p class="q-small q-muted">${L('连接钱包后查看记录', 'Connect a wallet to view activity')}</p>` : ''}
      ${hasWallet && config.isDemo ? `<p class="q-small q-muted">${L('演示记录', 'Demo activity')}</p>` : ''}
      ${hasWallet && state.error ? `<p class="q-small" role="alert">${L('记录读取失败', 'Could not load activity')} <button class="q-btn q-btn-ghost q-btn-sm" type="button" data-activity-retry>${L('重试', 'Retry')}</button></p>` : ''}
      ${hasWallet && !state.loading && !state.error && !state.items.length ? `<p class="q-small q-muted">${L('暂无平台订单记录', 'No platform orders yet')}</p>` : ''}
      ${state.items.length ? `<ul class="q-activity-list">${state.items.map(describe).join('')}</ul>` : ''}
      ${state.loading ? `<p class="q-small q-muted" role="status">${L('读取中…', 'Loading…')}</p>` : ''}
      ${state.cursor && !state.loading ? `<button class="q-btn q-btn-ghost q-btn-sm q-btn-block" type="button" data-activity-more>${L('加载更多', 'Load more')}</button>` : ''}
      ${hasWallet && !config.isDemo && (state.category === 'all' || state.category === 'round') ? `
        <div class="q-activity-chain">
          <h4>${L('链上出账事件', 'On-chain payout events')}</h4>
          <p class="q-small q-muted">${L('事件不代表到账，到账状态待核验。', 'Events are not proof of receipt. Receipt remains unverified.')}</p>
          ${chain.items.length ? `<ul class="q-activity-list">${chain.items.map(describeChainEvent).join('')}</ul>` : ''}
          ${chain.loading ? `<p class="q-small q-muted" role="status">${L('正在查找链上记录…', 'Checking on-chain activity…')}</p>` : ''}
          ${chain.status === 'complete' && !chain.items.length ? `<p class="q-small q-muted">${L('暂无链上出账事件', 'No on-chain payout events')}</p>` : ''}
          ${chain.status === 'more' && !chain.loading ? `<p class="q-small q-muted">${L('历史记录尚未查完', 'Earlier history has not been checked')}</p><button class="q-btn q-btn-ghost q-btn-sm q-btn-block" type="button" data-chain-more>${L('继续查找', 'Check earlier history')}</button>` : ''}
          ${chain.status === 'unavailable' && !chain.loading ? `<p class="q-small" role="alert">${L('链上记录暂不可用，已查记录保留', 'On-chain activity unavailable; loaded records remain')}</p><button class="q-btn q-btn-ghost q-btn-sm q-btn-block" type="button" data-chain-more>${L('重试', 'Retry')}</button>` : ''}
        </div>` : ''}`;
    host.querySelectorAll('[data-activity-filter]').forEach((button) => { button.onclick = () => {
      state.category = button.dataset.activityFilter;
      void load({ reset: true });
    }; });
    const retry = host.querySelector('[data-activity-retry]');
    if (retry) retry.onclick = () => void load({ reset: true });
    const more = host.querySelector('[data-activity-more]');
    if (more) more.onclick = () => void load();
    const chainMore = host.querySelector('[data-chain-more]');
    if (chainMore) chainMore.onclick = () => void loadChain();
  };
  const loadChain = async () => {
    const wallet = store.state.user.connected ? store.state.user.address : null;
    if (!wallet || config.isDemo || chain.loading) return;
    const seq = ++chain.seq;
    chain.loading = true;
    paint();
    try {
      const result = await fetchVaultChainActivity({ cursor: chain.cursor });
      if (seq !== chain.seq || wallet !== store.state.user.address || !root.isConnected) return;
      if (!Array.isArray(result?.items) || !['complete', 'more', 'unavailable'].includes(result.status)) throw new Error('Invalid chain activity response');
      chain.items.push(...result.items);
      chain.cursor = result.nextCursor || null;
      chain.status = result.status;
    } catch (_) {
      if (seq !== chain.seq || wallet !== store.state.user.address || !root.isConnected) return;
      chain.status = 'unavailable';
    } finally {
      if (seq === chain.seq && wallet === store.state.user.address && root.isConnected) { chain.loading = false; paint(); }
    }
  };
  const load = async ({ reset = false, refreshChain = false } = {}) => {
    const wallet = store.state.user.connected ? store.state.user.address : null;
    if (wallet !== state.wallet || refreshChain) {
      chain.seq += 1;
      chain.items = [];
      chain.cursor = null;
      chain.status = 'idle';
      chain.loading = false;
    }
    if (reset || wallet !== state.wallet) { state.items = []; state.cursor = null; }
    state.wallet = wallet;
    const seq = ++state.seq;
    state.error = false;
    if (!wallet) { state.loading = false; paint(); return; }
    state.loading = true;
    paint();
    if (!config.isDemo && chain.status === 'idle' && (state.category === 'all' || state.category === 'round')) void loadChain();
    try {
      const result = await fetchVaultActivity({ category: state.category, cursor: state.cursor });
      if (seq !== state.seq || wallet !== store.state.user.address || !root.isConnected) return;
      if (!Array.isArray(result?.items)) throw new Error('Invalid activity response');
      state.items.push(...result.items);
      state.cursor = result.nextCursor || null;
    } catch (_) {
      if (seq !== state.seq || wallet !== store.state.user.address || !root.isConnected) return;
      state.error = true;
    } finally {
      if (seq === state.seq && wallet === store.state.user.address && root.isConnected) { state.loading = false; paint(); }
    }
  };
  return { paint, load };
}
