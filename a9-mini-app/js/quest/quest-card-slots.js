/**
 * A9 冲关首屏轻量冲关卡槽与新人领卡横幅模块。
 * 从 quest-cards-ui.js 抽离仅属于冲关首屏（#/round）的 7 个导出符号及其纯辅助闭包，
 * 严禁导入市场、交易、合成、宝箱剧场或二维码模块，保证 /round 首屏按需加载。
 */

import { config } from '../config.js';
import { store } from '../store.js';
import { A9Haptic } from '../tma.js';
import { escapeHtml, showToast, closeModal } from '../components.js';
import { L } from '../i18n.js';
import { LIVE_READONLY_REASON } from '../tonconnect.js';
import {
  formatRoundA9,
  fetchMyQuestCards,
  claimNewbieQuestCards,
  verifyQuestCardStakeIntent,
  cancelQuestCardStakeIntent,
} from '../data.js';
import { qIcon } from './quest-ui.js';
import { renderOnboardingBanner } from './onboarding.js';
import { chooseQuestCardsForStake, chooseQuestCardForPreset } from './home-guidance.js';

export const QUEST_CARD_TIER_META = Object.freeze({
  T1: { tier: 'T1', zh: 'T1 白卡', en: 'T1 White', faceA9: '100', faceRaw: '100000000000', cls: 'qc-t1', fusableTo: 'T2', fuseCount: 10, fuseFeeA9: '5', fuseRaw: '5000000000', artPath: 'assets/quest-cards/t1-white.jpg' },
  T2: { tier: 'T2', zh: 'T2 红卡', en: 'T2 Red', faceA9: '1,000', faceRaw: '1000000000000', cls: 'qc-t2', fusableTo: 'T3', fuseCount: 10, fuseFeeA9: '20', fuseRaw: '20000000000', artPath: 'assets/quest-cards/t2-red.jpg' },
  T3: { tier: 'T3', zh: 'T3 石墨黑卡', en: 'T3 Graphite', faceA9: '10,000', faceRaw: '10000000000000', cls: 'qc-t3', fusableTo: 'T4', fuseCount: 10, fuseFeeA9: '200', fuseRaw: '200000000000', artPath: 'assets/quest-cards/t3-graphite.jpg' },
  T4: { tier: 'T4', zh: 'T4 熔金卡', en: 'T4 Molten Gold', faceA9: '100,000', faceRaw: '100000000000000', cls: 'qc-t4', fusableTo: 'T5', fuseCount: 10, fuseFeeA9: '1,000', fuseRaw: '1000000000000', artPath: 'assets/quest-cards/t4-gold.jpg' },
  T5: { tier: 'T5', zh: 'T5 幻彩透明卡', en: 'T5 Phantom Clear', faceA9: '1,000,000', faceRaw: '1000000000000000', cls: 'qc-t5', fusableTo: null, fuseCount: null, fuseFeeA9: null, fuseRaw: null, artPath: 'assets/quest-cards/t5-phantom.jpg' },
});

export const QUEST_CARD_TIERS_LIST = Object.freeze(['T1', 'T2', 'T3', 'T4', 'T5']);

export function isFusionMaterial(card, tier, bound) {
  if (card?.tier !== tier || card.status !== 'OWNED' || card.fusable !== true) return false;
  return bound
    ? tier === 'T1' && card.tradable === false && card.sourceKind === 'NEWBIE_FREE'
    : card.tradable === true;
}

// 仅用于 Demo 演示兜底；Live 模式强制读取服务端 /api/config 或市场接口返回的 teamWalletAddress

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

