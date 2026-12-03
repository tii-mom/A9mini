/**
 * A9 冲关卡（5 档 3:4 竖版实体通行卡）与冲关卡交易、阶梯合成台前端组件。
 * - 交易页「先看卡，再看价」；合成页「先看成品，再配材料」；
 * - 严格沿用雪白、品牌正红、暗夜石墨视觉体系与 A9 术语规范；
 * - 冲关卡是不含本金的入场额度通行卡：插 1–3 张卡定额度 + 自备等额 A9 本金 + 用户自付 Gas；
 * - 团队收款钱包与四类功能开关均由服务端 /api/config 动态下发（Live 模式绝不硬编码主网兜底）；
 * - 移除全部内联 onerror 属性以兼容严格 CSP；支持「核验原单 / 再次核验」只查原单不重签。
 */

import { config } from '../config.js';
import { store } from '../store.js';
import { A9Haptic, isReducedMotion } from '../tma.js';
import { escapeHtml, showToast, closeModal, copyText } from '../components.js';
import { pendingTxManager } from '../tx-ux.js';
import { L } from '../i18n.js';
import { LIVE_READONLY_REASON, tonConnect } from '../tonconnect.js';
import {
  formatRoundA9,
  parseA9InputToRaw,
  fetchUserPortfolio,
  fetchMyQuestCards,
  hasWalletSession,
  claimNewbieQuestCards,
  fuseQuestCards,
  createCardPaymentIntent,
  listCardPaymentIntents,
  confirmCardPaymentIntent,
  fetchQuestCardMarket,
  fetchQuestCardSupplyTransparency,
  createQuestCardListing,
  updateQuestCardListingPrice,
  cancelQuestCardListing,
  lockQuestCardListing,
  confirmQuestCardListing,
  prepareQuestCardListingPayment,
  listMarketUserOrders,
  verifyQuestCardStakeIntent,
  cancelQuestCardStakeIntent,
} from '../data.js';
import { qIcon, openQuestSheet } from './quest-ui.js';
import { renderOnboardingBanner } from './onboarding.js';
import { chooseQuestCardsForStake, chooseQuestCardForPreset } from './home-guidance.js';
import { renderTradeHistory, getTierMarketSummary, formatTradeUtc } from './trade-history.js';

function clearPendingTxIfRef(expectedRefId) {
  const active = pendingTxManager.getActive();
  if (active && String(active.refId || '') === String(expectedRefId || '')) {
    pendingTxManager.clear();
  }
}

export const QUEST_CARD_TIER_META = Object.freeze({
  T1: { tier: 'T1', zh: 'T1 白卡', en: 'T1 White', faceA9: '100', faceRaw: '100000000000', cls: 'qc-t1', fusableTo: 'T2', fuseCount: 10, fuseFeeA9: '5', fuseRaw: '5000000000', artPath: 'assets/quest-cards/t1-white.jpg' },
  T2: { tier: 'T2', zh: 'T2 红卡', en: 'T2 Red', faceA9: '1,000', faceRaw: '1000000000000', cls: 'qc-t2', fusableTo: 'T3', fuseCount: 10, fuseFeeA9: '20', fuseRaw: '20000000000', artPath: 'assets/quest-cards/t2-red.jpg' },
  T3: { tier: 'T3', zh: 'T3 石墨黑卡', en: 'T3 Graphite', faceA9: '10,000', faceRaw: '10000000000000', cls: 'qc-t3', fusableTo: 'T4', fuseCount: 10, fuseFeeA9: '200', fuseRaw: '200000000000', artPath: 'assets/quest-cards/t3-graphite.jpg' },
  T4: { tier: 'T4', zh: 'T4 熔金卡', en: 'T4 Molten Gold', faceA9: '100,000', faceRaw: '100000000000000', cls: 'qc-t4', fusableTo: 'T5', fuseCount: 10, fuseFeeA9: '1,000', fuseRaw: '1000000000000', artPath: 'assets/quest-cards/t4-gold.jpg' },
  T5: { tier: 'T5', zh: 'T5 幻彩透明卡', en: 'T5 Phantom Clear', faceA9: '1,000,000', faceRaw: '1000000000000000', cls: 'qc-t5', fusableTo: null, fuseCount: null, fuseFeeA9: null, fuseRaw: null, artPath: 'assets/quest-cards/t5-phantom.jpg' },
});

export const QUEST_CARD_TIERS_LIST = Object.freeze(['T1', 'T2', 'T3', 'T4', 'T5']);

const VALID_TX_HASH_RE = /^[a-f0-9]{64}$/i;

export function formatSupplyCount(value) {
  if (value === null || value === undefined || value === '') return '—';
  const num = Number(value);
  return Number.isSafeInteger(num) && num >= 0 ? num.toLocaleString('en-US') : '—';
}

export function formatNominalA9(value, fallback = '—') {
  if (value === null || value === undefined || value === '') return fallback;
  const str = String(value).trim();
  if (!/^\d+$/.test(str)) return fallback;
  try {
    return `${BigInt(str).toLocaleString('en-US')} A9`;
  } catch {
    return fallback;
  }
}

const supplyCount = formatSupplyCount;

function isValidTxHash(hash) {
  return VALID_TX_HASH_RE.test(String(hash || '').trim());
}

function tradablePoolTotal(pools, field) {
  const tiers = new Set(pools.map((pool) => pool.tier));
  if (pools.length !== 5 || !QUEST_CARD_TIERS_LIST.every((tier) => tiers.has(tier))) return null;
  if (!pools.every((pool) => Number.isSafeInteger(pool[field]) && pool[field] >= 0)) return null;
  return pools.reduce((total, pool) => total + pool[field], 0);
}

function formatAnchorTimestamp(anchoredAt) {
  if (anchoredAt === null || anchoredAt === undefined || anchoredAt === '') return '—';
  const raw = Number(anchoredAt);
  if (!Number.isFinite(raw) || raw <= 0) return '—';
  const ms = raw > 1e12 ? raw : raw * 1000;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC` : '—';
}

function sortAnchorsDesc(list) {
  return [...list].sort((a, b) => {
    const seqDiff = (Number(b?.snapshotSeq) || 0) - (Number(a?.snapshotSeq) || 0);
    if (seqDiff !== 0) return seqDiff;
    return (Number(b?.anchoredAt) || 0) - (Number(a?.anchoredAt) || 0);
  });
}

function normalizeSupplyState(input) {
  if (input && typeof input === 'object' && ('loading' in input || 'error' in input || 'data' in input)) {
    return {
      loading: Boolean(input.loading),
      error: input.error || null,
      data: input.data || null,
      isDemo: Boolean(input.isDemo ?? input.data?.demo ?? config.isDemo),
    };
  }
  return {
    loading: false,
    error: input === null || input === undefined ? new Error('SUPPLY_UNAVAILABLE') : null,
    data: input || null,
    isDemo: Boolean(input?.demo ?? config.isDemo),
  };
}

export function createSupplyTransparencyLoader(paint) {
  const isDemo = config.isDemo;
  let state = { loading: true, error: null, data: null, isDemo };
  let pending = null;
  let repaintOnCompletion = false;

  const load = ({ repaint = false } = {}) => {
    repaintOnCompletion ||= repaint;
    if (pending) return pending;
    state = { loading: true, error: null, data: null, isDemo };
    pending = fetchQuestCardSupplyTransparency()
      .then((data) => {
        state = { loading: false, error: null, data, isDemo };
      }, (error) => {
        state = { loading: false, error, data: null, isDemo };
      })
      .then(() => {
        const shouldPaint = repaintOnCompletion;
        pending = null;
        repaintOnCompletion = false;
        if (shouldPaint) paint();
        return state;
      });
    if (repaint) paint();
    return pending;
  };

  return {
    get state() { return state; },
    load,
  };
}

export function resolveSupplyTransparencyState(input) {
  const state = normalizeSupplyState(input);
  const data = state.data;
  const activeNet = String(store.state.round?.protocolConfig?.network || config.network || 'mainnet').trim().toLowerCase();
  const explorerHost = activeNet === 'testnet' ? 'testnet.tonviewer.com' : 'tonviewer.com';
  const txUrl = (hash) => (isValidTxHash(hash) ? `https://${explorerHost}/transaction/${encodeURIComponent(String(hash).trim())}` : null);

  const batch = data?.batch || null;
  const safeCount = (value) => value !== null && value !== undefined && value !== '' && Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
  const startRound = batch?.startRound === undefined ? 1 : (safeCount(batch.startRound) ?? '—');
  const endRound = batch?.endRound === undefined ? 10 : (safeCount(batch.endRound) ?? '—');
  const batchRangeLabel = L(`第 1 批 · 第 ${startRound}–${endRound} 轮`, `Batch 1 · Rounds ${startRound}–${endRound}`);
  const rawPools = Array.isArray(data?.pools) ? data.pools : [];
  const tradableCap = data?.conservation?.tradableMaxSupplyCards;
  const newbieCap = data?.conservation?.newbieBoundMaxSupplyCards;
  const resolvedTradableCap = safeCount(tradableCap)
    ?? tradablePoolTotal(rawPools.filter((p) => p.tradable), 'maxSupply')
    ?? (tradableCap === undefined ? 360880 : null);
  const resolvedNewbieCap = safeCount(newbieCap)
    ?? safeCount(rawPools.find((p) => p.poolKey === 'T1_NEWBIE_BOUND')?.maxSupply)
    ?? (newbieCap === undefined ? 1000000 : null);
  const capText = (value) => value === null ? '—' : L(`${value.toLocaleString('en-US')} 张`, `${value.toLocaleString('en-US')} cards`);
  const tradableCapCardsText = capText(resolvedTradableCap);
  const newbieCapCardsText = capText(resolvedNewbieCap);

  if (state.loading) {
    return {
      code: 'loading',
      tone: 'neutral',
      label: L('正在读取账本', 'Loading ledger'),
      isDemo: state.isDemo,
      canRetry: false,
      data,
      batch,
      batchRangeLabel,
      tradableCapCardsText,
      newbieCapCardsText,
      explorerHost,
      txUrl,
      genesisAnchors: [],
      validGenesisAnchor: null,
      snapshotAnchors: [],
      latestSnapshotAnchor: null,
    };
  }
  if (state.error || !data) {
    return {
      code: 'error',
      tone: 'error',
      label: L('账本读取失败', 'Failed to load ledger'),
      isDemo: state.isDemo,
      canRetry: true,
      data: null,
      batch: null,
      batchRangeLabel,
      tradableCapCardsText,
      newbieCapCardsText,
      explorerHost,
      txUrl,
      genesisAnchors: [],
      validGenesisAnchor: null,
      snapshotAnchors: [],
      latestSnapshotAnchor: null,
    };
  }
  if (data.migrationRequired === true) {
    return {
      code: 'migration_pending',
      tone: 'warn',
      label: L('账本待同步', 'Ledger pending sync'),
      isDemo: state.isDemo,
      canRetry: false,
      data,
      batch,
      batchRangeLabel,
      tradableCapCardsText,
      newbieCapCardsText,
      explorerHost,
      txUrl,
      genesisAnchors: [],
      validGenesisAnchor: null,
      snapshotAnchors: [],
      latestSnapshotAnchor: null,
    };
  }

  const anchors = Array.isArray(data.anchors)
    ? data.anchors.filter((anchor) => isValidTxHash(anchor?.chainTxHash))
    : [];
  const genesisAnchors = sortAnchorsDesc(
    anchors.filter((a) => String(a?.anchorKind || '').trim().toUpperCase() === 'GENESIS_CAP_COMMITMENT')
  );
  const validGenesisAnchor = genesisAnchors[0] || null;
  const snapshotAnchors = sortAnchorsDesc(
    anchors.filter((a) => String(a?.anchorKind || '').trim().toUpperCase() === 'SUPPLY_SNAPSHOT')
  );
  const latestSnapshotAnchor = snapshotAnchors[0] || null;

  if (validGenesisAnchor) {
    return {
      code: 'genesis_anchored',
      tone: 'ok',
      label: L('首批上限已存证', 'Batch 1 cap anchored'),
      isDemo: state.isDemo,
      canRetry: false,
      data,
      batch,
      batchRangeLabel,
      tradableCapCardsText,
      newbieCapCardsText,
      explorerHost,
      txUrl,
      genesisAnchors,
      validGenesisAnchor,
      snapshotAnchors,
      latestSnapshotAnchor,
    };
  }
  if (snapshotAnchors.length > 0) {
    return {
      code: 'snapshot_only',
      tone: 'info',
      label: L('已有流通快照', 'Supply snapshot recorded'),
      isDemo: state.isDemo,
      canRetry: false,
      data,
      batch,
      batchRangeLabel,
      tradableCapCardsText,
      newbieCapCardsText,
      explorerHost,
      txUrl,
      genesisAnchors,
      validGenesisAnchor: null,
      snapshotAnchors,
      latestSnapshotAnchor,
    };
  }
  return {
    code: 'awaiting_anchor',
    tone: 'neutral',
    label: L('待多签存证', 'Awaiting multisig anchor'),
    isDemo: state.isDemo,
    canRetry: false,
    data,
    batch,
    batchRangeLabel,
    tradableCapCardsText,
    newbieCapCardsText,
    explorerHost,
    txUrl,
    genesisAnchors,
    validGenesisAnchor: null,
    snapshotAnchors: [],
    latestSnapshotAnchor: null,
  };
}

function formatShortHash(hash) {
  const s = String(hash || '').trim();
  if (!s) return '—';
  if (s.length <= 20) return s;
  return `${s.slice(0, 10)}…${s.slice(-8)}`;
}

function renderHashRow(label, hash, { linkUrl = null, copyLabel = label } = {}) {
  const clean = String(hash || '').trim();
  if (!clean) {
    return `<div class="qc-ledger-hash-row"><span class="qc-ledger-hash-lbl">${escapeHtml(label)}</span><b class="q-num">—</b></div>`;
  }
  return `
    <div class="qc-ledger-hash-row">
      <div class="qc-ledger-hash-top">
        <span class="qc-ledger-hash-lbl">${escapeHtml(label)}</span>
        <div class="qc-ledger-hash-acts">
          ${linkUrl ? `<a class="qc-ledger-link" href="${escapeHtml(linkUrl)}" target="_blank" rel="noopener noreferrer">Tonviewer ↗</a>` : ''}
          <button type="button" class="qc-ledger-copy-btn" data-qc-copy-hash="${escapeHtml(clean)}" data-qc-copy-label="${escapeHtml(copyLabel)}" aria-label="${escapeHtml(L(`复制${copyLabel}`, `Copy ${copyLabel}`))}">${L('复制', 'Copy')}</button>
        </div>
      </div>
      <details class="qc-ledger-hash-details">
        <summary class="q-num">${escapeHtml(formatShortHash(clean))} · ${L('查看完整', 'Full hash')}</summary>
        <code class="qc-ledger-hash-full q-num" tabindex="-1">${escapeHtml(clean)}</code>
      </details>
    </div>
  `;
}

function formatSnapshotIdentifier(anchor) {
  if (!anchor) return '—';
  const parts = [];
  if (anchor.roundId !== null && anchor.roundId !== undefined && Number.isSafeInteger(Number(anchor.roundId))) {
    parts.push(L(`第 ${Number(anchor.roundId)} 轮`, `Round ${Number(anchor.roundId)}`));
  }
  if (anchor.snapshotSeq !== null && anchor.snapshotSeq !== undefined && Number.isSafeInteger(Number(anchor.snapshotSeq))) {
    parts.push(`#${Number(anchor.snapshotSeq)}`);
  }
  return parts.length ? parts.join(' · ') : L('流通快照', 'Supply snapshot');
}

