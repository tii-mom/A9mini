/**
 * A9 冲关卡（5 档 3:4 竖版实体通行卡）与冲关卡交易 / 11 合 1 合成台前端组件
 * - 严格沿用雪白、品牌正红、暗夜石墨视觉体系与 A9 术语规范；
 * - 冲关卡是不含本金的入场额度通行卡：插 1–3 张卡定额度 + 自备等额 A9 + 用户自付 Gas；
 * - 冲关卡交易 = 交易大厅 / 我要寄售 / 我的订单，买单走 96% 卖家 + 4% 团队钱包双消息直付。
 */

import { config } from '../config.js';
import { store } from '../store.js';
import { A9Haptic } from '../tma.js';
import { escapeHtml, formatNum, showToast, closeModal } from '../components.js';
import { L } from '../i18n.js';
import { LIVE_READONLY_REASON, tonConnect } from '../tonconnect.js';
import {
  formatRoundA9,
  parseA9InputToRaw,
  fetchUserPortfolio,
  fetchMyQuestCards,
  claimNewbieQuestCards,
  fuseQuestCards,
  fetchQuestCardMarket,
  createQuestCardListing,
  updateQuestCardListingPrice,
  cancelQuestCardListing,
  lockQuestCardListing,
  confirmQuestCardListing,
  listMarketUserOrders,
} from '../data.js';
import { qIcon, openQuestSheet } from './quest-ui.js';

export const QUEST_CARD_TIER_META = Object.freeze({
  T1: { tier: 'T1', zh: 'T1 白卡', en: 'T1 White', faceA9: '100', faceRaw: '100000000000', cls: 'qc-t1', fusableTo: 'T2', fuseFeeA9: '10', fuseRaw: '10000000000', artPath: 'assets/quest-cards/t1-white.jpg' },
  T2: { tier: 'T2', zh: 'T2 红卡', en: 'T2 Red', faceA9: '1,000', faceRaw: '1000000000000', cls: 'qc-t2', fusableTo: 'T3', fuseFeeA9: '50', fuseRaw: '50000000000', artPath: 'assets/quest-cards/t2-red.jpg' },
  T3: { tier: 'T3', zh: 'T3 石墨黑卡', en: 'T3 Graphite', faceA9: '10,000', faceRaw: '10000000000000', cls: 'qc-t3', fusableTo: null, fuseFeeA9: null, fuseRaw: null, artPath: 'assets/quest-cards/t3-graphite.jpg' },
  T4: { tier: 'T4', zh: 'T4 熔金卡', en: 'T4 Molten Gold', faceA9: '100,000', faceRaw: '100000000000000', cls: 'qc-t4', fusableTo: null, fuseFeeA9: null, fuseRaw: null, artPath: 'assets/quest-cards/t4-gold.jpg' },
  T5: { tier: 'T5', zh: 'T5 幻彩透明卡', en: 'T5 Phantom Clear', faceA9: '1,000,000', faceRaw: '1000000000000000', cls: 'qc-t5', fusableTo: null, fuseFeeA9: null, fuseRaw: null, artPath: 'assets/quest-cards/t5-phantom.jpg' },
});

export const QUEST_CARD_TIERS_LIST = Object.freeze(['T1', 'T2', 'T3', 'T4', 'T5']);

export const QUEST_CARD_TEAM_WALLET = 'UQCJGnTxROjaSiuY-gXDzeoIhZy8W1_x_74H3SxbggZM0Qyf';

/** 计算 1–3 张已插冲关卡的汇总额度与校验结果（供冲关页与单元测试共用） */
export function evaluateInsertedQuestCards(cards = []) {
  const full = Array.isArray(cards) ? cards.filter(Boolean) : [];
  const overLimit = full.length > 3;
  const list = full.slice(0, 3);
  let totalRaw = 0n;
  let newbieCount = 0;
  for (const c of full) {
    if (c?.sourceKind === 'NEWBIE_FREE') newbieCount += 1;
  }
  for (const c of list) {
    if (/^\d+$/.test(String(c?.faceValueRaw ?? ''))) totalRaw += BigInt(String(c.faceValueRaw));
  }
  const errorCode = overLimit
    ? 'SLOT_LIMIT_EXCEEDED'
    : newbieCount > 1
      ? 'NEWBIE_SLOT_LIMIT'
      : null;
  return {
    count: full.length,
    newbieCount,
    totalFaceRaw: totalRaw.toString(),
    valid: full.length >= 1 && !overLimit && newbieCount <= 1,
    errorCode,
  };
}

/** 唯一编号固定 4 位展示；缺失时留占位，绝不显示 undefined/null。 */
function formatSerial(serialNo) {
  if (serialNo === null || serialNo === undefined || serialNo === '') return '#----';
  const n = Number(serialNo);
  return `#${Number.isFinite(n) ? String(n).padStart(4, '0') : String(serialNo)}`;
}

/** 96% / 4% 拆分（以服务端 feeBps 为准，缺省 400）。 */
function splitQuestCardA9(raw, feeBps = 400) {
  const gross = BigInt(raw || 0);
  const bps = Math.max(0, Math.min(10000, Number(feeBps) || 400));
  const team = (gross * BigInt(bps)) / 10000n;
  return { seller: (gross - team).toString(), team: team.toString(), gross: gross.toString() };
}

/** 3:4 竖版实体通行卡封面；图片缺失时自动降级为同档色卡。 */
function renderQuestCardCover(card, { large = false } = {}) {
  const meta = QUEST_CARD_TIER_META[card?.tier] || QUEST_CARD_TIER_META.T1;
  const cls = large ? 'qc-detail-cover' : 'qc-cover';
  return `
    <div class="${cls} ${meta.cls}" data-card-cover="${escapeHtml(card?.tier || 'T1')}">
      <img src="${escapeHtml(meta.artPath)}" alt="${escapeHtml(L(meta.zh, meta.en))}" loading="lazy" onerror="this.style.display='none'" />
      <div class="qc-cover-shade"></div>
      <span class="qc-cover-tier">${escapeHtml(card?.tier || meta.tier)}</span>
      <span class="qc-cover-serial q-num">${escapeHtml(formatSerial(card?.serialNo))}</span>
      ${card?.tradable === false ? `<span class="qc-stamp">${L('非卖', 'BOUND')}</span>` : ''}
    </div>
  `;
}

