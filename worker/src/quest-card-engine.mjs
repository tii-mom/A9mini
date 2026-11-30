// A9 Protocol — Quest Card (冲关卡) & A9-Priced Secondary Market Engine (v2.0 Finalized Spec).
//
// Design invariants (Zero changes to locked TON v17.0 contracts):
//   - Quest Cards are non-principal entry-pass cartridges (user brings own A9 principal + self-paid GRAM gas).
//   - 5 decimal tiers (10x steps): T1 (100), T2 (1,000), T3 (10,000 MAX FUSION), T4 (100,000), T5 (1,000,000).
//   - Per-round 3-slot limit per wallet/user; newbie free white cards (20x T1) are non-tradable, non-fusable,
//     bound to Telegram user_id, and capped at 1 slot per round.
//   - 11-to-1 fusion: 11 tradable same-tier cards + small A9 fusion fee (to teamWallet) -> 1 next-tier card.
//     ONLY T1->T2 and T2->T3 are fusable; T4 and T5 are NEVER fusable.
//   - Secondary market: A9-priced P2P exchange inside Chest tab. 4% fee (2% with 3-slot discount voucher)
//     paid directly to teamWallet in a single dual-message TON Connect tx (0 project Gas).
//   - Pessimistic 3-minute backend lock (frontend shows 2-minute countdown for 60s broadcast buffer).

import { addressKey } from './ton-address.mjs';
import { randomHex } from './auth.mjs';

export const A9_RAW = 1_000_000_000n;
export const BPS = 10_000n;

export const NEWBIE_FREE_CARD_COUNT = 20;
export const MAX_SLOTS_PER_ROUND = 3;
export const MAX_NEWBIE_FREE_SLOTS_PER_ROUND = 1;
export const FUSION_INPUT_COUNT = 11;
export const MARKET_DEFAULT_FEE_BPS = 400; // 4% -> teamWallet
export const MARKET_DISCOUNT_FEE_BPS = 200; // 2% with 3-slot discount voucher
export const MARKET_LOCK_TTL_SEC = 180; // 3-min backend lock
export const MARKET_FRONTEND_COUNTDOWN_SEC = 120; // 2-min frontend countdown (60s chain buffer)
export const MIN_LISTING_PRICE_RAW = 1n * A9_RAW; // >= 1 A9

export const DEFAULT_TEAM_WALLET = 'UQCJGnTxROjaSiuY-gXDzeoIhZy8W1_x_74H3SxbggZM0Qyf';

export const QUEST_CARD_TIERS = Object.freeze({
  T1: Object.freeze({
    tier: 'T1',
    rank: 1,
    zh: 'T1 白卡',
    en: 'T1 White Cartridge',
    faceValueA9: '100',
    faceValueRaw: String(100n * A9_RAW),
    fusableTo: 'T2',
    fusionFeeA9Raw: String(10n * A9_RAW), // 10 A9 -> teamWallet
    serialTracked: false,
    officialCapPriceRaw: null,
  }),
  T2: Object.freeze({
    tier: 'T2',
    rank: 2,
    zh: 'T2 红卡',
    en: 'T2 Red Cartridge',
    faceValueA9: '1000',
    faceValueRaw: String(1_000n * A9_RAW),
    fusableTo: 'T3',
    fusionFeeA9Raw: String(50n * A9_RAW), // 50 A9 -> teamWallet
    serialTracked: false,
    officialCapPriceRaw: null,
  }),
  T3: Object.freeze({
    tier: 'T3',
    rank: 3,
    zh: 'T3 石墨黑卡',
    en: 'T3 Graphite Cartridge',
    faceValueA9: '10000',
    faceValueRaw: String(10_000n * A9_RAW),
    fusableTo: null, // MAX FUSION: T4 & T5 cannot be fused
    fusionFeeA9Raw: null,
    serialTracked: false,
    officialCapPriceRaw: null,
  }),
  T4: Object.freeze({
    tier: 'T4',
    rank: 4,
    zh: 'T4 熔金卡',
    en: 'T4 Molten Gold Cartridge',
    faceValueA9: '100000',
    faceValueRaw: String(100_000n * A9_RAW),
    fusableTo: null,
    fusionFeeA9Raw: null,
    serialTracked: true,
    officialCapPriceRaw: String(2_500n * A9_RAW), // 2.5% of face value official cap valve (non-tradable)
  }),
  T5: Object.freeze({
    tier: 'T5',
    rank: 5,
    zh: 'T5 幻彩透明卡',
    en: 'T5 Phantom Clear Cartridge',
    faceValueA9: '1000000',
    faceValueRaw: String(1_000_000n * A9_RAW),
    fusableTo: null,
    fusionFeeA9Raw: null,
    serialTracked: true,
    officialCapPriceRaw: String(25_000n * A9_RAW), // 2.5% of face value official cap valve (non-tradable)
  }),
});

export const TIER_ORDER = Object.freeze(['T1', 'T2', 'T3', 'T4', 'T5']);

// 6 Chest Mall SKUs -> guaranteed quest cards + rare bonus drops (base & First-6H 1.5x boost)
export const CHEST_QUEST_CARD_DROPS = Object.freeze({
  chest_bronze: Object.freeze({
    guaranteed: Object.freeze([{ tier: 'T2', count: 1 }, { tier: 'T1', count: 2 }]),
    bonusDrops: Object.freeze([{ tier: 'T2', count: 1, baseProbBps: 500 }]),
  }),
  chest_silver: Object.freeze({
    guaranteed: Object.freeze([{ tier: 'T2', count: 6 }]),
    bonusDrops: Object.freeze([{ tier: 'T3', count: 1, baseProbBps: 1200 }]),
  }),
  chest_gold: Object.freeze({
    guaranteed: Object.freeze([{ tier: 'T3', count: 1 }, { tier: 'T2', count: 4 }]),
    bonusDrops: Object.freeze([
      { tier: 'T3', count: 1, baseProbBps: 1500 },
      { tier: 'T4', count: 1, baseProbBps: 100 },
    ]),
  }),
  chest_platinum: Object.freeze({
    guaranteed: Object.freeze([{ tier: 'T3', count: 3 }]),
    bonusDrops: Object.freeze([{ tier: 'T4', count: 1, baseProbBps: 800 }]),
  }),
  chest_diamond: Object.freeze({
    guaranteed: Object.freeze([{ tier: 'T4', count: 1 }, { tier: 'T3', count: 5 }]),
    bonusDrops: Object.freeze([{ tier: 'T5', count: 1, baseProbBps: 500 }]),
  }),
  chest_legendary: Object.freeze({
    guaranteed: Object.freeze([{ tier: 'T4', count: 5 }]),
    bonusDrops: Object.freeze([{ tier: 'T5', count: 1, baseProbBps: 3500 }]),
  }),
});