function buildQuestCardSupplySheetHtml(resolved) {
  const { data, code, label, isDemo, batchRangeLabel, tradableCapCardsText, newbieCapCardsText, txUrl, genesisAnchors, validGenesisAnchor, snapshotAnchors, latestSnapshotAnchor } = resolved;
  const migrationMissing = code === 'migration_pending';
  const isUnavailable = code === 'loading' || code === 'error';
  const pools = Array.isArray(data?.pools) ? data.pools : [];
  const tradablePools = QUEST_CARD_TIERS_LIST
    .map((tier) => pools.find((pool) => pool.tier === tier && pool.tradable === true))
    .filter(Boolean);
  const boundPool = pools.find((pool) => pool.poolKey === 'T1_NEWBIE_BOUND') || null;
  const cons = data?.conservation || null;

  const tradableCapCards = cons?.tradableMaxSupplyCards ?? tradablePoolTotal(tradablePools, 'maxSupply');
  const tradableMintedCards = cons?.tradableOriginalMintedCards ?? tradablePoolTotal(tradablePools, 'mintedCount');
  const tradableRemainingCards = cons?.tradableRemainingCards ?? tradablePoolTotal(tradablePools, 'remainingCount');
  const tradableActiveCards = cons?.tradableActiveCirculatingCards ?? tradablePoolTotal(tradablePools, 'activeCirculatingCount');
  const issuanceProgressAvailable = Number.isSafeInteger(tradableCapCards) && tradableCapCards > 0
    && Number.isSafeInteger(tradableMintedCards) && tradableMintedCards >= 0 && tradableMintedCards <= tradableCapCards;
  const batchActiveCards = cons?.batchActiveCirculatingCards;
  const globalActiveCards = cons?.activeCirculatingCards;
  const otherBoundActive = cons?.otherBoundActiveCirculatingCards ?? data?.otherBound?.activeCirculatingCount;
  const otherBoundFusionOut = cons?.otherBoundFusionMintedCards ?? data?.otherBound?.fusionMintedCount;
  const unboundLegacyActive = cons?.unboundLegacyActiveCards;

  const cardUnit = (v) => {
    const formatted = formatSupplyCount(v);
    return formatted === '—' ? '—' : L(`${formatted} 张`, `${formatted} cards`);
  };

  const genesisStatusText = migrationMissing || isUnavailable
    ? '—'
    : validGenesisAnchor
      ? `${L('首批上限已存证', 'Batch 1 cap anchored')} · ${formatAnchorTimestamp(validGenesisAnchor.anchoredAt)}`
      : L('待多签存证', 'Awaiting multisig anchor');

  const latestSnapshotSummary = migrationMissing || isUnavailable
    ? '—'
    : latestSnapshotAnchor
      ? `${formatSnapshotIdentifier(latestSnapshotAnchor)} · ${formatAnchorTimestamp(latestSnapshotAnchor.anchoredAt)}`
      : L('暂无快照', 'No snapshot yet');

  const tierRowsHtml = QUEST_CARD_TIERS_LIST.map((tier) => {
    const pool = pools.find((p) => p.tier === tier && p.tradable === true) || null;
    const meta = QUEST_CARD_TIER_META[tier];
    const mintedText = formatSupplyCount(pool?.mintedCount);
    const capText = formatSupplyCount(pool?.maxSupply);
    const remText = formatSupplyCount(pool?.remainingCount);
    const unboundCount = pool?.unboundLegacyActiveCount;
    return `
      <details class="qc-ledger-tier" data-qc-ledger-tier="${escapeHtml(tier)}">
        <summary class="qc-ledger-tier-summary">
          <span class="qc-ledger-tier-name"><b class="qc-ledger-tier-badge ${escapeHtml(meta.cls)}">${escapeHtml(tier)}</b><small class="q-num">${escapeHtml(meta.faceA9)} A9</small></span>
          <span class="qc-ledger-tier-stat q-num"><small>${L('已发 / 上限', 'Minted / Cap')}</small><b>${escapeHtml(mintedText)} / ${escapeHtml(capText)}</b></span>
          <span class="qc-ledger-tier-stat q-num"><small>${L('剩余直发', 'Remaining')}</small><b>${escapeHtml(remText)}</b></span>
          <span class="qc-ledger-chevron" aria-hidden="true">${qIcon('chevR', 16)}</span>
        </summary>
        <div class="qc-ledger-tier-detail">
          <div class="q-kv"><span>${L('合成产出（不占直发上限）', 'Fusion outputs (outside direct cap)')}</span><b class="q-num">${escapeHtml(cardUnit(pool?.fusionMintedCount))}</b></div>
          <div class="q-kv"><span>${L('合成销毁', 'Fusion burns')}</span><b class="q-num">${escapeHtml(cardUnit(pool?.burnedByFusionCount))}</b></div>
          <div class="q-kv"><span>${L('参赛消耗', 'Round consumption')}</span><b class="q-num">${escapeHtml(cardUnit(pool?.consumedInRoundCount))}</b></div>
          <div class="q-kv"><span>${L('当前有效流通', 'Active circulation')}</span><b class="q-num">${escapeHtml(cardUnit(pool?.activeCirculatingCount))}</b></div>
          ${Number(unboundCount || 0) > 0 ? `<div class="q-kv"><span>${L('待绑钱包旧卡', 'Unbound legacy active')}</span><b class="q-num">${escapeHtml(cardUnit(unboundCount))}</b></div>` : ''}
        </div>
      </details>
    `;
  }).join('');

  const newbieCapText = formatSupplyCount(boundPool?.maxSupply ?? cons?.newbieBoundMaxSupplyCards);
  const newbieRowHtml = `
    <details class="qc-ledger-tier qc-ledger-tier-bound" data-qc-ledger-tier="T1_NEWBIE_BOUND">
      <summary class="qc-ledger-tier-summary">
        <span class="qc-ledger-tier-name"><b>${L('新人 T1', 'Newbie T1')}</b><small>${L('不可交易', 'Non-tradable')}</small></span>
        <span class="qc-ledger-tier-stat q-num"><small>${L('已发 / 上限', 'Minted / Cap')}</small><b>${escapeHtml(formatSupplyCount(boundPool?.mintedCount))} / ${escapeHtml(newbieCapText)}</b></span>
        <span class="qc-ledger-tier-stat q-num"><small>${L('剩余直发', 'Remaining')}</small><b>${escapeHtml(formatSupplyCount(boundPool?.remainingCount))}</b></span>
        <span class="qc-ledger-chevron" aria-hidden="true">${qIcon('chevR', 16)}</span>
      </summary>
      <div class="qc-ledger-tier-detail">
        <div class="q-kv"><span>${L('合成销毁', 'Fusion burns')}</span><b class="q-num">${escapeHtml(cardUnit(boundPool?.burnedByFusionCount))}</b></div>
        <div class="q-kv"><span>${L('参赛消耗', 'Round consumption')}</span><b class="q-num">${escapeHtml(cardUnit(boundPool?.consumedInRoundCount))}</b></div>
        <div class="q-kv"><span>${L('有效流通', 'Active circulation')}</span><b class="q-num">${escapeHtml(cardUnit(boundPool?.activeCirculatingCount))}</b></div>
      </div>
    </details>
  `;

  const renderAnchorCard = (anchor, kindTitle, isHistoricalSnapshot = false) => {
    const hash = String(anchor?.chainTxHash || '').trim();
    const url = txUrl(hash);
    const idLine = isHistoricalSnapshot ? `${formatSnapshotIdentifier(anchor)} · ${formatAnchorTimestamp(anchor?.anchoredAt)}` : formatAnchorTimestamp(anchor?.anchoredAt);
    return `
      <div class="qc-ledger-anchor-card">
        <div class="qc-ledger-anchor-head">
          <b>${escapeHtml(kindTitle)}</b>
          <span class="q-num">${escapeHtml(idLine)}</span>
        </div>
        ${renderHashRow(L('链上交易哈希', 'Transaction Hash'), hash, { linkUrl: url, copyLabel: L('交易哈希', 'Tx Hash') })}
        ${renderHashRow(
          isHistoricalSnapshot ? L('快照摘要（SHA-256）', 'Snapshot Digest (SHA-256)') : L('存证摘要（SHA-256）', 'Anchor Digest (SHA-256)'),
          anchor?.payloadSha256,
          { copyLabel: L('载荷摘要', 'Payload SHA-256') }
        )}
        ${anchor?.merkleRoot ? renderHashRow(
          isHistoricalSnapshot ? L('历史快照 Merkle Root', 'Snapshot Merkle Root') : L('存证 Merkle Root', 'Anchor Merkle Root'),
          anchor.merkleRoot,
          { copyLabel: 'Merkle Root' }
        ) : ''}
      </div>
    `;
  };

  const statusBannerContent = `
      ${isDemo && !config.isDemo ? `<div class="qc-demo-tag" id="qc-ledger-demo-tag">${L('演示数据 · 仅作本地展示', 'Demo data · Local preview')}</div>` : ''}
      ${code === 'loading' ? `<div class="q-notice blue" id="qc-ledger-state-banner">${qIcon('clock', 15)}<span>${L('正在读取账本…', 'Loading ledger…')}</span></div>` : ''}
      ${code === 'error' ? `<div class="q-notice red" id="qc-ledger-state-banner">${qIcon('info', 15)}<span class="q-grow">${L('账本读取失败，请点击重试。', 'Failed to load ledger. Tap retry.')}</span><button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-ledger-retry">${L('重试', 'Retry')}</button></div>` : ''}
      ${migrationMissing ? `<div class="q-notice yellow" id="qc-ledger-state-banner">${qIcon('info', 15)}<span>${L('账本待同步，暂时无法查看明细。', 'Ledger details will appear after syncing.')}</span></div>` : ''}
  `;
  const statusBannerHtml = statusBannerContent.trim() ? `<div class="qc-ledger-banners">${statusBannerContent}</div>` : '';

  return `
    <div class="qc-ledger-root" id="qc-ledger-root" data-supply-state="${escapeHtml(code)}" data-supply-demo="${isDemo ? '1' : '0'}">
      ${statusBannerHtml}

      <section class="qc-supply-section" id="qc-ledger-overview">
        <div class="qc-ledger-sec-head">
          <h3>${L('第 1 批发行概览', 'Batch 1 Issuance Overview')}</h3>
          <div class="qc-ledger-sec-meta">
            <span class="qc-ledger-status-tag is-${escapeHtml(resolved.tone)}" id="qc-ledger-overview-status">${escapeHtml(label)}</span>
            <button type="button" class="qc-ledger-jump-btn" id="qc-ledger-jump-anchors">${L('链上存证', 'Anchors')} ›</button>
          </div>
        </div>
        <div class="qc-ledger-summary">
          <span class="qc-ledger-summary-label">${L('第 1 批可交易冲关卡上限', 'Batch 1 tradable card cap')}</span>
          <strong class="q-num">${escapeHtml(migrationMissing || isUnavailable ? '—' : tradableCapCardsText)}</strong>
          <span class="qc-ledger-summary-batch">${escapeHtml(migrationMissing || isUnavailable ? '—' : batchRangeLabel)}</span>
          ${issuanceProgressAvailable ? `<progress class="qc-ledger-progress" value="${tradableMintedCards}" max="${tradableCapCards}" aria-label="${L('可交易卡直发进度', 'Tradable direct issuance progress')}"></progress>` : ''}
          <div class="qc-ledger-progress-label"><span>${L('原始已发', 'Original minted')} <b class="q-num">${escapeHtml(cardUnit(tradableMintedCards))}</b></span><span>${L('剩余直发', 'Remaining direct')} <b class="q-num">${escapeHtml(cardUnit(tradableRemainingCards))}</b></span></div>
        </div>
        <div class="qc-ledger-kpi-grid">
          <div class="qc-ledger-kpi"><small>${L('可交易卡有效流通', 'Tradable active circulation')}</small><b class="q-num">${escapeHtml(cardUnit(tradableActiveCards))}</b></div>
          <div class="qc-ledger-kpi"><small>${L('第 1 批新人绑定 T1 上限', 'Batch 1 bound newbie T1 cap')}</small><b class="q-num">${escapeHtml(migrationMissing || isUnavailable ? '—' : newbieCapCardsText)}</b></div>
        </div>
      </section>

      <section class="qc-supply-section" id="qc-ledger-tiers">
        <h3>${L('按档位查看', 'By Tier')}</h3>
        <p class="qc-ledger-note">${L('可交易冲关卡', 'Tradable Quest Cards')}</p>
        <div class="qc-ledger-tier-list">${tierRowsHtml}</div>
        <div class="qc-ledger-subhead">${L('新人绑定池（独立核算）', 'Bound Newbie Pool (Tracked Separately)')}</div>
        ${newbieRowHtml}
        <details class="qc-ledger-scope-box">
          <summary>${L('其他流通统计', 'Other circulation')}</summary>
          <div class="q-kv"><span>${L('首批六池有效流通（可交易五池 + 新人绑定 T1）', 'Batch 1 6-pool active (5 tradable + bound newbie T1)')}</span><b class="q-num">${escapeHtml(cardUnit(batchActiveCards))}</b></div>
          <div class="q-kv"><span>${L('其他绑定卡有效持有（不占首批六池上限）', 'Other bound cards active (outside Batch 1 6-pool caps)')}</span><b class="q-num">${escapeHtml(cardUnit(otherBoundActive))}</b></div>
          ${Number(otherBoundFusionOut || 0) > 0 ? `<div class="q-kv"><span>${L('其他绑定卡合成产出（新人 T1 合成绑定 T2）', 'Other bound fusion outputs (bound T2)')}</span><b class="q-num">${escapeHtml(cardUnit(otherBoundFusionOut))}</b></div>` : ''}
          <div class="q-kv"><span>${L('待绑钱包历史活跃卡（计入对应池有效流通）', 'Unbound legacy active cards (included in pool active)')}</span><b class="q-num">${escapeHtml(cardUnit(unboundLegacyActive))}</b></div>
          <div class="q-kv"><span>${L('全局有效流通（首批六池 + 其他绑定卡）', 'Global active circulation (6 pools + other bound)')}</span><b class="q-num">${escapeHtml(cardUnit(globalActiveCards))}</b></div>
        </details>
      </section>

      <section class="qc-supply-section" id="qc-ledger-anchors">
        <details class="qc-ledger-anchors-details" open>
        <summary>${L('链上存证', 'On-chain Anchors')}</summary>
        <div class="q-kv"><span>${L('首批上限存证状态', 'Batch 1 cap anchor')}</span><b class="q-num">${escapeHtml(genesisStatusText)}</b></div>
        <div class="q-kv"><span>${L('最近流通快照', 'Latest supply snapshot')}</span><b class="q-num">${escapeHtml(latestSnapshotSummary)}</b></div>

        <div class="qc-ledger-subhead">${L('当前账本摘要（实时计算）', 'Current Ledger Digest (Live)')}</div>
        ${renderHashRow(L('当前账本摘要（SHA-256）', 'Current Ledger Digest (SHA-256)'), migrationMissing || isUnavailable ? null : data?.liveSnapshotDigest, { copyLabel: L('当前账本摘要', 'Live Snapshot Digest') })}
        ${renderHashRow(L('当前账本 Merkle Root', 'Current Ledger Merkle Root'), migrationMissing || isUnavailable ? null : data?.currentMerkleRoot, { copyLabel: L('当前 Merkle Root', 'Current Merkle Root') })}

        <div class="qc-ledger-subhead">${L('首批上限存证', 'Batch 1 Cap Anchor')}</div>
        ${genesisAnchors.length
          ? genesisAnchors.map((a) => renderAnchorCard(a, L('首批上限存证', 'Batch 1 Cap Anchor'), false)).join('')
          : `<p class="qc-ledger-note">${migrationMissing || isUnavailable ? '—' : L('首批上限尚未上链存证，开售前由 2/3 主网多签公示。', 'Batch 1 cap is not anchored yet; a 2-of-3 mainnet multisig publishes before launch.')}</p>`}

        <div class="qc-ledger-subhead">${L('流通快照存证', 'Supply Snapshot Anchors')}</div>
        ${snapshotAnchors.length
          ? snapshotAnchors.map((a) => renderAnchorCard(a, L('流通快照存证', 'Supply Snapshot Anchor'), true)).join('')
          : `<p class="qc-ledger-note">${migrationMissing || isUnavailable ? '—' : L('暂无流通快照存证记录。', 'No supply snapshot anchors recorded yet.')}</p>`}
        </details>
      </section>

      <section class="qc-supply-section" id="qc-ledger-rules">
        <details class="qc-ledger-rules-details">
          <summary>${L('统计口径与下一批规则', 'Accounting Scope and Next-Batch Rules')}</summary>
          <div class="qc-ledger-rules-body">
            <p>${L('剩余直发 = 直发张数上限 − 原始已发。有效流通另计合成与消耗。', 'Remaining direct = Direct issuance cap − Original minted. Active circulation includes fusion and consumption.')}</p>
            <p>${L('10 合 1 合成：销毁 10 张同档卡产 1 张高一档卡，不占第 1 批直发张数上限。', '10-to-1 fusion burns 10 same-tier cards for 1 higher-tier card; excluded from Batch 1 direct card caps.')}</p>
            <p>${L('下一批：消耗超 80% 或第 11 轮前，提前 48 小时由 2/3 主网多签上链公示。', 'Batch 2: published on-chain by 2-of-3 multisig 48h ahead at >80% usage or before Round 11.')}</p>
            <p>${L('首批六池含可交易五池（T1–T5 共 360,880 张）与新人绑定 T1（1,000,000 张上限）；其他绑定卡独立核算不占上限。', 'Batch 1 6 pools: 5 tradable pools (T1–T5, 360,880 cards) + Bound Newbie T1 (1,000,000 cap). Other bound cards are tracked separately.')}</p>
          </div>
        </details>
      </section>
    </div>
  `;
}

export function openQuestCardSupplySheet(supplyStateOrData, { onRetry = null } = {}) {
  let retrying = false;
  let host = null;
  const refresh = async () => {
    if (!host?.isConnected || retrying) return;
    retrying = true;
    const retryBtn = host.querySelector('#qc-ledger-retry');
    if (retryBtn === document.activeElement) {
      document.getElementById('q-sheet-close')?.focus({ preventScroll: true });
    }
    host.setAttribute('aria-busy', 'true');
    render({ loading: true, isDemo: Boolean(config.isDemo) });
    let nextState;
    try {
      nextState = typeof onRetry === 'function'
        ? await onRetry()
        : { data: await fetchQuestCardSupplyTransparency(), isDemo: Boolean(config.isDemo) };
    } catch (error) {
      nextState = { error, isDemo: Boolean(config.isDemo) };
    } finally {
      retrying = false;
    }
    if (!host.isConnected) return;
    host.removeAttribute('aria-busy');
    render(nextState);
  };
  const render = (state) => {
    host.innerHTML = buildQuestCardSupplySheetHtml(resolveSupplyTransparencyState(state));
    bindInteractions(host.querySelector('#qc-ledger-root'));
  };
  const bindInteractions = (rootEl) => {
    if (!rootEl) return;
    const jumpBtn = rootEl.querySelector('#qc-ledger-jump-anchors');
    if (jumpBtn) {
      jumpBtn.onclick = () => {
        const target = rootEl.querySelector('#qc-ledger-anchors');
        const details = target?.querySelector('details');
        if (details) details.open = true;
        details?.querySelector('summary')?.focus({ preventScroll: true });
        target?.scrollIntoView?.({ behavior: isReducedMotion() ? 'auto' : 'smooth', block: 'start' });
      };
    }
    rootEl.querySelectorAll('[data-qc-copy-hash]').forEach((btn) => {
      btn.onclick = () => {
        const hash = btn.dataset.qcCopyHash || '';
        const lbl = btn.dataset.qcCopyLabel || L('哈希', 'Hash');
        if (!hash) return;
        copyText(hash, L(`已复制${lbl}`, `Copied ${lbl}`), {
          onFailure: () => {
            if (!btn.isConnected) return;
            const details = btn.closest('.qc-ledger-hash-row')?.querySelector('details');
            if (!details) return;
            details.open = true;
            details.querySelector('code')?.focus();
            showToast(L('请长按或选中哈希手动复制。', 'Press and hold or select the hash to copy it.'), 'amber');
          },
        });
      };
    });
    const retryBtn = rootEl.querySelector('#qc-ledger-retry');
    if (retryBtn) retryBtn.onclick = () => void refresh();
  };

  const resolved = resolveSupplyTransparencyState(supplyStateOrData);
  openQuestSheet(
    L('冲关卡完整账本与链上存证', 'Quest Card Ledger and On-chain Anchors'),
    `<div id="qc-ledger-host">${buildQuestCardSupplySheetHtml(resolved)}</div>`,
    { wide: true }
  );
  const modalRoot = typeof document !== 'undefined' ? document.getElementById('modal-root') : null;
  host = modalRoot?.querySelector?.('#qc-ledger-host');
  bindInteractions(host?.querySelector('#qc-ledger-root'));
  if (resolved.code === 'loading') void refresh();
}

export function resolveQuestCardFusionRecipes(protocolConfig = store.state.round?.protocolConfig) {
  const serverRecipes = protocolConfig?.questCards?.fusionRecipes;
  const recipes = [];
  for (const fromTier of QUEST_CARD_TIERS_LIST) {
    const { fusableTo: toTier, fuseCount, fuseRaw } = QUEST_CARD_TIER_META[fromTier];
    if (!toTier) continue;

    const server = serverRecipes?.[fromTier];
    const inputCount = server?.inputCount ?? server?.requiredCount;
    const feeA9Raw = server?.feeA9Raw;
    const valid = server?.toTier === toTier
      && (server.fromTier === undefined || server.fromTier === fromTier)
      && (server.recipeVersion === undefined || ['v2', 'v3'].includes(server.recipeVersion))
      && Number.isSafeInteger(inputCount) && inputCount >= 2
      && typeof feeA9Raw === 'string' && /^[1-9]\d*$/.test(feeA9Raw);
    if (!valid && !config.isDemo) return [];

    const fee = valid ? feeA9Raw : fuseRaw;
    recipes.push({
      fromTier,
      toTier,
      inputCount: valid ? inputCount : fuseCount,
      feeA9Raw: fee,
      feeA9Text: formatRoundA9(fee).replace(/ A9$/, ''),
    });
  }
  return recipes;
}

function isFusionMaterial(card, tier, bound) {
  if (card?.tier !== tier || card.status !== 'OWNED' || card.fusable !== true) return false;
  return bound
    ? tier === 'T1' && card.tradable === false && card.sourceKind === 'NEWBIE_FREE'
    : card.tradable === true;
}

// 仅用于 Demo 演示兜底；Live 模式强制读取服务端 /api/config 或市场接口返回的 teamWalletAddress
export const QUEST_CARD_TEAM_WALLET = 'UQCJGnTxROjaSiuY-gXDzeoIhZy8W1_x_74H3SxbggZM0Qyf';

export function resolveTeamWalletAddress(marketData = null) {
  const fromApi = marketData?.teamWalletAddress || store.state.round?.protocolConfig?.questCards?.teamWalletAddress || null;
  if (fromApi) return fromApi;
  return config.isDemo ? QUEST_CARD_TEAM_WALLET : null;
}

export function isCardFeatureEnabled(featureKey) {
  if (config.isDemo) return true;
  if (!store.fundsEnabled) return false;
  const qc = store.state.round?.protocolConfig?.questCards;
  if (!qc) return false;
  return featureKey ? qc[featureKey] === true : qc.enabled === true;
}

/** 格式化冲关卡来源（中英文双语，禁止直接暴露 CHEST/NEWBIE_FREE 等原始枚举） */
export function formatCardSourceLabel(sourceKind) {
  const k = String(sourceKind || '').toUpperCase();
  if (k === 'NEWBIE_FREE') return L('新人免费领取', 'Newbie Free Pack');
  if (k === 'CHEST') return L('宝箱掉落', 'Chest Drop');
  if (k === 'FUSION' || k === 'FUSE') return L('阶梯合成', 'Stepped Fusion');
  if (k === 'MARKET') return L('冲关卡交易', 'Quest Card Trade');
  if (k === 'OFFICIAL_CAP') return L('官方限量发行', 'Official Cap');
  if (k === 'CHEST_REFERRAL' || k === 'STAKE_REFERRAL') return L('邀请返佣', 'Referral reward');
  if (k === 'FREE_CHEST' || k === 'WARMUP_CHEST') return L('免费宝箱', 'Free chest');
  if (k === 'CAPTAIN_FOUNDING') return L('创世金库', 'Founding Vault');
  if (k === 'ROUND_AIRDROP') return L('轮次空投', 'Round airdrop');
  if (k === 'PREDICTION') return L('擂台奖励', 'Arena reward');
  if (k === 'EVENT') return L('活动发放', 'Event reward');
  return L('来源待核验', 'Source unverified');
}

/** 格式化挂单状态（中英文双语，禁止直接暴露 OPEN/LOCKED 等原始枚举） */
export function formatListingStatusLabel(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'OPEN') return L('在售', 'Open');
  if (s === 'LOCKED' || s === 'PENDING_PAYMENT') return L('买家锁单支付中', 'Locked for payment');
  if (s === 'FILLED' || s === 'COMPLETED') return L('已成交', 'Filled');
  if (s === 'CANCELLED') return L('已下架', 'Cancelled');
  if (s === 'EXPIRED') return L('已过期', 'Expired');
  return L('状态同步中', 'Syncing');
}

/** 统一返回功能开关关闭时的准确原因与可执行下一步（Live 模式适用） */
export function describeCardBlockReason(featureKey = 'stakeEnabled', opts = {}) {
  const isDemo = opts.isDemo ?? config.isDemo;
  if (isDemo) return { blocked: false, code: null, reason: '', nextStep: '' };
  const fundsEnabled = opts.fundsEnabled ?? store.fundsEnabled;
  const qc = opts.questCardsConfig ?? store.state.round?.protocolConfig?.questCards ?? null;
  if (!fundsEnabled) {
    return {
      blocked: true,
      code: 'LIVE_FUNDS_CLOSED',
      reason: L(LIVE_READONLY_REASON, 'Live mode is read-only. You can connect a wallet and view records.'),
      nextStep: L('当前可查看规则、卡槽额度与只读账单，开放后刷新即可操作。', 'You can preview rules, card slots, and read-only bills now; refresh once live funds open.'),
    };
  }
  if (!qc) {
    return {
      blocked: true,
      code: 'CARD_CONFIG_UNAVAILABLE',
      reason: L('冲关卡暂不可用，请刷新重试。', 'Quest Cards are unavailable. Refresh and try again.'),
      nextStep: L('请点击刷新重试，或先查看规则页。', 'Tap Refresh to retry, or review the Rules page.'),
    };
  }
  if (featureKey === 'stakeEnabled' && !qc.stakeEnabled) {
    return {
      blocked: true,
      code: 'CARD_STAKE_CLOSED',
      reason: L('冲关卡参赛通道尚未开启，暂不可提交锁仓。', 'Quest Card staking switch is currently closed; lock submission is disabled.'),
      nextStep: L('可先在金库查看冲关卡。', 'View your cards in Vault.'),
    };
  }
  if (featureKey === 'marketEnabled' && !qc.marketEnabled) {
    return {
      blocked: true,
      code: 'CARD_MARKET_CLOSED',
      reason: L('交易暂未开放，可查看在售卡片和订单。', 'Trading is closed. You can browse listings and view orders.'),
      nextStep: L('可先查看地板价与藏品详情，或前往金库查看持仓。', 'Inspect floor prices and details now, or manage your cards in Vault.'),
    };
  }
  if (featureKey === 'fuseEnabled' && !qc.fuseEnabled) {
    return {
      blocked: true,
      code: 'CARD_FUSE_CLOSED',
      reason: L('10 合 1 暂未开放。', '10-to-1 fusion is closed.'),
      nextStep: L('可先核对可合成库存，或前往宝箱商城查看掉落。', 'Check your fusable inventory now or visit Chest Mall.'),
    };
  }
  return { blocked: false, code: null, reason: '', nextStep: '' };
}

/** 统一返回卡片读取失败时的准确原因与可执行下一步 */
export function describeCardLoadError(error) {
  const code = String(error?.code || '').toUpperCase();
  const msg = String(error?.message || '').trim();
  if (code === 'AUTH_REQUIRED' || code === 'UNAUTHORIZED' || /401/i.test(msg)) {
    return {
      reason: L('验证钱包后可查看名下冲关卡。', 'Verify your wallet to load your Quest Cards.'),
      nextStep: L('请重新验证钱包后重试。', 'Verify your wallet again and retry.'),
    };
  }
  return {
    reason: msg
      ? L(`冲关卡读取失败：${msg}`, `Failed to load Quest Cards: ${msg}`)
      : L('冲关卡读取失败，暂无法确认可用卡槽与库存。', 'Failed to load Quest Cards; available slots and inventory cannot be verified.'),
    nextStep: L('请点击“重试读取”；若持续失败，请检查网络后稍后再试。', 'Tap Retry; if this persists, check your connection and try again.'),
  };
}

/** 计算当前轮次冲关卡槽位使用情况（最多 3 槽，新人卡每轮限 1 张） */
export function computeRoundSlotUsage(mine, roundId = null) {
  const maxSlots = 3;
  const rid = roundId !== null && roundId !== undefined && Number.isFinite(Number(roundId)) ? Number(roundId) : null;
  const cards = Array.isArray(mine?.cards) ? mine.cards : [];
  const pendingAll = Array.isArray(mine?.pendingStakeIntents) ? mine.pendingStakeIntents : [];
  const pendingIntents = rid === null
    ? pendingAll.filter((it) => String(it?.status || 'PENDING').toUpperCase() === 'PENDING')
    : pendingAll.filter((it) => Number(it?.roundId) === rid && String(it?.status || 'PENDING').toUpperCase() === 'PENDING');

  let lockedInRoundCount = 0;
  let consumedInRoundCount = 0;
  let newbieUsedInRound = 0;

  if (rid !== null) {
    for (const c of cards) {
      if (Number(c?.lockedRoundId) !== rid) continue;
      const st = String(c?.status || '').toUpperCase();
      if (st === 'LOCKED_IN_ROUND') {
        lockedInRoundCount += 1;
        if (c?.sourceKind === 'NEWBIE_FREE') newbieUsedInRound += 1;
      } else if (st === 'CONSUMED') {
        consumedInRoundCount += 1;
        if (c?.sourceKind === 'NEWBIE_FREE') newbieUsedInRound += 1;
      }
    }
  }
  const usedSlots = Math.min(maxSlots, lockedInRoundCount + consumedInRoundCount);
  const participated = usedSlots > 0 || pendingIntents.length > 0;
  const remainingSlots = participated ? 0 : maxSlots;
  return {
    maxSlots,
    usedSlots,
    participated,
    remainingSlots,
    lockedInRoundCount,
    consumedInRoundCount,
    newbieUsedInRound,
    pendingIntents,
  };
}

/**
 * 库存分组单源真值：按档位 / 来源限制 / 可交易性 / 当前状态分组，真实 cardId 始终保留。
 * 只有 status === OWNED 计入可操作数；LOCKED / LISTED / CONSUMED 单独展示但不计入。
 * T4 / T5 属稀有编号卡：同组折叠，展开后再选具体编号。
 */
export function groupQuestCardInventory(cards = [], { tierFilter = null } = {}) {
  const sourceOrder = { NEWBIE_FREE: 0, CHEST: 1, MARKET: 2, FUSION: 3, FUSE: 3, OFFICIAL_CAP: 4, EVENT: 5 };
  const groups = new Map();
  let operableCount = 0;
  const list = Array.isArray(cards) ? cards.filter(Boolean) : [];
  for (const card of list) {
    const tier = String(card?.tier || 'T1').toUpperCase();
    if (tierFilter && tier !== tierFilter) continue;
    const sourceKind = String(card?.sourceKind || card?.source || 'CHEST').toUpperCase();
    const status = String(card?.status || 'OWNED').toUpperCase();
    const tradable = card?.tradable !== false;
    const isRare = tier === 'T4' || tier === 'T5';
    const key = isRare
      ? `${tier}|${sourceKind}|${tradable ? 'T' : 'B'}|${status}`
      : `${tier}|${sourceKind}|${tradable ? 'T' : 'B'}|${status}`;
    const group = groups.get(key) || {
      key,
      tier,
      sourceKind,
      sourceLabel: formatCardSourceLabel(sourceKind),
      tradable,
      status,
      isRare,
      cards: [],
      count: 0,
      operableCount: 0,
      canStake: false,
      canList: false,
      canFuse: false,
    };
    group.cards.push({ ...card, cardId: card.cardId });
    group.count += 1;
    if (status === 'OWNED') {
      group.operableCount += 1;
      operableCount += 1;
      group.canStake = true;
      group.canList = tradable;
      group.canFuse ||= Boolean(QUEST_CARD_TIER_META[tier]?.fusableTo) && isFusionMaterial(card, tier, !tradable);
    }
    groups.set(key, group);
  }
  const ordered = Array.from(groups.values()).sort((a, b) => {
    const tierDiff = QUEST_CARD_TIERS_LIST.indexOf(a.tier) - QUEST_CARD_TIERS_LIST.indexOf(b.tier);
    if (tierDiff) return tierDiff;
    const sourceDiff = (sourceOrder[a.sourceKind] ?? 9) - (sourceOrder[b.sourceKind] ?? 9);
    if (sourceDiff) return sourceDiff;
    if (a.tradable !== b.tradable) return a.tradable ? -1 : 1;
    return a.status.localeCompare(b.status);
  });
  return { groups: ordered, operableCount, totalCount: list.length };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * 链上核验短重试：仅在后端返回明确等待或扫描未完状态时最多重试 3 次（间隔 4s），
 * 不再对所有 409（如锁单失效、哈希重放、部分到账）盲目重试。
 */
export function isOnchainVerificationPending(error) {
  return ['ONCHAIN_TX_PENDING', 'ONCHAIN_SCAN_INCOMPLETE'].includes(error?.code);
}

async function retryOnchainPending(task, { onPending } = {}) {
  const maxRetries = 3;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await task();
    } catch (e) {
      const isPending = isOnchainVerificationPending(e);
      if (!isPending || attempt >= maxRetries) throw e;
      onPending?.(attempt + 1, maxRetries);
      await sleep(4000);
    }
  }
  return null;
}

/** 绑定卡片封面图片加载失败降级（无内联 onerror，完全满足严格 CSP）。 */
function bindCardImageFallbacks(rootEl) {
  if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
  rootEl.querySelectorAll('img[data-qc-img]').forEach((img) => {
    if (typeof img.addEventListener === 'function') {
      img.addEventListener('error', () => { img.style.display = 'none'; }, { once: true });
    }
  });
}

/** 计算 1–3 张已插冲关卡的汇总额度与校验结果（供冲关页与单元测试共用） */
export function evaluateInsertedQuestCards(cards = [], { maxSlots = 3, newbieAlreadyUsed = 0 } = {}) {
  const full = Array.isArray(cards) ? cards.filter(Boolean) : [];
  const cap = Math.max(0, Math.min(3, Number.isFinite(Number(maxSlots)) ? Number(maxSlots) : 3));
  const overLimit = full.length > cap;
  const list = full.slice(0, cap);
  let totalRaw = 0n;
  let newbieCount = 0;
  for (const c of full) {
    if (c?.sourceKind === 'NEWBIE_FREE') newbieCount += 1;
  }
  for (const c of list) {
    if (/^\d+$/.test(String(c?.faceValueRaw ?? ''))) totalRaw += BigInt(String(c.faceValueRaw));
  }
  const totalNewbie = newbieCount + Math.max(0, Number(newbieAlreadyUsed) || 0);
  const errorCode = overLimit
    ? 'SLOT_LIMIT_EXCEEDED'
    : totalNewbie > 1
      ? 'NEWBIE_SLOT_LIMIT'
      : null;
  return {
    count: full.length,
    newbieCount,
    totalFaceRaw: totalRaw.toString(),
    valid: full.length >= 1 && !overLimit && totalNewbie <= 1,
    errorCode,
  };
}

/** 是否拥有真实独立编号（普通卡无编号不显示 #----）。 */
function hasRealSerial(cardOrNo) {
  const val = (cardOrNo && typeof cardOrNo === 'object') ? cardOrNo.serialNo : cardOrNo;
  return val !== null && val !== undefined && val !== '';
}

/** 唯一编号固定 4 位展示；仅在有真实编号时使用。 */
function formatSerial(serialNo) {
  if (!hasRealSerial(serialNo)) return '';
  const n = Number(serialNo);
  return `#${Number.isFinite(n) ? String(n).padStart(4, '0') : String(serialNo)}`;
}