/** 横版通行卡徽章（插槽 / 金库列表使用，图片仍为 3:4 裁切）。 */
function renderQuestCardPill(card, { compact = false } = {}) {
  const meta = QUEST_CARD_TIER_META[card?.tier] || QUEST_CARD_TIER_META.T1;
  const serial = card?.serialNo ? ` ${formatSerial(card.serialNo)}` : '';
  const nonTradableTag = card && card.tradable === false
    ? `<span class="qc-stamp">${L('非卖', 'BOUND')}</span>`
    : '';
  return `
    <div class="qc-cart ${meta.cls}${compact ? ' is-compact' : ''}">
      ${meta.artPath ? `<img class="qc-cart-img" src="${escapeHtml(meta.artPath)}" alt="${escapeHtml(L(meta.zh, meta.en))}" loading="lazy" onerror="this.style.display='none'" />` : ''}
      <div class="qc-cart-info">
        <div class="qc-cart-top">
          <span class="qc-cart-tier">${escapeHtml(L(meta.zh, meta.en))}${escapeHtml(serial)}</span>
          ${nonTradableTag}
        </div>
        <div class="qc-cart-face q-num">${escapeHtml(meta.faceA9)} <small>A9</small></div>
      </div>
    </div>
  `;
}

function feeBreakdownHtml(listing) {
  const split = splitQuestCardA9(listing?.askA9Raw || 0, listing?.feeBps || 400);
  return `
    <dl class="qc-fee-list">
      <div><dt>${L('挂单价', 'Ask price')}</dt><dd class="q-num">${escapeHtml(formatRoundA9(split.gross))} A9</dd></div>
      <div><dt>96% ${L('直达卖家', 'to seller')}</dt><dd class="q-num">${escapeHtml(formatRoundA9(split.seller))} A9</dd></div>
      <div><dt>4% ${L('团队钱包服务费', 'team wallet fee')}</dt><dd class="q-num">${escapeHtml(formatRoundA9(split.team))} A9</dd></div>
      <div><dt>${L('买方 Gas', 'Buyer gas')}</dt><dd>${L('买方自付（TON 网络）', 'Paid by buyer (TON network)')}</dd></div>
    </dl>
    <div class="qc-fee-wallet">${L('团队钱包', 'Team wallet')}: <code>${escapeHtml(QUEST_CARD_TEAM_WALLET)}</code></div>
  `;
}

/** 寄售 / 改价通用弹层：显示同档地板价参考，并实时试算 96% 净到手与 4% 服务费。 */
function openPriceSheet({
  title,
  submitText,
  initialAskA9,
  floorA9Raw = null,
  busyText,
  onSubmit,
}) {
  const floorText = floorA9Raw ? formatRoundA9(floorA9Raw) : '—';
  openQuestSheet(
    title,
    `
      <div class="q-small q-muted" style="margin-bottom:8px;">${L('成交后 96% A9 直达你的钱包，4% 归团队钱包，买方承担链上 Gas。', '96% A9 goes straight to your wallet, 4% to team wallet; buyer pays gas.')}</div>
      <div class="qc-floor-ref">${L('同档地板价参考', 'Same-tier floor price')}: <b class="q-num">${escapeHtml(floorText)} A9</b></div>
      <div class="q-amt-box">
        <input id="qc-price-input" inputmode="decimal" value="${escapeHtml(String(initialAskA9 || '1'))}" aria-label="${L('价格 A9', 'Price A9')}" />
        <span>A9</span>
      </div>
      <div class="qc-price-estimate" id="qc-price-estimate"></div>
    `,
    { footHtml: `<button type="button" class="q-btn q-btn-red q-btn-block" id="qc-price-submit">${escapeHtml(submitText)}</button>` }
  );
  const input = document.getElementById('qc-price-input');
  const estimate = document.getElementById('qc-price-estimate');
  const paintEstimate = () => {
    if (!estimate || !input) return;
    const raw = parseA9InputToRaw(input.value || '');
    const split = raw ? splitQuestCardA9(raw.toString(), 400) : null;
    estimate.innerHTML = split
      ? `${L('预计净到手', 'Estimated net')}: <b class="q-num">${escapeHtml(formatRoundA9(split.seller))} A9</b> · ${L('服务费', 'Fee')}: <b class="q-num">${escapeHtml(formatRoundA9(split.team))} A9</b>`
      : L('输入有效 A9 价格后自动试算', 'Enter a valid A9 price to preview the split');
  };
  if (input && typeof input.addEventListener === 'function') input.addEventListener('input', paintEstimate);
  if (input && input.oninput === undefined) input.oninput = paintEstimate;
  paintEstimate();
  const btn = document.getElementById('qc-price-submit');
  if (btn) {
    btn.onclick = async () => {
      const raw = parseA9InputToRaw(input?.value || '');
      const wholeA9 = 1_000_000_000n;
      if (!raw || raw < wholeA9) {
        showToast(L('挂单价格须 ≥ 1 A9', 'Price must be >= 1 A9'), 'amber');
        return;
      }
      btn.disabled = true;
      btn.textContent = busyText;
      try {
        await onSubmit(raw.toString());
        closeModal();
      } catch (e) {
        showToast(e?.message || L('操作失败，请重试', 'Operation failed'), 'error');
        btn.disabled = false;
        btn.textContent = submitText;
      }
    };
  }
}

/** 1. 新人 20 张冲关卡匣领取横幅（可挂在冲关页或宝箱页顶部） */
export function mountNewbieCardPackBanner(container, { onClaimed = null } = {}) {
  if (!container) return;
  let claiming = false;

  const paint = (mine) => {
    if (!container.isConnected) return;
    if (!mine || mine.newbieClaimed) {
      container.innerHTML = '';
      return;
    }
    container.innerHTML = `
      <section class="qc-newbie-pack" id="qc-newbie-pack-banner">
        <div class="qc-newbie-seal">${L('新人限定', 'NEW PLAYER')}</div>
        <div class="qc-newbie-body">
          <h4>${L('撕开封条 · 免费领 20 张冲关卡', 'Tear Seal · Claim 20 Free Quest Cards')}</h4>
          <p>${L('总计 2,000 A9 免费入场额度（每张 100 A9 · 单轮限插 1 张 · 不可挂售）', '2,000 A9 total entry quota (100 A9 each · max 1/round · non-tradable)')}</p>
        </div>
        <button type="button" class="q-btn q-btn-red q-btn-sm" id="qc-btn-claim-newbie" ${claiming ? 'disabled' : ''}>
          ${claiming ? L('拆封中…', 'Claiming…') : L('立即领 20 张', 'Claim 20')}
        </button>
      </section>
    `;
    const btn = container.querySelector('#qc-btn-claim-newbie');
    if (btn) {
      btn.onclick = async () => {
        if (claiming) return;
        claiming = true;
        paint(mine);
        try {
          const res = await claimNewbieQuestCards();
          A9Haptic.success();
          showToast(L(`已到账 ${res?.count || 20} 张 T1 冲关卡（2,000 A9 免费入场额度）`, `Claimed ${res?.count || 20} T1 Quest Cards (2,000 A9 entry quota)`));
          container.innerHTML = '';
          if (typeof onClaimed === 'function') onClaimed(res);
        } catch (e) {
          A9Haptic.error();
          showToast(e?.message || L('领取失败，请重试', 'Claim failed'), 'error');
          claiming = false;
          paint(mine);
        }
      };
    }
  };

  void fetchMyQuestCards().then((mine) => paint(mine)).catch(() => {});
}