export const DEFAULT_ROUND_SUPPLY_CAPS = Object.freeze({
  T4: 80,
  T5: 8,
});

export class QuestCardError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function normalizeTier(tier) {
  const t = String(tier || '').trim().toUpperCase();
  if (!QUEST_CARD_TIERS[t]) throw new QuestCardError('INVALID_TIER', `unsupported quest card tier: ${tier}`, 400);
  return t;
}

export function parsePositiveBigInt(val, fieldName = 'amount') {
  const s = String(val ?? '').trim();
  if (!/^\d+$/.test(s)) throw new QuestCardError('BAD_AMOUNT', `${fieldName} must be a non-negative integer string`, 400);
  const bi = BigInt(s);
  if (bi <= 0n) throw new QuestCardError('BAD_AMOUNT', `${fieldName} must be > 0`, 400);
  return bi;
}

export function computeMarketSplit(askA9Raw, feeBps = MARKET_DEFAULT_FEE_BPS) {
  const gross = parsePositiveBigInt(askA9Raw, 'askA9Raw');
  const bps = BigInt(Math.max(0, Math.min(2000, Number(feeBps))));
  const teamFee = (gross * bps) / BPS;
  const sellerNet = gross - teamFee;
  return {
    grossA9Raw: gross.toString(),
    teamFeeA9Raw: teamFee.toString(),
    sellerNetA9Raw: sellerNet.toString(),
    feeBps: Number(bps),
  };
}

function secureRandomBps(randomFn = null) {
  if (typeof randomFn === 'function') {
    const r = Number(randomFn());
    if (!Number.isFinite(r)) return 0;
    return Math.floor(Math.max(0, Math.min(0.999999, r)) * 10000);
  }
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return Math.floor((buf[0] / 0x100000000) * 10000);
}

export function formatCardRecord(c) {
  if (!c) return null;
  const spec = QUEST_CARD_TIERS[c.tier] || null;
  return {
    cardId: c.cardId,
    serialNo: c.serialNo !== null && c.serialNo !== undefined ? Number(c.serialNo) : null,
    ownerUserId: c.ownerUserId,
    ownerWalletKey: c.ownerWalletKey || null,
    tier: c.tier,
    labelZh: spec?.zh || c.tier,
    labelEn: spec?.en || c.tier,
    faceValueRaw: String(c.faceValueRaw),
    tradable: Boolean(c.tradable),
    fusable: Boolean(c.fusable),
    sourceKind: c.sourceKind,
    sourceRef: c.sourceRef || null,
    status: c.status,
    lockedRoundId: c.lockedRoundId !== null && c.lockedRoundId !== undefined ? Number(c.lockedRoundId) : null,
    createdAt: Number(c.createdAt || 0),
    updatedAt: Number(c.updatedAt || 0),
  };
}

export function formatListingRecord(l) {
  if (!l) return null;
  const spec = QUEST_CARD_TIERS[l.tier] || null;
  return {
    listingId: l.listingId,
    cardId: l.cardId,
    sellerUserId: l.sellerUserId,
    sellerWalletKey: l.sellerWalletKey,
    sellerWalletAddress: l.sellerWalletAddress,
    tier: l.tier,
    labelZh: spec?.zh || l.tier,
    labelEn: spec?.en || l.tier,
    faceValueRaw: String(l.faceValueRaw),
    askA9Raw: String(l.askA9Raw),
    feeBps: Number(l.feeBps),
    status: l.status,
    buyerUserId: l.buyerUserId || null,
    buyerWalletKey: l.buyerWalletKey || null,
    buyerWalletAddress: l.buyerWalletAddress || null,
    orderMemo: l.orderMemo || null,
    lockUntil: l.lockUntil ? Number(l.lockUntil) : null,
    buyTxHash: l.buyTxHash || null,
    sellerNetA9Raw: l.sellerNetA9Raw ? String(l.sellerNetA9Raw) : null,
    teamFeeA9Raw: l.teamFeeA9Raw ? String(l.teamFeeA9Raw) : null,
    createdAt: Number(l.createdAt || 0),
    updatedAt: Number(l.updatedAt || 0),
  };
}

export class QuestCardEngine {
  constructor({ teamWalletAddress = DEFAULT_TEAM_WALLET } = {}) {
    this.teamWalletAddress = teamWalletAddress;
    this.teamWalletKey = addressKey(teamWalletAddress);
    this.cards = new Map();
    this.newbieClaims = new Map();
    this.listings = new Map();
    this.stakeIntents = new Map();
    this.discountVouchers = new Map(); // `${userId}:${roundId}` -> record
    this.supplyCaps = new Map(); // `${roundId}:${tier}` -> { maxSupply, mintedCount }
    this.serialCounters = { T4: 0, T5: 0 };
    this.events = [];
  }

  _logEvent(eventType, cardId, actorUserId, detail, nowSec) {
    this.events.push({
      eventId: `qce_${randomHex(6)}`,
      cardId: cardId || null,
      eventType,
      actorUserId: actorUserId ? String(actorUserId) : null,
      detail,
      createdAt: nowSec,
    });
  }