export function bindCardImageFallbacks(rootEl) {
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
export function hasRealSerial(cardOrNo) {
  const val = (cardOrNo && typeof cardOrNo === 'object') ? cardOrNo.serialNo : cardOrNo;
  return val !== null && val !== undefined && val !== '';
}

/** 唯一编号固定 4 位展示；仅在有真实编号时使用。 */
export function formatSerial(serialNo) {
  if (!hasRealSerial(serialNo)) return '';
  const n = Number(serialNo);
  return `#${Number.isFinite(n) ? String(n).padStart(4, '0') : String(serialNo)}`;
}

/** 按服务端 feeBps 动态拆分（支持 400=4% 常规费率 与 200=2% 折扣券费率）。 */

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
          const kindLabel = isNewbie ? L('新人 · 每轮限 1 张', 'Newbie · 1 per round') : !g.tradable ? L('绑定', 'Bound') : '';
          const expanded = expandedStakeGroups.has(g.key);
          const expandBtn = g.isRare && g.cards.length > 1
            ? `<button type="button" class="q-btn q-btn-ghost q-btn-sm" data-qc-stake-expand="${escapeHtml(g.key)}" aria-expanded="${expanded}">${expanded ? L('收起编号', 'Hide serials') : L(`${g.cards.length} 个编号`, `${g.cards.length} serials`)}</button>`
            : '';
          const serials = expanded ? `<div class="qc-serial-list">${g.cards.map((c) => `<span class="q-num">${escapeHtml(formatSerial(c.serialNo))}</span>`).join('')}</div>` : '';
          const canAdd = loaded && !loadError && remaining > 0 && inserted.length < roundUsage.remainingSlots;
          const canRemove = selected > 0;
          return `
            <div class="qc-stepper-row${selected ? ' is-selected' : ''}" data-qc-group-key="${escapeHtml(g.key)}">
              <div class="qc-hand-art ${meta.cls}" aria-hidden="true">
                <span>${meta.tier}</span>
                <img data-qc-img="1" src="${escapeHtml(meta.artPath)}" alt="" width="48" height="64" />
              </div>
              <div class="qc-stepper-copy">
                <b>${escapeHtml(L(meta.zh, meta.en))}</b>
                <span class="qc-hand-face q-num">${meta.faceA9} A9</span>
                <small>${L(`可选 ${remaining} 张`, `${remaining} available`)}${kindLabel ? ` · ${kindLabel}` : ''}</small>
              </div>
              <div class="qc-stepper-actions">
                <button type="button" class="q-stepper-btn" data-qc-step-minus="${escapeHtml(g.key)}" aria-label="${escapeHtml(L(`减少 ${meta.zh} ${kindLabel}`, `Remove ${meta.en} ${kindLabel}`))}" ${canRemove ? '' : 'disabled'}>−</button>
                <span class="q-stepper-count q-num" aria-label="${L(`已选 ${selected} 张`, `${selected} selected`)}">${selected}</span>
                <button type="button" class="q-stepper-btn is-add" data-qc-step-plus="${escapeHtml(g.key)}" aria-label="${escapeHtml(L(`增加 ${meta.zh} ${kindLabel}`, `Add ${meta.en} ${kindLabel}`))}" ${canAdd ? '' : 'disabled'}>+</button>
              </div>
              ${g.isRare ? `<div class="qc-hand-serials">${expandBtn || escapeHtml(formatSerial(g.cards[0]?.serialNo))}${serials}</div>` : ''}
            </div>`;
        }).join('')}
      </div>
    `;
    let slotStatus = L(`已选 ${inserted.length}/${roundUsage.remainingSlots}`, `${inserted.length}/${roundUsage.remainingSlots} selected`);
    if (!loaded) slotStatus = L('读取中…', 'Loading…');
    else if (loadError) slotStatus = L('待核验', 'Unverified');
    else if (roundUsage.participated) slotStatus = L('本轮已参与或待核验', 'Entered or pending');

    container.innerHTML = `
      <section class="qc-hand" id="qc-stake-slots-console" aria-labelledby="qc-hand-title" data-used-slots="${roundUsage.usedSlots}" data-remaining-slots="${roundUsage.remainingSlots}">
        ${pendingBannerHtml}
        ${loadErrorHtml}
        <header class="qc-hand-head">
          <h3 id="qc-hand-title">${L('我的冲关卡', 'My Quest Cards')}</h3>
          <span class="qc-hand-status" id="qc-round-slot-badge" role="status">${slotStatus}</span>
        </header>
        ${loaded && !loadError ? (allGrouped.length ? pickerHtml : `<p class="qc-hand-empty">${L('暂无可用冲关卡', 'No available Quest Cards')}</p>`) : ''}
        ${loaded && !loadError ? `<div class="qc-hand-foot">
          ${inserted.length ? `<button type="button" id="qc-hand-clear">${L('重新选卡', 'Clear selection')}</button>` : ''}
          <a href="#/market?tab=cards" id="qc-slots-goto-market">${L('去买卡 ›', 'Buy cards ›')}</a>
        </div>` : ''}
      </section>
    `;

    bindCardImageFallbacks(container);
    const clearBtn = container.querySelector('#qc-hand-clear');
    if (clearBtn) clearBtn.onclick = () => {
      slots.fill(null);
      A9Haptic.light();
      paint();
      notifySync();
      container.querySelector('[data-qc-step-plus]:not(:disabled)')?.focus?.({ preventScroll: true });
    };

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
            const card = getPickable().find((c) => c.cardId === id);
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