/** 2. 冲关锁仓弹层内的「红白机 3 连实体卡槽」组件 */
export function mountStakeCardSlots(container, { inputEl, onSlotsChanged = null, navigate = null } = {}) {
  if (!container) return;
  const slots = [null, null, null];
  let ownedCards = [];
  let loaded = false;

  const notifySync = () => {
    const inserted = slots.filter(Boolean);
    const evalRes = evaluateInsertedQuestCards(inserted);
    if (inputEl && inserted.length > 0) {
      const wholeA9 = (BigInt(evalRes.totalFaceRaw) / 1_000_000_000n).toString();
      inputEl.value = wholeA9;
      if (typeof inputEl.oninput === 'function') inputEl.oninput();
    }
    if (typeof onSlotsChanged === 'function') onSlotsChanged({ slots: inserted, ...evalRes });
  };

  const paint = () => {
    if (!container.isConnected) return;
    const inserted = slots.filter(Boolean);
    const evalRes = evaluateInsertedQuestCards(inserted);
    container.innerHTML = `
      <div class="qc-console" id="qc-stake-slots-console">
        <div class="qc-console-led">${L('选 1–3 张冲关卡定额度 · 配等额 A9 开机冲关', 'Select 1–3 Quest Cards to set quota · Match A9 to launch')}</div>
        <div class="qc-slots3" role="group" aria-label="${L('冲关卡槽', 'Quest Card slots')}">
          ${slots.map((card, idx) => {
            if (!card) {
              return `<button type="button" class="qc-slot is-empty" data-qc-slot="${idx}">
                <span class="qc-slot-id">SLOT 0${idx + 1}</span>
                <span class="qc-slot-plus">+ ${L('插卡', 'Insert')}</span>
              </button>`;
            }
            const meta = QUEST_CARD_TIER_META[card.tier] || QUEST_CARD_TIER_META.T1;
            return `<button type="button" class="qc-slot is-filled ${meta.cls}" data-qc-slot="${idx}">
              <span class="qc-slot-id">${escapeHtml(L(meta.zh, meta.en))}</span>
              <b class="q-num">${escapeHtml(meta.faceA9)}</b>
              <small>${L('点此移除', 'Tap to remove')}</small>
            </button>`;
          }).join('')}
        </div>
        <div class="qc-console-foot">
          <span class="q-small q-muted">${inserted.length > 0
            ? L(`已选 ${inserted.length}/3 槽 · 额度 ${formatRoundA9(evalRes.totalFaceRaw)}`, `${inserted.length}/3 selected · Quota ${formatRoundA9(evalRes.totalFaceRaw)}`)
            : loaded
              ? L(`当前可用冲关卡 ${ownedCards.length} 张`, `${ownedCards.length} available cards`)
              : L('读取冲关卡中…', 'Loading cards…')}</span>
          <a href="#/market?tab=cards" class="qc-market-link" id="qc-slots-goto-market">${L('去冲关卡交易 ›', 'Quest Card Trade ›')}</a>
        </div>
      </div>
    `;

    const link = container.querySelector('#qc-slots-goto-market');
    if (link && typeof navigate === 'function') {
      link.onclick = (e) => {
        e.preventDefault();
        closeModal();
        navigate('/market?tab=cards');
      };
    }

    container.querySelectorAll('[data-qc-slot]').forEach((btn) => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.qcSlot);
        A9Haptic.light();
        if (slots[idx]) {
          slots[idx] = null;
          paint();
          notifySync();
          return;
        }
        const usedIds = new Set(slots.filter(Boolean).map((c) => c.cardId));
        const hasNewbie = slots.some((c) => c?.sourceKind === 'NEWBIE_FREE');
        const pickable = ownedCards.filter((c) => !usedIds.has(c.cardId) && !(hasNewbie && c.sourceKind === 'NEWBIE_FREE'));
        if (!pickable.length) {
          showToast(hasNewbie
            ? L('新人免费白卡单轮限插 1 张，其余卡槽请使用可交易冲关卡', 'Max 1 free white card per round; use tradable cards for remaining slots')
            : L('暂无可用冲关卡，可去宝箱或冲关卡交易获取', 'No available Quest Cards; check Chest Mall or Quest Card Trade'), 'amber');
          return;
        }
        slots[idx] = pickable[0];
        paint();
        notifySync();
      };
    });
  };

  paint();
  void fetchMyQuestCards()
    .then((mine) => {
      loaded = true;
      ownedCards = (mine?.cards || []).filter((c) => c.status === 'OWNED');
      paint();
    })
    .catch(() => {
      loaded = true;
      paint();
    });
}