  _nextSerial(tier) {
    if (!QUEST_CARD_TIERS[tier]?.serialTracked) return null;
    this.serialCounters[tier] = (this.serialCounters[tier] || 0) + 1;
    return this.serialCounters[tier];
  }

  _releaseExpiredLocks(nowSec) {
    for (const l of this.listings.values()) {
      if (l.status === 'LOCKED' && l.lockUntil && nowSec >= l.lockUntil) {
        l.status = 'OPEN';
        l.buyerUserId = null;
        l.buyerWalletKey = null;
        l.buyerWalletAddress = null;
        l.orderMemo = null;
        l.lockUntil = null;
        l.updatedAt = nowSec;
      }
    }
  }

  async getRoundSupplyStatus(roundId) {
    const rId = Number(roundId);
    const out = {};
    for (const tier of ['T4', 'T5']) {
      const key = `${rId}:${tier}`;
      const rec = this.supplyCaps.get(key) || { maxSupply: DEFAULT_ROUND_SUPPLY_CAPS[tier], mintedCount: 0 };
      out[tier] = {
        roundId: rId,
        tier,
        maxSupply: rec.maxSupply,
        mintedCount: rec.mintedCount,
        remaining: Math.max(0, rec.maxSupply - rec.mintedCount),
      };
    }
    return out;
  }

  async setRoundSupplyCap({ roundId, tier, maxSupply }, nowSec = Math.floor(Date.now() / 1000)) {
    const t = normalizeTier(tier);
    if (t !== 'T4' && t !== 'T5') throw new QuestCardError('BAD_REQUEST', 'supply cap only applies to T4/T5', 400);
    const rId = Number(roundId);
    const cap = Math.max(0, Math.floor(Number(maxSupply)));
    const key = `${rId}:${t}`;
    const cur = this.supplyCaps.get(key) || { maxSupply: cap, mintedCount: 0 };
    cur.maxSupply = cap;
    cur.updatedAt = nowSec;
    this.supplyCaps.set(key, cur);
    return { roundId: rId, tier: t, maxSupply: cur.maxSupply, mintedCount: cur.mintedCount, remaining: Math.max(0, cur.maxSupply - cur.mintedCount) };
  }

  async mintCard(
    { userId, walletAddress = null, tier, tradable = true, fusable = null, sourceKind = 'EVENT', sourceRef = null, roundId = null, enforceSupplyCap = false },
    nowSec = Math.floor(Date.now() / 1000),
  ) {
    const uid = String(userId || '').trim();
    if (!uid) throw new QuestCardError('BAD_REQUEST', 'userId required', 400);
    const t = normalizeTier(tier);
    const spec = QUEST_CARD_TIERS[t];
    const rId = roundId ? Number(roundId) : null;

    if (enforceSupplyCap && rId && (t === 'T4' || t === 'T5')) {
      const key = `${rId}:${t}`;
      const capRec = this.supplyCaps.get(key) || { maxSupply: DEFAULT_ROUND_SUPPLY_CAPS[t], mintedCount: 0 };
      if (capRec.mintedCount >= capRec.maxSupply) {
        return null; // Supply cap exhausted for this round
      }
      capRec.mintedCount += 1;
      capRec.updatedAt = nowSec;
      this.supplyCaps.set(key, capRec);
    }

    const canFuse = fusable !== null ? Boolean(fusable) : Boolean(tradable && spec.fusableTo !== null);
    const rec = {
      cardId: `qc_${randomHex(6)}`,
      serialNo: this._nextSerial(t),
      ownerUserId: uid,
      ownerWalletKey: walletAddress ? addressKey(walletAddress) : null,
      tier: t,
      faceValueRaw: spec.faceValueRaw,
      tradable: Boolean(tradable),
      fusable: Boolean(canFuse && spec.fusableTo !== null),
      sourceKind: String(sourceKind || 'EVENT'),
      sourceRef: sourceRef ? String(sourceRef) : null,
      status: 'OWNED',
      lockedRoundId: null,
      createdAt: nowSec,
      updatedAt: nowSec,
    };
    this.cards.set(rec.cardId, rec);
    this._logEvent('MINT', rec.cardId, uid, { tier: t, tradable: rec.tradable, fusable: rec.fusable, sourceKind: rec.sourceKind, sourceRef: rec.sourceRef }, nowSec);
    return formatCardRecord(rec);
  }

  async claimNewbieCards({ userId, walletAddress = null }, nowSec = Math.floor(Date.now() / 1000)) {
    const uid = String(userId || '').trim();
    if (!uid) throw new QuestCardError('BAD_REQUEST', 'userId required', 400);
    if (this.newbieClaims.has(uid)) {
      const existing = [...this.cards.values()]
        .filter((c) => c.ownerUserId === uid && c.sourceKind === 'NEWBIE_FREE')
        .map(formatCardRecord);
      return { claimed: false, alreadyClaimed: true, count: existing.length, cards: existing };
    }
    const cards = [];
    for (let i = 0; i < NEWBIE_FREE_CARD_COUNT; i += 1) {
      const card = await this.mintCard(
        {
          userId: uid,
          walletAddress,
          tier: 'T1',
          tradable: false,
          fusable: false,
          sourceKind: 'NEWBIE_FREE',
          sourceRef: `newbie:${uid}:${i + 1}`,
        },
        nowSec,
      );
      cards.push(card);
    }
    this.newbieClaims.set(uid, {
      userId: uid,
      walletKey: walletAddress ? addressKey(walletAddress) : null,
      cardCount: cards.length,
      claimedAt: nowSec,
    });
    this._logEvent('NEWBIE_CLAIM', null, uid, { count: cards.length }, nowSec);
    return { claimed: true, alreadyClaimed: false, count: cards.length, cards };
  }