/** 按服务端 feeBps 动态拆分（支持 400=4% 常规费率 与 200=2% 折扣券费率）。 */
function splitQuestCardA9(raw, feeBps = 400) {
  const gross = BigInt(raw || 0);
  const bps = Math.max(0, Math.min(10000, Number(feeBps) || 400));
  const team = (gross * BigInt(bps)) / 10000n;
  return {
    seller: (gross - team).toString(),
    team: team.toString(),
    gross: gross.toString(),
    feeBps: bps,
    feePct: (bps / 100).toFixed(bps % 100 === 0 ? 0 : 1),
    sellerPct: ((10000 - bps) / 100).toFixed(bps % 100 === 0 ? 0 : 1),
  };
}

/** 3:4 竖版实体通行卡封面；图片缺失时通过 JS 监听降级为同档色卡（零内联事件）。 */
function renderQuestCardCover(card, { large = false, showSerial = true } = {}) {
  const meta = QUEST_CARD_TIER_META[card?.tier] || QUEST_CARD_TIER_META.T1;
  const cls = large ? 'qc-detail-cover' : 'qc-cover';
  const serialText = showSerial && hasRealSerial(card) ? formatSerial(card.serialNo) : '';
  return `
    <div class="${cls} ${meta.cls}" data-card-cover="${escapeHtml(card?.tier || 'T1')}">
      <img data-qc-img="1" src="${escapeHtml(meta.artPath)}" alt="${escapeHtml(L(meta.zh, meta.en))}" loading="lazy" />
      <div class="qc-cover-shade"></div>
      <span class="qc-cover-tier">${escapeHtml(card?.tier || meta.tier)}</span>
      ${serialText ? `<span class="qc-cover-serial q-num">${escapeHtml(serialText)}</span>` : ''}
      ${card?.tradable === false ? `<span class="qc-stamp">${L('非卖', 'BOUND')}</span>` : ''}
    </div>
  `;
}

/** 横版通行卡徽章（插槽 / 金库列表使用，图片仍为 3:4 裁切，零内联事件）。 */
function renderQuestCardPill(card, { compact = false } = {}) {
  const meta = QUEST_CARD_TIER_META[card?.tier] || QUEST_CARD_TIER_META.T1;
  const serial = hasRealSerial(card) ? ` ${formatSerial(card.serialNo)}` : '';
  const nonTradableTag = card && card.tradable === false
    ? `<span class="qc-stamp">${L('非卖', 'BOUND')}</span>`
    : '';
  return `
    <div class="qc-cart ${meta.cls}${compact ? ' is-compact' : ''}">
      ${meta.artPath ? `<img class="qc-cart-img" data-qc-img="1" src="${escapeHtml(meta.artPath)}" alt="${escapeHtml(L(meta.zh, meta.en))}" loading="lazy" />` : ''}
      <div class="qc-cart-info">
        <div class="qc-cart-top">
          <span class="qc-cart-tier">${escapeHtml(L(meta.zh, meta.en))}${escapeHtml(serial)}</span>
          ${nonTradableTag}
        </div>
        <div class="qc-cart-face q-num">${escapeHtml(meta.faceA9)}</div>
      </div>
    </div>
  `;
}

function feeBreakdownHtml(listing, teamWallet = null) {
  const split = splitQuestCardA9(listing?.askA9Raw || 0, listing?.feeBps || 400);
  const hasDiscount = Number(listing?.feeBps) > 0 && Number(listing?.feeBps) < 400;
  const walletDisplay = teamWallet || L('待确认', 'Pending confirmation');
  return `
    <dl class="qc-fee-list">
      <div><dt>${L('买家支付', 'Buyer pays')}</dt><dd class="q-num">${escapeHtml(formatRoundA9(split.gross))}</dd></div>
      <div><dt>${escapeHtml(split.sellerPct)}% ${L('卖家所得', 'Seller receives')}</dt><dd class="q-num">${escapeHtml(formatRoundA9(split.seller))}</dd></div>
      <div><dt>${escapeHtml(split.feePct)}% ${L('团队费用', 'Team fee')}${hasDiscount ? ` (${L('折扣券已生效', 'Voucher')})` : ''}</dt><dd class="q-num">${escapeHtml(formatRoundA9(split.team))}</dd></div>
      <div><dt>${L('买方承担 GRAM', 'Buyer GRAM gas')}</dt><dd>${L('由 TON 网络按实耗收取', 'Paid by buyer (TON network)')}</dd></div>
    </dl>
    <div class="qc-fee-wallet">${L('团队钱包', 'Team wallet')}: <code>${escapeHtml(walletDisplay)}</code></div>
  `;
}

/** 寄售 / 改价通用弹层：显示卡图、数量 1、同档参考，并实时试算预计实收与服务费。 */
function openPriceSheet({
  title,
  submitText,
  initialAskA9,
  floorA9Raw = null,
  feeBps = 400,
  busyText,
  card = null,
  quantityLabel = null,
  onSubmit,
  verifyBeforeSubmit = null,
}) {
  const floorText = floorA9Raw ? formatRoundA9(floorA9Raw) : L('暂无挂单', 'No asks');
  const bpsNum = Number(feeBps) || 400;
  const sPct = ((10000 - bpsNum) / 100).toFixed(bpsNum % 100 === 0 ? 0 : 1);
  const fPct = (bpsNum / 100).toFixed(bpsNum % 100 === 0 ? 0 : 1);
  const cardMeta = card ? (QUEST_CARD_TIER_META[card.tier] || QUEST_CARD_TIER_META.T1) : null;
  const cardHeroHtml = card && cardMeta ? `
    <div class="qc-price-card-head">
      ${renderQuestCardCover(card)}
      <div class="qc-price-card-copy">
        <span class="q-chip q-chip-red">${escapeHtml(quantityLabel || L('本次寄售 1 张', 'Listing 1 card'))}</span>
        <b>${escapeHtml(L(cardMeta.zh, cardMeta.en))}${hasRealSerial(card) ? ` <span class="q-num">${escapeHtml(formatSerial(card.serialNo))}</span>` : ''}</b>
        <small class="q-muted">${L('入场额度', 'Entry quota')} <span class="q-num">${escapeHtml(cardMeta.faceA9)} A9</span></small>
      </div>
    </div>
  ` : '';
  openQuestSheet(
    title,
    `
      ${cardHeroHtml}
      <div class="q-small q-muted" style="margin-bottom:8px;">${L(`成交后 ${sPct}% A9 直达你的钱包，${fPct}% 归团队钱包，买方承担链上 GRAM。`, `${sPct}% A9 goes straight to your wallet, ${fPct}% to team wallet; buyer pays GRAM gas.`)}</div>
      <div class="qc-floor-ref">${L('同档最低挂单参考', 'Same-tier lowest ask')}: <b class="q-num">${escapeHtml(floorText)}</b></div>
      <div class="q-amt-box">
        <input id="qc-price-input" inputmode="decimal" value="${escapeHtml(String(initialAskA9 || '1'))}" aria-label="${L('售价 A9', 'Price A9')}" />
        <span>A9</span>
      </div>
      <div class="qc-price-estimate" id="qc-price-estimate"></div>
    `,
    { footHtml: `<button type="button" class="q-btn q-btn-red q-btn-block" id="qc-price-submit">${escapeHtml(submitText)}</button>` }
  );
  const modalRoot = typeof document !== 'undefined' ? document.getElementById('modal-root') : null;
  if (modalRoot) bindCardImageFallbacks(modalRoot);
  const input = document.getElementById('qc-price-input');
  const estimate = document.getElementById('qc-price-estimate');
  const paintEstimate = () => {
    if (!estimate || !input) return;
    const raw = parseA9InputToRaw(input.value || '');
    const split = raw ? splitQuestCardA9(raw.toString(), bpsNum) : null;
    estimate.innerHTML = split
      ? `${L('预计实收', 'Estimated proceeds')}: <b class="q-num">${escapeHtml(formatRoundA9(split.seller))}</b> · ${L('团队费用', 'Team fee')}: <b class="q-num">${escapeHtml(formatRoundA9(split.team))}</b>`
      : L('输入有效 A9 价格后自动试算预计实收', 'Enter a valid A9 price to preview proceeds');
  };
  if (input && typeof input.addEventListener === 'function') input.addEventListener('input', paintEstimate);
  if (input && input.oninput === undefined) input.oninput = paintEstimate;
  paintEstimate();
  const btn = document.getElementById('qc-price-submit');
  let submitting = false;
  if (btn) {
    btn.onclick = async () => {
      if (submitting) return;
      const raw = parseA9InputToRaw(input?.value || '');
      const wholeA9 = 1_000_000_000n;
      if (!raw || raw < wholeA9) {
        showToast(L('挂单价格须 ≥ 1 A9', 'Price must be >= 1 A9'), 'amber');
        return;
      }
      submitting = true;
      btn.disabled = true;
      btn.textContent = busyText;
      try {
        // 提交前重新读取这张卡的真实状态，已挂单 / 锁定 / 核销一律拒绝，绝不重复寄售。
        if (typeof verifyBeforeSubmit === 'function') await verifyBeforeSubmit();
        await onSubmit(raw.toString());
        closeModal();
      } catch (e) {
        showToast(e?.message || L('操作失败，请重试', 'Operation failed'), 'error');
        submitting = false;
        btn.disabled = false;
        btn.textContent = submitText;
      }
    };
  }
}

/** 1. 新人 20 张冲关卡匣领取横幅（明确说明：20 张 T1，每张提供 100 A9 入场额度，每轮最多使用 1 张新人卡，参赛需自备 A9 和 GRAM） */
export function mountNewbieCardPackBanner(container, { onClaimed = null, navigate = null, showClaimed = false, onShowGuide = null } = {}) {
  if (!container) return;
  if (!config.isDemo && !store.state.user.walletVerified) {
    container.innerHTML = `<div class="q-notice blue">${L('连接并验证钱包后查看冲关卡与新人资格', 'Connect and verify your wallet to view cards and eligibility')}</div>`;
    return;
  }
  let claiming = false;
  let claimedJustNow = showClaimed;
  let loadError = null;
  let mineData = null;

  // 资格只用真实库存字段判定：服务端 newbieClaimed 或已到手的 NEWBIE_FREE 卡；不读会话标记。
  const hasNewbieCards = () => (mineData?.cards || []).some((c) =>
    c?.sourceKind === 'NEWBIE_FREE' && ['OWNED', 'LOCKED_IN_ROUND', 'CONSUMED'].includes(String(c?.status || '').toUpperCase()));
  const currentState = () => {
    if (loadError) return 'error';
    if (!mineData) return 'loading';
    if (claiming) return 'claiming';
    return claimedJustNow || mineData.newbieClaimed === true || hasNewbieCards() ? 'claimed' : 'unclaimed';
  };

  const paint = () => {
    if (!container.isConnected) return;
    container.innerHTML = renderOnboardingBanner({
      isLive: !config.isDemo,
      fundsEnabled: store.fundsEnabled,
      state: currentState(),
      reason: loadError?.reason || '',
      nextStep: loadError?.nextStep || '',
    });
    const claimBtn = container.querySelector('#qc-btn-claim-newbie');
    if (claimBtn && !claimBtn.disabled) {
      claimBtn.onclick = async () => {
        if (claiming) return;
        claiming = true;
        paint();
        try {
          const res = await claimNewbieQuestCards();
          A9Haptic.success();
          showToast(L(`已到账 ${res?.count || 20} 张 T1 冲关卡（每张 100 A9 入场额度，参赛需自备 A9 和 GRAM）`, `Claimed ${res?.count || 20} T1 Quest Cards (100 A9 entry quota each; bring own A9 & GRAM)`));
          claimedJustNow = true;
          claiming = false;
          if (typeof onClaimed === 'function') onClaimed(res);
          await load();
        } catch (e) {
          A9Haptic.error();
          showToast(e?.message || L('领取失败，请重试', 'Claim failed'), 'error');
          claiming = false;
          paint();
        }
      };
    }
    const retryBtn = container.querySelector('#qc-newbie-retry');
    if (retryBtn) retryBtn.onclick = () => void load();
    const vaultBtn = container.querySelector('#qc-claimed-goto-vault');
    if (vaultBtn) vaultBtn.onclick = () => {
      if (typeof navigate === 'function') navigate('/rewards');
      else if (typeof window !== 'undefined') window.location.hash = '#/rewards';
    };
    const guideBtn = container.querySelector('#q-ob-open');
    if (guideBtn) guideBtn.onclick = () => {
      A9Haptic.light();
      if (typeof onShowGuide === 'function') onShowGuide();
    };
  };

  const load = async () => {
    loadError = null;
    paint();
    try {
      mineData = await fetchMyQuestCards();
    } catch (e) {
      mineData = null;
      loadError = describeCardLoadError(e);
    }
    paint();
  };

  void load();
}