/** 3. 宝箱 Tab 第二子页：冲关卡交易（交易大厅 / 我要寄售 / 我的订单） */
export function mountQuestCardMarketPanel(container, { navigate = null, initialTier = null } = {}) {
  if (!container) return;
  let activeTradeTab = 'hall';
  let activeTier = QUEST_CARD_TIERS_LIST.includes(initialTier) ? initialTier : null;
  let sortBy = 'price_asc';
  let marketData = null;
  let mine = null;
  let orders = [];
  let orderRole = 'buy';
  let loading = true;
  let busyId = null;
  let detailListing = null;

  const canTrade = () => config.isDemo || store.fundsEnabled;
  const roundId = () => store.state.round?.currentRound || null;
  const walletAddress = () => store.state.user.address || null;

  const loadHall = async () => {
    marketData = await fetchQuestCardMarket({ tier: null, roundId: roundId() });
  };
  const loadMine = async () => {
    mine = await fetchMyQuestCards();
    if (!marketData) await loadHall();
  };
  const loadOrders = async () => {
    const res = await listMarketUserOrders({ status: null, limit: 50 });
    orders = Array.isArray(res) ? res : (res?.items || []);
  };
  const load = async () => {
    loading = true;
    paint();
    try {
      if (activeTradeTab === 'hall') await loadHall();
      else if (activeTradeTab === 'list') await loadMine();
      else await loadOrders();
    } catch (e) {
      showToast(e?.message || L('冲关卡交易加载失败', 'Failed to load Quest Card Trade'), 'error');
    } finally {
      loading = false;
      paint();
    }
  };

  const filteredItems = () => {
    const items = (marketData?.items || []).filter((l) => !activeTier || l.tier === activeTier);
    const copy = [...items];
    if (sortBy === 'newest') copy.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    else if (sortBy === 'serial') copy.sort((a, b) => {
      const av = Number(a.serialNo || Number.MAX_SAFE_INTEGER);
      const bv = Number(b.serialNo || Number.MAX_SAFE_INTEGER);
      return av - bv;
    });
    else copy.sort((a, b) => {
      const diff = BigInt(a.askA9Raw || 0) - BigInt(b.askA9Raw || 0);
      return diff < 0n ? -1 : diff > 0n ? 1 : Number(b.createdAt || 0) - Number(a.createdAt || 0);
    });
    return copy;
  };

  const floorFor = (tier) => marketData?.floorByTier?.[tier]?.floorA9Raw || null;

  const hallHtml = () => {
    const caps = marketData?.supplyCaps || null;
    const trades = marketData?.recentTrades || [];
    const floors = marketData?.floorByTier || {};
    const items = filteredItems();
    const capHtml = caps ? `
      <div class="qc-cap-bar" id="qc-supply-cap-bar">
        <span>${L('本轮限量余量', 'Round supply left')}:</span>
        <b class="q-num">T4 ${caps.T4?.remaining ?? '—'}/${caps.T4?.maxSupply ?? '—'}</b>
        <b class="q-num ${Number(caps.T5?.remaining) < 5 ? 'is-hot' : ''}">T5 ${caps.T5?.remaining ?? '—'}/${caps.T5?.maxSupply ?? '—'}</b>
      </div>
    ` : '';
    const tradeHtml = trades.length ? `
      <div class="qc-marquee" id="qc-market-marquee">
        ${qIcon('bolt', 14)}
        <span>${escapeHtml(L(
          `近成交：${QUEST_CARD_TIER_META[trades[0].tier]?.zh || trades[0].tier} · ${formatRoundA9(trades[0].askA9Raw)} A9`,
          `Recent trade: ${QUEST_CARD_TIER_META[trades[0].tier]?.en || trades[0].tier} · ${formatRoundA9(trades[0].askA9Raw)} A9`
        ))}</span>
      </div>
    ` : '';
    const floorHtml = `
      <div class="qc-floor-strip" id="qc-floor-strip">
        ${QUEST_CARD_TIERS_LIST.map((t) => `
          <div class="qc-floor-cell ${floors[t]?.lowStockPulse ? 'is-hot' : ''}">
            <b>${t}</b>
            <span class="q-num">${floors[t]?.floorA9Raw ? formatRoundA9(floors[t].floorA9Raw) : '—'}</span>
            <small>${L('在售', 'Open')} ${floors[t]?.openCount || 0}</small>
          </div>
        `).join('')}
      </div>
    `;
    return `
      ${capHtml}
      ${tradeHtml}
      ${floorHtml}
      <div class="qc-filter-row">
        <div class="qc-tier-tabs" role="tablist">
          <button type="button" class="qc-tier-tab ${!activeTier ? 'is-active' : ''}" data-qc-tier="">${L('全部', 'All')}</button>
          ${QUEST_CARD_TIERS_LIST.map((t) => `
            <button type="button" class="qc-tier-tab ${activeTier === t ? 'is-active' : ''}${floors[t]?.lowStockPulse ? ' is-pulse' : ''}" data-qc-tier="${t}">${t}</button>
          `).join('')}
        </div>
        <select id="qc-sort-select" class="qc-sort-select" aria-label="${L('排序方式', 'Sort by')}">
          <option value="price_asc" ${sortBy === 'price_asc' ? 'selected' : ''}>${L('价格从低到高', 'Price: low to high')}</option>
          <option value="newest" ${sortBy === 'newest' ? 'selected' : ''}>${L('最新上架', 'Newest first')}</option>
          <option value="serial" ${sortBy === 'serial' ? 'selected' : ''}>${L('编号升序', 'Serial ascending')}</option>
        </select>
      </div>
      ${loading ? `<div class="q-small q-muted" style="padding:14px 0;">${L('正在同步挂单…', 'Syncing listings…')}</div>`
        : items.length === 0 ? `<div class="q-small q-muted" style="padding:14px 0;">${L('当前筛选下暂无挂单。可在金库将多余冲关卡挂牌出售。', 'No open listings in this tier. List spare Quest Cards from Vault.')}</div>`
        : `<div class="qc-shelf">
          ${items.map((l) => {
            const meta = QUEST_CARD_TIER_META[l.tier] || QUEST_CARD_TIER_META.T1;
            return `
              <article class="qc-listing ${meta.cls}" data-qc-detail="${escapeHtml(l.listingId)}" role="button" tabindex="0">
                ${renderQuestCardCover(l)}
                <div class="qc-listing-meta">
                  <div class="qc-listing-tier">${escapeHtml(L(meta.zh, meta.en))} <span class="q-num">${escapeHtml(formatSerial(l.serialNo))}</span></div>
                  <div class="qc-listing-price q-num">${escapeHtml(formatRoundA9(l.askA9Raw))} <small>A9</small></div>
                  <small class="q-muted">${L('96% 卖家 · 4% 团队钱包 · 买方自付 Gas', '96% seller · 4% team · buyer pays gas')}</small>
                </div>
              </article>
            `;
          }).join('')}
        </div>`}
    `;
  };

  const listHtml = () => {
    const cards = mine?.cards || [];
    const owned = cards.filter((c) => c.status === 'OWNED' && c.tradable);
    const listed = cards.filter((c) => c.status === 'LISTED');
    const locked = listed.filter((c) => c.lockedRoundId !== null && c.lockedRoundId !== undefined);
    const nonTradable = cards.filter((c) => c.status === 'OWNED' && !c.tradable);
    const listings = marketData?.items || [];
    const canList = canTrade();
    return `
      <div class="qc-list-section">
        <h4>${L('可寄售', 'Listable')} <span class="q-num">${owned.length}</span></h4>
        ${loading ? `<div class="q-small q-muted">${L('读取名下冲关卡中…', 'Loading your Quest Cards…')}</div>`
          : owned.length === 0 ? `<div class="q-small q-muted">${L('暂无可寄售冲关卡。', 'No listable Quest Cards yet.')}</div>`
          : `<div class="qc-shelf">${owned.map((c) => `
            <div class="qc-vault-row">
              ${renderQuestCardPill(c, { compact: true })}
              <button type="button" class="q-btn q-btn-red q-btn-sm" data-qc-list="${escapeHtml(c.cardId)}" ${!canList ? 'disabled' : ''}>${L('寄售', 'List')}</button>
            </div>
          `).join('')}</div>`}
      </div>
      <div class="qc-list-section">
        <h4>${L('寄售中', 'Listed')} <span class="q-num">${listed.length}</span></h4>
        ${listed.length === 0 ? `<div class="q-small q-muted">${L('当前没有寄售中的冲关卡。', 'No active listings.')}</div>`
          : `<div class="qc-shelf">${listed.map((c) => {
            const l = listings.find((x) => x.cardId === c.cardId || x.listingId === c.listingId);
            const isLocked = c.status === 'LOCKED' || l?.status === 'LOCKED' || Boolean(c.lockedRoundId);
            const disabled = isLocked || !canList || busyId === (l?.listingId || c.cardId);
            return `
              <div class="qc-vault-row">
                ${renderQuestCardPill(c, { compact: true })}
                <div class="qc-vault-acts">
                  <button type="button" class="q-btn q-btn-ghost q-btn-sm" data-qc-edit="${escapeHtml(l?.listingId || c.listingId || c.cardId)}" ${disabled ? 'disabled' : ''} title="${isLocked ? L('锁单期间禁止改价', 'Price locked while buyer pays') : ''}">${L('改价', 'Reprice')}</button>
                  <button type="button" class="q-btn q-btn-ghost q-btn-sm" data-qc-cancel="${escapeHtml(l?.listingId || c.listingId || c.cardId)}" ${disabled ? 'disabled' : ''} title="${isLocked ? L('锁单期间禁止下架', 'Cancellation locked while buyer pays') : ''}">${L('下架撤单', 'Cancel')}</button>
                </div>
              </div>
            `;
          }).join('')}</div>`}
        ${locked.length > 0 || listed.some((c) => c.status === 'LOCKED') ? `<div class="q-small q-muted" style="margin-top:6px;">${L('买家锁单支付中的挂单不可改价或下架。', 'Listings locked for buyer payment cannot be repriced or cancelled.')}</div>` : ''}
      </div>
      ${nonTradable.length > 0 ? `<div class="q-small q-muted" style="margin-top:10px;">${L(`另有 ${nonTradable.length} 张新人非卖白卡，不可寄售。`, `${nonTradable.length} bound newbie Quest Card(s) cannot be listed.`)}</div>` : ''}
    `;
  };

  const orderStatusZh = (status) => {
    const s = String(status || '').toUpperCase();
    if (s === 'PENDING_PAYMENT' || s === 'LOCKED') return L('待支付', 'Awaiting payment');
    if (s === 'FILLED' || s === 'COMPLETED') return L('已成交', 'Filled');
    if (s === 'CANCELLED') return L('已取消', 'Cancelled');
    if (s === 'EXPIRED') return L('已过期', 'Expired');
    return L('处理中', 'Processing');
  };
  const countdownText = (expiresAt) => {
    const exp = Number(expiresAt || 0);
    if (!exp) return '';
    const left = Math.max(0, exp * 1000 - Date.now());
    return L(` · 剩余 ${Math.ceil(left / 1000)} 秒`, ` · ${Math.ceil(left / 1000)}s left`);
  };

  const ordersHtml = () => {
    const rows = orders.filter((o) => !orderRole || (orderRole === 'buy' ? o.role === 'buy' : o.role === 'sell'));
    return `
      <div class="qc-order-tabs" role="tablist">
        <button type="button" class="qc-tier-tab ${orderRole === 'buy' ? 'is-active' : ''}" data-qc-order-role="buy">${L('我买到的', 'Bought')}</button>
        <button type="button" class="qc-tier-tab ${orderRole === 'sell' ? 'is-active' : ''}" data-qc-order-role="sell">${L('我卖出的', 'Sold')}</button>
      </div>
      ${loading ? `<div class="q-small q-muted" style="padding:14px 0;">${L('读取订单中…', 'Loading orders…')}</div>`
        : rows.length === 0 ? `<div class="q-small q-muted" style="padding:14px 0;">${L('当前筛选下暂无订单。', 'No orders in this view.')}</div>`
        : `<div class="qc-shelf">${rows.map((o) => `
          <div class="qc-vault-row qc-order-row" data-order-id="${escapeHtml(o.orderId)}">
            <div>
              <b>${escapeHtml(QUEST_CARD_TIER_META[o.tier]?.zh || o.tier || '冲关卡')} <span class="q-num">${escapeHtml(formatSerial(o.serialNo))}</span></b>
              <div class="q-small q-muted">${escapeHtml(orderStatusZh(o.status))}${countdownText(o.expiresAt)}</div>
            </div>
            <div class="qc-order-price q-num">${escapeHtml(formatRoundA9(o.askA9Raw))} A9</div>
          </div>
        `).join('')}</div>`}
    `;
  };

  const detailHtml = () => {
    if (!detailListing) return '';
    const meta = QUEST_CARD_TIER_META[detailListing.tier] || QUEST_CARD_TIER_META.T1;
    return `
      <div class="qc-detail-overlay" id="qc-detail-overlay" role="dialog" aria-modal="true" aria-label="${L('藏品详情', 'Collectible details')}">
        <div class="qc-detail-sheet">
          <button type="button" class="qc-detail-close" id="qc-detail-close" aria-label="${L('关闭', 'Close')}">×</button>
          <h4>${L('藏品详情', 'Collectible Details')}</h4>
          <div class="qc-detail-body">
            ${renderQuestCardCover(detailListing, { large: true })}
            <div class="qc-detail-info">
              <b>${escapeHtml(L(meta.zh, meta.en))}</b>
              <div class="q-small q-muted">${L('唯一编号', 'Unique serial')}: <span class="q-num">${escapeHtml(formatSerial(detailListing.serialNo))}</span></div>
              <div class="q-small q-muted">${L('卡源', 'Source')}: ${escapeHtml(detailListing.sourceKind || detailListing.source || 'CHEST')} · ${L('状态', 'Status')}: ${escapeHtml(detailListing.status || 'OPEN')}</div>
              ${feeBreakdownHtml(detailListing)}
            </div>
          </div>
          <button type="button" class="q-btn q-btn-red q-btn-block" id="qc-buy-now" ${!canTrade() || busyId === detailListing.listingId ? 'disabled' : ''}>
            ${busyId === detailListing.listingId ? L('锁单中…', 'Locking…') : L('立即锁单购买（2 分钟支付倒计时）', 'Lock & Buy (2-minute payment window)')}
          </button>
        </div>
      </div>
    `;
  };

  const paint = () => {
    if (!container.isConnected) return;
    const isLive = !config.isDemo;
    container.innerHTML = `
      <div class="qc-panel" id="qc-market-panel">
        <div class="qc-panel-head">
          <div>
            <h3>${L('冲关卡交易（A9 计价）', 'Quest Card Trade (A9)')}</h3>
            <p class="q-small q-muted">${L('单笔双消息直付 · 96% 直达卖家 · 4% 团队钱包 · 买方自付 Gas', 'Dual-message P2P · 96% to seller · 4% to team wallet · buyer pays gas')}</p>
          </div>
          <button type="button" class="q-btn q-btn-ghost q-btn-sm" id="qc-market-refresh">${qIcon('refresh', 14)}</button>
        </div>
        <div class="qc-trade-subtabs" role="tablist">
          <button type="button" class="qc-subtab ${activeTradeTab === 'hall' ? 'is-active' : ''}" data-qc-trade-tab="hall">${L('交易大厅', 'Trade Hall')}</button>
          <button type="button" class="qc-subtab ${activeTradeTab === 'list' ? 'is-active' : ''}" data-qc-trade-tab="list">${L('我要寄售', 'List a Card')}</button>
          <button type="button" class="qc-subtab ${activeTradeTab === 'orders' ? 'is-active' : ''}" data-qc-trade-tab="orders">${L('我的订单', 'My Orders')}</button>
        </div>
        ${isLive && !store.fundsEnabled ? `
          <div class="q-notice yellow" style="margin-bottom:10px;">
            ${qIcon('info', 16)}<span>${escapeHtml(LIVE_READONLY_REASON)}</span>
          </div>
        ` : ''}
        ${activeTradeTab === 'hall' ? hallHtml() : activeTradeTab === 'list' ? listHtml() : ordersHtml()}
        ${detailHtml()}
      </div>
    `;

    const refBtn = container.querySelector('#qc-market-refresh');
    if (refBtn) refBtn.onclick = () => void load();
    container.querySelectorAll('[data-qc-trade-tab]').forEach((btn) => {
      btn.onclick = () => {
        const next = btn.dataset.qcTradeTab;
        if (!['hall', 'list', 'orders'].includes(next)) return;
        A9Haptic.light();
        detailListing = null;
        activeTradeTab = next;
        void load();
      };
    });
    container.querySelectorAll('[data-qc-tier]').forEach((btn) => {
      btn.onclick = () => {
        A9Haptic.light();
        activeTier = btn.dataset.qcTier || null;
        paint();
      };
    });
    const sortSelect = container.querySelector('#qc-sort-select');
    if (sortSelect) sortSelect.onchange = () => { sortBy = sortSelect.value || 'price_asc'; paint(); };
    container.querySelectorAll('[data-qc-detail]').forEach((el) => {
      el.onclick = () => {
        detailListing = (marketData?.items || []).find((x) => x.listingId === el.dataset.qcDetail) || null;
        A9Haptic.light();
        paint();
      };
    });
    const closeBtn = container.querySelector('#qc-detail-close');
    if (closeBtn) closeBtn.onclick = () => { detailListing = null; paint(); };
    const buyBtn = container.querySelector('#qc-buy-now');
    if (buyBtn) buyBtn.onclick = () => void buyListing(detailListing);
    container.querySelectorAll('[data-qc-list]').forEach((btn) => {
      btn.onclick = () => {
        const card = (mine?.cards || []).find((c) => c.cardId === btn.dataset.qcList);
        if (card) openListPriceSheet(card, { floorA9Raw: floorFor(card.tier) });
      };
    });
    container.querySelectorAll('[data-qc-edit]').forEach((btn) => {
      btn.onclick = () => {
        const l = (marketData?.items || []).find((x) => x.listingId === btn.dataset.qcEdit)
          || (mine?.cards || []).find((c) => c.listingId === btn.dataset.qcEdit);
        if (l) openEditPriceSheet(l, { floorA9Raw: floorFor(l.tier) });
      };
    });
    container.querySelectorAll('[data-qc-cancel]').forEach((btn) => {
      btn.onclick = () => void cancelListing(btn.dataset.qcCancel);
    });
    container.querySelectorAll('[data-qc-order-role]').forEach((btn) => {
      btn.onclick = () => { orderRole = btn.dataset.qcOrderRole === 'sell' ? 'sell' : 'buy'; paint(); };
    });
  };

  const openListPriceSheet = (card, { floorA9Raw = null } = {}) => {
    openPriceSheet({
      title: L(`寄售 ${QUEST_CARD_TIER_META[card.tier]?.zh || card.tier}`, 'List Quest Card for A9'),
      submitText: L('确认上架冲关卡交易', 'List on Quest Card Trade'),
      busyText: L('上架中…', 'Listing…'),
      initialAskA9: floorA9Raw ? (BigInt(floorA9Raw) / 1_000_000_000n).toString() : '1',
      floorA9Raw,
      onSubmit: async (askA9Raw) => {
        await createQuestCardListing({ cardId: card.cardId, askA9Raw, walletAddress: walletAddress() });
        A9Haptic.success();
        showToast(L('已上架冲关卡交易', 'Listed on Quest Card Trade'));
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

  const buyListing = async (listing) => {
    if (!listing || busyId) return;
    const lid = listing.listingId;
    busyId = lid;
    detailListing = null;
    paint();
    try {
      const res = await lockQuestCardListing(lid, {
        walletAddress: walletAddress(),
        roundId: roundId(),
      });
      A9Haptic.success();
      if (config.isDemo) {
        store.notify();
        showToast(L(`演示购入成功！已获得 ${res?.card?.labelZh || '冲关卡'}`, `Demo purchase complete! Received ${res?.card?.labelEn || 'Quest Card'}`));
      } else {
        const plan = res?.dualTransferPlan;
        const seller = plan?.sellerTransfer;
        const fee = plan?.teamFeeTransfer;
        if (!seller?.to || !seller?.a9AmountRaw || !fee?.to || !fee?.a9AmountRaw || !plan?.memo) {
          throw new Error(L('锁单回包缺少双消息支付方案，请重新锁单', 'Lock response is missing the dual-transfer plan'));
        }
        const portfolio = await fetchUserPortfolio(walletAddress(), { fresh: true });
        const userJettonWallet = portfolio?.jettonWallet;
        if (!userJettonWallet) {
          throw new Error(L('未读取到 A9 JettonWallet，请刷新持仓后重试', 'A9 JettonWallet not found; refresh portfolio'));
        }
        const accepted = await tonConnect.confirmBeforeSign({
          title: L('确认冲关卡交易买单（签名前核验）', 'Confirm Quest Card Trade purchase'),
          contractLabel: L('A9 JettonWallet 双消息直付', 'A9 JettonWallet dual transfer'),
          targetAddress: seller.to,
          principalText: `${L('卖家 96%', 'Seller 96%')}: ${formatRoundA9(seller.a9AmountRaw)} A9`,
          gasText: `${L('团队钱包 4%', 'Team wallet 4%')}: ${formatRoundA9(fee.a9AmountRaw)} A9 · ${L('买方自付 Gas', 'buyer pays gas')}`,
          totalText: `${formatRoundA9(BigInt(seller.a9AmountRaw) + BigInt(fee.a9AmountRaw))} A9`,
          memo: plan.memo,
          note: L('两笔 A9 Jetton Transfer 将依次发往卖家与团队钱包，请在 2 分钟内完成签名。', 'Two A9 Jetton Transfers will be sent to seller and team wallet; sign within 2 minutes.'),
          confirmText: L('确认并唤起钱包签名', 'Confirm & Sign in Wallet'),
        });
        if (!accepted) {
          showToast(L('已取消签名，锁单将在 2 分钟后自动释放', 'Signature cancelled; lock expires in 2 minutes'), 'amber');
          return;
        }
        const paid = await tonConnect.sendDualA9MarketTransfer({
          userJettonWallet,
          sellerAddress: seller.to,
          sellerA9Raw: seller.a9AmountRaw,
          teamWallet: fee.to,
          teamFeeA9Raw: fee.a9AmountRaw,
          memo: plan.memo,
          userAddress: walletAddress(),
        });
        if (!paid?.txHash) throw new Error(L('未取得钱包交易哈希，请勿重复签名', 'No wallet tx hash; do not sign again'));
        await confirmQuestCardListing(lid, {
          txHash: paid.txHash,
          sellerPaidA9Raw: seller.a9AmountRaw,
          teamFeePaidA9Raw: fee.a9AmountRaw,
          memo: plan.memo,
          walletAddress: walletAddress(),
          roundId: roundId(),
        });
        showToast(L('支付已确认，冲关卡已过户', 'Payment confirmed; Quest Card transferred'));
      }
      await load();
    } catch (e) {
      A9Haptic.error();
      showToast(e?.message || L('购买失败，请重试', 'Purchase failed'), 'error');
    } finally {
      busyId = null;
      paint();
    }
  };

  void load();
}

/** 4. 宝箱 Tab 第三子页：11 合 1 合成台（仅前 3 档可合成，T4/T5 锁死导流） */
export function mountQuestCardFusionPanel(container, { onGoMall = null, onGoMarket = null } = {}) {
  if (!container) return;
  let mine = null;
  let busyTier = null;

  const load = async () => {
    try {
      mine = await fetchMyQuestCards();
    } catch (_) {
      mine = null;
    }
    paint();
  };

  const paint = () => {
    if (!container.isConnected) return;
    const sum = mine?.summaryByTier || {};
    const canFuse = config.isDemo || store.fundsEnabled;

    const recipes = [
      { from: 'T1', to: 'T2', feeA9: '10', have: Number(sum.T1?.fusableOwned || 0) },
      { from: 'T2', to: 'T3', feeA9: '50', have: Number(sum.T2?.fusableOwned || 0) },
    ];

    container.innerHTML = `
      <div class="qc-panel" id="qc-fusion-panel">
        <div class="qc-panel-head">
          <div>
            <h3>${L('11 合 1 压铸合成台', '11-to-1 Quest Card Forge')}</h3>
            <p class="q-small q-muted">${L('11 张同级可交易卡 + 少量 A9 合成费（归团队钱包）→ 1 张高一级冲关卡', '11 tradable same-tier cards + small A9 fee (to team wallet) → 1 higher tier')}</p>
          </div>
        </div>

        <div class="qc-forge-list">
          ${recipes.map((r) => {
            const ready = r.have >= 11;
            const fromMeta = QUEST_CARD_TIER_META[r.from];
            const toMeta = QUEST_CARD_TIER_META[r.to];
            return `
              <div class="qc-forge-card">
                <div class="qc-forge-row">
                  <div>
                    <b>11 × ${escapeHtml(L(fromMeta.zh, fromMeta.en))} → 1 × ${escapeHtml(L(toMeta.zh, toMeta.en))}</b>
                    <div class="q-small q-muted">${L(`可合成库存 ${r.have} / 11 · 合成费 ${r.feeA9} A9`, `Fusable ${r.have} / 11 · Fee ${r.feeA9} A9`)}</div>
                  </div>
                  <button type="button" class="q-btn q-btn-red q-btn-sm" data-qc-fuse="${r.from}" ${!canFuse || !ready || busyTier ? 'disabled' : ''}>
                    ${busyTier === r.from ? L('压铸中…', 'Forging…') : ready ? L('立即合成', 'Fuse Now') : L(`还差 ${11 - r.have} 张`, `Need ${11 - r.have}`)}
                  </button>
                </div>
              </div>
            `;
          }).join('')}
        </div>

        <div class="qc-forge-lock" id="qc-fusion-t4-t5-lock">
          <div class="qc-forge-lock-title">${qIcon('lock', 16)} ${L('MAX FUSION · T4 熔金卡 & T5 幻彩透明卡不可合成', 'MAX FUSION · T4 & T5 Cannot Be Fused')}</div>
          <p class="q-small q-muted">${L('高阶稀缺卡（10万 / 100万额度）无法通过合成产出，仅限宝箱限量掉落或冲关卡交易淘货。', 'Rare T4 (100k) and T5 (1M) Quest Cards cannot be forged — chest drops or Quest Card Trade only.')}</p>
          <div class="q-btn-row" style="margin-top:8px;">
            <button type="button" class="q-btn q-btn-ghost q-btn-sm q-grow" id="qc-lock-goto-mall">${L('去开宝箱', 'Open Chests')}</button>
            <button type="button" class="q-btn q-btn-red q-btn-sm q-grow" id="qc-lock-goto-market">${L('去冲关卡交易看底价', 'Check Floor Price in Quest Card Trade')}</button>
          </div>
        </div>
      </div>
    `;

    const mallBtn = container.querySelector('#qc-lock-goto-mall');
    if (mallBtn && typeof onGoMall === 'function') mallBtn.onclick = onGoMall;
    const mktBtn = container.querySelector('#qc-lock-goto-market');
    if (mktBtn && typeof onGoMarket === 'function') mktBtn.onclick = onGoMarket;

    container.querySelectorAll('[data-qc-fuse]').forEach((btn) => {
      btn.onclick = async () => {
        const fromTier = btn.dataset.qcFuse;
        if (!fromTier || busyTier) return;
        const candidates = (mine?.cards || [])
          .filter((c) => c.tier === fromTier && c.status === 'OWNED' && c.tradable && c.fusable)
          .slice(0, 11)
          .map((c) => c.cardId);
        if (candidates.length < 11) return;
        busyTier = fromTier;
        paint();
        try {
          let fusionFeeTxHash = null;
          if (!config.isDemo) {
            const wallet = store.state.user.address || null;
            const portfolio = await fetchUserPortfolio(wallet, { fresh: true });
            const userJettonWallet = portfolio?.jettonWallet;
            const feeRaw = QUEST_CARD_TIER_META[fromTier]?.fuseRaw;
            if (!userJettonWallet || !feeRaw) {
              throw new Error(L('缺少 A9 JettonWallet 或合成费配置，请刷新后重试', 'Missing A9 JettonWallet or fusion fee config'));
            }
            const memo = `fuse:${fromTier}:${Math.floor(Date.now() / 1000)}`;
            const accepted = await tonConnect.confirmBeforeSign({
              title: L('确认 11 合 1 合成费（签名前核验）', 'Confirm 11-to-1 fusion fee'),
              contractLabel: L('团队钱包 TeamWallet', 'Team wallet'),
              targetAddress: QUEST_CARD_TEAM_WALLET,
              principalText: `${formatRoundA9(feeRaw)} A9`,
              gasText: L('0.12 GRAM 预附 · 钱包发起费另计', '0.12 GRAM attached · wallet sending fee separate'),
              totalText: `${formatRoundA9(feeRaw)} A9 + 0.12 GRAM`,
              memo,
              note: L('合成费 100% 归团队钱包；冲关卡交易买单为 96% 卖家 / 4% 团队钱包。', 'Fusion fee goes 100% to team wallet; Quest Card Trade purchases split 96% seller / 4% team.'),
              confirmText: L('确认并唤起钱包签名', 'Confirm & Sign in Wallet'),
            });
            if (!accepted) {
              showToast(L('已取消合成签名', 'Fusion signature cancelled'), 'amber');
              return;
            }
            const paid = await tonConnect.sendA9FusionFeeTransfer({
              userJettonWallet,
              teamWallet: QUEST_CARD_TEAM_WALLET,
              fusionFeeA9Raw: feeRaw,
              memo,
              userAddress: wallet,
            });
            fusionFeeTxHash = paid?.txHash || null;
            if (!fusionFeeTxHash) throw new Error(L('未取得合成费交易哈希，请勿重复签名', 'No fusion fee tx hash; do not sign again'));
          }
          const res = await fuseQuestCards({
            cardIds: candidates,
            walletAddress: store.state.user.address || null,
            fusionFeeTxHash,
          });
          A9Haptic.success();
          showToast(L(`合成成功！获得 1 张 ${res?.outputCard?.labelZh || '高阶冲关卡'}`, `Forged 1 × ${res?.outputCard?.labelEn || 'Quest Card'}`));
          await load();
        } catch (e) {
          A9Haptic.error();
          showToast(e?.message || L('合成失败，请重试', 'Fusion failed'), 'error');
        } finally {
          busyTier = null;
          paint();
        }
      };
    });
  };

  void load();
}

/** 5. 金库 Tab 内的「我的冲关卡」资产管理区块 */
export function mountVaultQuestCardsSection(container, { navigate = null } = {}) {
  if (!container) return;
  let mine = null;
  let loaded = false;

  const paint = () => {
    if (!container.isConnected) return;
    const cards = mine?.cards || [];
    const owned = cards.filter((c) => c.status === 'OWNED');
    const listed = cards.filter((c) => c.status === 'LISTED');
    const summary = mine?.summaryByTier || {};

    container.innerHTML = `
      <div class="q-card-h">
        <h3>${qIcon('bolt', 18)} ${L('我的冲关卡', 'My Quest Cards')}</h3>
        <span class="q-chip q-num">${loaded ? `${owned.length} ${L('张可用', 'Owned')}` : L('读取中…', 'Loading…')}</span>
      </div>
      ${!loaded ? `<div class="q-small q-muted">${L('读取冲关卡中…', 'Loading Quest Cards…')}</div>`
        : cards.length === 0 ? `
          <div class="q-small q-muted" style="margin-bottom:8px;">${L('暂无冲关卡。新人可免费领 20 张白卡，或前往宝箱/冲关卡交易获取。', 'No Quest Cards yet. Claim 20 free newbie cards or visit Chest Mall / Quest Card Trade.')}</div>
          <div class="q-btn-row">
            <button type="button" class="q-btn q-btn-red q-btn-sm q-grow" id="qc-vault-claim-nb">${L('领 20 张免费卡', 'Claim 20 Free')}</button>
            <a class="q-btn q-btn-ghost q-btn-sm q-grow" href="#/market?tab=cards">${L('逛冲关卡交易', 'Quest Card Trade')}</a>
          </div>
        ` : `
          <div class="qc-summary-row">
            ${QUEST_CARD_TIERS_LIST.map((t) => `<span class="qc-sum-pill ${QUEST_CARD_TIER_META[t].cls}">${t} <b>${summary[t]?.owned || 0}</b></span>`).join('')}
          </div>
          <div class="qc-vault-list">
            ${owned.slice(0, 6).map((c) => `
              <div class="qc-vault-row">
                ${renderQuestCardPill(c, { compact: true })}
                <div class="qc-vault-acts">
                  <button type="button" class="q-btn q-btn-ghost q-btn-sm" data-qc-go-stake="${escapeHtml(c.cardId)}">${L('去冲关', 'Use')}</button>
                  ${c.tradable ? `<button type="button" class="q-btn q-btn-red q-btn-sm" data-qc-sell="${escapeHtml(c.cardId)}">${L('卖 A9', 'Sell')}</button>` : `<span class="qc-stamp">${L('非卖', 'BOUND')}</span>`}
                </div>
              </div>
            `).join('')}
          </div>
          ${listed.length > 0 ? `<div class="q-small q-muted" style="margin-top:8px;">${L(`当前有 ${listed.length} 张正在冲关卡交易寄售中`, `${listed.length} Quest Card(s) listed on Quest Card Trade`)} · <a href="#/market?tab=cards">${L('查看挂单 ›', 'View listings ›')}</a></div>` : ''}
        `}
    `;

    const nbBtn = container.querySelector('#qc-vault-claim-nb');
    if (nbBtn) {
      nbBtn.onclick = async () => {
        try {
          await claimNewbieQuestCards();
          A9Haptic.success();
          showToast(L('已领取 20 张新人免费冲关卡', 'Claimed 20 free newbie Quest Cards'));
          await load();
        } catch (e) {
          showToast(e?.message || L('领取失败', 'Claim failed'), 'error');
        }
      };
    }
    container.querySelectorAll('[data-qc-go-stake]').forEach((b) => {
      b.onclick = () => {
        if (typeof navigate === 'function') navigate('/round?action=stake');
        else if (typeof window !== 'undefined') window.location.hash = '#/round?action=stake';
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
    openPriceSheet({
      title: L(`挂单卖 A9 · ${QUEST_CARD_TIER_META[card.tier]?.zh || card.tier}`, 'List Quest Card for A9'),
      submitText: L('确认上架冲关卡交易', 'List on Quest Card Trade'),
      busyText: L('上架中…', 'Listing…'),
      initialAskA9: '1',
      floorA9Raw: null,
      onSubmit: async (askA9Raw) => {
        await createQuestCardListing({ cardId: card.cardId, askA9Raw, walletAddress: store.state.user.address || null });
        closeModal();
        A9Haptic.success();
        showToast(L('已上架冲关卡交易', 'Listed on Quest Card Trade'));
        await load();
      },
    });
  };

  const load = async () => {
    try {
      mine = await fetchMyQuestCards();
    } catch (_) {
      mine = null;
    } finally {
      loaded = true;
      paint();
    }
  };

  paint();
  void load();
}