  async mintChestCards(
    { userId, walletAddress = null, skuId, orderId, roundId = null, inFirst6h = false, randomFn = null },
    nowSec = Math.floor(Date.now() / 1000),
  ) {
    const spec = CHEST_QUEST_CARD_DROPS[String(skuId || '').trim()];
    if (!spec) throw new QuestCardError('UNKNOWN_SKU', `unknown chest skuId: ${skuId}`, 400);
    const uid = String(userId || '').trim();
    const oid = String(orderId || '').trim();
    if (!uid || !oid) throw new QuestCardError('BAD_REQUEST', 'userId and orderId required', 400);

    // Idempotent per orderId
    const existing = [...this.cards.values()].filter((c) => c.sourceKind === 'CHEST' && c.sourceRef === oid);
    if (existing.length > 0) {
      return { minted: false, cards: existing.map(formatCardRecord), rareDropped: existing.some((c) => c.tier === 'T4' || c.tier === 'T5') };
    }

    const minted = [];
    for (const item of spec.guaranteed) {
      for (let i = 0; i < item.count; i += 1) {
        const card = await this.mintCard(
          { userId: uid, walletAddress, tier: item.tier, tradable: true, sourceKind: 'CHEST', sourceRef: oid, roundId, enforceSupplyCap: false },
          nowSec,
        );
        if (card) minted.push(card);
      }
    }
    for (const drop of spec.bonusDrops) {
      const probBps = inFirst6h ? Math.min(10000, Math.floor((drop.baseProbBps * 3) / 2)) : drop.baseProbBps;
      if (secureRandomBps(randomFn) < probBps) {
        for (let i = 0; i < drop.count; i += 1) {
          const card = await this.mintCard(
            { userId: uid, walletAddress, tier: drop.tier, tradable: true, sourceKind: 'CHEST', sourceRef: oid, roundId, enforceSupplyCap: true },
            nowSec,
          );
          if (card) minted.push(card);
        }
      }
    }
    return {
      minted: true,
      cards: minted,
      rareDropped: minted.some((c) => c.tier === 'T4' || c.tier === 'T5'),
    };
  }

  async listUserCards(userId, { status = null, tier = null } = {}) {
    const uid = String(userId || '').trim();
    const items = [...this.cards.values()]
      .filter((c) => c.ownerUserId === uid)
      .filter((c) => (!status ? c.status !== 'FUSED_BURNED' : c.status === status))
      .filter((c) => (!tier ? true : c.tier === normalizeTier(tier)))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(formatCardRecord);

    const summaryByTier = {};
    for (const t of TIER_ORDER) {
      const owned = items.filter((c) => c.tier === t && c.status === 'OWNED');
      summaryByTier[t] = {
        owned: owned.length,
        tradableOwned: owned.filter((c) => c.tradable).length,
        fusableOwned: owned.filter((c) => c.fusable).length,
        listed: items.filter((c) => c.tier === t && c.status === 'LISTED').length,
      };
    }
    const vouchers = [...this.discountVouchers.values()].filter((v) => v.userId === uid && v.status === 'AVAILABLE');
    return {
      cards: items,
      summaryByTier,
      newbieClaimed: this.newbieClaims.has(uid),
      discountVouchers: vouchers,
    };
  }

  async fuseCards(
    { userId, walletAddress, cardIds, fusionFeeTxHash = null },
    nowSec = Math.floor(Date.now() / 1000),
  ) {
    const uid = String(userId || '').trim();
    if (!uid || !walletAddress) throw new QuestCardError('BAD_REQUEST', 'userId and walletAddress required', 400);
    const ids = [...new Set((Array.isArray(cardIds) ? cardIds : []).map((x) => String(x || '').trim()).filter(Boolean))];
    if (ids.length !== FUSION_INPUT_COUNT) {
      throw new QuestCardError('FUSION_COUNT_INVALID', `11合1合成需要正好 ${FUSION_INPUT_COUNT} 张同级可交易冲关卡`, 400);
    }

    const targets = ids.map((id) => this.cards.get(id)).filter(Boolean);
    if (targets.length !== FUSION_INPUT_COUNT) {
      throw new QuestCardError('CARD_NOT_FOUND', '部分冲关卡不存在', 404);
    }
    const baseTier = targets[0].tier;
    const spec = QUEST_CARD_TIERS[baseTier];
    if (!spec?.fusableTo) {
      throw new QuestCardError('FUSION_TIER_FORBIDDEN', `${baseTier} 不可向上合成（T4/T5 仅限稀缺产出，不可合成）`, 400);
    }
    for (const c of targets) {
      if (c.ownerUserId !== uid) throw new QuestCardError('FORBIDDEN', '只能合成自己持有的冲关卡', 403);
      if (c.tier !== baseTier) throw new QuestCardError('FUSION_TIER_MISMATCH', '合成的 11 张卡必须为同一档位', 400);
      if (c.status !== 'OWNED') throw new QuestCardError('CARD_NOT_AVAILABLE', '挂单中或已锁定的冲关卡不可合成', 409);
      if (!c.tradable || !c.fusable) throw new QuestCardError('CARD_NOT_FUSABLE', '新人免费白卡或绑定卡不可参与合成', 400);
    }

    for (const c of targets) {
      c.status = 'FUSED_BURNED';
      c.updatedAt = nowSec;
    }
    const output = await this.mintCard(
      {
        userId: uid,
        walletAddress,
        tier: spec.fusableTo,
        tradable: true,
        sourceKind: 'FUSION',
        sourceRef: fusionFeeTxHash || ids[0],
      },
      nowSec,
    );
    this._logEvent(
      'FUSE',
      output.cardId,
      uid,
      {
        fromTier: baseTier,
        toTier: spec.fusableTo,
        burnedCardIds: ids,
        fusionFeeA9Raw: spec.fusionFeeA9Raw,
        teamWalletAddress: this.teamWalletAddress,
        fusionFeeTxHash: fusionFeeTxHash || null,
      },
      nowSec,
    );
    return {
      outputCard: output,
      burnedCount: FUSION_INPUT_COUNT,
      fusionFeeA9Raw: spec.fusionFeeA9Raw,
      teamWalletAddress: this.teamWalletAddress,
    };
  }