/** 2. 冲关锁仓弹层内的「红白机 3 连实体卡槽」组件（支持选卡 / 替换 / 移除即时重算、本轮已用/剩余槽位、读取失败重试与原单恢复） */
export function mountStakeCardSlots(container, {
  inputEl,
  roundId = null,
  preselectCardId = null,
  restoreCardIds = [],
  autoSelect = false,
  balanceRaw = null,
  onSlotsChanged = null,
  onStateChanged = null,
  onReverifyIntent = null,
  navigate = null,
} = {}) {
  if (!container) return null;
  const slots = [null, null, null];
  let ownedCards = [];
  let loaded = false;
  let loadError = null;
  let pickerSlotIdx = null;
  let pickerMode = 'insert';
  const expandedStakeGroups = new Set();
  let activeRoundId = roundId ?? store.state.round?.currentRound ?? null;
  let roundUsage = { maxSlots: 3, usedSlots: 0, remainingSlots: 3, lockedInRoundCount: 0, consumedInRoundCount: 0, newbieUsedInRound: 0, pendingIntents: [] };
  let busyIntentId = null;
  let preselectApplied = false;
  let loadSeq = 0;

  const notifySync = () => {
    const inserted = slots.filter(Boolean);
    const evalRes = evaluateInsertedQuestCards(inserted, {
      maxSlots: roundUsage.remainingSlots,
      newbieAlreadyUsed: roundUsage.newbieUsedInRound,
    });
    if (inputEl) {
      inputEl.value = inserted.length ? (BigInt(evalRes.totalFaceRaw) / 1_000_000_000n).toLocaleString('en-US') : '';
      if (typeof inputEl.oninput === 'function') inputEl.oninput();
    }
    if (typeof onSlotsChanged === 'function') {
      onSlotsChanged({ slots: inserted, ...evalRes, roundUsage });
    }
  };

  const notifyState = () => {
    if (typeof onStateChanged === 'function') {
      onStateChanged({
        loaded,
        loadError,
        roundUsage,
        ownedCount: ownedCards.length,
        pendingIntents: roundUsage.pendingIntents || [],
      });
    }
  };

  const getPickableForSlot = (replaceIdx = null) => {
    const usedIds = new Set(
      slots
        .map((c, idx) => (idx === replaceIdx ? null : c?.cardId))
        .filter(Boolean)
    );
    const hasOtherNewbie = roundUsage.newbieUsedInRound > 0 || slots.some((c, idx) => idx !== replaceIdx && c?.sourceKind === 'NEWBIE_FREE');
    return ownedCards.filter((c) => c.cardId !== slots[replaceIdx]?.cardId && !usedIds.has(c.cardId) && !(hasOtherNewbie && c.sourceKind === 'NEWBIE_FREE'));
  };

  // 按卡种加减：分组仍来自共享库存逻辑，真实 cardId 保留在组内每张卡上。
  const getPickable = () => {
    const selectedIds = new Set(slots.filter(Boolean).map((c) => c.cardId));
    const hasNewbie = roundUsage.newbieUsedInRound > 0 || slots.some((c) => c?.sourceKind === 'NEWBIE_FREE');
    return ownedCards.filter((c) => c.status === 'OWNED' && !selectedIds.has(c.cardId) && !(hasNewbie && c.sourceKind === 'NEWBIE_FREE'));
  };
  const stakeGroups = (cards) => {
    const groups = new Map();
    for (const group of groupQuestCardInventory(cards).groups) {
      const kind = group.sourceKind === 'NEWBIE_FREE' ? 'NEWBIE_FREE' : group.tradable ? 'TRADABLE' : 'BOUND';
      const key = `${group.tier}|${kind}|${group.status}`;
      const existing = groups.get(key);
      if (existing) existing.cards.push(...group.cards);
      else groups.set(key, { ...group, key, cards: [...group.cards] });
    }
    return [...groups.values()];
  };
  const selectedInGroup = (group) => slots.filter((c) => c && group.cards.some((item) => item.cardId === c.cardId)).length;
  const addToGroup = (key) => {
    if (slots.filter(Boolean).length >= roundUsage.remainingSlots) {
      showToast(L(`每轮最多选 ${roundUsage.maxSlots} 张冲关卡`, `Up to ${roundUsage.maxSlots} cards per round`), 'amber');
      return;
    }
    const group = stakeGroups(getPickable()).find((g) => g.key === key);
    const card = group?.cards?.[0];
    if (!card) {
      showToast(L('该组暂无可选编号', 'No card available in this group'), 'amber');
      return;
    }
    const idx = slots.indexOf(null);
    if (idx < 0 || idx >= roundUsage.remainingSlots) return;
    A9Haptic.light();
    slots[idx] = card;
    paint();
    notifySync();
  };
  const removeFromGroup = (key) => {
    const group = stakeGroups(slots.filter(Boolean)).find((g) => g.key === key);
    const candidates = group?.cards || [];
    if (!candidates.length) return;
    const lastId = candidates[candidates.length - 1]?.cardId;
    const idx = slots.findIndex((c) => c?.cardId === lastId);
    if (idx < 0) return;
    A9Haptic.light();
    slots[idx] = null;
    paint();
    notifySync();
  };

  const paint = () => {
    if (!container.isConnected) return;
    const stepper = document.activeElement?.dataset;
    const stepKey = stepper?.qcStepMinus || stepper?.qcStepPlus;
    const inserted = slots.filter(Boolean);
    const evalRes = evaluateInsertedQuestCards(inserted, {
      maxSlots: roundUsage.remainingSlots,
      newbieAlreadyUsed: roundUsage.newbieUsedInRound,
    });
    const replaceIdx = pickerMode === 'replace' ? pickerSlotIdx : null;
    const pickable = getPickableForSlot(replaceIdx);
    const byTier = {};
    for (const t of QUEST_CARD_TIERS_LIST) {
      byTier[t] = pickable.filter((c) => c.tier === t);
    }

    const pendingBannerHtml = (roundUsage.pendingIntents || []).length > 0 ? roundUsage.pendingIntents.map((intent) => `
      <div class="q-notice yellow qc-pending-intent-bar" data-qc-pending-intent="${escapeHtml(intent.intentId)}">
        ${qIcon('clock', 16)}
        <div class="q-grow">
          <div>${L(`本轮有待核验的冲关卡锁仓单（${(intent.cardIds || []).length} 张 · ${formatRoundA9(intent.requiredStakeA9Raw)}）`, `Pending Quest Card stake order (${(intent.cardIds || []).length} card(s) · ${formatRoundA9(intent.requiredStakeA9Raw)})`)}</div>
          <div class="q-small" style="opacity:0.86;margin-top:2px;">${L('已提交请核验原单，勿重签；未提交可释放卡槽。', 'If submitted, verify without signing again. Otherwise, release slots.')}</div>
          <div class="q-btn-row" style="margin-top:6px;">
            <button type="button" class="q-btn q-btn-ghost q-btn-sm q-grow" data-qc-stake-reverify="${escapeHtml(intent.intentId)}" ${busyIntentId ? 'disabled' : ''}>${busyIntentId === intent.intentId ? L('核验中…', 'Verifying…') : L('再次核验原单', 'Verify Original Order')}</button>
            <button type="button" class="q-btn q-btn-ghost q-btn-sm q-grow" data-qc-stake-cancel="${escapeHtml(intent.intentId)}" ${busyIntentId ? 'disabled' : ''}>${L('释放卡槽', 'Release Slots')}</button>
          </div>
        </div>
      </div>
    `).join('') : '';

    const loadErrorHtml = loadError ? `
      <div class="q-notice red" id="qc-slots-load-error" style="margin-bottom:8px;">
        ${qIcon('info', 16)}
        <div class="q-grow">
          <div>${escapeHtml(loadError.reason)}</div>
          <div class="q-small" style="opacity:0.86;margin-top:2px;">${escapeHtml(loadError.nextStep)}</div>
        </div>
        <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-slots-retry">${L('重试读取', 'Retry')}</button>
      </div>
    ` : '';

    const allGrouped = stakeGroups(ownedCards);
    const pickableGroups = stakeGroups(getPickable());
    const pickerHtml = `
      <div class="qc-tier-steppers" id="qc-tier-steppers" role="group" aria-label="${L('按卡种加减选卡', 'Add or remove cards by tier')}">
        ${allGrouped.map((g) => {
          const meta = QUEST_CARD_TIER_META[g.tier] || QUEST_CARD_TIER_META.T1;
          const selected = selectedInGroup(g);
          const remaining = pickableGroups.find((p) => p.key === g.key)?.cards.length || 0;
          const isNewbie = g.sourceKind === 'NEWBIE_FREE';
          const kindLabel = isNewbie ? L(' · 新人卡（每轮限 1 张）', ' · Newbie (1 per round)') : !g.tradable ? L(' · 绑定', ' · Bound') : '';
          const expanded = expandedStakeGroups.has(g.key);
          const expandBtn = g.isRare && g.cards.length > 1
            ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm" data-qc-stake-expand="${escapeHtml(g.key)}" aria-expanded="${expanded}">${expanded ? L('收起编号', 'Hide serials') : L(`${g.cards.length} 个编号`, `${g.cards.length} serials`)}</button>`
            : '';
          const serials = expanded ? `<div class="qc-serial-list">${g.cards.map((c) => `<span class="q-num">${escapeHtml(formatSerial(c.serialNo))}</span>`).join('')}</div>` : '';
          const canAdd = loaded && !loadError && remaining > 0 && slots.filter(Boolean).length < roundUsage.remainingSlots;
          const canRemove = selected > 0;
          return `
            <div class="qc-stepper-row ${g.isRare ? 'is-rare' : ''}" data-qc-group-key="${escapeHtml(g.key)}">
              <div class="qc-stepper-copy">
                <b>${escapeHtml(L(meta.zh, meta.en) + kindLabel)} <span class="q-num">${escapeHtml(formatSerial(g.cards[0]?.serialNo))}</span></b>
                <small class="q-muted">${L(`入场额度 ${meta.faceA9} A9 · 可选 ${remaining} 张`, `Entry quota ${meta.faceA9} A9 · ${remaining} selectable`)}${serials}</small>
              </div>
              <div class="qc-stepper-actions">
                ${expandBtn}
                <button type="button" class="q-stepper-btn" data-qc-step-minus="${escapeHtml(g.key)}" aria-label="${L(`减少 ${meta.tier}`, `Remove ${meta.tier}`)}" ${canRemove ? '' : 'disabled'}>−</button>
                <span class="q-stepper-count q-num" aria-live="polite">${selected}</span>
                <button type="button" class="q-stepper-btn is-add" data-qc-step-plus="${escapeHtml(g.key)}" aria-label="${L(`增加 ${meta.tier}`, `Add ${meta.tier}`)}" ${canAdd ? '' : 'disabled'}>+</button>
              </div>
            </div>`;
        }).join('') || `<div class="q-small q-muted">${L('暂无可分组的冲关卡', 'No Quest Cards to group')}</div>`}
      </div>
    `;

    container.innerHTML = `
      <div class="qc-console" id="qc-stake-slots-console" data-used-slots="${roundUsage.usedSlots}" data-remaining-slots="${roundUsage.remainingSlots}">
        ${pendingBannerHtml}
        ${loadErrorHtml}
        <div class="qc-console-led">
          <span>${L('选 1–3 张冲关卡定额度 · 需自备 A9 与 GRAM', 'Select 1–3 cards for quota · bring A9 & GRAM')}</span>
          <span class="qc-console-quota q-num" id="qc-round-slot-badge">${!loaded || loadError ? L('卡槽待核验', 'Slots pending verification') : roundUsage.participated ? L('本轮已参与或待核验 · 每轮限一次', 'Entered or pending · Once per round') : L('每轮一次 · 单次选 1–3 张卡', 'Once per round · Select 1–3 cards')}</span>
        </div>
        <div class="qc-selected-summary" id="qc-selected-summary" aria-live="polite">
          ${inserted.length ? inserted.map((c) => {
            const meta = QUEST_CARD_TIER_META[c.tier] || QUEST_CARD_TIER_META.T1;
            return `<span class="qc-selected-chip ${meta.cls}">${escapeHtml(meta.tier)} <span class="q-num">${escapeHtml(formatSerial(c.serialNo))}</span></span>`;
          }).join('') : `<span class="q-muted">${L('尚未选卡', 'No cards selected')}</span>`}
        </div>
        ${pickerHtml}
        <div class="qc-console-foot">
          <span class="q-small q-muted">${inserted.length > 0
            ? L(`本次选卡 ${inserted.length}/${roundUsage.remainingSlots} 槽 · 额度 ${formatRoundA9(evalRes.totalFaceRaw)} · 当前可用冲关卡 ${ownedCards.length} 张`, `${inserted.length}/${roundUsage.remainingSlots} selected · Quota ${formatRoundA9(evalRes.totalFaceRaw)} · ${ownedCards.length} available cards`)
            : loadError
              ? L('冲关卡读取失败，请先重试读取', 'Card load failed; tap Retry above')
              : loaded
                ? L(`当前可用冲关卡 ${ownedCards.length} 张`, `${ownedCards.length} available cards`)
                : L('读取冲关卡中…', 'Loading cards…')}</span>
          ${loaded && !loadError ? `<a href="#/market?tab=cards" class="qc-market-link" id="qc-slots-goto-market">${L('去冲关卡交易 ›', 'Quest Card Trade ›')}</a>` : ''}
        </div>
      </div>
    `;

    const retryBtn = container.querySelector('#qc-slots-retry');
    if (retryBtn) retryBtn.onclick = () => void reload({ resetSelection: false });

    const link = container.querySelector('#qc-slots-goto-market');
    if (link && typeof navigate === 'function') {
      link.onclick = (e) => {
        e.preventDefault();
        closeModal();
        navigate('/market?tab=cards');
      };
    }

    container.querySelectorAll('[data-qc-stake-expand]').forEach((btn) => {
      btn.onclick = () => {
        const key = btn.dataset.qcStakeExpand;
        if (!key) return;
        A9Haptic.light();
        if (expandedStakeGroups.has(key)) expandedStakeGroups.delete(key);
        else expandedStakeGroups.add(key);
        paint();
      };
    });
    container.querySelectorAll('[data-qc-step-plus]').forEach((btn) => {
      btn.onclick = () => addToGroup(btn.dataset.qcStepPlus);
    });
    container.querySelectorAll('[data-qc-step-minus]').forEach((btn) => {
      btn.onclick = () => removeFromGroup(btn.dataset.qcStepMinus);
    });

    if (stepKey) {
      const row = Array.from(container.querySelectorAll('[data-qc-group-key]')).find(el => el.dataset.qcGroupKey === stepKey);
      const same = row?.querySelector(stepper.qcStepMinus ? '[data-qc-step-minus]' : '[data-qc-step-plus]');
      (same?.disabled ? row.querySelector('.q-stepper-btn:not([disabled])') : same)?.focus?.({ preventScroll: true });
    }
    container.querySelectorAll('[data-qc-stake-reverify]').forEach((btn) => {
      btn.onclick = async () => {
        const intentId = btn.dataset.qcStakeReverify;
        if (!intentId || busyIntentId) return;
        const intent = (roundUsage.pendingIntents || []).find((it) => it.intentId === intentId);
        busyIntentId = intentId;
        paint();
        try {
          if (typeof onReverifyIntent === 'function') {
            await onReverifyIntent(intent);
          } else {
            await verifyQuestCardStakeIntent({
              intentId,
              stakeTxHash: null,
              onchainStakeRaw: intent?.requiredStakeA9Raw || null,
              walletAddress: store.state.user.address || null,
            });
            showToast(L('原单核验已通过，冲关卡已核销', 'Original order verified; Quest Cards consumed'));
          }
          await reload({ resetSelection: true });
        } catch (e) {
          showToast(e?.message || L('链上仍在确认中或暂未查到回执，请稍后再次核验', 'Still confirming on-chain; verify again shortly'), 'amber');
        } finally {
          busyIntentId = null;
          paint();
        }
      };
    });

    container.querySelectorAll('[data-qc-stake-cancel]').forEach((btn) => {
      btn.onclick = async () => {
        const intentId = btn.dataset.qcStakeCancel;
        if (!intentId || busyIntentId) return;
        busyIntentId = intentId;
        paint();
        try {
          await cancelQuestCardStakeIntent(intentId);
          showToast(L('已释放未签名预登记卡槽，可继续选卡调整', 'Released unsigned reservation; you can adjust cards now'));
          await reload({ resetSelection: true });
        } catch (e) {
          showToast(e?.message || L('释放失败（若已提交链上交易，请点击再次核验原单）', 'Unable to release; if already sent on-chain, tap Verify Original Order'), 'error');
        } finally {
          busyIntentId = null;
          paint();
        }
      };
    });
  };

  const reload = async ({ roundId: nextRoundId = activeRoundId, resetSelection = false } = {}) => {
    const reqSeq = ++loadSeq;
    activeRoundId = nextRoundId ?? store.state.round?.currentRound ?? null;
    loaded = false;
    loadError = null;
    if (resetSelection) {
      preselectApplied = true;
      ownedCards = [];
      slots[0] = null;
      slots[1] = null;
      slots[2] = null;
      pickerSlotIdx = null;
      pickerMode = 'insert';
      notifySync();
    }
    paint();
    notifyState();
    try {
      const mine = await fetchMyQuestCards();
      if (reqSeq !== loadSeq || !container.isConnected) return;
      loaded = true;
      loadError = null;
      ownedCards = (mine?.cards || []).filter((c) => c.status === 'OWNED');
      roundUsage = computeRoundSlotUsage(mine, activeRoundId);
      const ownedMap = new Map(ownedCards.map((c) => [c.cardId, c]));
      for (let i = 0; i < 3; i += 1) {
        if (i >= roundUsage.remainingSlots || (slots[i] && !ownedMap.has(slots[i].cardId))) {
          slots[i] = null;
        }
      }
      if (!preselectApplied) {
        preselectApplied = true;
        const requested = preselectCardId ? [preselectCardId] : restoreCardIds;
        if (autoSelect && requested.length === 0) {
          const chosen = chooseQuestCardsForStake(ownedCards, {
            remainingSlots: roundUsage.remainingSlots,
            newbieUsedInRound: roundUsage.newbieUsedInRound,
            balanceRaw,
          });
          chosen.forEach((card, idx) => { slots[idx] = card; });
        } else {
          for (const id of requested) {
            const idx = slots.indexOf(null);
            if (idx < 0 || idx >= roundUsage.remainingSlots) break;
            const card = getPickableForSlot().find((c) => c.cardId === id);
            if (card) slots[idx] = card;
          }
        }
      }
      paint();
      notifyState();
      notifySync();
    } catch (e) {
      if (reqSeq !== loadSeq || !container.isConnected) return;
      loaded = true;
      loadError = describeCardLoadError(e);
      paint();
      notifyState();
    }
  };

  void reload({ roundId: activeRoundId, resetSelection: false });
  const selectAmount = (amountA9) => {
    const card = chooseQuestCardForPreset(ownedCards, amountA9, {
      newbieUsedInRound: roundUsage.newbieUsedInRound,
      balanceRaw,
    });
    if (!card || roundUsage.remainingSlots < 1) {
      showToast(L(`当前没有可用的 ${amountA9} A9 档冲关卡`, `No available ${amountA9} A9 Quest Card`), 'amber');
      return false;
    }
    slots[0] = card;
    slots[1] = null;
    slots[2] = null;
    paint();
    notifySync();
    return true;
  };
  const selectAll = () => {
    const chosen = chooseQuestCardsForStake(ownedCards, {
      remainingSlots: roundUsage.remainingSlots,
      newbieUsedInRound: roundUsage.newbieUsedInRound,
      balanceRaw,
    });
    slots[0] = chosen[0] || null;
    slots[1] = chosen[1] || null;
    slots[2] = chosen[2] || null;
    paint();
    notifySync();
    return chosen;
  };
  return { reload, selectAmount, selectAll };
}

function formatOrderCreatedAt(value) {
  const numeric = Number(value);
  const timestamp = Number.isFinite(numeric)
    ? (numeric > 0 ? (numeric < 1e12 ? numeric * 1000 : numeric) : NaN)
    : Date.parse(String(value));
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime())
    ? L('时间待同步', 'Time pending')
    : date.toLocaleString(L('zh-CN', 'en-US'));
}

function cardWalletPrompt(title) {
  if (config.isDemo || hasWalletSession()) return '';
  const connected = Boolean(store.state.user.connected);
  const action = connected ? L('验证钱包', 'Verify wallet') : L('连接钱包', 'Connect wallet');
  return `<div class="q-notice blue" role="status"><span class="q-grow">${escapeHtml(title)}</span><button type="button" class="q-btn q-btn-ghost q-btn-sm" data-qc-wallet>${action}</button></div>`;
}

/** 3. 市场 Tab 第二子页：冲关卡交易（先看卡，再看价 · 买卡 / 卖卡 / 订单） */
export function mountQuestCardMarketPanel(container, {
  navigate = null,
  initialTradeTab = 'hall',
  onTradeTabChange = null,
  initialTier = null,
  onTierChange = null,
  returnToFusionTarget = null,
  onReturnToFusion = null,
} = {}) {
  if (!container) return;
  let activeTradeTab = ['hall', 'list', 'orders'].includes(initialTradeTab) ? initialTradeTab : 'hall';
  let activeTier = QUEST_CARD_TIERS_LIST.includes(initialTier) ? initialTier : null;
  let sortBy = 'price_asc';
  let marketData = null;
  let loadingMoreListings = false;
  const supply = createSupplyTransparencyLoader(() => paint());
  let mine = null;
  let orders = [];
  let orderRole = 'buyer';
  let loading = true;
  let loadError = null;
  let busyId = null;
  let detailListing = null;
  let detailConflict = null;
  let lockedOrderForDetail = null;
  let historyExpanded = false;
  let selectedTradeIdx = null;
  let pendingRecoveryOrder = null;
  let lastVerifyError = null;
  let savedScrollY = 0;
  const expandedListGroups = new Set();

  const canTrade = () => isCardFeatureEnabled('marketEnabled');
  const roundId = () => store.state.round?.currentRound || null;
  const walletAddress = () => store.state.user.address || null;
  const teamWallet = () => resolveTeamWalletAddress(marketData);

  let nextOrderOffset = null;
  let loadSequence = 0;
  const load = async () => {
    const sequence = ++loadSequence;
    const tab = activeTradeTab;
    const privateTab = tab !== 'hall';
    loading = true;
    loadingMoreListings = false;
    loadError = null;
    nextOrderOffset = null;
    paint();
    try {
      if (privateTab && !config.isDemo && !hasWalletSession()) return;
      if (tab === 'hall') {
        const [listings] = await Promise.all([
          fetchQuestCardMarket({ tier: activeTier, roundId: roundId() }), supply.load(),
        ]);
        if (sequence === loadSequence) marketData = listings;
      } else {
        const [page, inventory, listings] = await Promise.all([
          listMarketUserOrders({ limit: 50, offset: 0 }),
          tab === 'list' ? fetchMyQuestCards() : null,
          tab === 'list' && !marketData ? fetchQuestCardMarket({ tier: null, roundId: roundId() }).catch(() => null) : null,
        ]);
        if (sequence !== loadSequence) return;
        orders = page.items;
        nextOrderOffset = page.nextOffset;
        mine = inventory;
        if (listings) marketData = listings;
      }
    } catch {
      if (sequence === loadSequence) {
        loadError = {
          reason: tab === 'hall' ? L('在售挂单读取失败', 'Listings unavailable') : tab === 'list' ? L('库存和寄售记录读取失败', 'Inventory and listings unavailable') : L('订单读取失败', 'Orders unavailable'),
          nextStep: L('请检查网络后重试读取。', 'Check your connection and try again.'),
        };
      }
    } finally {
      if (sequence === loadSequence) {
        loading = false;
        paint();
      }
    }
  };

  const filteredItems = () => {
    const items = (marketData?.items || []).filter((l) => !activeTier || l.tier === activeTier);
    const copy = [...items];
    if (sortBy === 'newest') copy.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    else if (sortBy === 'serial') copy.sort((a, b) => {
      const av = hasRealSerial(a) ? Number(a.serialNo) : Number.MAX_SAFE_INTEGER;
      const bv = hasRealSerial(b) ? Number(b.serialNo) : Number.MAX_SAFE_INTEGER;
      return av - bv;
    });
    else copy.sort((a, b) => {
      const diff = BigInt(a.askA9Raw || 0) - BigInt(b.askA9Raw || 0);
      return diff < 0n ? -1 : diff > 0n ? 1 : Number(b.createdAt || 0) - Number(a.createdAt || 0);
    });
    return copy;
  };

  const floorFor = (tier) => marketData?.floorByTier?.[tier]?.floorA9Raw || null;
  const tradeHistorySource = () => (config.isDemo ? (marketData?.recentTrades || []) : marketData?.tradeHistory);

  const hallHtml = () => {
    const caps = marketData?.supplyCaps || null;
    const floors = marketData?.floorByTier || {};
    const items = filteredItems();
    const history = tradeHistorySource();

    // 「全部」只展示全部在售卡，绝不默认挑一档画行情；选中具体档位后才展示该档一行紧凑摘要
    let tierMarketHtml = `<section class="qc-tier-market" id="qc-floor-strip" hidden></section>`;
    if (activeTier) {
      const floor = floors[activeTier]?.floorA9Raw || null;
      const summary = getTierMarketSummary(history, activeTier, floor);
      const lastFillText = !summary.known
        ? L('成交待同步', 'Fills syncing')
        : summary.lastFillRaw
          ? `${L('最近成交', 'Last fill')} ${formatRoundA9(summary.lastFillRaw)}`
          : L('暂无成交', 'No fills');
      const floorText = floor
        ? `${L('最低挂单', 'Lowest ask')} ${formatRoundA9(floor)}`
        : L('暂无挂单', 'No asks');
      const demoTag = config.isDemo ? `<span class="qc-demo-tag">${L('演示', 'Demo')}</span>` : '';
      const shouldShowDrawer = historyExpanded || (!loading && !loadError && items.length === 0 && summary.count > 0);
      tierMarketHtml = `
        <section class="qc-tier-market" id="qc-floor-strip" data-tier="${escapeHtml(activeTier)}">
          <div class="qc-tier-summary-bar">
            <span class="qc-tier-summary-text q-num">${demoTag}<span>${escapeHtml(lastFillText)}</span> · <span>${escapeHtml(floorText)}</span></span>
            <button type="button" class="qc-tier-history-toggle" data-qc-toggle-history="1" aria-expanded="${shouldShowDrawer ? 'true' : 'false'}">
              ${shouldShowDrawer ? L('收起行情', 'Hide chart') : L('查看行情', 'View chart')}
            </button>
          </div>
          ${shouldShowDrawer ? `
            <div class="qc-history-drawer" id="qc-history-drawer">
              ${renderTradeHistory(history, activeTier, config.isDemo, { floorA9Raw: floor, selectedIndex: selectedTradeIdx })}
            </div>
          ` : ''}
        </section>
      `;
    }

    const supplyResolved = resolveSupplyTransparencyState(supply.state);
    const supplyData = supplyResolved.data;
    const supplyPools = Array.isArray(supplyData?.pools) ? supplyData.pools : [];
    const hasSupplyPools = supplyPools.length > 0;
    const tradablePools = hasSupplyPools ? supplyPools.filter((pool) => pool.tradable === true) : [];
    const newbieBoundPool = hasSupplyPools ? (supplyPools.find((pool) => pool.poolKey === 'T1_NEWBIE_BOUND') || null) : null;
    const supplyConservation = supplyData?.conservation;
    const tradableMinted = supplyConservation?.tradableOriginalMintedCards ?? (tradablePoolTotal(tradablePools, 'mintedCount'));
    const tradableRemaining = supplyConservation?.tradableRemainingCards ?? (tradablePoolTotal(tradablePools, 'remainingCount'));
    const newbieMinted = supplyConservation?.newbieBoundMintedCards ?? (newbieBoundPool ? newbieBoundPool.mintedCount : null);
    const newbieRemaining = supplyConservation?.newbieBoundRemainingCards ?? (newbieBoundPool ? newbieBoundPool.remainingCount : null);
    const tradableActive = supplyConservation?.tradableActiveCirculatingCards ?? (tradablePoolTotal(tradablePools, 'activeCirculatingCount'));
    const capHtml = `
      <section class="qc-supply-strip" id="qc-supply-cap-bar" data-supply-state="${escapeHtml(supplyResolved.code)}" aria-label="${L('批次限量与销毁公示', 'Batch supply and burn report')}">
        <div class="qc-supply-strip-head">
          <b>${escapeHtml(supplyResolved.batchRangeLabel)}</b>
          ${supplyResolved.isDemo ? `<span class="qc-demo-tag">${L('演示数据', 'Demo')}</span>` : ''}
          <span>${L('可交易冲关卡上限', 'Tradable card cap')} <b class="q-num">${escapeHtml(supplyResolved.tradableCapCardsText)}</b></span>
          <span class="qc-supply-status is-${escapeHtml(supplyResolved.tone)}">${escapeHtml(supplyResolved.label)}</span>
          ${supplyResolved.canRetry ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-supply-retry">${L('重试', 'Retry')}</button>` : ''}
          <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-supply-open">${L('查看账本', 'View ledger')} ›</button>
        </div>
        <div class="qc-supply-strip-metrics">
          <span>${L('可交易已发 / 剩余', 'Tradable minted / left')} <b class="q-num">${supplyCount(tradableMinted)} / ${supplyCount(tradableRemaining)}</b></span>
          <span>${L('新人绑定池（1,000,000）已发 / 剩余', 'Newbie bound (1,000,000) minted / left')} <b class="q-num">${supplyCount(newbieMinted)} / ${supplyCount(newbieRemaining)}</b></span>
          <span>${L('合成销毁', 'Fusion burns')} <b class="q-num">${supplyCount(supplyConservation?.totalBurnedByFusionCards)}</b></span>
          <span>${L('参赛消耗', 'Round consumption')} <b class="q-num">${supplyCount(supplyConservation?.totalConsumedInRoundCards)}</b></span>
          <span>${L('可交易流通', 'Tradable active')} <b class="q-num">${supplyCount(tradableActive)}</b></span>
          <span>${L('本轮 T4', 'Round T4')} <b class="q-num">${supplyCount(caps?.T4?.remaining)}/${supplyCount(caps?.T4?.maxSupply)}</b></span>
          <span>${L('本轮 T5', 'Round T5')} <b class="q-num">${supplyCount(caps?.T5?.remaining)}/${supplyCount(caps?.T5?.maxSupply)}</b></span>
        </div>
      </section>
    `;

    const shelfHeading = activeTier
      ? L(`${activeTier} 在售冲关卡`, `${activeTier} cards for sale`)
      : L('在售冲关卡', 'Cards for sale');

    const shelfBodyHtml = loading
      ? `<div class="q-small q-muted qc-state-box">${L('正在同步在售冲关卡…', 'Syncing listings…')}</div>`
      : loadError
        ? ''
        : items.length === 0
          ? `
            <div class="qc-empty-tier" id="qc-empty-tier">
              <p class="q-small q-muted">${activeTier
                ? L(`当前 ${activeTier} 暂无在售挂单。`, `No open ${activeTier} listings right now.`)
                : L('当前暂无在售挂单，可在金库将多余冲关卡寄售。', 'No open listings right now. List spare Quest Cards from Vault.')}</p>
              ${activeTier ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-view-other-tiers">${L('查看其他档位', 'Browse other tiers')}</button>` : ''}
            </div>
          `
          : `
            <div class="qc-card-grid" id="qc-card-grid">
              ${items.map((l) => {
                const meta = QUEST_CARD_TIER_META[l.tier] || QUEST_CARD_TIER_META.T1;
                const serialBadge = hasRealSerial(l) ? ` <span class="qc-card-serial q-num">${escapeHtml(formatSerial(l.serialNo))}</span>` : '';
                return `
                  <article class="qc-listing qc-card-item ${meta.cls}" data-qc-detail="${escapeHtml(l.listingId)}" role="button" tabindex="0" aria-label="${escapeHtml(`${L(meta.zh, meta.en)} ${formatRoundA9(l.askA9Raw)}`)}">
                    ${renderQuestCardCover(l)}
                    <div class="qc-listing-meta">
                      <div class="qc-listing-tier">${escapeHtml(L(meta.zh, meta.en))}${serialBadge}</div>
                      <div class="qc-listing-price q-num">
                        <span class="qc-price-lbl">${L('售价', 'Price')}</span>
                        <b>${escapeHtml(formatRoundA9(l.askA9Raw))}</b>
                      </div>
                      <div class="qc-listing-face q-num">
                        <span class="qc-face-lbl">${L('入场额度', 'Entry quota')}</span>
                        <span>${escapeHtml(meta.faceA9)} A9</span>
                      </div>
                    </div>
                  </article>
                `;
              }).join('')}
            </div>
          `;

    return `
      <a class="qc-market-history-link" href="#/market/history?tier=${escapeHtml(activeTier || 'T1')}">
        <span><b>${L('成交行情', 'Trade history')}</b><small>${L('查看各档近 7 天成交', 'View 7-day fills by tier')}</small></span>
        <span aria-hidden="true">›</span>
      </a>
      <div class="qc-tier-tabs" role="tablist" aria-label="${L('按档位筛选', 'Filter by tier')}">
        <button type="button" class="qc-tier-tab ${!activeTier ? 'is-active' : ''}" role="tab" aria-selected="${!activeTier ? 'true' : 'false'}" data-qc-tier="">${L('全部', 'All')}</button>
        ${QUEST_CARD_TIERS_LIST.map((t) => `
          <button type="button" class="qc-tier-tab ${activeTier === t ? 'is-active' : ''}${floors[t]?.lowStockPulse ? ' is-pulse' : ''}" role="tab" aria-selected="${activeTier === t ? 'true' : 'false'}" data-qc-tier="${t}">${t}</button>
        `).join('')}
      </div>
      ${tierMarketHtml}
      <div class="qc-shelf-bar">
        <span class="qc-shelf-title">${escapeHtml(shelfHeading)}${!loading && !loadError ? ` <small class="q-num">(${marketData?.nextCursor ? L('已加载 ', 'Loaded ') : ''}${items.length})</small>` : ''}</span>
        <div class="qc-shelf-tools">
          <div class="qc-sort-options" role="group" aria-label="${L('挂单排序', 'Listing order')}">
            ${[['price_asc', L('价格升序', 'Price ↑')], ['newest', L('最新', 'Newest')], ['serial', L('编号', 'Serial')]].map(([key, label]) =>
              `<button type="button" data-qc-sort="${key}" aria-pressed="${sortBy === key}">${label}</button>`).join('')}
          </div>
          <button type="button" class="qc-icon-btn" id="qc-market-refresh" aria-label="${L('刷新市场', 'Refresh market')}">${qIcon('refresh', 14)}</button>
        </div>
      </div>
      ${marketData?.nextCursor && !loading && !loadError ? `<p class="q-small q-muted qc-listing-sort-scope">${L('排序范围为已加载挂单', 'Sorting applies to loaded listings')}</p>` : ''}
      ${shelfBodyHtml}
      ${marketData?.nextCursor && !loading && !loadError ? `<div class="qc-orders-more"><button type="button" id="qc-more-listings" class="q-btn q-btn-ghost" ${loadingMoreListings ? 'disabled' : ''}>${loadingMoreListings ? L('读取中…', 'Loading…') : L('加载更多挂单', 'Load more listings')}</button></div>` : ''}
      ${capHtml}
    `;
  };

  /** 卖卡：按类型聚合库存（100 张普通卡仍为 1 行），分别计数可寄售/绑定/已挂单/已锁定，稀有编号卡可展开选编号 */
  const listHtml = () => {
    const walletPrompt = cardWalletPrompt(L('验证钱包后查看可寄售的冲关卡。', 'Verify your wallet to view listable cards.'));
    if (walletPrompt) return walletPrompt;
    if (loading) return `<p class="q-small q-muted" role="status">${L('读取名下冲关卡中…', 'Loading your Quest Cards…')}</p>`;
    if (loadError || !mine) return '';
    const cards = mine.cards;
    const { groups } = groupQuestCardInventory(cards);
    const listable = groups.filter((g) => g.status === 'OWNED' && g.canList);
    const sellerActiveListings = orders.filter((o) => o.role === 'seller' && (o.status === 'OPEN' || o.status === 'LOCKED'));
    const canList = canTrade();

    const countListable = cards.filter((c) => String(c?.status || '').toUpperCase() === 'OWNED' && c?.tradable !== false).length;
    const countBound = cards.filter((c) => String(c?.status || '').toUpperCase() === 'OWNED' && c?.tradable === false).length;
    const countListed = cards.filter((c) => String(c?.status || '').toUpperCase() === 'LISTED').length;
    const countLocked = cards.filter((c) => ['LOCKED', 'LOCKED_IN_ROUND', 'PENDING_PAYMENT'].includes(String(c?.status || '').toUpperCase())).length;

    const groupRow = (g) => {
      const expanded = expandedListGroups.has(g.key);
      const hasMultipleSerials = g.isRare && g.cards.length > 1;
      const expandBtn = hasMultipleSerials
        ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm" data-qc-expand-group="${escapeHtml(g.key)}" aria-expanded="${expanded}">${expanded ? L('收起编号', 'Hide serials') : L(`选编号 (${g.cards.length})`, `Pick serial (${g.cards.length})`)}</button>`
        : '';
      const serialPicker = expanded
        ? `<div class="qc-serial-picker">${g.cards.map((c) => `
            <button type="button" class="qc-serial-chip q-num" data-qc-list="${escapeHtml(c.cardId)}" ${!canList ? 'disabled' : ''}>
              ${escapeHtml(hasRealSerial(c) ? formatSerial(c.serialNo) : c.cardId.slice(-6))} · ${L('寄售', 'List')}
            </button>
          `).join('')}</div>`
        : '';
      return `
        <div class="qc-vault-row qc-group-row" data-qc-group-key="${escapeHtml(g.key)}">
          <div>
            ${renderQuestCardPill(g.cards[0], { compact: true })}
            <small class="q-small q-muted">${escapeHtml(g.sourceLabel)} · ${L('可寄售', 'Listable')} <b class="q-num">${g.operableCount}</b> ${L('张', '')}</small>
            ${serialPicker}
          </div>
          <div class="qc-vault-acts">
            ${expandBtn}
            ${!hasMultipleSerials || !expanded ? `<button type="button" class="q-btn q-btn-outline-red q-btn-sm" data-qc-list="${escapeHtml(g.cards[0].cardId)}" ${!canList || !g.canList ? 'disabled' : ''}>${L('寄售 1 张', 'List 1 card')}</button>` : ''}
          </div>
        </div>`;
    };
    return `
      <div class="qc-shelf-bar">
        <span class="qc-shelf-title">${L('我的库存', 'My inventory')}</span>
        <button type="button" class="qc-icon-btn" id="qc-market-refresh" aria-label="${L('刷新库存', 'Refresh inventory')}">${qIcon('refresh', 14)}</button>
      </div>
      <div class="qc-sell-counts" id="qc-sell-counts">
        <span>${L('可寄售', 'Listable')} <b class="q-num">${countListable}</b></span>
        <span>${L('绑定', 'Bound')} <b class="q-num">${countBound}</b></span>
        <span>${L('已挂单', 'Listed')} <b class="q-num">${countListed}</b></span>
        <span>${L('已锁定', 'Locked')} <b class="q-num">${countLocked}</b></span>
      </div>
      <div class="qc-list-section">
        <h4>${L('可寄售', 'Listable')} <span class="q-num">${countListable}</span></h4>
        ${listable.length === 0 ? `<div class="q-small q-muted">${L('暂无可寄售冲关卡。', 'No listable Quest Cards yet.')}</div>`
          : `<div class="qc-shelf">${listable.map(groupRow).join('')}</div>`}
      </div>
      <div class="qc-list-section">
        <h4>${nextOrderOffset !== null ? L('已加载的寄售', 'Loaded listings') : L('寄售中', 'Listed')} <span class="q-num">${sellerActiveListings.length}</span></h4>
        ${sellerActiveListings.length === 0 ? `<div class="q-small q-muted">${nextOrderOffset !== null ? L('已加载的记录中没有寄售，加载更多可继续查看。', 'No listings in loaded records. Load more to continue.') : L('当前没有寄售中的冲关卡。', 'No active listings.')}</div>`
          : `<div class="qc-shelf">${sellerActiveListings.map((l) => {
            const isLocked = l.status === 'LOCKED';
            const cancelDisabled = isLocked || busyId === l.listingId;
            const editDisabled = isLocked || !canList || busyId === l.listingId;
            return `
              <div class="qc-vault-row" data-seller-listing-id="${escapeHtml(l.listingId)}">
                <div>
                  ${renderQuestCardPill(l, { compact: true })}
                  <small class="q-small q-muted">${L('售价', 'Price')} <b class="q-num">${escapeHtml(formatRoundA9(l.askA9Raw))}</b></small>
                </div>
                <div class="qc-vault-acts">
                  ${isLocked ? `<span class="q-chip q-chip-yellow">${L('买家锁单中', 'Buyer locked')}</span>` : ''}
                  <button type="button" class="q-btn q-btn-ghost q-btn-sm" data-qc-edit="${escapeHtml(l.listingId)}" ${editDisabled ? 'disabled' : ''} title="${isLocked ? L('锁单期间禁止改价', 'Price locked while buyer pays') : ''}">${L('改价', 'Reprice')}</button>
                  <button type="button" class="q-btn q-btn-ghost q-btn-sm" data-qc-cancel="${escapeHtml(l.listingId)}" ${cancelDisabled ? 'disabled' : ''} title="${isLocked ? L('锁单期间禁止下架', 'Cancellation locked while buyer pays') : ''}">${L('下架', 'Cancel')}</button>
                </div>
              </div>
            `;
          }).join('')}</div>`}
        ${sellerActiveListings.some((l) => l.status === 'LOCKED') ? `<div class="q-small q-muted" style="margin-top:6px;">${L('买家锁单支付中的挂单不可改价或下架。', 'Listings locked for buyer payment cannot be repriced or cancelled.')}</div>` : ''}
      </div>
    `;
  };

  const orderStatusZh = (order) => {
    const s = String(order?.status || '').toUpperCase();
    if (order?.reconcileStatus === 'PARTIAL_PAYMENT') return L('对账中（部分到账，请勿重复付款）', 'Reconciling (partial payment — do not pay again)');
    if (s === 'PENDING_PAYMENT' || s === 'LOCKED') {
      return order?.paymentSubmitted ? L('已付款 · 待核验确认', 'Paid · Awaiting verification') : L('锁单待支付', 'Locked · Awaiting payment');
    }
    if (s === 'OPEN') return L('寄售中', 'Listed');
    if (s === 'FILLED' || s === 'COMPLETED') return L('已成交', 'Filled');
    if (s === 'CANCELLED') return L('已下架', 'Cancelled');
    if (s === 'EXPIRED') return L('已过期', 'Expired');
    return L('处理中', 'Processing');
  };
  const countdownText = (lockUntil, status, paymentSubmitted) => {
    if (status !== 'LOCKED' || paymentSubmitted) return '';
    const exp = Number(lockUntil || 0);
    if (!exp) return '';
    const left = Math.max(0, exp * 1000 - Date.now());
    return left > 0 ? L(` · 剩余 ${Math.ceil(left / 1000)} 秒`, ` · ${Math.ceil(left / 1000)}s left`) : L(' · 已超时待释放', ' · Expired');
  };
  const orderPriority = (o) => {
    if (o?.reconcileStatus === 'PARTIAL_PAYMENT') return 0;
    const s = String(o?.status || '').toUpperCase();
    if (s === 'LOCKED' || s === 'PENDING_PAYMENT') return 1;
    if (s === 'OPEN') return 2;
    if (s === 'FILLED' || s === 'COMPLETED') return 3;
    return 4;
  };

  const openMarketOrderDetail = (order) => {
    if (!order) return;
    const meta = QUEST_CARD_TIER_META[order.tier] || QUEST_CARD_TIER_META.T1;
    const roleLabel = order.role === 'buyer' ? L('买家（买入）', 'Buyer (Bought)') : L('卖家（卖出）', 'Seller (Sold)');
    const serialText = hasRealSerial(order) ? formatSerial(order.serialNo) : null;
    openQuestSheet(
      L('订单详情', 'Order Details'),
      `
        <div class="qc-order-detail-body">
          <div class="q-kv"><span>${L('冲关卡', 'Quest Card')}</span><b>${escapeHtml(L(meta.zh, meta.en))}${serialText ? ` <span class="q-num">${escapeHtml(serialText)}</span>` : ''}</b></div>
          <div class="q-kv"><span>${L('买卖身份', 'Role')}</span><b>${escapeHtml(roleLabel)}</b></div>
          <div class="q-kv"><span>${L('状态', 'Status')}</span><b>${escapeHtml(orderStatusZh(order))}</b></div>
          <div class="q-kv"><span>${L('订单编号', 'Order ID')}</span><b class="q-num" style="word-break:break-all;">${escapeHtml(order.listingId || order.orderId || '—')}</b></div>
          ${order.updatedAt ? `<div class="q-kv"><span>${L('更新时间', 'Updated')}</span><b class="q-num">${escapeHtml(formatTradeUtc(Number(order.updatedAt)))} UTC</b></div>` : ''}
          ${feeBreakdownHtml(order, teamWallet())}
        </div>
      `,
      { footHtml: `<button type="button" class="q-btn q-btn-ghost q-btn-block" id="qc-order-detail-close">${L('关闭', 'Close')}</button>` }
    );
    const cBtn = typeof document !== 'undefined' ? document.getElementById('qc-order-detail-close') : null;
    if (cBtn) cBtn.onclick = () => closeModal();
  };

  const ordersHtml = () => {
    const walletPrompt = cardWalletPrompt(L('验证钱包后查看买入和卖出的订单。', 'Verify your wallet to view your buy and sell orders.'));
    if (walletPrompt) return walletPrompt;
    if (loading) return `<p class="q-small q-muted" role="status">${L('读取订单中…', 'Loading orders…')}</p>`;
    if (loadError) return '';
    const actionCountBuyer = orders.filter((o) => o.role === 'buyer' && orderPriority(o) <= 1).length;
    const actionCountSeller = orders.filter((o) => o.role === 'seller' && orderPriority(o) <= 1).length;
    const rows = orders
      .filter((o) => (orderRole === 'buyer' ? o.role === 'buyer' : o.role === 'seller'))
      .slice()
      .sort((a, b) => (orderPriority(a) - orderPriority(b)) || (Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0)));

    return `
      <div class="qc-shelf-bar">
        <div class="qc-order-tabs" role="tablist" aria-label="${L('订单类型', 'Order type')}">
          <button type="button" class="qc-tier-tab ${orderRole === 'buyer' ? 'is-active' : ''}" role="tab" aria-selected="${orderRole === 'buyer'}" data-qc-order-role="buyer">${L('我买到的', 'Bought')}${actionCountBuyer ? ` (${actionCountBuyer})` : ''}</button>
          <button type="button" class="qc-tier-tab ${orderRole === 'seller' ? 'is-active' : ''}" role="tab" aria-selected="${orderRole === 'seller'}" data-qc-order-role="seller">${L('我卖出的', 'Sold')}${actionCountSeller ? ` (${actionCountSeller})` : ''}</button>
        </div>
        <button type="button" class="qc-icon-btn" id="qc-market-refresh" aria-label="${L('刷新订单', 'Refresh orders')}">${qIcon('refresh', 14)}</button>
      </div>
      ${rows.length === 0 ? `<div class="q-small q-muted" style="padding:14px 0;">${nextOrderOffset !== null ? L('已加载的记录中暂无此类订单，加载更多可继续查看。', 'No matching orders in loaded records. Load more to continue.') : L('当前筛选下暂无订单。', 'No orders in this view.')}</div>`
        : `<div class="qc-shelf">${rows.map((o) => {
          const meta = QUEST_CARD_TIER_META[o.tier];
          const tierLabel = meta ? L(meta.zh, meta.en) : (o.tier || L('冲关卡', 'Quest Card'));
          const serialText = hasRealSerial(o) ? ` ${formatSerial(o.serialNo)}` : '';
          const roleChip = o.role === 'buyer' ? L('买入', 'Buy') : L('卖出', 'Sell');
          const s = String(o.status || '').toUpperCase();
          const needsVerify = o.role === 'buyer' && (s === 'LOCKED' || s === 'PENDING_PAYMENT');
          const isFilled = s === 'FILLED' || s === 'COMPLETED';
          const actionBtn = needsVerify
            ? `<button type="button" class="q-btn q-btn-red q-btn-sm" data-qc-reverify="${escapeHtml(o.listingId)}" ${busyId === o.listingId ? 'disabled' : ''}>${busyId === o.listingId ? L('核验中…', 'Verifying…') : L('核验原单', 'Verify order')}</button>`
            : isFilled
              ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm" data-qc-order-detail="${escapeHtml(o.listingId)}">${L('查看详情', 'Details')}</button>`
              : '';
          return `
          <div class="qc-vault-row qc-order-row${needsVerify ? ' is-action-needed' : ''}" data-order-id="${escapeHtml(o.listingId)}">
            <div>
              <div class="qc-order-head">
                <span class="qc-role-pill">${escapeHtml(roleChip)}</span>
                <b>${escapeHtml(tierLabel)}<span class="q-num">${escapeHtml(serialText)}</span></b>
              </div>
              <div class="q-small q-muted">${escapeHtml(orderStatusZh(o))}${countdownText(o.lockUntil, o.status, o.paymentSubmitted)}</div>
              ${o.createdAt ? `<time class="q-small qc-order-time">${escapeHtml(formatOrderCreatedAt(o.createdAt))}</time>` : ''}
            </div>
            <div class="qc-vault-acts qc-order-right">
              <div class="qc-order-price q-num">${escapeHtml(formatRoundA9(o.askA9Raw))}</div>
              ${actionBtn}
            </div>
          </div>
        `;
        }).join('')}</div>`}
    `;
  };

  const detailHtml = () => {
    if (!detailListing) return '';
    const meta = QUEST_CARD_TIER_META[detailListing.tier] || QUEST_CARD_TIER_META.T1;
    const tradeBlock = !canTrade() ? describeCardBlockReason('marketEnabled') : { blocked: false };
    const tierSummary = getTierMarketSummary(tradeHistorySource(), detailListing.tier, floorFor(detailListing.tier));
    const recentFillText = !tierSummary.known
      ? L('待同步', 'Syncing')
      : tierSummary.lastFillRaw
        ? formatRoundA9(tierSummary.lastFillRaw)
        : L('暂无成交', 'No fills');
    const askText = formatRoundA9(detailListing.askA9Raw);
    const serialText = hasRealSerial(detailListing) ? formatSerial(detailListing.serialNo) : null;
    const hasPriceChangeLock = Boolean(lockedOrderForDetail && lockedOrderForDetail.listingId === detailListing.listingId && detailConflict?.priceChanged);

    return `
      <div class="qc-detail-overlay" id="qc-detail-overlay" role="dialog" aria-modal="true" aria-label="${L('藏品详情', 'Collectible details')}">
        <div class="qc-detail-sheet">
          <div class="qc-detail-head">
            <h4>${L('藏品详情', 'Collectible Details')}</h4>
            <button type="button" class="qc-detail-close" id="qc-detail-close" aria-label="${L('关闭', 'Close')}">×</button>
          </div>
          <div class="qc-detail-scroll">
            <div class="qc-detail-body">
              ${renderQuestCardCover(detailListing, { large: true })}
              <div class="qc-detail-info">
                <b>${escapeHtml(L(meta.zh, meta.en))}${serialText ? ` <span class="q-num">${escapeHtml(serialText)}</span>` : ''}</b>
                ${serialText ? `<div class="q-small q-muted">${L('唯一编号', 'Unique serial')}: <span class="q-num">${escapeHtml(serialText)}</span></div>` : ''}
                <div class="q-small q-muted">${L('入场额度', 'Entry quota')}: <b class="q-num">${escapeHtml(meta.faceA9)} A9</b></div>
                <div class="q-small q-muted">${L('卡源', 'Source')}: ${escapeHtml(formatCardSourceLabel(detailListing.sourceKind || detailListing.source || 'CHEST'))} · ${L('状态', 'Status')}: ${escapeHtml(formatListingStatusLabel(detailListing.status || 'OPEN'))}</div>
                <div class="q-small q-muted" style="margin-top:3px;">${L('仅提供入场额度，参赛需自备等额 A9 与 GRAM。', 'Entry quota only; bring matching A9 & GRAM to enter.')}</div>
              </div>
            </div>

            <div class="qc-detail-prices" id="qc-detail-price-compare">
              <div class="qc-detail-price-box is-primary">
                <small>${L('这张卡售价', 'This card price')}</small>
                <b class="q-num">${escapeHtml(askText)}</b>
              </div>
              <div class="qc-detail-price-box">
                <small>${L(`同档近期成交`, `Recent ${detailListing.tier} fill`)}${config.isDemo ? ` (${L('演示', 'Demo')})` : ''}</small>
                <b class="q-num">${escapeHtml(recentFillText)}</b>
              </div>
            </div>

            <div class="qc-detail-bill">
              <div class="qc-detail-bill-title">${L('账单拆分', 'Order breakdown')}</div>
              ${feeBreakdownHtml(detailListing, teamWallet())}
            </div>

            ${detailConflict ? `
              <div class="q-notice yellow" id="qc-detail-conflict" style="margin-top:10px;">
                ${qIcon('info', 16)}
                <div class="q-grow">
                  <div><b>${escapeHtml(detailConflict.title)}</b></div>
                  <div class="q-small" style="margin-top:2px;">${escapeHtml(detailConflict.message)}</div>
                  <div style="margin-top:8px;">
                    <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-conflict-other-listings">${L(`查看 ${detailListing.tier} 其他挂单`, `Browse other ${detailListing.tier} listings`)}</button>
                  </div>
                </div>
              </div>
            ` : ''}

            ${tradeBlock.blocked ? `
              <div class="q-notice yellow" id="qc-detail-block-reason" style="margin-top:8px;">
                ${qIcon('info', 16)}
                <div class="q-grow">
                  <div>${escapeHtml(tradeBlock.reason)}</div>
                  <div class="q-small" style="opacity:0.86;margin-top:2px;">${escapeHtml(tradeBlock.nextStep)}</div>
                </div>
              </div>
            ` : ''}
          </div>
          <div class="qc-detail-foot">
            ${hasPriceChangeLock ? `
              <div class="q-btn-row">
                <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-decline-new-price" ${busyId === detailListing.listingId ? 'disabled' : ''}>${L('放弃购买', 'Decline')}</button>
                <button type="button" class="q-btn q-btn-red q-grow" id="qc-buy-now" ${!canTrade() || busyId === detailListing.listingId ? 'disabled' : ''}>
                  ${busyId === detailListing.listingId ? L('继续支付中…', 'Continuing…') : L(`同意新价并购买 · ${askText}`, `Accept & Buy · ${askText}`)}
                </button>
              </div>
            ` : `
              <button type="button" class="q-btn q-btn-red q-btn-block" id="qc-buy-now" ${!canTrade() || busyId === detailListing.listingId || detailConflict?.fatal ? 'disabled' : ''}>
                ${busyId === detailListing.listingId
                  ? L('核对锁单中…', 'Locking order…')
                  : !canTrade()
                    ? L('交易暂未开放', 'Trading is closed')
                    : detailConflict?.fatal
                      ? L('该挂单已不可购买', 'Listing unavailable')
                      : L(`核对购买 · ${askText}`, `Review & Buy · ${askText}`)}
              </button>
            `}
          </div>
        </div>
      </div>
    `;
  };

  /** 仅查询并核验已有原单，绝不重新唤起钱包签名 */
  const reverifyExistingOrder = async (order) => {
    if (!order || busyId) return;
    const lid = order.listingId;
    busyId = lid;
    paint();
    try {
      await retryOnchainPending(
        () => confirmQuestCardListing(lid, {
          txHash: null,
          memo: order.orderMemo || '',
          walletAddress: walletAddress(),
          roundId: roundId(),
          paymentSubmitted: true,
        }),
        { onPending: (n, max) => showToast(L(`链上核验原单中…（${n}/${max}）`, `Verifying existing order... (${n}/${max})`), 'info') },
      );
      pendingRecoveryOrder = null;
      lastVerifyError = null;
      clearPendingTxIfRef(lid);
      A9Haptic.success();
      showToast(L('原单已确认到账，冲关卡已过户', 'Order verified; Quest Card transferred'));
      await load();
    } catch (e) {
      lastVerifyError = { order, message: e?.message || '' };
      A9Haptic.error();
      if (isOnchainVerificationPending(e)) {
        showToast(L('链上仍在确认中，请稍后在「订单」点击「核验原单」，切勿重复付款', 'Still confirming on-chain. Use Verify Order in Orders — do not pay again.'), 'amber');
      } else {
        showToast(e?.message || L('核验失败，请稍后重试', 'Verification failed'), 'error');
      }
      await load();
    } finally {
      busyId = null;
      paint();
    }
  };

  const closeDetailSheet = () => {
    const previousId = detailListing?.listingId;
    detailListing = null;
    detailConflict = null;
    lockedOrderForDetail = null;
    paint();
    Array.from(container.querySelectorAll('[data-qc-detail]')).find((el) => el.dataset.qcDetail === previousId)?.focus?.({ preventScroll: true });
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function' && savedScrollY > 0) {
      window.scrollTo(0, savedScrollY);
    }
  };

  const paint = () => {
    if (!container.isConnected) return;
    const isLive = !config.isDemo;
    const tradeBlock = isLive && !canTrade() ? describeCardBlockReason('marketEnabled') : { blocked: false };
    const returnFusionMeta = returnToFusionTarget ? QUEST_CARD_TIER_META[returnToFusionTarget] : null;
    const returnFusionHtml = returnFusionMeta && typeof onReturnToFusion === 'function' ? `
      <div class="qc-return-pill" id="qc-return-fusion-bar">
        <span>${L(`补齐材料后可返回合成 ${returnFusionMeta.zh}`, `Return to forge ${returnFusionMeta.en}`)}</span>
        <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-return-fusion-btn">${L('‹ 返回合成', '‹ Back to Fusion')}</button>
      </div>
    ` : '';
    const pendingBannerHtml = pendingRecoveryOrder ? `
      <div class="q-notice yellow" id="qc-pending-recovery-banner" style="margin-bottom:10px;">
        ${qIcon('clock', 16)}
        <span>${L('已提交的买单仍在链上确认中，切勿重复付款。', 'Your submitted purchase is still confirming on-chain. Do not pay again.')}</span>
        <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-banner-reverify" ${busyId ? 'disabled' : ''}>${L('核验原单', 'Verify order')}</button>
      </div>
    ` : '';
    const loadErrHtml = loadError ? `
      <div class="q-notice red" id="qc-market-load-error" style="margin-bottom:10px;">
        ${qIcon('info', 16)}
        <div class="q-grow">
          <div>${escapeHtml(loadError.reason)}</div>
          <div class="q-small" style="opacity:0.86;margin-top:2px;">${escapeHtml(loadError.nextStep)}</div>
        </div>
        <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-market-error-retry">${L('重试读取', 'Retry')}</button>
      </div>
    ` : '';
    const verifyErrHtml = lastVerifyError ? `
      <div class="q-notice red" id="qc-order-verify-error" style="margin-bottom:10px;">
        ${qIcon('info', 16)}
        <div class="q-grow">
          <div>${L('原单核验失败，原订单与身份保持不变，可重试且请勿重复付款。', 'Original-order verification failed; identity and order are unchanged. Retry without paying again.')}</div>
          <div class="q-small" style="opacity:0.86;margin-top:2px;">${escapeHtml(lastVerifyError.message || '')}</div>
        </div>
        <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-order-verify-retry">${L('失败重试', 'Retry')}</button>
      </div>
    ` : '';
    container.innerHTML = `
      <div class="qc-panel qc-market-v2" id="qc-market-panel" data-trade-view="${escapeHtml(activeTradeTab)}" aria-label="${L('冲关卡交易', 'Quest Card Trade')}">
        <div class="qc-trade-subtabs" role="tablist" aria-label="${L('交易分区', 'Trade sections')}">
          <button type="button" class="qc-subtab ${activeTradeTab === 'hall' ? 'is-active' : ''}" role="tab" aria-selected="${activeTradeTab === 'hall' ? 'true' : 'false'}" aria-label="${L('买卡', 'Buy')}" data-qc-trade-tab="hall">${L('买卡', 'Buy')}</button>
          <button type="button" class="qc-subtab ${activeTradeTab === 'list' ? 'is-active' : ''}" role="tab" aria-selected="${activeTradeTab === 'list' ? 'true' : 'false'}" aria-label="${L('卖卡', 'Sell')}" data-qc-trade-tab="list">${L('卖卡', 'Sell')}</button>
          <button type="button" class="qc-subtab ${activeTradeTab === 'orders' ? 'is-active' : ''}" role="tab" aria-selected="${activeTradeTab === 'orders' ? 'true' : 'false'}" aria-label="${L('订单', 'Orders')}" data-qc-trade-tab="orders">${L('订单', 'Orders')}</button>
        </div>
        ${returnFusionHtml}
        ${pendingBannerHtml}
        ${loadErrHtml}
        ${verifyErrHtml}
        ${tradeBlock.blocked ? `
          <div class="q-notice yellow" id="qc-market-block-notice" style="margin-bottom:10px;">
            ${qIcon('info', 16)}
            <div class="q-grow">
              <div>${escapeHtml(tradeBlock.reason)}</div>
              <div class="q-small" style="opacity:0.86;margin-top:2px;">${escapeHtml(tradeBlock.nextStep)}</div>
            </div>
          </div>
        ` : ''}
        ${activeTradeTab === 'hall' ? hallHtml() : activeTradeTab === 'list' ? listHtml() : ordersHtml()}
        ${activeTradeTab !== 'hall' && nextOrderOffset !== null && !loading ? `<div class="qc-orders-more"><span class="q-small q-muted">${L('已加载部分订单', 'Showing loaded orders')}</span><button id="qc-more-orders" type="button" class="q-btn q-btn-ghost">${L('加载更多订单', 'Load more orders')}</button></div>` : ''}
        ${detailHtml()}
      </div>
    `;

    bindCardImageFallbacks(container);

    const walletButton = container.querySelector('[data-qc-wallet]');
    if (walletButton) walletButton.onclick = () => tonConnect.openConnectModal();
    const selectedTab = container.querySelector('.qc-tier-tabs [aria-selected="true"]');
    if (selectedTab) {
      const strip = selectedTab.parentElement;
      const bounds = strip.getBoundingClientRect();
      const selected = selectedTab.getBoundingClientRect();
      if (selected.right > bounds.right) strip.scrollLeft += selected.right - bounds.right;
      else if (selected.left < bounds.left) strip.scrollLeft -= bounds.left - selected.left;
    }
    const returnFusionBtn = container.querySelector('#qc-return-fusion-btn');
    if (returnFusionBtn && typeof onReturnToFusion === 'function') {
      returnFusionBtn.onclick = () => onReturnToFusion();
    }

    const retryErrBtn = container.querySelector('#qc-market-error-retry');
    if (retryErrBtn) retryErrBtn.onclick = () => void load();
    const verifyRetryBtn = container.querySelector('#qc-order-verify-retry');
    if (verifyRetryBtn && lastVerifyError?.order) {
      verifyRetryBtn.onclick = () => void reverifyExistingOrder(lastVerifyError.order);
    }

    const bannerReverify = container.querySelector('#qc-banner-reverify');
    if (bannerReverify && pendingRecoveryOrder) {
      bannerReverify.onclick = () => void reverifyExistingOrder(pendingRecoveryOrder);
    }
    const moreOrders = container.querySelector('#qc-more-orders');
    if (moreOrders) moreOrders.onclick = async () => {
      const sequence = loadSequence;
      moreOrders.disabled = true;
      try {
        const page = await listMarketUserOrders({ limit: 50, offset: nextOrderOffset });
        if (sequence !== loadSequence || !container.isConnected) return;
        orders = [...new Map([...orders, ...page.items].map(order => [order.listingId, order])).values()];
        nextOrderOffset = page.nextOffset;
        paint();
      } catch (error) {
        showToast(error.message, 'error');
        moreOrders.disabled = false;
      }
    };
    const refBtn = container.querySelector('#qc-market-refresh');
    if (refBtn) refBtn.onclick = () => void load();
    const moreListings = container.querySelector('#qc-more-listings');
    if (moreListings) moreListings.onclick = async () => {
      if (loadingMoreListings || !marketData?.nextCursor) return;
      const sequence = loadSequence;
      const cursor = marketData.nextCursor;
      const tier = activeTier;
      loadingMoreListings = true;
      paint();
      try {
        const next = await fetchQuestCardMarket({ tier, roundId: roundId(), cursor });
        if (sequence !== loadSequence || !container.isConnected) return;
        if (next.nextCursor === cursor) throw new Error('Invalid listings cursor');
        marketData = { ...next, items: [...new Map([...marketData.items, ...next.items].map(item => [item.listingId, item])).values()] };
      } catch {
        if (sequence === loadSequence && container.isConnected) showToast(L('挂单读取失败，请重试。', 'Could not load listings. Try again.'), 'error');
      } finally {
        if (sequence === loadSequence && container.isConnected) {
          loadingMoreListings = false;
          paint();
        }
      }
    };
    container.querySelectorAll('[data-qc-trade-tab]').forEach((btn) => {
      btn.onclick = () => {
        const next = btn.dataset.qcTradeTab;
        if (next === activeTradeTab || !['hall', 'list', 'orders'].includes(next)) return;
        A9Haptic.light();
        detailListing = null;
        detailConflict = null;
        lockedOrderForDetail = null;
        activeTradeTab = next;
        const previousHash = window.location.hash;
        onTradeTabChange?.(next);
        if (window.location.hash === previousHash) void load();
      };
    });
    container.querySelectorAll('[data-qc-tier]').forEach((btn) => {
      btn.onclick = () => {
        A9Haptic.light();
        activeTier = btn.dataset.qcTier || null;
        historyExpanded = false;
        selectedTradeIdx = null;
        if (typeof onTierChange === 'function') onTierChange(activeTier);
        marketData = null;
        void load();
      };
    });
    const supplyRetryBtn = container.querySelector('#qc-supply-retry');
    if (supplyRetryBtn) supplyRetryBtn.onclick = () => void supply.load({ repaint: true });
    const supplyButton = container.querySelector('#qc-supply-open');
    if (supplyButton) supplyButton.onclick = () => openQuestCardSupplySheet(supply.state, { onRetry: () => supply.load({ repaint: true }) });
    const otherTiersBtn = container.querySelector('#qc-view-other-tiers');
    if (otherTiersBtn) {
      otherTiersBtn.onclick = () => {
        A9Haptic.light();
        activeTier = null;
        historyExpanded = false;
        selectedTradeIdx = null;
        if (typeof onTierChange === 'function') onTierChange(null);
        marketData = null;
        void load();
      };
    }
    const histToggle = container.querySelector('[data-qc-toggle-history]');
    if (histToggle) {
      histToggle.onclick = () => {
        A9Haptic.light();
        historyExpanded = !historyExpanded;
        selectedTradeIdx = null;
        paint();
      };
    }
    container.querySelectorAll('[data-qc-trade-idx]').forEach((pt) => {
      const pick = () => {
        const idx = Number(pt.dataset.qcTradeIdx);
        if (!Number.isInteger(idx)) return;
        selectedTradeIdx = idx;
        paint();
      };
      pt.onclick = pick;
      pt.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
    });
    container.querySelectorAll('[data-qc-sort]').forEach((button) => {
      button.onclick = () => { sortBy = button.dataset.qcSort; paint(); };
    });
    container.querySelectorAll('[data-qc-detail]').forEach((el) => {
      const openDetail = () => {
        savedScrollY = typeof window !== 'undefined' ? (window.scrollY || 0) : 0;
        detailListing = (marketData?.items || []).find((x) => x.listingId === el.dataset.qcDetail) || null;
        detailConflict = null;
        lockedOrderForDetail = null;
        A9Haptic.light();
        paint();
      };
      el.onclick = openDetail;
      el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(); } };
    });
    const detailOverlay = container.querySelector('#qc-detail-overlay');
    if (detailOverlay) {
      detailOverlay.onclick = (e) => {
        if (e.target === detailOverlay) closeDetailSheet();
      };
      detailOverlay.querySelector?.('#qc-detail-close')?.focus?.({ preventScroll: true });
      detailOverlay.onkeydown = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeDetailSheet();
        }
        if (e.key === 'Tab') {
          const buttons = [...detailOverlay.querySelectorAll('button:not([disabled]), a[href], input:not([disabled])')].filter(el => el.getClientRects().length);
          const first = buttons[0], last = buttons[buttons.length - 1];
          if (e.shiftKey && document.activeElement === first || !e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            (e.shiftKey ? last : first)?.focus();
          }
        }
      };
    }
    const closeBtn = container.querySelector('#qc-detail-close');
    if (closeBtn) closeBtn.onclick = () => closeDetailSheet();
    const declineBtn = container.querySelector('#qc-decline-new-price');
    if (declineBtn) declineBtn.onclick = () => closeDetailSheet();
    const conflictOtherBtn = container.querySelector('#qc-conflict-other-listings');
    if (conflictOtherBtn && detailListing) {
      conflictOtherBtn.onclick = () => {
        activeTier = detailListing.tier || null;
        detailListing = null;
        detailConflict = null;
        lockedOrderForDetail = null;
        if (typeof onTierChange === 'function') onTierChange(activeTier);
        void load();
      };
    }
    const buyBtn = container.querySelector('#qc-buy-now');
    if (buyBtn) buyBtn.onclick = () => void buyListing(detailListing);
    container.querySelectorAll('[data-qc-expand-group]').forEach((btn) => {
      btn.onclick = () => {
        const key = btn.dataset.qcExpandGroup;
        if (!key) return;
        A9Haptic.light();
        if (expandedListGroups.has(key)) expandedListGroups.delete(key);
        else expandedListGroups.add(key);
        paint();
      };
    });
    container.querySelectorAll('[data-qc-list]').forEach((btn) => {
      btn.onclick = () => {
        const card = (mine?.cards || []).find((c) => c.cardId === btn.dataset.qcList);
        if (card) openListPriceSheet(card, { floorA9Raw: floorFor(card.tier) });
      };
    });
    container.querySelectorAll('[data-qc-edit]').forEach((btn) => {
      btn.onclick = () => {
        const l = orders.find((x) => x.listingId === btn.dataset.qcEdit && x.role === 'seller');
        if (l) openEditPriceSheet(l, { floorA9Raw: floorFor(l.tier) });
      };
    });
    container.querySelectorAll('[data-qc-cancel]').forEach((btn) => {
      btn.onclick = () => void cancelListing(btn.dataset.qcCancel);
    });
    container.querySelectorAll('[data-qc-order-role]').forEach((btn) => {
      btn.onclick = () => { orderRole = btn.dataset.qcOrderRole === 'seller' ? 'seller' : 'buyer'; paint(); };
    });
    container.querySelectorAll('[data-qc-reverify]').forEach((btn) => {
      btn.onclick = () => {
        const ord = orders.find((x) => x.listingId === btn.dataset.qcReverify);
        if (ord) void reverifyExistingOrder(ord);
      };
    });
    container.querySelectorAll('[data-qc-order-detail]').forEach((btn) => {
      btn.onclick = () => {
        const ord = orders.find((x) => x.listingId === btn.dataset.qcOrderDetail);
        if (ord) openMarketOrderDetail(ord);
      };
    });
  };

  const openListPriceSheet = (card, { floorA9Raw = null } = {}) => {
    const serialSuffix = hasRealSerial(card) ? ` ${formatSerial(card.serialNo)}` : '';
    openPriceSheet({
      title: L(`寄售 1 张 · ${QUEST_CARD_TIER_META[card.tier]?.zh || card.tier}${serialSuffix}`, `List 1 card · ${QUEST_CARD_TIER_META[card.tier]?.en || card.tier}${serialSuffix}`),
      submitText: L('确认寄售这 1 张', 'List this 1 card'),
      busyText: L('重新核验中…', 'Re-checking…'),
      initialAskA9: floorA9Raw ? (BigInt(floorA9Raw) / 1_000_000_000n).toString() : '1',
      floorA9Raw,
      card,
      quantityLabel: L('本次寄售 1 张', 'Listing 1 card'),
      verifyBeforeSubmit: async () => {
        const fresh = await fetchMyQuestCards();
        const hit = (fresh?.cards || []).find((c) => c.cardId === card.cardId);
        if (!hit || String(hit.status || '').toUpperCase() !== 'OWNED' || hit.tradable === false) {
          throw new Error(L('这张卡已寄售、锁定或核销，已取消本次提交。', 'This card is listed, locked, or consumed; submission cancelled.'));
        }
      },
      onSubmit: async (askA9Raw) => {
        await createQuestCardListing({ cardId: card.cardId, askA9Raw, walletAddress: walletAddress() });
        A9Haptic.success();
        showToast(L('已寄售 1 张，其他卡不受影响', 'Listed 1 card; other cards are unchanged'));
        await load();
      },
    });
  };

  const openEditPriceSheet = (listing, { floorA9Raw = null } = {}) => {
    if (listing?.status === 'LOCKED') {
      showToast(L('锁单支付中，禁止改价', 'Listing locked for payment; reprice disabled'), 'amber');
      return;
    }
    openPriceSheet({
      title: L('修改寄售价格', 'Update listing price'),
      submitText: L('确认改价', 'Confirm new price'),
      busyText: L('改价中…', 'Updating…'),
      initialAskA9: listing?.askA9Raw ? (BigInt(listing.askA9Raw) / 1_000_000_000n).toString() : '1',
      floorA9Raw,
      feeBps: listing?.feeBps || 400,
      card: listing,
      quantityLabel: L('修改售价 · 1 张', 'Reprice · 1 card'),
      onSubmit: async (askA9Raw) => {
        await updateQuestCardListingPrice(listing.listingId, { askA9Raw });
        A9Haptic.success();
        showToast(L('寄售价格已更新', 'Listing price updated'));
        await load();
      },
    });
  };

  const cancelListing = async (listingId) => {
    if (!listingId || busyId) return;
    busyId = listingId;
    paint();
    try {
      await cancelQuestCardListing(listingId);
      A9Haptic.success();
      showToast(L('已下架撤单', 'Listing cancelled'));
      await load();
    } catch (e) {
      showToast(e?.message || L('下架失败，请重试', 'Cancel failed'), 'error');
    } finally {
      busyId = null;
      paint();
    }
  };

  const classifyListingConflict = (err) => {
    const code = String(err?.code || '').toUpperCase();
    const msg = String(err?.message || '');
    if (code === 'LISTING_LOCKED' || /锁单|锁定|locked/i.test(msg)) {
      return {
        fatal: true,
        title: L('该挂单已被其他买家锁定', 'Listing locked by another buyer'),
        message: L('其他买家正在支付中，请查看同档其他在售挂单。', 'Another buyer is currently paying. Browse other open listings in this tier.'),
      };
    }
    if (code === 'LISTING_NOT_OPEN' || code === 'LISTING_SOLD' || /抢走|已售|已下架|not open|sold/i.test(msg)) {
      return {
        fatal: true,
        title: L('该挂单已售出或下架', 'Listing sold or cancelled'),
        message: L('挂单状态已更新，请查看同档其他在售挂单。', 'This listing is no longer open. Browse other listings in this tier.'),
      };
    }
    if (code === 'PRICE_CHANGED' || /价格.*变|price changed/i.test(msg)) {
      return {
        fatal: false,
        title: L('挂单价格已发生变化', 'Listing price changed'),
        message: msg || L('卖家已调整售价，请刷新核对最新价格或查看同档其他挂单。', 'The seller updated the price. Refresh to review or browse other listings.'),
      };
    }
    return null;
  };

  const buyListing = async (listing) => {
    if (!listing || busyId) return;
    if (!config.isDemo && pendingTxManager.isLocked('market')) {
      showToast(L('当前已有链上交易确认中，请勿重复签名', 'Another on-chain transaction is confirming; do not sign again'), 'amber');
      return;
    }
    const lid = listing.listingId;
    const expectedAskRaw = String(listing.askA9Raw || '');
    const reuseLock = Boolean(lockedOrderForDetail && lockedOrderForDetail.listingId === lid && lockedOrderForDetail.res);
    busyId = lid;
    if (!reuseLock) detailConflict = null;
    paint();
    try {
      let res;
      if (reuseLock) {
        // 用户已明确同意新价：直接复用已获取的同一有效锁单，绝不二次请求锁单
        res = lockedOrderForDetail.res;
        lockedOrderForDetail = null;
        detailConflict = null;
      } else {
        res = await lockQuestCardListing(lid, {
          walletAddress: walletAddress(),
          roundId: roundId(),
        });
        // 若锁单回包价格与用户所见不一致，保留同一有效锁单与上下文，先让用户看到新价并决定是否同意
        const serverAskRaw = res?.listing?.askA9Raw ? String(res.listing.askA9Raw) : expectedAskRaw;
        if (expectedAskRaw && serverAskRaw && serverAskRaw !== expectedAskRaw) {
          lockedOrderForDetail = { listingId: lid, res, expectedAskRaw, serverAskRaw };
          detailListing = { ...listing, ...res.listing, askA9Raw: serverAskRaw };
          detailConflict = {
            fatal: false,
            priceChanged: true,
            title: L('挂单价格已变化', 'Listing price changed'),
            message: L(
              `售价已从 ${formatRoundA9(expectedAskRaw)} 变更为 ${formatRoundA9(serverAskRaw)}，已为你保留当前锁单。请核对新价后决定是否继续，或放弃购买。`,
              `Price changed from ${formatRoundA9(expectedAskRaw)} to ${formatRoundA9(serverAskRaw)}. Your lock is held — accept the new price to continue, or decline.`
            ),
          };
          paint();
          return;
        }
      }
      const serverAskRaw = res?.listing?.askA9Raw ? String(res.listing.askA9Raw) : expectedAskRaw;

      detailListing = null;
      detailConflict = null;
      lockedOrderForDetail = null;
      A9Haptic.success();
      if (config.isDemo) {
        store.notify();
        showToast(L(`演示购入成功！已获得 ${res?.card?.labelZh || '冲关卡'}`, `Demo purchase complete! Received ${res?.card?.labelEn || 'Quest Card'}`));
      } else {
        const plan = res?.dualTransferPlan;
        const seller = plan?.sellerTransfer;
        const fee = plan?.teamFeeTransfer;
        const actualFeeBps = res?.listing?.feeBps || listing.feeBps || 400;
        const lockedSplit = splitQuestCardA9(serverAskRaw || listing.askA9Raw, actualFeeBps);
        if (!seller?.to || !seller?.a9AmountRaw || !fee?.to || !fee?.a9AmountRaw || !plan?.memo) {
          throw new Error(L('锁单回包缺少双消息支付方案，请重新锁单', 'Lock response is missing the dual-transfer plan'));
        }
        const portfolio = await fetchUserPortfolio(walletAddress(), { fresh: true });
        const userJettonWallet = portfolio?.jettonWallet;
        if (!userJettonWallet) {
          throw new Error(L('未读取到 A9 JettonWallet，请刷新持仓后重试', 'A9 JettonWallet not found; refresh portfolio'));
        }
        const totalPayA9 = formatRoundA9(BigInt(seller.a9AmountRaw) + BigInt(fee.a9AmountRaw));
        const accepted = await tonConnect.confirmBeforeSign({
          title: L('确认购买冲关卡（签名前核验）', 'Confirm Quest Card purchase'),
          contractLabel: L('A9 JettonWallet 双消息直付', 'A9 JettonWallet dual transfer'),
          targetAddress: seller.to,
          principalText: `${L(`卖家所得 (${lockedSplit.sellerPct}%)`, `Seller (${lockedSplit.sellerPct}%)`)}: ${formatRoundA9(seller.a9AmountRaw)}`,
          gasText: `${L(`团队费用 (${lockedSplit.feePct}%)`, `Team fee (${lockedSplit.feePct}%)`)}: ${formatRoundA9(fee.a9AmountRaw)} · ${L('买方承担 GRAM', 'buyer pays GRAM')}`,
          totalText: totalPayA9,
          memo: plan.memo,
          note: L('两笔 A9 Jetton Transfer 将依次发往卖家与团队钱包，请在 2 分钟内完成签名。', 'Two A9 Jetton Transfers will be sent to seller and team wallet; sign within 2 minutes.'),
          confirmText: L(`确认支付 · ${totalPayA9}`, `Confirm & Sign · ${totalPayA9}`),
        });
        if (!accepted) {
          showToast(L('已取消签名，锁单将在超时后自动释放', 'Signature cancelled; lock will release automatically'), 'amber');
          return;
        }
        const preparation = await prepareQuestCardListingPayment(lid, { memo: plan.memo, walletAddress: walletAddress() });
        const paid = await tonConnect.sendDualA9MarketTransfer({
          userJettonWallet,
          sellerAddress: seller.to,
          sellerA9Raw: seller.a9AmountRaw,
          teamWallet: fee.to,
          teamFeeA9Raw: fee.a9AmountRaw,
          memo: plan.memo,
          expiresAt: preparation.expiresAt,
          userAddress: walletAddress(),
        });
        pendingTxManager.start({ txId: paid?.pendingTxId,
          kind: 'market',
          title: L('冲关卡购卡付款确认', 'Quest Card Purchase'),
          titleEn: 'Quest Card Purchase',
          amountText: totalPayA9,
          explorerAddress: seller.to,
          refId: lid,
          targetRoute: '#/market?tab=cards&sub=orders',
          maxAttempts: 12,
        });
        const recoveryCtx = { listingId: lid, orderMemo: plan.memo, role: 'buyer', status: 'LOCKED', paymentSubmitted: true };
        try {
          await retryOnchainPending(
            () => confirmQuestCardListing(lid, {
              txHash: paid?.txHash || null,
              sellerPaidA9Raw: seller.a9AmountRaw,
              teamFeePaidA9Raw: fee.a9AmountRaw,
              memo: plan.memo,
              walletAddress: walletAddress(),
              roundId: roundId(),
              paymentSubmitted: true,
            }),
            { onPending: (n, max) => showToast(L(`链上确认中…（${n}/${max}）`, `Confirming on-chain... (${n}/${max})`), 'info') },
          );
          pendingRecoveryOrder = null;
          pendingTxManager.clear();
          showToast(L('支付已确认，冲关卡已过户', 'Payment confirmed; Quest Card transferred'));
        } catch (confirmErr) {
          if (isOnchainVerificationPending(confirmErr)) {
            pendingRecoveryOrder = recoveryCtx;
            pendingTxManager.setStatus('timeout', {
              detail: '冲关卡购卡已提交，请前往「订单」点击「核验原单」，切勿重复付款。',
              detailEn: 'Purchase submitted; open Orders and tap Verify Order. Do not pay again.',
            });
            showToast(L('链上仍在确认中，请稍后点击「核验原单」，切勿重复付款', 'Still confirming on-chain. Tap Verify Order later — do not pay again.'), 'amber');
            return;
          }
          pendingTxManager.clear();
          throw confirmErr;
        }
      }
      await load();
    } catch (e) {
      A9Haptic.error();
      const conflict = classifyListingConflict(e);
      if (conflict && detailListing) {
        detailConflict = conflict;
      } else {
        detailListing = null;
        detailConflict = null;
        showToast(e?.message || L('购买失败，请重试', 'Purchase failed'), 'error');
      }
    } finally {
      busyId = null;
      paint();
    }
  };

  void load();
}