  async createStakeIntent(
    { userId, walletAddress, roundId, cardIds },
    nowSec = Math.floor(Date.now() / 1000),
  ) {
    const uid = String(userId || '').trim();
    const rId = Number(roundId);
    if (!uid || !walletAddress || !Number.isInteger(rId) || rId < 1) {
      throw new QuestCardError('BAD_REQUEST', 'userId, walletAddress and valid roundId required', 400);
    }
    const wKey = addressKey(walletAddress);
    const ids = [...new Set((Array.isArray(cardIds) ? cardIds : []).map((x) => String(x || '').trim()).filter(Boolean))];
    if (ids.length < 1 || ids.length > MAX_SLOTS_PER_ROUND) {
      throw new QuestCardError('SLOT_LIMIT_EXCEEDED', `单轮最多插入 ${MAX_SLOTS_PER_ROUND} 张冲关卡`, 400);
    }

    // Count cards already locked/verified in this round by this user OR wallet
    let usedSlots = 0;
    let usedFreeSlots = 0;
    for (const intent of this.stakeIntents.values()) {
      if (intent.roundId === rId && (intent.status === 'PENDING' || intent.status === 'VERIFIED') && (intent.userId === uid || intent.walletKey === wKey)) {
        usedSlots += intent.cardCount;
        usedFreeSlots += intent.freeCardCount;
      }
    }
    if (usedSlots + ids.length > MAX_SLOTS_PER_ROUND) {
      throw new QuestCardError('SLOT_LIMIT_EXCEEDED', `本轮已占用 ${usedSlots} 个卡槽，最多插入 ${MAX_SLOTS_PER_ROUND} 张冲关卡`, 400);
    }

    const cards = ids.map((id) => this.cards.get(id)).filter(Boolean);
    if (cards.length !== ids.length) throw new QuestCardError('CARD_NOT_FOUND', '部分冲关卡不存在', 404);

    let freeCount = 0;
    let totalFace = 0n;
    let highestRank = 0;
    let highestTier = 'T1';
    for (const c of cards) {
      if (c.ownerUserId !== uid) throw new QuestCardError('FORBIDDEN', '只能使用自己持有的冲关卡', 403);
      if (c.status !== 'OWNED') throw new QuestCardError('CARD_NOT_AVAILABLE', '卡片处于挂单或已使用状态', 409);
      if (c.sourceKind === 'NEWBIE_FREE') freeCount += 1;
      totalFace += BigInt(c.faceValueRaw);
      const rank = QUEST_CARD_TIERS[c.tier].rank;
      if (rank > highestRank) {
        highestRank = rank;
        highestTier = c.tier;
      }
    }
    if (usedFreeSlots + freeCount > MAX_NEWBIE_FREE_SLOTS_PER_ROUND) {
      throw new QuestCardError('NEWBIE_SLOT_LIMIT', `新人免费白卡单轮最多插入 ${MAX_NEWBIE_FREE_SLOTS_PER_ROUND} 张，其余卡槽请使用可交易冲关卡`, 400);
    }

    for (const c of cards) {
      c.status = 'LOCKED_IN_ROUND';
      c.lockedRoundId = rId;
      c.updatedAt = nowSec;
    }

    const intent = {
      intentId: `qsi_${randomHex(6)}`,
      roundId: rId,
      userId: uid,
      walletKey: wKey,
      walletAddress,
      cardIds: ids,
      cardCount: ids.length,
      freeCardCount: freeCount,
      highestTier,
      totalFaceRaw: totalFace.toString(),
      stakeTxHash: null,
      cardVerified: false,
      status: 'PENDING',
      createdAt: nowSec,
      updatedAt: nowSec,
    };
    this.stakeIntents.set(intent.intentId, intent);
    this._logEvent('STAKE_INTENT', ids[0], uid, { intentId: intent.intentId, roundId: rId, cardIds: ids, totalFaceRaw: intent.totalFaceRaw }, nowSec);
    return { ...intent, requiredStakeA9Raw: intent.totalFaceRaw, totalSlotsUsedInRound: usedSlots + ids.length };
  }

  async verifyStakeIntent(
    { intentId, userId, stakeTxHash, onchainStakeRaw },
    nowSec = Math.floor(Date.now() / 1000),
  ) {
    const intent = this.stakeIntents.get(String(intentId || '').trim());
    if (!intent) throw new QuestCardError('INTENT_NOT_FOUND', '未找到对应插卡预登记记录', 404);
    if (userId && intent.userId !== String(userId)) throw new QuestCardError('FORBIDDEN', '无权核销他人的插卡记录', 403);
    if (intent.status === 'VERIFIED') return { ...intent, alreadyVerified: true, grantedDiscountVoucher: null };
    if (intent.status !== 'PENDING') throw new QuestCardError('INVALID_STATE', `intent is ${intent.status}`, 409);

    const paid = parsePositiveBigInt(onchainStakeRaw, 'onchainStakeRaw');
    if (paid < BigInt(intent.totalFaceRaw)) {
      throw new QuestCardError('STAKE_AMOUNT_MISMATCH', '链上锁仓金额小于所选冲关卡总额度', 400);
    }
    if (!String(stakeTxHash || '').trim()) {
      throw new QuestCardError('TX_HASH_REQUIRED', 'stakeTxHash required', 400);
    }

    intent.status = 'VERIFIED';
    intent.cardVerified = true;
    intent.stakeTxHash = String(stakeTxHash).trim();
    intent.updatedAt = nowSec;
    for (const cid of intent.cardIds) {
      const c = this.cards.get(cid);
      if (c) {
        c.status = 'CONSUMED';
        c.updatedAt = nowSec;
      }
    }

    // 3-slot full-fill reward: grant 1 next-round 50% off market fee voucher (4% -> 2%)
    let totalVerifiedSlots = 0;
    for (const it of this.stakeIntents.values()) {
      if (it.roundId === intent.roundId && it.userId === intent.userId && it.status === 'VERIFIED') {
        totalVerifiedSlots += it.cardCount;
      }
    }
    let grantedDiscountVoucher = null;
    if (totalVerifiedSlots >= MAX_SLOTS_PER_ROUND) {
      const nextRoundId = intent.roundId + 1;
      const vKey = `${intent.userId}:${nextRoundId}`;
      if (!this.discountVouchers.has(vKey)) {
        grantedDiscountVoucher = {
          voucherId: `qdv_${randomHex(6)}`,
          userId: intent.userId,
          validRoundId: nextRoundId,
          feeBps: MARKET_DISCOUNT_FEE_BPS,
          status: 'AVAILABLE',
          usedListingId: null,
          createdAt: nowSec,
          updatedAt: nowSec,
        };
        this.discountVouchers.set(vKey, grantedDiscountVoucher);
      }
    }

    this._logEvent('STAKE_VERIFIED', intent.cardIds[0], intent.userId, { intentId: intent.intentId, stakeTxHash: intent.stakeTxHash, totalVerifiedSlots }, nowSec);
    return {
      ...intent,
      alreadyVerified: false,
      eligibleForHighTierDrops: QUEST_CARD_TIERS[intent.highestTier].rank >= 3,
      grantedDiscountVoucher,
    };
  }

  async isWalletCardVerifiedForRound(walletAddress, roundId) {
    const wKey = addressKey(walletAddress);
    const rId = Number(roundId);
    for (const it of this.stakeIntents.values()) {
      if (it.walletKey === wKey && it.roundId === rId && it.cardVerified) {
        return { verified: true, highestTier: it.highestTier, eligibleForHighTierDrops: QUEST_CARD_TIERS[it.highestTier].rank >= 3 };
      }
    }
    return { verified: false, highestTier: null, eligibleForHighTierDrops: false };
  }

  async createListing(
    { userId, walletAddress, cardId, askA9Raw },
    nowSec = Math.floor(Date.now() / 1000),
  ) {
    this._releaseExpiredLocks(nowSec);
    const uid = String(userId || '').trim();
    if (!uid || !walletAddress) throw new QuestCardError('BAD_REQUEST', 'userId and walletAddress required', 400);
    const ask = parsePositiveBigInt(askA9Raw, 'askA9Raw');
    if (ask < MIN_LISTING_PRICE_RAW) throw new QuestCardError('PRICE_TOO_LOW', '挂单价格不得低于 1 A9', 400);

    const card = this.cards.get(String(cardId || '').trim());
    if (!card) throw new QuestCardError('CARD_NOT_FOUND', '未找到对应冲关卡', 404);
    if (card.ownerUserId !== uid) throw new QuestCardError('FORBIDDEN', '只能挂售自己持有的冲关卡', 403);
    if (!card.tradable) throw new QuestCardError('CARD_NOT_TRADABLE', '新人免费白卡或官方兜底绑定卡不可挂售', 400);
    if (card.status !== 'OWNED') throw new QuestCardError('CARD_NOT_AVAILABLE', '该冲关卡当前不可挂售', 409);

    card.status = 'LISTED';
    card.updatedAt = nowSec;
    const listing = {
      listingId: `qcl_${randomHex(6)}`,
      cardId: card.cardId,
      sellerUserId: uid,
      sellerWalletKey: addressKey(walletAddress),
      sellerWalletAddress: walletAddress,
      tier: card.tier,
      faceValueRaw: card.faceValueRaw,
      askA9Raw: ask.toString(),
      feeBps: MARKET_DEFAULT_FEE_BPS,
      status: 'OPEN',
      buyerUserId: null,
      buyerWalletKey: null,
      buyerWalletAddress: null,
      orderMemo: null,
      lockUntil: null,
      buyTxHash: null,
      sellerNetA9Raw: null,
      teamFeeA9Raw: null,
      createdAt: nowSec,
      updatedAt: nowSec,
    };
    this.listings.set(listing.listingId, listing);
    this._logEvent('LIST', card.cardId, uid, { listingId: listing.listingId, askA9Raw: listing.askA9Raw }, nowSec);
    return formatListingRecord(listing);
  }

  async cancelListing({ userId, listingId }, nowSec = Math.floor(Date.now() / 1000)) {
    this._releaseExpiredLocks(nowSec);
    const listing = this.listings.get(String(listingId || '').trim());
    if (!listing) throw new QuestCardError('LISTING_NOT_FOUND', '未找到对应挂单', 404);
    if (listing.sellerUserId !== String(userId || '').trim()) throw new QuestCardError('FORBIDDEN', '只能撤销自己的挂单', 403);
    if (listing.status === 'LOCKED') {
      throw new QuestCardError('LISTING_LOCKED', '该挂单已被买家锁定支付中，锁定期内禁止撤单', 409);
    }
    if (listing.status !== 'OPEN') throw new QuestCardError('INVALID_STATE', `listing is ${listing.status}`, 409);

    listing.status = 'CANCELLED';
    listing.updatedAt = nowSec;
    const card = this.cards.get(listing.cardId);
    if (card && card.status === 'LISTED') {
      card.status = 'OWNED';
      card.updatedAt = nowSec;
    }
    this._logEvent('CANCEL', listing.cardId, listing.sellerUserId, { listingId: listing.listingId }, nowSec);
    return formatListingRecord(listing);
  }