/** 核对合成前 A9 余额是否足以支付合成费（Live 模式：余额未知与余额不足均阻断下单与钱包调用） */
export function evaluateFusionFeeBalance(portfolio, feeRaw) {
  if (!/^\d+$/.test(String(feeRaw ?? ''))) {
    return { ok: false, kind: 'unknown', balanceRaw: null, shortfallRaw: null };
  }
  const rawStr = portfolio?.a9BalanceRaw === null || portfolio?.a9BalanceRaw === undefined
    ? ''
    : String(portfolio.a9BalanceRaw).trim();
  if (portfolio?.balanceAvailable !== true || !/^\d+$/.test(rawStr)) {
    return { ok: false, kind: 'unknown', balanceRaw: null, shortfallRaw: null };
  }
  const balance = BigInt(rawStr);
  const fee = BigInt(String(feeRaw));
  if (balance < fee) {
    return { ok: false, kind: 'insufficient', balanceRaw: rawStr, shortfallRaw: (fee - balance).toString() };
  }
  return { ok: true, kind: 'ok', balanceRaw: rawStr, shortfallRaw: '0' };
}

/** 市场合成工作台使用服务端配方，并保留旧付款单的原单核验。 */
export function mountQuestCardFusionPanel(container, {
  navigate = null,
  initialTarget = null,
  onTargetChange = null,
  onGoMall = null,
  onFindMaterials = null,
  onGoMarket = null,
} = {}) {
  if (!container) return;
  let mine = null;
  let livePortfolio = null;
  let loaded = false;
  let loadError = null;
  let paymentReadFailed = false;
  let busyTier = null;
  let pendingPayments = [];
  const supply = createSupplyTransparencyLoader(() => paint());
  let selectedTarget = /^T[2-5]$/.test(initialTarget) ? initialTarget : null;
  let selectedBound = false;
  let userPickedTarget = Boolean(selectedTarget);

  const networkFeeGram = (() => {
    const raw = store.state.round?.protocolConfig?.questCards?.fusionGasGram;
    return (typeof raw === 'string' || typeof raw === 'number') && String(raw).trim() ? String(raw).trim() : '0.12';
  })();


  const load = async () => {
    loaded = false;
    loadError = null;
    paymentReadFailed = false;
    paint();
    await supply.load();
    if (config.isDemo || hasWalletSession()) {
      try {
        mine = await fetchMyQuestCards();
      } catch {
        mine = null;
        loadError = { reason: L('材料库存读取失败', 'Material inventory unavailable'), nextStep: L('请重新读取材料。', 'Retry to reload your materials.') };
      }
    }
    if (!config.isDemo && hasWalletSession()) {
      try {
        const res = await listCardPaymentIntents();
        if (!Array.isArray(res?.items)) throw new Error();
        pendingPayments = res.items;
      } catch {
        pendingPayments = [];
        paymentReadFailed = true;
      }
      const wallet = store.state.user.address;
      if (wallet) {
        try {
          livePortfolio = await fetchUserPortfolio(wallet, { fresh: true });
        } catch {
          livePortfolio = null;
        }
      }
    }
    loaded = true;
    paint();
  };

  const openFusionResultSheet = ({ fromTier, outputCard, remainingEligible }) => {
    if (typeof document === 'undefined') return;
    const fromMeta = QUEST_CARD_TIER_META[fromTier] || QUEST_CARD_TIER_META.T1;
    const toMeta = QUEST_CARD_TIER_META[outputCard?.tier || fromMeta.fusableTo || 'T2'] || QUEST_CARD_TIER_META.T2;
    const reduced = Boolean(isReducedMotion() || (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches));
    const badgeText = config.isDemo ? L('演示结果 · 非链上资产', 'Demo Result · Simulated') : L('链上已确认 · 已入库', 'On-Chain Confirmed · In Vault');
    openQuestSheet(
      L('合成完成', 'Fusion Complete'),
      `
        <div class="qc-fuse-result${reduced ? ' is-reduced' : ' is-animating'}" id="qc-fuse-result-stage">
          <span class="q-chip ${config.isDemo ? 'q-chip-yellow' : 'q-chip-green'}">${escapeHtml(badgeText)}</span>
          <div class="qc-fuse-result-card">
            ${renderQuestCardCover({ tier: toMeta.tier, serialNo: outputCard?.serialNo }, { large: true })}
          </div>
          <b class="qc-fuse-result-title">${L(`获得 1 张 ${toMeta.zh}`, `Received 1 × ${toMeta.en}`)}</b>
          ${outputCard?.tradable === false ? `<span class="qc-stamp">${L('绑定 · 不可寄售或继续合成', 'Bound · Cannot be listed or fused')}</span>` : ''}
          <div class="q-small q-muted">${L(`单槽入场额度 ${toMeta.faceA9} A9 · 剩余合格 ${fromMeta.zh} ${remainingEligible} 张`, `Single-slot entry quota ${toMeta.faceA9} A9 · ${remainingEligible} eligible ${fromMeta.en} left`)}</div>
        </div>
      `,
      {
        footHtml: `
          <div class="q-btn-row">
            <button type="button" class="q-btn q-btn-ghost q-btn-sm q-grow" id="qc-fuse-stay">${L('留在这里', 'Stay')}</button>
            <button type="button" class="q-btn q-btn-red q-btn-sm q-grow" id="qc-fuse-goto-vault">${L('去金库查看', 'View in Vault')}</button>
          </div>
        `,
      }
    );
    const modalRoot = document.getElementById('modal-root');
    if (modalRoot) bindCardImageFallbacks(modalRoot);
    const stayBtn = document.getElementById('qc-fuse-stay');
    if (stayBtn) stayBtn.onclick = () => closeModal();
    const vaultBtn = document.getElementById('qc-fuse-goto-vault');
    if (vaultBtn) {
      vaultBtn.onclick = () => {
        closeModal();
        if (typeof navigate === 'function') navigate('/rewards');
        else if (typeof window !== 'undefined') window.location.hash = '#/rewards';
      };
    }
  };

  const paint = () => {
    if (!container.isConnected) return;
    const canFuse = isCardFeatureEnabled('fuseEnabled');
    const fuseBlock = !config.isDemo && !canFuse ? describeCardBlockReason('fuseEnabled') : { blocked: false };

    const allCards = Array.isArray(mine?.cards) ? mine.cards.filter(Boolean) : [];
    const eligibleFor = (tier, bound) => allCards.filter((card) => isFusionMaterial(card, tier, bound));
    const breakdownFor = (tier, bound) => {
      const same = allCards.filter((c) => c.tier === tier);
      let eligible = 0;
      let ineligible = 0;
      let listed = 0;
      let locked = 0;
      for (const c of same) {
        if (c.status === 'LISTED') listed += 1;
        else if (c.status === 'LOCKED' || c.status === 'LOCKED_IN_ROUND' || c.status === 'PENDING_PAYMENT') locked += 1;
        else if (c.status === 'OWNED') {
          if (!isFusionMaterial(c, tier, bound)) ineligible += 1;
          else eligible += 1;
        }
      }
      return { eligible, ineligible, listed, locked };
    };

    const recipes = resolveQuestCardFusionRecipes().map((recipe) => ({
      ...recipe,
      from: recipe.fromTier,
      to: recipe.toTier,
      have: eligibleFor(recipe.fromTier, false).length,
    }));
    const boundCount = eligibleFor('T1', true).length;

    if (!userPickedTarget && recipes.length) {
      const ranked = recipes.map((recipe) => ({
        recipe,
        bound: recipe.from === 'T1' && boundCount > recipe.have,
      })).sort((a, b) => {
        const progress = ({ recipe, bound }) => Math.min(1, (bound ? boundCount : recipe.have) / recipe.inputCount);
        return progress(b) - progress(a);
      });
      selectedTarget = ranked[0].recipe.to;
      selectedBound = ranked[0].bound;
    }
    const activeRecipe = recipes.find((recipe) => recipe.to === selectedTarget) || recipes[0];
    const bound = activeRecipe?.from === 'T1' && selectedBound;
    const r = activeRecipe && { ...activeRecipe, bound, have: bound ? boundCount : activeRecipe.have };
    const fromMeta = QUEST_CARD_TIER_META[r?.from];
    const toMeta = QUEST_CARD_TIER_META[r?.to];
    const required = r?.inputCount || 1;
    const have = r?.have || 0;
    const ready = Boolean(r && loaded && !loadError && have >= required);
    const progress = loadError ? 0 : Math.min(100, Math.round((have / required) * 100));
    const gap = Math.max(0, required - have);
    const remainAfter = Math.max(0, have - required);

    const needsWallet = !config.isDemo && !hasWalletSession();
    const inventoryKnown = !needsWallet && loaded && !loadError && Array.isArray(mine?.cards);
    const statusRightText = needsWallet ? L('验证钱包后查看材料', 'Verify a wallet to view materials') : !loaded
      ? L('读取中…', 'Loading…')
      : loadError
        ? L('库存读取失败', 'Read failed')
        : have < required
          ? L(`还差 ${gap} 张`, `Need ${gap} more`)
          : have === required
            ? L('已齐备 · 可合成 1 次', 'Ready to forge 1')
            : `${L(`持有 ${have} 张，本次消耗 ${required} 张`, `Holding ${have} cards. This fuse consumes ${required}`)} · ${L(`剩余 ${remainAfter} 张`, `${remainAfter} left`)}`;

    const feeCheck = config.isDemo
      ? { ok: true, kind: 'ok', balanceRaw: null, shortfallRaw: '0' }
      : evaluateFusionFeeBalance(livePortfolio, r?.feeA9Raw);

    const primaryCtaHtml = !r ? '' : needsWallet
      ? cardWalletPrompt(L('验证钱包后可查看合格材料。', 'Verify your wallet to view eligible materials.'))
      : loadError
      ? `<button type="button" class="q-btn q-btn-red q-btn-block" id="qc-fusion-retry">${qIcon('refresh', 15)} ${L('重新读取', 'Reload inventory')}</button>`
      : !canFuse
        ? `<button type="button" class="q-btn q-btn-ghost q-btn-block" disabled>${L('合成暂未开放', 'Fusion closed')}</button>`
        : !loaded
          ? `<button type="button" class="q-btn q-btn-ghost q-btn-block" disabled>${L('读取材料中…', 'Loading materials…')}</button>`
          : paymentReadFailed
            ? `<button type="button" class="q-btn q-btn-ghost q-btn-block" disabled>${L('等待核对原单', 'Awaiting order check')}</button>`
          : !ready
            ? bound
              ? `<button type="button" class="q-btn q-btn-ghost q-btn-block" disabled>${L('新人白卡不足', 'More newbie cards needed')}</button>`
              : `<button type="button" class="q-btn q-btn-red q-btn-block" data-qc-find-materials="${r.from}" ${busyTier ? 'disabled' : ''}>${L(`去找 ${fromMeta.zh}`, `Find ${fromMeta.en}`)}</button>`
            : feeCheck.kind === 'unknown'
              ? `<button type="button" class="q-btn q-btn-red q-btn-block" id="qc-fusion-retry">${qIcon('refresh', 15)} ${L('重新读取', 'Reload balance')}</button>`
              : feeCheck.kind === 'insufficient'
                ? `<button type="button" class="q-btn q-btn-ghost q-btn-block" id="qc-fusion-fee-shortfall" disabled>${L(`A9 余额不足 · 还差 ${formatRoundA9(feeCheck.shortfallRaw)}`, `Insufficient A9 · Short ${formatRoundA9(feeCheck.shortfallRaw)}`)}</button>`
                : `<button type="button" class="q-btn q-btn-red q-btn-block" data-qc-fuse="${r.from}" data-qc-fuse-bound="${bound ? '1' : '0'}" ${busyTier ? 'disabled' : ''}>${busyTier === r.from ? L('核对中…', 'Reviewing…') : L('核对合成', 'Review fusion')}</button>`;

    const bd = r ? breakdownFor(r.from, bound) : null;
    const detailsOpen = Boolean(container.querySelector('#qc-forge-mat-details')?.open);

    container.innerHTML = `
      <div class="qc-panel qc-forge-v2" id="qc-fusion-panel">
        ${paymentReadFailed ? `<div class="q-notice red" role="status"><span class="q-grow">${L('个人付款记录读取失败。请核对原单后再操作。', 'Could not load payment records. Check existing orders before continuing.')}</span><button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-payments-retry">${L('重试读取', 'Retry')}</button></div>` : ''}
        ${pendingPayments.length > 0 ? `
          <div class="qc-forge-pending-list" id="qc-forge-pending-list">
            ${pendingPayments.map((payment) => `
              <div class="q-notice yellow">
                ${qIcon('clock', 16)}
                <div class="q-grow">
                  <b>${payment.kind === 'OFFICIAL_CAP'
                    ? L('官方购卡待核验', 'Official card purchase awaiting verification')
                    : L('合成付款单待核验', 'Fusion payment awaiting verification')}</b>
                  <div class="q-small">${escapeHtml(payment.tier || '')} · ${escapeHtml(formatRoundA9(payment.amountRaw))}</div>
                </div>
                <button type="button" class="q-btn q-btn-red q-btn-sm" data-qc-paid-reverify="${escapeHtml(payment.intentId)}" ${busyTier ? 'disabled' : ''}>${busyTier === 'payment-recovery' ? L('核验中…', 'Verifying…') : L('核验原单', 'Verify order')}</button>
              </div>
            `).join('')}
          </div>
        ` : ''}

        ${loadError ? `
          <div class="q-notice red" id="qc-fusion-load-error" style="margin-bottom:10px;">
            ${qIcon('info', 16)}
            <div class="q-grow">
              <div>${escapeHtml(loadError.reason)}</div>
              <div class="q-small" style="opacity:0.86;margin-top:2px;">${escapeHtml(loadError.nextStep)}</div>
            </div>
          </div>
        ` : ''}

        ${fuseBlock.blocked ? `
          <div class="q-notice yellow" id="qc-fusion-block-notice" style="margin-bottom:10px;">
            ${qIcon('info', 16)}
            <div class="q-grow">
              <div>${escapeHtml(fuseBlock.reason)}</div>
              <div class="q-small" style="opacity:0.86;margin-top:2px;">${escapeHtml(fuseBlock.nextStep)}</div>
            </div>
          </div>
        ` : ''}

        ${r ? `<div class="qc-forge-target-bar">
          <span class="qc-forge-target-lbl">${L('合成目标', 'Target')}</span>
          <div class="qc-forge-targets" role="tablist" aria-label="${L('选择合成成品', 'Select target card')}">
            ${recipes.map((recipe) => {
              const tMeta = QUEST_CARD_TIER_META[recipe.to];
              const isSelected = recipe.to === r.to;
              const count = recipe.from === 'T1' && selectedBound ? boundCount : recipe.have;
              const pillText = !inventoryKnown ? `—/${recipe.inputCount}` : (count >= recipe.inputCount ? L('可合成', 'Ready') : `${count}/${recipe.inputCount}`);
              return `
                <button type="button" class="qc-target-btn${isSelected ? ' is-active' : ''}" role="tab" aria-selected="${isSelected ? 'true' : 'false'}" data-qc-target="${recipe.to}" ${busyTier ? 'disabled' : ''}>
                  <img class="qc-target-thumb" data-qc-img="1" src="${escapeHtml(tMeta.artPath)}" alt="" loading="lazy" />
                  <span class="qc-target-copy">
                    <b>${escapeHtml(L(tMeta.zh, tMeta.en))}</b>
                    <small class="q-num">${escapeHtml(pillText)}</small>
                  </span>
                </button>
              `;
            }).join('')}
          </div>
        </div>

        <section class="qc-forge-workbench" data-qc-recipe="${r.from}" data-qc-target-tier="${r.to}">
          ${r.from === 'T1' ? `
            <div class="q-btn-row qc-forge-material-toggle" role="group" aria-label="${L('选择白卡材料类型', 'Choose white card material')}">
              <button type="button" class="q-btn ${bound ? 'q-btn-ghost' : 'q-btn-red'} q-btn-sm q-grow" data-qc-fusion-material="tradable" aria-pressed="${!bound}" ${busyTier ? 'disabled' : ''}>${L('可交易白卡', 'Tradable T1')}</button>
              <button type="button" class="q-btn ${bound ? 'q-btn-red' : 'q-btn-ghost'} q-btn-sm q-grow" data-qc-fusion-material="bound" aria-pressed="${bound}" ${busyTier ? 'disabled' : ''}>${L('新人绑定白卡', 'Bound newbie T1')}</button>
            </div>
          ` : ''}
          <div class="qc-forge-stage">
            <div class="qc-forge-mat-side">
              <div class="qc-mat-stack" aria-hidden="true">
                <div class="qc-mat-card is-back"><img data-qc-img="1" src="${escapeHtml(fromMeta.artPath)}" alt="" loading="lazy" /></div>
                <div class="qc-mat-card is-mid"><img data-qc-img="1" src="${escapeHtml(fromMeta.artPath)}" alt="" loading="lazy" /></div>
                <div class="qc-mat-card is-front"><img data-qc-img="1" src="${escapeHtml(fromMeta.artPath)}" alt="" loading="lazy" /></div>
              </div>
              <div class="qc-stage-caption">
                <b>${L(`消耗 ${required} 张`, `Consume ${required}`)}</b>
                <small>${required} × ${escapeHtml(L(fromMeta.zh, fromMeta.en))}</small>
              </div>
            </div>

            <div class="qc-forge-arrow" aria-hidden="true">→</div>

            <div class="qc-forge-result-side">
              ${renderQuestCardCover({ tier: toMeta.tier }, { large: true, showSerial: false })}
              <div class="qc-stage-caption is-result">
                <b>${L('获得 1 张', 'Receive 1')} · ${escapeHtml(L(toMeta.zh, toMeta.en))}</b>
                <small class="q-num">${L('入场额度', 'Entry quota')} ${escapeHtml(toMeta.faceA9)} A9</small>
                ${bound ? `<small>${L('绑定 · 不可寄售或继续合成', 'Bound · Cannot be listed or fused')}</small>` : ''}
              </div>
            </div>
          </div>

          <div class="qc-forge-mat-box">
            <div class="qc-forge-mat-head">
              <span>${L('我的合格材料', 'Eligible materials')}</span>
              <b class="q-num" id="qc-forge-eligible-count">${inventoryKnown ? have : '—'} / ${required} ${L('张', '')}</b>
            </div>
            <div class="qc-forge-progress" aria-hidden="true"><i style="width:${progress}%"></i></div>
            <div class="qc-forge-mat-sub">
              <span class="qc-forge-gap-txt">${escapeHtml(statusRightText)}</span>
            </div>
            <details class="qc-mat-details" id="qc-forge-mat-details" ${detailsOpen ? 'open' : ''}>
              <summary>${L('查看材料明细', 'Material details')}</summary>
              <div class="qc-mat-breakdown">
                <p class="q-small q-muted">${bound
                  ? L('只计可用且允许合成的新人绑定白卡。', 'Only owned, fusable bound newbie T1 cards count.')
                  : L('只计同档可用且允许合成的可交易卡。', 'Only owned, fusable tradable cards of the same tier count.')}</p>
                <dl class="qc-fee-list">
                  <div><dt>${L('合格可用', 'Eligible')}</dt><dd class="q-num">${inventoryKnown ? bd.eligible : '—'} ${L('张', '')}</dd></div>
                  ${bd.ineligible > 0 ? `<div><dt>${L('不符合当前配方', 'Ineligible for this recipe')}</dt><dd class="q-num">${bd.ineligible} ${L('张', '')}</dd></div>` : ''}
                  ${bd.listed > 0 ? `<div><dt>${L('已挂单（不可合成）', 'Listed (ineligible)')}</dt><dd class="q-num">${bd.listed} ${L('张', '')}</dd></div>` : ''}
                  ${bd.locked > 0 ? `<div><dt>${L('已锁定（不可合成）', 'Locked (ineligible)')}</dt><dd class="q-num">${bd.locked} ${L('张', '')}</dd></div>` : ''}
                </dl>
              </div>
            </details>
          </div>

          ${(() => {
            const supplyResolved = resolveSupplyTransparencyState(supply.state);
            const supplyData = supplyResolved.data;
            const targetFusionOut = Array.isArray(supplyData?.pools)
              ? (bound ? supplyData?.otherBound?.fusionMintedCount : supplyData.pools.find((pool) => pool.tier === r.to && pool.tradable)?.fusionMintedCount)
              : null;
            return `
          <section class="qc-forge-supply" id="qc-forge-supply" data-supply-state="${escapeHtml(supplyResolved.code)}">
            <div><span>${L('全站合成销毁材料卡', 'All-time materials burned by fusion')}</span><b>${supplyCount(supplyData?.conservation?.totalBurnedByFusionCards)}</b></div>
            <div><span>${L(`当前目标 ${r.to} 合成产出`, `Fusion outputs for ${r.to}`)}</span><b>${supplyCount(targetFusionOut)}</b></div>
            <div><span>${L('存证状态', 'Anchor status')}</span><b class="qc-supply-status is-${escapeHtml(supplyResolved.tone)}">${escapeHtml(supplyResolved.label)}</b>${supplyResolved.isDemo ? ` <span class="qc-demo-tag">${L('演示数据', 'Demo')}</span>` : ''}</div>
            <p>${L('10 合 1 销毁 10 张材料产 1 张成品，不占首批直发上限。', '10-to-1 burns 10 materials for 1 output; excluded from Batch 1 direct cap.')}</p>
            <div class="q-btn-row">
              ${supplyResolved.canRetry ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-fusion-supply-retry">${L('重试', 'Retry')}</button>` : ''}
              <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-fusion-supply-open">${L('查看账本', 'View ledger')} ›</button>
            </div>
          </section>`;
          })()}

          <div class="qc-forge-fees">
            <div class="qc-forge-fee-row"><span>${L('合成费', 'Fusion fee')}</span><b class="q-num">${escapeHtml(r.feeA9Text)} A9</b></div>
            <div class="qc-forge-fee-row"><span>${L('网络费用', 'Network fee')}</span><b class="q-num">${escapeHtml(networkFeeGram)} GRAM</b></div>
            ${!config.isDemo && ready && !feeCheck.ok ? `
              <div class="qc-forge-fee-row" id="qc-fusion-fee-status">
                <span>${L('A9 余额核验', 'A9 balance check')}</span>
                <b class="q-down q-num">${feeCheck.kind === 'unknown'
                  ? L('余额未知，请重新读取', 'Balance unknown — reload')
                  : L(`还差 ${formatRoundA9(feeCheck.shortfallRaw)}`, `Short ${formatRoundA9(feeCheck.shortfallRaw)}`)}</b>
              </div>
            ` : ''}
          </div>

          <div class="qc-forge-cta">
            ${primaryCtaHtml}
          </div>
        </section>` : `
          <div class="q-notice yellow">${qIcon('info', 16)} <span class="q-grow">${L('合成配方暂不可用。', 'Fusion recipes unavailable.')}</span><button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-fusion-retry">${L('重试读取', 'Retry')}</button></div>
        `}

        ${!config.isDemo && isCardFeatureEnabled('officialCapEnabled') ? ['T4', 'T5'].map((tier) => `
          <button type="button" class="q-btn q-btn-ghost q-btn-sm" style="margin-top:8px;" data-qc-official-cap="${tier}" ${needsWallet || !loaded || loadError || paymentReadFailed || busyTier ? 'disabled' : ''}>
            ${L('官方购卡', 'Official card purchase')} · ${tier}
          </button>
        `).join('') : ''}

        <details class="qc-forge-help" id="qc-fusion-t4-t5-lock" ${container.querySelector('#qc-fusion-t4-t5-lock')?.open ? 'open' : ''}>
          <summary>${qIcon('info', 15)} ${L('T4 / T5 怎么获得？', 'How to get T4 / T5?')}</summary>
          <p class="q-small q-muted">${L('可交易卡支持 T1–T5 合成、宝箱掉落与交易；新人绑定白卡仅合绑定 T2 用于冲关。', 'Tradable cards forge T1–T5 or drop from chests/trade; bound newbie T1 forges bound T2 for Quest.')}</p>
          <div class="q-btn-row" style="margin-top:8px;">
            <button type="button" class="q-btn q-btn-ghost q-btn-sm q-grow" id="qc-lock-goto-mall">${L('去宝箱商城', 'Chest Mall')}</button>
            <button type="button" class="q-btn q-btn-ghost q-btn-sm q-grow" id="qc-lock-goto-market">${L('看交易挂单', 'Browse Trade')}</button>
          </div>
        </details>
      </div>
    `;

    bindCardImageFallbacks(container);

    const supplyRetryBtn = container.querySelector('#qc-fusion-supply-retry');
    if (supplyRetryBtn) supplyRetryBtn.onclick = () => void supply.load({ repaint: true });
    const supplyButton = container.querySelector('#qc-fusion-supply-open');
    if (supplyButton) supplyButton.onclick = () => openQuestCardSupplySheet(supply.state, { onRetry: () => supply.load({ repaint: true }) });

    container.querySelectorAll('[data-qc-target]').forEach((btn) => {
      btn.onclick = () => {
        const next = btn.dataset.qcTarget;
        if (busyTier || !recipes.some((recipe) => recipe.to === next)) return;
        A9Haptic.light();
        selectedTarget = next;
        userPickedTarget = true;
        if (typeof onTargetChange === 'function') onTargetChange(next);
        paint();
      };
    });

    container.querySelectorAll('[data-qc-fusion-material]').forEach((btn) => {
      btn.onclick = () => {
        if (busyTier) return;
        userPickedTarget = true;
        selectedBound = btn.dataset.qcFusionMaterial === 'bound';
        paint();
      };
    });

    container.querySelectorAll('[data-qc-find-materials]').forEach((btn) => {
      btn.onclick = () => {
        const tier = btn.dataset.qcFindMaterials;
        if (!tier) return;
        A9Haptic.light();
        if (typeof onFindMaterials === 'function') {
          onFindMaterials(tier, activeRecipe.to);
        } else if (typeof onGoMarket === 'function') {
          onGoMarket(tier);
        } else if (typeof navigate === 'function') {
          navigate(`/market?tab=cards&tier=${encodeURIComponent(tier)}`);
        }
      };
    });

    container.querySelectorAll('[data-qc-official-cap]').forEach((button) => {
      button.onclick = async () => {
        if (busyTier) return;
        if (pendingTxManager.isLocked('official_cap')) {
          showToast(L('当前已有链上交易确认中，请勿重复签名', 'Another on-chain transaction is confirming; do not sign again'), 'amber');
          return;
        }
        const tier = button.dataset.qcOfficialCap;
        busyTier = tier;
        paint();
        let startedTrack = false;
        try {
          const wallet = store.state.user.address || null;
          const portfolio = await fetchUserPortfolio(wallet, { fresh: true });
          if (!portfolio?.jettonWallet) throw new Error(L('A9 钱包状态不可用', 'A9 wallet unavailable'));
          const payment = await createCardPaymentIntent({ kind: 'OFFICIAL_CAP', tier, walletAddress: wallet });
          const accepted = await tonConnect.confirmBeforeSign({
            title: L('确认官方购卡', 'Confirm official card purchase'),
            targetAddress: payment.recipient,
            principalText: `${formatRoundA9(payment.amountRaw)}`,
            gasText: `${networkFeeGram} GRAM`,
            memo: payment.memo,
            note: L('该卡绑定账户。', 'This card is bound to your account.'),
          });
          if (!accepted) return;
          const walletResult = await tonConnect.sendA9OfficialCapTransfer({
            userJettonWallet: portfolio.jettonWallet,
            teamWallet: payment.recipient,
            amountA9Raw: payment.amountRaw,
            memo: payment.memo,
            expiresAt: payment.expiresAt,
            userAddress: wallet,
          });
          startedTrack = true;
          pendingTxManager.start({ txId: walletResult?.pendingTxId,
            kind: 'official_cap',
            title: L(`官方封顶购卡 · ${tier}`, `Official Cap Card · ${tier}`),
            titleEn: `Official Cap Card · ${tier}`,
            amountText: formatRoundA9(payment.amountRaw),
            explorerAddress: payment.recipient,
            refId: payment.intentId,
            targetRoute: '#/market?tab=fuse',
            maxAttempts: 12,
          });
          await retryOnchainPending(() => confirmCardPaymentIntent(payment.intentId, wallet));
          pendingTxManager.clear();
          showToast(L('付款已核验', 'Payment verified'));
        } catch (error) {
          if (startedTrack && isOnchainVerificationPending(error)) {
            pendingTxManager.setStatus('timeout', {
              detail: '官方封顶购卡已提交，请点击「核验原单」继续核验，切勿重复付款。',
              detailEn: 'Official cap payment submitted; tap Verify Order later without paying again.',
            });
          } else if (startedTrack) {
            pendingTxManager.clear();
          }
          showToast(error.message, 'error');
        } finally {
          busyTier = null;
          await load();
        }
      };
    });

    container.querySelectorAll('[data-qc-paid-reverify]').forEach((button) => {
      button.onclick = async () => {
        if (busyTier) return;
        const intentId = button.dataset.qcPaidReverify;
        busyTier = 'payment-recovery';
        paint();
        try {
          const res = await confirmCardPaymentIntent(intentId, store.state.user.address || null);
          clearPendingTxIfRef(intentId);
          A9Haptic.success();
          showToast(L('原单已核验完成，成品已发至金库', 'Order verified; card delivered to Vault'));
          await load();
          if (res?.outputCard) {
            const srcTier = QUEST_CARD_TIERS_LIST.find((tier) => QUEST_CARD_TIER_META[tier].fusableTo === res.outputCard.tier);
            if (srcTier) {
              const rem = (mine?.cards || []).filter((card) => isFusionMaterial(card, srcTier, res.outputCard.tradable === false)).length;
              openFusionResultSheet({ fromTier: srcTier, outputCard: res.outputCard, remainingEligible: rem });
            }
          }
        } catch (error) {
          showToast(error.message, 'error');
          await load();
        } finally {
          busyTier = null;
          paint();
        }
      };
    });

    const walletButton = container.querySelector('[data-qc-wallet]');
    if (walletButton) walletButton.onclick = () => tonConnect.openConnectModal();
    const paymentRetry = container.querySelector('#qc-payments-retry');
    if (paymentRetry) paymentRetry.onclick = () => void load();
    const fusionRetryBtn = container.querySelector('#qc-fusion-retry');
    if (fusionRetryBtn) fusionRetryBtn.onclick = () => {
      fusionRetryBtn.disabled = true;
      fusionRetryBtn.textContent = L('读取中…', 'Loading…');
      if (!r) window.dispatchEvent(new CustomEvent('a9:force-sync'));
      void load();
    };

    const mallBtn = container.querySelector('#qc-lock-goto-mall');
    if (mallBtn && typeof onGoMall === 'function') mallBtn.onclick = onGoMall;
    const mktBtn = container.querySelector('#qc-lock-goto-market');
    if (mktBtn && typeof onGoMarket === 'function') mktBtn.onclick = () => onGoMarket('T4');

    const runFusion = async (recipe, candidates) => {
      if (busyTier || !isCardFeatureEnabled('fuseEnabled')) return;
      if (!config.isDemo && pendingTxManager.isLocked('fusion')) {
        showToast(L('当前已有链上交易确认中，请勿重复签名', 'Another on-chain transaction is confirming; do not sign again'), 'amber');
        return;
      }
      const { from, to, inputCount, feeA9Raw: feeRaw } = recipe;
      const wallet = store.state.user.address || null;
      busyTier = from;
      paint();
      let startedFusionTx = false;
      try {
        let paymentIntent = null;
        if (!config.isDemo) {
          const teamWalletAddr = resolveTeamWalletAddress();
          if (!teamWalletAddr) {
            throw new Error(L('团队收款钱包未配置，暂不可执行合成', 'Team wallet not configured; fusion unavailable'));
          }
          const readFundingWallet = async () => {
            if (!wallet || store.state.user.address !== wallet) {
              throw new Error(L('钱包已变更，请重新核对合成', 'Wallet changed. Review the fusion again.'));
            }
            const portfolio = await fetchUserPortfolio(wallet, { fresh: true });
            if (store.state.user.address !== wallet) {
              throw new Error(L('钱包已变更，请重新核对合成', 'Wallet changed. Review the fusion again.'));
            }
            livePortfolio = portfolio || null;
            const check = evaluateFusionFeeBalance(portfolio, feeRaw);
            if (!check.ok) {
              showToast(check.kind === 'unknown'
                ? L('当前 A9 余额未知，请重新读取后再试', 'A9 balance unknown; reload and try again')
                : L(`A9 余额不足，还差 ${formatRoundA9(check.shortfallRaw)}`, `Insufficient A9 balance; short ${formatRoundA9(check.shortfallRaw)}`), 'amber');
              return null;
            }
            if (!portfolio.jettonWallet || !feeRaw) {
              throw new Error(L('缺少 A9 JettonWallet 或合成费配置，请刷新后重试', 'Missing A9 JettonWallet or fusion fee config'));
            }
            return portfolio.jettonWallet;
          };
          if (!await readFundingWallet()) return;
          const accepted = await tonConnect.confirmBeforeSign({
            title: L(`确认 ${from}→${to} 合成费（${inputCount} 合 1）`, `Confirm ${from}→${to} fusion fee (${inputCount}-to-1)`),
            contractLabel: L('团队钱包 TeamWallet', 'Team wallet'),
            targetAddress: teamWalletAddr,
            principalText: `${formatRoundA9(feeRaw)}`,
            gasText: L(`${networkFeeGram} GRAM 预附 · 钱包发起费另计`, `${networkFeeGram} GRAM attached · wallet sending fee separate`),
            totalText: `${formatRoundA9(feeRaw)} + ${networkFeeGram} GRAM`,
            note: recipe.bound
              ? L('合成费全额归团队钱包，成品为绑定 T2，仅可用于冲关。', 'The full fee goes to the team wallet. The bound T2 can be used for Quest entry.')
              : L('合成费全额归团队钱包，成品提高单槽入场额度。', 'The full fee goes to the team wallet. The new card increases single-slot entry quota.'),
            confirmText: L('确认并唤起钱包签名', 'Confirm & Sign in Wallet'),
          });
          if (!accepted) {
            showToast(L('已取消合成签名，可继续调整', 'Fusion signature cancelled'), 'amber');
            return;
          }
          const userJettonWallet = await readFundingWallet();
          if (!userJettonWallet) return;
          paymentIntent = await createCardPaymentIntent({ kind: 'FUSE', cardIds: candidates, walletAddress: wallet });
          if (paymentIntent?.recipient !== teamWalletAddr || paymentIntent?.amountRaw !== feeRaw ||
              paymentIntent.tier !== from || paymentIntent.requiredCount !== inputCount || !['v2', 'v3'].includes(paymentIntent.recipeVersion)) {
            throw new Error(L('付款信息已更新，请核对原单', 'Payment terms changed. Review the existing order.'));
          }
          const walletResult = await tonConnect.sendA9FusionFeeTransfer({
            userJettonWallet,
            teamWallet: teamWalletAddr,
            fusionFeeA9Raw: feeRaw,
            memo: paymentIntent.memo,
            expiresAt: paymentIntent.expiresAt,
            userAddress: wallet,
          });
          startedFusionTx = true;
          pendingTxManager.start({ txId: walletResult?.pendingTxId,
            kind: 'fusion',
            title: L(`${from}→${to} 冲关卡合成确认`, `${from}->${to} Fusion`),
            titleEn: `${from}->${to} Fusion`,
            amountText: formatRoundA9(feeRaw),
            explorerAddress: teamWalletAddr,
            refId: paymentIntent.intentId,
            targetRoute: '#/market?tab=fuse',
            maxAttempts: 12,
          });
        }
        const res = await retryOnchainPending(
          () => paymentIntent
            ? confirmCardPaymentIntent(paymentIntent.intentId, wallet)
            : fuseQuestCards({ cardIds: candidates }),
          { onPending: (n, max) => showToast(L(`链上确认中…（${n}/${max}）`, `Confirming on-chain... (${n}/${max})`), 'info') },
        );
        if (startedFusionTx) pendingTxManager.clear();
        if (!res?.outputCard || res.outputCard.tier !== to) {
          throw new Error(L('成品状态待核验，请刷新后查看金库。', 'The result is pending verification. Refresh and check Vault.'));
        }
        A9Haptic.success();
        await load();
        const remainingEligible = (mine?.cards || []).filter((card) => isFusionMaterial(card, from, recipe.bound)).length;
        openFusionResultSheet({
          fromTier: from,
          outputCard: res.outputCard,
          remainingEligible,
        });
      } catch (e) {
        A9Haptic.error();
        if (startedFusionTx && isOnchainVerificationPending(e)) {
          pendingTxManager.setStatus('timeout', {
            detail: '合成手续费已提交，请回到合成台点击「核验原单」，切勿重复付款。',
            detailEn: 'Fusion fee submitted; return to the Forge and tap Verify Order without paying again.',
          });
        } else if (startedFusionTx) {
          pendingTxManager.clear();
        }
        showToast(isOnchainVerificationPending(e)
          ? L('支付已提交，请回到合成台点击「核验原单」；切勿重复签名。', 'Payment submitted. Return to the Forge and tap Verify Order; do not sign again.')
          : (e?.message || L('合成失败，请重试', 'Fusion failed')), isOnchainVerificationPending(e) ? 'amber' : 'error');
        await load();
      } finally {
        busyTier = null;
        paint();
      }
    };

    const openFusionConfirm = (recipe, candidates, totalEligible) => {
      const { from, to, inputCount } = recipe;
      const fromMeta = QUEST_CARD_TIER_META[from];
      const toMeta = QUEST_CARD_TIER_META[to];
      const inputQuotaRaw = BigInt(fromMeta.faceRaw) * BigInt(inputCount);
      const remainingAfter = totalEligible - inputCount;
      const modeLabel = config.isDemo ? L('演示模式', 'Demo') : L('链上实盘', 'Live');
      openQuestSheet(
        L('核对合成', 'Review Fusion'),
        `
          <div class="qc-fuse-confirm-v2">
            <div class="qc-fuse-confirm-head">
              ${renderQuestCardCover({ tier: toMeta.tier }, { large: true, showSerial: false })}
              <div class="qc-fuse-confirm-copy">
                <span class="q-chip ${config.isDemo ? 'q-chip-yellow' : 'q-chip-red'}">${escapeHtml(modeLabel)}</span>
                <b>${L(`${inputCount} 张 ${fromMeta.zh} → 1 张 ${toMeta.zh}`, `${inputCount} × ${fromMeta.en} → 1 × ${toMeta.en}`)}</b>
                <div class="q-small q-muted">${L(`本次消耗 ${inputCount} 张，剩余 ${remainingAfter} 张合格 ${fromMeta.zh}`, `Consumes ${inputCount}, leaving ${remainingAfter} eligible ${fromMeta.en}`)}</div>
              </div>
            </div>

            <div class="qc-fuse-io-grid">
              <div class="qc-fuse-io-box">
                <small>${L('投入材料', 'Input')}</small>
                <b>${inputCount} × ${escapeHtml(L(fromMeta.zh, fromMeta.en))}</b>
                <span class="q-num">${L('合计入场额度', 'Combined quota')} ${escapeHtml(formatRoundA9(inputQuotaRaw.toString()))}</span>
              </div>
              <div class="qc-fuse-io-box is-output">
                <small>${L('获得成品', 'Output')}</small>
                <b>1 × ${escapeHtml(L(toMeta.zh, toMeta.en))}</b>
                <span class="q-num">${L('单槽入场额度', 'Single-slot quota')} ${escapeHtml(toMeta.faceA9)} A9</span>
              </div>
            </div>
            <div class="qc-fuse-quota-note">${L('合成升级的是单张卡槽可承载的入场额度。', 'Fusion increases the entry quota of a single slot.')} ${recipe.bound
              ? L('成品为绑定 T2，可用于冲关，无法寄售或继续合成。', 'The bound T2 can be used for Quest entry and cannot be listed or fused.')
              : L('可交易成品存入金库。', 'Your tradable card goes to Vault.')}</div>

            <dl class="qc-fee-list">
              <div><dt>${L('合成材料', 'Materials')}</dt><dd class="q-num">${inputCount} × ${escapeHtml(fromMeta.tier)}</dd></div>
              <div><dt>${L('合成后剩余', 'Remaining after')}</dt><dd class="q-num">${remainingAfter} × ${escapeHtml(fromMeta.tier)}</dd></div>
              <div><dt>${L('合成费', 'Fusion fee')}</dt><dd class="q-num">${escapeHtml(recipe.feeA9Text)} A9</dd></div>
              <div><dt>${L('网络费', 'Network fee')}</dt><dd class="q-num">${escapeHtml(networkFeeGram)} GRAM</dd></div>
            </dl>
          </div>
        `,
        {
          wide: true,
          footHtml: `<button type="button" class="q-btn q-btn-red q-btn-block" id="qc-fuse-final">${config.isDemo ? L('确认合成（演示）', 'Confirm Fusion (Demo)') : L('确认合成并唤起钱包', 'Confirm & Sign in Wallet')}</button>`,
        },
      );
      const modalRoot = typeof document !== 'undefined' ? document.getElementById('modal-root') : null;
      if (modalRoot) bindCardImageFallbacks(modalRoot);
      const finalBtn = typeof document !== 'undefined' ? document.getElementById('qc-fuse-final') : null;
      if (finalBtn) finalBtn.onclick = () => {
        closeModal();
        void runFusion(recipe, candidates);
      };
    };

    container.querySelectorAll('[data-qc-fuse]').forEach((btn) => {
      btn.onclick = () => {
        if (!r || busyTier || !canFuse) return;
        A9Haptic.light();
        const stillEligible = (mine?.cards || []).filter((card) => isFusionMaterial(card, r.from, r.bound));
        if (stillEligible.length < r.inputCount) {
          showToast(L('合格材料已变化，请先刷新库存', 'Eligible materials changed; refresh inventory'), 'amber');
          return;
        }
        userPickedTarget = true;
        openFusionConfirm(r, stillEligible.slice(0, r.inputCount).map((c) => c.cardId), stillEligible.length);
      };
    });
  };

  paint();
  void load();
}

/** 5. 金库 Tab 内的「我的冲关卡」资产管理区块（支持按档位筛选、本轮槽位概览、携带 cardId 直达选卡参赛、查看记录与明确错误/开关原因） */
export function mountVaultQuestCardsSection(container, { navigate = null } = {}) {
  if (!container) return;
  let mine = null;
  let loaded = false;
  let loadError = null;
  let selectedTier = null;
  let expandedAll = false;
  const expandedVaultGroups = new Set();

  const paint = () => {
    if (!container.isConnected) return;
    if (!config.isDemo && !hasWalletSession()) {
      container.innerHTML = `<h3>${L('我的冲关卡', 'My Quest Cards')}</h3><p class="q-small q-muted">${L('连接并验证钱包后，即可查看冲关卡。', 'Connect and verify your wallet to view your cards.')}</p><button type="button" class="q-btn q-btn-ghost" id="qc-connect-wallet">${L('连接钱包', 'Connect wallet')}</button>`;
      const connect = container.querySelector('#qc-connect-wallet');
      if (connect) connect.onclick = () => tonConnect.openConnectModal();
      return;
    }
    const cards = mine?.cards || [];
    const owned = cards.filter((c) => c.status === 'OWNED');
    const inventory = groupQuestCardInventory(cards, { tierFilter: selectedTier }).groups;
    const visibleOwned = expandedAll ? inventory : inventory.slice(0, 6);
    const listed = cards.filter((c) => c.status === 'LISTED');
    const summary = mine?.summaryByTier || {};
    const canSell = isCardFeatureEnabled('marketEnabled');
    const sellBlock = !config.isDemo && !canSell ? describeCardBlockReason('marketEnabled') : { blocked: false };
    const roundId = store.state.round?.currentRound ?? null;
    const roundUsage = computeRoundSlotUsage(mine, roundId);

    container.innerHTML = `
      <div class="q-card-h">
        <h3>${qIcon('bolt', 18)} ${L('我的冲关卡', 'My Quest Cards')}</h3>
        <span class="q-chip q-num">${!loaded ? L('读取中…', 'Loading…') : loadError ? L('读取失败', 'Error') : `${owned.length} ${L('张可用', 'Owned')}`}</span>
      </div>
      ${loaded && !loadError ? `
        <div class="q-row q-between q-small q-muted" style="margin:-4px 0 8px;flex-wrap:wrap;gap:6px;">
          <span>${L(`本轮卡槽：已用 ${roundUsage.usedSlots}/${roundUsage.maxSlots} · 剩余 ${roundUsage.remainingSlots}`, `Round slots: ${roundUsage.usedSlots}/${roundUsage.maxSlots} used · ${roundUsage.remainingSlots} left`)}</span>
          <a href="#/records" class="qc-market-link" id="qc-vault-goto-records">${L('查看记录 ›', 'View Records ›')}</a>
        </div>
      ` : ''}
      ${!loaded ? `<div class="q-small q-muted">${L('读取冲关卡中…', 'Loading Quest Cards…')}</div>`
        : loadError ? `
          <div class="q-notice red" id="qc-vault-load-error">
            ${qIcon('info', 16)}
            <div class="q-grow">
              <div>${escapeHtml(loadError.reason)}</div>
              <div class="q-small" style="opacity:0.86;margin-top:2px;">${escapeHtml(loadError.nextStep)}</div>
            </div>
            <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-vault-retry">${L('重试读取', 'Retry')}</button>
          </div>
        `
        : cards.length === 0 ? `
          <div class="q-small q-muted" style="margin-bottom:8px;">${L('暂无冲关卡。新人可免费领 20 张 T1（每张 100 A9 额度，每轮限 1 张，需自备 A9 与 GRAM）。', 'No cards yet. Claim 20 free T1 (100 A9 quota each, max 1/round; bring A9 & GRAM).')}</div>
          <div class="q-btn-row">
            <button type="button" class="q-btn q-btn-red q-btn-sm q-grow" id="qc-vault-claim-nb">${L('领 20 张新人卡', 'Claim 20 Free')}</button>
            <a class="q-btn q-btn-ghost q-btn-sm q-grow" href="#/market?tab=cards">${L('逛冲关卡交易', 'Quest Card Trade')}</a>
          </div>
        ` : `
          <div class="q-small q-muted" style="margin-bottom:8px;">${L('冲关卡仅定入场额度，参赛需自备等额 A9 与 GRAM。', 'Cards set entry quota only; bring matching A9 & GRAM.')}</div>
          <div class="qc-summary-row">
            <button type="button" class="qc-sum-pill ${!selectedTier ? 'is-active' : ''}" data-qc-vault-tier="">${L('全部', 'All')} <b>${owned.length}</b></button>
            ${QUEST_CARD_TIERS_LIST.map((t) => `<button type="button" class="qc-sum-pill ${QUEST_CARD_TIER_META[t].cls}${selectedTier === t ? ' is-active' : ''}" data-qc-vault-tier="${t}">${t} <b>${summary[t]?.owned || 0}</b></button>`).join('')}
          </div>
          <div class="qc-vault-list">
            ${inventory.length === 0 ? `<p class="q-small q-muted" role="status">${selectedTier ? L(`暂无 ${selectedTier} 冲关卡`, `No ${selectedTier} Quest Cards`) : L('暂无可用冲关卡', 'No available Quest Cards')}</p>` : ''}
            ${visibleOwned.map((g) => {
              const c = g.cards[0];
              const expanded = expandedVaultGroups.has(g.key);
              const rareToggle = g.isRare && g.cards.length > 1
                ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm" data-qc-vault-expand="${escapeHtml(g.key)}" aria-expanded="${expanded}">${expanded ? L('收起编号', 'Hide serials') : L(`展开 ${g.cards.length} 个编号`, `Show ${g.cards.length} serials`)}</button>`
                : '';
              const serials = expanded ? `<div class="qc-serial-list">${g.cards.map((item) => `<span class="q-num">${escapeHtml(formatSerial(item.serialNo))}</span>`).join('')}</div>` : '';
              const stakeDisabled = !roundUsage.remainingSlots || (g.sourceKind === 'NEWBIE_FREE' && roundUsage.newbieUsedInRound) || !g.canStake;
              return `
              <div class="qc-vault-row qc-group-row" data-qc-group-key="${escapeHtml(g.key)}">
                <div>
                  ${renderQuestCardPill(c, { compact: true })}
                  <small class="q-small q-muted">${escapeHtml(g.sourceLabel)} · ${L('可操作', 'Operable')} <b class="q-num">${g.operableCount}</b> / ${g.count}</small>
                  ${serials}
                </div>
                <div class="qc-vault-acts">
                  ${rareToggle}
                  <button type="button" class="q-btn q-btn-red q-btn-sm" data-qc-go-stake="${escapeHtml(c.cardId)}" ${stakeDisabled ? 'disabled' : ''}>${!roundUsage.remainingSlots ? L('本轮已参与 · 每轮限一次', 'Entered · Once per round') : g.sourceKind === 'NEWBIE_FREE' && roundUsage.newbieUsedInRound ? L('本轮已用新人卡', 'Newbie limit reached') : L('选入本轮', 'Use in Stage')}</button>
                  ${g.canList ? `<button type="button" class="q-btn q-btn-outline-red q-btn-sm" data-qc-sell="${escapeHtml(c.cardId)}" ${!canSell ? 'disabled' : ''}>${L('寄售 1 张', 'List 1')}</button>` : `<span class="qc-stamp">${L('非卖', 'BOUND')}</span>`}
                </div>
              </div>`;
            }).join('')}
          </div>
          ${inventory.length > 6 ? `
            <div style="margin-top:8px;text-align:center;">
              <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-vault-toggle-all">
                ${expandedAll ? L('收起列表', 'Show less') : L(`展开全部 ${inventory.length} 组`, `Show all ${inventory.length} groups`)}
              </button>
            </div>
          ` : ''}
          ${sellBlock.blocked ? `<div class="q-small q-muted" id="qc-vault-sell-reason" style="margin-top:8px;">${escapeHtml(sellBlock.reason)}</div>` : ''}
          ${listed.length > 0 ? `<div class="q-small q-muted" style="margin-top:8px;">${L(`当前有 ${listed.length} 张正在冲关卡交易寄售中`, `${listed.length} Quest Card(s) listed on Quest Card Trade`)} · <a href="#/market?tab=cards">${L('查看挂单 ›', 'View listings ›')}</a></div>` : ''}
        `}
    `;

    bindCardImageFallbacks(container);

    const retryBtn = container.querySelector('#qc-vault-retry');
    if (retryBtn) retryBtn.onclick = () => void load();

    const recordsLink = container.querySelector('#qc-vault-goto-records');
    if (recordsLink && typeof navigate === 'function') {
      recordsLink.onclick = (e) => {
        e.preventDefault();
        navigate('/records');
      };
    }

    const nbBtn = container.querySelector('#qc-vault-claim-nb');
    if (nbBtn) {
      nbBtn.onclick = async () => {
        try {
          await claimNewbieQuestCards();
          A9Haptic.success();
          showToast(L('已领取 20 张 T1 新人冲关卡（每张 100 A9 入场额度，参赛需自备 A9 和 GRAM）', 'Claimed 20 free T1 Quest Cards (100 A9 entry quota each; bring own A9 & GRAM)'));
          await load();
        } catch (e) {
          showToast(e?.message || L('领取失败', 'Claim failed'), 'error');
        }
      };
    }
    container.querySelectorAll('[data-qc-vault-expand]').forEach((b) => {
      b.onclick = () => {
        const key = b.dataset.qcVaultExpand;
        if (!key) return;
        A9Haptic.light();
        if (expandedVaultGroups.has(key)) expandedVaultGroups.delete(key);
        else expandedVaultGroups.add(key);
        paint();
      };
    });
    container.querySelectorAll('[data-qc-vault-tier]').forEach((b) => {
      b.onclick = () => {
        selectedTier = b.dataset.qcVaultTier || null;
        expandedAll = false;
        paint();
      };
    });
    const toggleBtn = container.querySelector('#qc-vault-toggle-all');
    if (toggleBtn) toggleBtn.onclick = () => { expandedAll = !expandedAll; paint(); };
    container.querySelectorAll('[data-qc-go-stake]').forEach((b) => {
      b.onclick = () => {
        const cardId = b.dataset.qcGoStake || '';
        const target = cardId ? `/round?action=stake&cardId=${encodeURIComponent(cardId)}` : '/round?action=stake';
        if (typeof navigate === 'function') navigate(target);
        else if (typeof window !== 'undefined') window.location.hash = `#${target}`;
      };
    });
    container.querySelectorAll('[data-qc-sell]').forEach((b) => {
      b.onclick = () => {
        const hit = owned.find((c) => c.cardId === b.dataset.qcSell);
        if (hit) openListPriceSheetFromVault(hit);
      };
    });
  };

  const openListPriceSheetFromVault = (card) => {
    const serialSuffix = hasRealSerial(card) ? ` ${formatSerial(card.serialNo)}` : '';
    openPriceSheet({
      title: L(`寄售 1 张 · ${QUEST_CARD_TIER_META[card.tier]?.zh || card.tier}${serialSuffix}`, `List 1 card · ${QUEST_CARD_TIER_META[card.tier]?.en || card.tier}${serialSuffix}`),
      submitText: L('确认寄售这 1 张', 'List this 1 card'),
      busyText: L('重新核验中…', 'Re-checking…'),
      initialAskA9: '1',
      floorA9Raw: null,
      card,
      quantityLabel: L('本次寄售 1 张', 'Listing 1 card'),
      verifyBeforeSubmit: async () => {
        const fresh = await fetchMyQuestCards();
        const hit = (fresh?.cards || []).find((c) => c.cardId === card.cardId);
        if (!hit || String(hit.status || '').toUpperCase() !== 'OWNED' || hit.tradable === false) {
          throw new Error(L('这张卡已寄售、锁定或核销，已取消本次提交。', 'This card is listed, locked, or consumed; submission cancelled.'));
        }
      },
      onSubmit: async (askA9Raw) => {
        await createQuestCardListing({ cardId: card.cardId, askA9Raw, walletAddress: store.state.user.address || null });
        A9Haptic.success();
        showToast(L('已上架冲关卡交易', 'Listed on Quest Card Trade'));
        await load();
      },
    });
  };

  const load = async () => {
    if (!config.isDemo && !hasWalletSession()) return;
    loadError = null;
    try {
      mine = await fetchMyQuestCards();
    } catch (e) {
      mine = null;
      loadError = describeCardLoadError(e);
    } finally {
      loaded = true;
      paint();
    }
  };

  paint();
  void load();
}