  async updateListingPrice({ userId, listingId, askA9Raw }, nowSec = Math.floor(Date.now() / 1000)) {
    this._releaseExpiredLocks(nowSec);
    const uid = String(userId || '').trim();
    const listing = this.listings.get(String(listingId || '').trim());
    if (!listing) throw new QuestCardError('LISTING_NOT_FOUND', '未找到对应挂单', 404);
    if (listing.sellerUserId !== uid) throw new QuestCardError('FORBIDDEN', '只能修改自己的挂单价格', 403);
    if (listing.status === 'LOCKED') throw new QuestCardError('LISTING_LOCKED', '该挂单已被买家锁定支付中，锁定期内禁止改价', 409);
    if (listing.status !== 'OPEN') throw new QuestCardError('INVALID_STATE', `listing is ${listing.status}`, 409);

    const ask = parsePositiveBigInt(askA9Raw, 'askA9Raw');
    if (ask < MIN_LISTING_PRICE_RAW) throw new QuestCardError('PRICE_TOO_LOW', '挂单价格不得低于 1 A9', 400);
    const split = computeMarketSplit(ask, listing.feeBps);
    listing.askA9Raw = ask.toString();
    listing.sellerNetA9Raw = split.sellerNetA9Raw;
    listing.teamFeeA9Raw = split.teamFeeA9Raw;
    listing.updatedAt = nowSec;
    this._logEvent('REPRICE', listing.cardId, uid, { listingId: listing.listingId, askA9Raw: listing.askA9Raw, feeBps: split.feeBps }, nowSec);
    return formatListingRecord(listing);
  }

  async listUserMarketOrders({ userId, status = null, limit = 50 } = {}, nowSec = Math.floor(Date.now() / 1000)) {
    this._releaseExpiredLocks(nowSec);
    const uid = String(userId || '').trim();
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
    const items = [...this.listings.values()]
      .filter((l) => l.sellerUserId === uid || l.buyerUserId === uid)
      .filter((l) => (!status ? true : l.status === status))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, safeLimit)
      .map((l) => ({ ...formatListingRecord(l), role: l.sellerUserId === uid ? 'seller' : 'buyer' }));
    return { items };
  }

  async listMarketListings({ tier = null, limit = 50, roundId = null } = {}, nowSec = Math.floor(Date.now() / 1000)) {
    this._releaseExpiredLocks(nowSec);
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
    const filterTier = tier ? normalizeTier(tier) : null;
    const openAll = [...this.listings.values()].filter((l) => l.status === 'OPEN');
    const filtered = openAll
      .filter((l) => (!filterTier ? true : l.tier === filterTier))
      .sort((a, b) => {
        const diff = BigInt(a.askA9Raw) - BigInt(b.askA9Raw);
        if (diff !== 0n) return diff < 0n ? -1 : 1;
        return a.createdAt - b.createdAt;
      })
      .slice(0, safeLimit)
      .map(formatListingRecord);

    const floorByTier = {};
    for (const t of TIER_ORDER) {
      const same = openAll.filter((l) => l.tier === t);
      let floor = null;
      for (const s of same) {
        const p = BigInt(s.askA9Raw);
        if (floor === null || p < floor) floor = p;
      }
      floorByTier[t] = {
        openCount: same.length,
        floorA9Raw: floor !== null ? floor.toString() : null,
        lowStockPulse: (t === 'T4' || t === 'T5') && same.length > 0 && same.length < 5,
        officialCapPriceRaw: QUEST_CARD_TIERS[t].officialCapPriceRaw,
      };
    }
    const recentTrades = [...this.listings.values()]
      .filter((l) => l.status === 'FILLED')
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 10)
      .map((l) => ({
        listingId: l.listingId,
        tier: l.tier,
        askA9Raw: l.askA9Raw,
        filledAt: l.updatedAt,
      }));
    const supplyCaps = roundId ? await this.getRoundSupplyStatus(roundId) : null;
    return { items: filtered, floorByTier, recentTrades, supplyCaps, teamWalletAddress: this.teamWalletAddress };
  }

  async lockListingForBuy(
    { listingId, buyerUserId, buyerWalletAddress, currentRoundId = null },
    nowSec = Math.floor(Date.now() / 1000),
  ) {
    this._releaseExpiredLocks(nowSec);
    const uid = String(buyerUserId || '').trim();
    if (!uid || !buyerWalletAddress) throw new QuestCardError('BAD_REQUEST', 'buyerUserId and buyerWalletAddress required', 400);
    const listing = this.listings.get(String(listingId || '').trim());
    if (!listing) throw new QuestCardError('LISTING_NOT_FOUND', '未找到对应挂单', 404);
    if (listing.status !== 'OPEN') throw new QuestCardError('LISTING_UNAVAILABLE', '该挂单已被抢先锁定或成交', 409);

    const bKey = addressKey(buyerWalletAddress);
    if (listing.sellerUserId === uid || listing.sellerWalletKey === bKey) {
      throw new QuestCardError('SELF_TRADE_FORBIDDEN', '严禁自买自卖', 400);
    }

    let feeBps = MARKET_DEFAULT_FEE_BPS;
    let appliedVoucherId = null;
    if (currentRoundId) {
      const vKey = `${uid}:${Number(currentRoundId)}`;
      const voucher = this.discountVouchers.get(vKey);
      if (voucher && voucher.status === 'AVAILABLE') {
        feeBps = voucher.feeBps;
        appliedVoucherId = voucher.voucherId;
      }
    }

    const split = computeMarketSplit(listing.askA9Raw, feeBps);
    const memo = `A9MKT:${listing.listingId}:${randomHex(4)}`;
    listing.status = 'LOCKED';
    listing.buyerUserId = uid;
    listing.buyerWalletKey = bKey;
    listing.buyerWalletAddress = buyerWalletAddress;
    listing.orderMemo = memo;
    listing.feeBps = split.feeBps;
    listing.sellerNetA9Raw = split.sellerNetA9Raw;
    listing.teamFeeA9Raw = split.teamFeeA9Raw;
    listing.lockUntil = nowSec + MARKET_LOCK_TTL_SEC;
    listing.updatedAt = nowSec;

    this._logEvent('LOCK', listing.cardId, uid, { listingId: listing.listingId, memo, lockUntil: listing.lockUntil, feeBps: split.feeBps }, nowSec);
    return {
      listing: formatListingRecord(listing),
      appliedVoucherId,
      frontendCountdownSec: MARKET_FRONTEND_COUNTDOWN_SEC,
      backendLockSec: MARKET_LOCK_TTL_SEC,
      dualTransferPlan: {
        memo,
        sellerTransfer: { to: listing.sellerWalletAddress, a9AmountRaw: split.sellerNetA9Raw, memo },
        teamFeeTransfer: { to: this.teamWalletAddress, a9AmountRaw: split.teamFeeA9Raw, memo },
      },
    };
  }

  async confirmListingTrade(
    { listingId, buyerUserId, txHash, sellerPaidA9Raw, teamFeePaidA9Raw, memo, currentRoundId = null },
    nowSec = Math.floor(Date.now() / 1000),
  ) {
    const listing = this.listings.get(String(listingId || '').trim());
    if (!listing) throw new QuestCardError('LISTING_NOT_FOUND', '未找到对应挂单', 404);
    if (listing.status === 'FILLED') return { listing: formatListingRecord(listing), alreadyFilled: true };

    const uid = String(buyerUserId || '').trim();
    if (listing.status !== 'LOCKED' || listing.buyerUserId !== uid) {
      // Late payment after lock expiry -> record into refund_queue audit
      this._logEvent('REFUND_QUEUE', listing.cardId, uid, { listingId: listing.listingId, txHash, reason: 'LOCK_EXPIRED_OR_NOT_OWNER', sellerPaidA9Raw, teamFeePaidA9Raw }, nowSec);
      throw new QuestCardError('LOCK_EXPIRED', '锁单已超时失效，该笔支付已记入异常核对队列', 409);
    }
    if (listing.lockUntil && nowSec > listing.lockUntil) {
      this._releaseExpiredLocks(nowSec);
      this._logEvent('REFUND_QUEUE', listing.cardId, uid, { listingId: listing.listingId, txHash, reason: 'LOCK_EXPIRED_AT_CONFIRM', sellerPaidA9Raw, teamFeePaidA9Raw }, nowSec);
      throw new QuestCardError('LOCK_EXPIRED', '锁单已超时失效，该笔支付已记入异常核对队列', 409);
    }
    if (!String(txHash || '').trim() || String(memo || '').trim() !== listing.orderMemo) {
      throw new QuestCardError('PAYMENT_MEMO_MISMATCH', '交易哈希或支付备注不匹配', 400);
    }

    const sPaid = parsePositiveBigInt(sellerPaidA9Raw, 'sellerPaidA9Raw');
    const tPaid = BigInt(String(teamFeePaidA9Raw ?? '0'));
    if (sPaid < BigInt(listing.sellerNetA9Raw) || tPaid < BigInt(listing.teamFeeA9Raw)) {
      this._logEvent('REFUND_QUEUE', listing.cardId, uid, { listingId: listing.listingId, txHash, reason: 'UNDERPAID', sellerPaidA9Raw, teamFeePaidA9Raw }, nowSec);
      throw new QuestCardError('PAYMENT_UNDERPAID', '实付 A9 金额不足，已记入异常核对队列', 400);
    }

    listing.status = 'FILLED';
    listing.buyTxHash = String(txHash).trim();
    listing.updatedAt = nowSec;
    const card = this.cards.get(listing.cardId);
    if (card) {
      card.ownerUserId = listing.buyerUserId;
      card.ownerWalletKey = listing.buyerWalletKey;
      card.status = 'OWNED';
      card.updatedAt = nowSec;
    }
    if (currentRoundId && listing.feeBps === MARKET_DISCOUNT_FEE_BPS) {
      const vKey = `${uid}:${Number(currentRoundId)}`;
      const voucher = this.discountVouchers.get(vKey);
      if (voucher && voucher.status === 'AVAILABLE') {
        voucher.status = 'USED';
        voucher.usedListingId = listing.listingId;
        voucher.updatedAt = nowSec;
      }
    }
    this._logEvent('FILL', listing.cardId, uid, { listingId: listing.listingId, txHash: listing.buyTxHash, askA9Raw: listing.askA9Raw, teamFeeA9Raw: listing.teamFeeA9Raw }, nowSec);
    return { listing: formatListingRecord(listing), card: formatCardRecord(card), alreadyFilled: false };
  }

  async buyOfficialCapCard(
    { userId, walletAddress, tier, txHash, paidA9Raw },
    nowSec = Math.floor(Date.now() / 1000),
  ) {
    const t = normalizeTier(tier);
    const spec = QUEST_CARD_TIERS[t];
    if (!spec.officialCapPriceRaw) {
      throw new QuestCardError('CAP_VALVE_UNAVAILABLE', `${t} 无官方封顶价兜底通道，请直接在集市购买`, 400);
    }
    const paid = parsePositiveBigInt(paidA9Raw, 'paidA9Raw');
    if (paid < BigInt(spec.officialCapPriceRaw)) {
      throw new QuestCardError('PAYMENT_UNDERPAID', `官方封顶价需支付 ${spec.officialCapPriceRaw} raw A9`, 400);
    }
    if (!String(txHash || '').trim()) throw new QuestCardError('TX_HASH_REQUIRED', 'txHash required', 400);

    const card = await this.mintCard(
      {
        userId,
        walletAddress,
        tier: t,
        tradable: false, // Official cap card is strictly bound & non-tradable
        fusable: false,
        sourceKind: 'OFFICIAL_CAP',
        sourceRef: String(txHash).trim(),
      },
      nowSec,
    );
    this._logEvent('OFFICIAL_CAP', card.cardId, userId, { tier: t, txHash, paidA9Raw: paid.toString(), teamWalletAddress: this.teamWalletAddress }, nowSec);
    return { card, paidA9Raw: paid.toString(), teamWalletAddress: this.teamWalletAddress };
  }
}
