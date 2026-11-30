// A9 Protocol — Cloudflare D1 / SQLite Atomic Store for Quest Cards & Secondary Market (Migration 0019).
// Uses conditional UPDATEs and db.batch() for race-safe 3-minute locking, 11-to-1 fusion, and newbie claims.

import { addressKey } from './ton-address.mjs';
import { randomHex } from './auth.mjs';
import {
  QUEST_CARD_TIERS,
  TIER_ORDER,
  CHEST_QUEST_CARD_DROPS,
  DEFAULT_ROUND_SUPPLY_CAPS,
  DEFAULT_TEAM_WALLET,
  NEWBIE_FREE_CARD_COUNT,
  MAX_SLOTS_PER_ROUND,
  MAX_NEWBIE_FREE_SLOTS_PER_ROUND,
  FUSION_INPUT_COUNT,
  MARKET_DEFAULT_FEE_BPS,
  MARKET_DISCOUNT_FEE_BPS,
  MARKET_LOCK_TTL_SEC,
  MARKET_FRONTEND_COUNTDOWN_SEC,
  MIN_LISTING_PRICE_RAW,
  QuestCardError,
  normalizeTier,
  parsePositiveBigInt,
  computeMarketSplit,
  formatCardRecord,
  formatListingRecord,
} from './quest-card-engine.mjs';

function mapCardRow(r) {
  if (!r) return null;
  return formatCardRecord({
    cardId: r.card_id,
    serialNo: r.serial_no,
    ownerUserId: r.owner_user_id,
    ownerWalletKey: r.owner_wallet_key,
    tier: r.tier,
    faceValueRaw: r.face_value_raw,
    tradable: Number(r.tradable) === 1,
    fusable: Number(r.fusable) === 1,
    sourceKind: r.source_kind,
    sourceRef: r.source_ref,
    status: r.status,
    lockedRoundId: r.locked_round_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  });
}

function mapListingRow(r) {
  if (!r) return null;
  return formatListingRecord({
    listingId: r.listing_id,
    cardId: r.card_id,
    sellerUserId: r.seller_user_id,
    sellerWalletKey: r.seller_wallet_key,
    sellerWalletAddress: r.seller_wallet_address,
    tier: r.tier,
    faceValueRaw: r.face_value_raw,
    askA9Raw: r.ask_a9_raw,
    feeBps: r.fee_bps,
    status: r.status,
    buyerUserId: r.buyer_user_id,
    buyerWalletKey: r.buyer_wallet_key,
    buyerWalletAddress: r.buyer_wallet_address,
    orderMemo: r.order_memo,
    lockUntil: r.lock_until,
    buyTxHash: r.buy_tx_hash,
    sellerNetA9Raw: r.seller_net_a9_raw,
    teamFeeA9Raw: r.team_fee_a9_raw,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  });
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

export class D1QuestCardEngine {
  constructor({ db, teamWalletAddress = DEFAULT_TEAM_WALLET } = {}) {
    if (!db) throw new Error('D1QuestCardEngine requires db');
    this.db = db;
    this.teamWalletAddress = teamWalletAddress;
    this.teamWalletKey = addressKey(teamWalletAddress);
  }

  _eventStmt(eventType, cardId, actorUserId, detail, nowSec) {
    return this.db
      .prepare(
        `INSERT INTO quest_card_events (event_id, card_id, event_type, actor_user_id, detail_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(`qce_${randomHex(6)}`, cardId || null, eventType, actorUserId ? String(actorUserId) : null, JSON.stringify(detail || {}), nowSec);
  }

  async _releaseExpiredLocks(nowSec) {
    await this.db
      .prepare(
        `UPDATE quest_card_listings
         SET status = 'OPEN', buyer_user_id = NULL, buyer_wallet_key = NULL, buyer_wallet_address = NULL,
             order_memo = NULL, lock_until = NULL, updated_at = ?
         WHERE status = 'LOCKED' AND lock_until IS NOT NULL AND lock_until <= ?`,
      )
      .bind(nowSec, nowSec)
      .run();
  }

  async _nextSerial(tier) {
    if (!QUEST_CARD_TIERS[tier]?.serialTracked) return null;
    const row = await this.db
      .prepare('SELECT COALESCE(MAX(serial_no), 0) AS max_sn FROM quest_cards WHERE tier = ?')
      .bind(tier)
      .first();
    return Number(row?.max_sn || 0) + 1;
  }

  async getRoundSupplyStatus(roundId) {
    const rId = Number(roundId);
    const out = {};
    for (const tier of ['T4', 'T5']) {
      const row = await this.db
        .prepare('SELECT max_supply, minted_count FROM round_card_supply_caps WHERE round_id = ? AND tier = ?')
        .bind(rId, tier)
        .first();
      const maxSupply = row ? Number(row.max_supply) : DEFAULT_ROUND_SUPPLY_CAPS[tier];
      const mintedCount = row ? Number(row.minted_count) : 0;
      out[tier] = { roundId: rId, tier, maxSupply, mintedCount, remaining: Math.max(0, maxSupply - mintedCount) };
    }
    return out;
  }

  async setRoundSupplyCap({ roundId, tier, maxSupply }, nowSec = Math.floor(Date.now() / 1000)) {
    const t = normalizeTier(tier);
    if (t !== 'T4' && t !== 'T5') throw new QuestCardError('BAD_REQUEST', 'supply cap only applies to T4/T5', 400);
    const rId = Number(roundId);
    const cap = Math.max(0, Math.floor(Number(maxSupply)));
    await this.db
      .prepare(
        `INSERT INTO round_card_supply_caps (round_id, tier, max_supply, minted_count, updated_at)
         VALUES (?, ?, ?, 0, ?)
         ON CONFLICT(round_id, tier) DO UPDATE SET max_supply = excluded.max_supply, updated_at = excluded.updated_at`,
      )
      .bind(rId, t, cap, nowSec)
      .run();
    const status = await this.getRoundSupplyStatus(rId);
    return status[t];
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
      const defCap = DEFAULT_ROUND_SUPPLY_CAPS[t];
      await this.db
        .prepare(
          `INSERT OR IGNORE INTO round_card_supply_caps (round_id, tier, max_supply, minted_count, updated_at)
           VALUES (?, ?, ?, 0, ?)`,
        )
        .bind(rId, t, defCap, nowSec)
        .run();
      const upd = await this.db
        .prepare(
          `UPDATE round_card_supply_caps
           SET minted_count = minted_count + 1, updated_at = ?
           WHERE round_id = ? AND tier = ? AND minted_count < max_supply`,
        )
        .bind(nowSec, rId, t)
        .run();
      if (!upd?.meta?.changes) return null;
    }

    const canFuse = (fusable !== null ? Boolean(fusable) : Boolean(tradable && spec.fusableTo !== null)) && spec.fusableTo !== null;
    const cardId = `qc_${randomHex(6)}`;
    const serialNo = await this._nextSerial(t);
    const wKey = walletAddress ? addressKey(walletAddress) : null;

    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO quest_cards (
             card_id, serial_no, owner_user_id, owner_wallet_key, tier, face_value_raw,
             tradable, fusable, source_kind, source_ref, status, locked_round_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OWNED', NULL, ?, ?)`,
        )
        .bind(
          cardId,
          serialNo,
          uid,
          wKey,
          t,
          spec.faceValueRaw,
          tradable ? 1 : 0,
          canFuse ? 1 : 0,
          String(sourceKind || 'EVENT'),
          sourceRef ? String(sourceRef) : null,
          nowSec,
          nowSec,
        ),
      this._eventStmt('MINT', cardId, uid, { tier: t, tradable: Boolean(tradable), fusable: canFuse, sourceKind, sourceRef }, nowSec),
    ]);
    const row = await this.db.prepare('SELECT * FROM quest_cards WHERE card_id = ?').bind(cardId).first();
    return mapCardRow(row);
  }

  async claimNewbieCards({ userId, walletAddress = null }, nowSec = Math.floor(Date.now() / 1000)) {
    const uid = String(userId || '').trim();
    if (!uid) throw new QuestCardError('BAD_REQUEST', 'userId required', 400);
    const wKey = walletAddress ? addressKey(walletAddress) : null;

    // Atomic single-claim gate via PRIMARY KEY(user_id)
    const claimIns = await this.db
      .prepare('INSERT OR IGNORE INTO quest_card_newbie_claims (user_id, wallet_key, card_count, claimed_at) VALUES (?, ?, ?, ?)')
      .bind(uid, wKey, NEWBIE_FREE_CARD_COUNT, nowSec)
      .run();

    if (!claimIns?.meta?.changes) {
      const existing = await this.db
        .prepare("SELECT * FROM quest_cards WHERE owner_user_id = ? AND source_kind = 'NEWBIE_FREE' ORDER BY created_at ASC")
        .bind(uid)
        .all();
      const cards = (existing?.results || []).map(mapCardRow);
      return { claimed: false, alreadyClaimed: true, count: cards.length, cards };
    }

    const spec = QUEST_CARD_TIERS.T1;
    const stmts = [];
    for (let i = 0; i < NEWBIE_FREE_CARD_COUNT; i += 1) {
      const cid = `qc_${randomHex(6)}`;
      stmts.push(
        this.db
          .prepare(
            `INSERT INTO quest_cards (
               card_id, serial_no, owner_user_id, owner_wallet_key, tier, face_value_raw,
               tradable, fusable, source_kind, source_ref, status, locked_round_id, created_at, updated_at
             ) VALUES (?, NULL, ?, ?, 'T1', ?, 0, 0, 'NEWBIE_FREE', ?, 'OWNED', NULL, ?, ?)`,
          )
          .bind(cid, uid, wKey, spec.faceValueRaw, `newbie:${uid}:${i + 1}`, nowSec, nowSec),
      );
    }
    stmts.push(this._eventStmt('NEWBIE_CLAIM', null, uid, { count: NEWBIE_FREE_CARD_COUNT }, nowSec));
    await this.db.batch(stmts);

    const rows = await this.db
      .prepare("SELECT * FROM quest_cards WHERE owner_user_id = ? AND source_kind = 'NEWBIE_FREE' ORDER BY created_at ASC")
      .bind(uid)
      .all();
    const cards = (rows?.results || []).map(mapCardRow);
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

    const existing = await this.db
      .prepare("SELECT * FROM quest_cards WHERE source_kind = 'CHEST' AND source_ref = ?")
      .bind(oid)
      .all();
    if ((existing?.results || []).length > 0) {
      const cards = existing.results.map(mapCardRow);
      return { minted: false, cards, rareDropped: cards.some((c) => c.tier === 'T4' || c.tier === 'T5') };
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
    return { minted: true, cards: minted, rareDropped: minted.some((c) => c.tier === 'T4' || c.tier === 'T5') };
  }

  async listUserCards(userId, { status = null, tier = null } = {}) {
    const uid = String(userId || '').trim();
    const res = await this.db
      .prepare("SELECT * FROM quest_cards WHERE owner_user_id = ? AND status != 'FUSED_BURNED' ORDER BY created_at DESC")
      .bind(uid)
      .all();
    let items = (res?.results || []).map(mapCardRow);
    if (status) items = items.filter((c) => c.status === status);
    if (tier) items = items.filter((c) => c.tier === normalizeTier(tier));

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
    const newbieRow = await this.db.prepare('SELECT user_id FROM quest_card_newbie_claims WHERE user_id = ?').bind(uid).first();
    const vRes = await this.db
      .prepare("SELECT * FROM quest_card_discount_vouchers WHERE user_id = ? AND status = 'AVAILABLE'")
      .bind(uid)
      .all();
    const discountVouchers = (vRes?.results || []).map((v) => ({
      voucherId: v.voucher_id,
      userId: v.user_id,
      validRoundId: Number(v.valid_round_id),
      feeBps: Number(v.fee_bps),
      status: v.status,
      usedListingId: v.used_listing_id || null,
      createdAt: Number(v.created_at),
      updatedAt: Number(v.updated_at),
    }));
    return { cards: items, summaryByTier, newbieClaimed: Boolean(newbieRow), discountVouchers };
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

    const placeholders = ids.map(() => '?').join(',');
    const rowsRes = await this.db.prepare(`SELECT * FROM quest_cards WHERE card_id IN (${placeholders})`).bind(...ids).all();
    const rows = rowsRes?.results || [];
    if (rows.length !== FUSION_INPUT_COUNT) throw new QuestCardError('CARD_NOT_FOUND', '部分冲关卡不存在', 404);

    const baseTier = rows[0].tier;
    const spec = QUEST_CARD_TIERS[baseTier];
    if (!spec?.fusableTo) {
      throw new QuestCardError('FUSION_TIER_FORBIDDEN', `${baseTier} 不可向上合成（T4/T5 仅限稀缺产出，不可合成）`, 400);
    }
    for (const r of rows) {
      if (r.owner_user_id !== uid) throw new QuestCardError('FORBIDDEN', '只能合成自己持有的冲关卡', 403);
      if (r.tier !== baseTier) throw new QuestCardError('FUSION_TIER_MISMATCH', '合成的 11 张卡必须为同一档位', 400);
      if (r.status !== 'OWNED') throw new QuestCardError('CARD_NOT_AVAILABLE', '挂单中或已锁定的冲关卡不可合成', 409);
      if (Number(r.tradable) !== 1 || Number(r.fusable) !== 1) throw new QuestCardError('CARD_NOT_FUSABLE', '新人免费白卡或绑定卡不可参与合成', 400);
    }

    const outSpec = QUEST_CARD_TIERS[spec.fusableTo];
    const outId = `qc_${randomHex(6)}`;
    const wKey = addressKey(walletAddress);
    const burnStmts = ids.map((cid) =>
      this.db
        .prepare("UPDATE quest_cards SET status = 'FUSED_BURNED', updated_at = ? WHERE card_id = ? AND owner_user_id = ? AND status = 'OWNED' AND tradable = 1 AND fusable = 1")
        .bind(nowSec, cid, uid),
    );
    const burnResults = await this.db.batch(burnStmts);
    const burnedCount = burnResults.reduce((s, r) => s + Number(r?.meta?.changes || 0), 0);
    if (burnedCount !== FUSION_INPUT_COUNT) {
      // Restore any partial changes if race occurred (in real D1 batch is atomic, but guard explicitly)
      throw new QuestCardError('CARD_NOT_AVAILABLE', '并发冲突：部分冲关卡状态已变更', 409);
    }

    const outFusable = outSpec.fusableTo !== null ? 1 : 0;
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO quest_cards (
             card_id, serial_no, owner_user_id, owner_wallet_key, tier, face_value_raw,
             tradable, fusable, source_kind, source_ref, status, locked_round_id, created_at, updated_at
           ) VALUES (?, NULL, ?, ?, ?, ?, 1, ?, 'FUSION', ?, 'OWNED', NULL, ?, ?)`,
        )
        .bind(outId, uid, wKey, spec.fusableTo, outSpec.faceValueRaw, outFusable, fusionFeeTxHash || ids[0], nowSec, nowSec),
      this._eventStmt(
        'FUSE',
        outId,
        uid,
        { fromTier: baseTier, toTier: spec.fusableTo, burnedCardIds: ids, fusionFeeA9Raw: spec.fusionFeeA9Raw, teamWalletAddress: this.teamWalletAddress, fusionFeeTxHash: fusionFeeTxHash || null },
        nowSec,
      ),
    ]);
    const outRow = await this.db.prepare('SELECT * FROM quest_cards WHERE card_id = ?').bind(outId).first();
    return {
      outputCard: mapCardRow(outRow),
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

    const usedRow = await this.db
      .prepare(
        `SELECT COALESCE(SUM(card_count), 0) AS used_slots, COALESCE(SUM(free_card_count), 0) AS used_free
         FROM quest_card_stake_intents
         WHERE round_id = ? AND status IN ('PENDING', 'VERIFIED') AND (user_id = ? OR wallet_key = ?)`,
      )
      .bind(rId, uid, wKey)
      .first();
    const usedSlots = Number(usedRow?.used_slots || 0);
    const usedFreeSlots = Number(usedRow?.used_free || 0);
    if (usedSlots + ids.length > MAX_SLOTS_PER_ROUND) {
      throw new QuestCardError('SLOT_LIMIT_EXCEEDED', `本轮已占用 ${usedSlots} 个卡槽，最多插入 ${MAX_SLOTS_PER_ROUND} 张冲关卡`, 400);
    }

    const placeholders = ids.map(() => '?').join(',');
    const rowsRes = await this.db.prepare(`SELECT * FROM quest_cards WHERE card_id IN (${placeholders})`).bind(...ids).all();
    const rows = rowsRes?.results || [];
    if (rows.length !== ids.length) throw new QuestCardError('CARD_NOT_FOUND', '部分冲关卡不存在', 404);

    let freeCount = 0;
    let totalFace = 0n;
    let highestRank = 0;
    let highestTier = 'T1';
    for (const r of rows) {
      if (r.owner_user_id !== uid) throw new QuestCardError('FORBIDDEN', '只能使用自己持有的冲关卡', 403);
      if (r.status !== 'OWNED') throw new QuestCardError('CARD_NOT_AVAILABLE', '卡片处于挂单或已使用状态', 409);
      if (r.source_kind === 'NEWBIE_FREE') freeCount += 1;
      totalFace += BigInt(r.face_value_raw);
      const rank = QUEST_CARD_TIERS[r.tier].rank;
      if (rank > highestRank) {
        highestRank = rank;
        highestTier = r.tier;
      }
    }
    if (usedFreeSlots + freeCount > MAX_NEWBIE_FREE_SLOTS_PER_ROUND) {
      throw new QuestCardError('NEWBIE_SLOT_LIMIT', `新人免费白卡单轮最多插入 ${MAX_NEWBIE_FREE_SLOTS_PER_ROUND} 张，其余卡槽请使用可交易冲关卡`, 400);
    }

    const intentId = `qsi_${randomHex(6)}`;
    const stmts = ids.map((cid) =>
      this.db
        .prepare("UPDATE quest_cards SET status = 'LOCKED_IN_ROUND', locked_round_id = ?, updated_at = ? WHERE card_id = ? AND owner_user_id = ? AND status = 'OWNED'")
        .bind(rId, nowSec, cid, uid),
    );
    stmts.push(
      this.db
        .prepare(
          `INSERT INTO quest_card_stake_intents (
             intent_id, round_id, user_id, wallet_key, wallet_address, card_ids_json, card_count,
             free_card_count, highest_tier, total_face_raw, stake_tx_hash, card_verified, status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 'PENDING', ?, ?)`,
        )
        .bind(intentId, rId, uid, wKey, walletAddress, JSON.stringify(ids), ids.length, freeCount, highestTier, totalFace.toString(), nowSec, nowSec),
      this._eventStmt('STAKE_INTENT', ids[0], uid, { intentId, roundId: rId, cardIds: ids, totalFaceRaw: totalFace.toString() }, nowSec),
    );
    await this.db.batch(stmts);

    return {
      intentId,
      roundId: rId,
      userId: uid,
      walletKey: wKey,
      walletAddress,
      cardIds: ids,
      cardCount: ids.length,
      freeCardCount: freeCount,
      highestTier,
      totalFaceRaw: totalFace.toString(),
      requiredStakeA9Raw: totalFace.toString(),
      totalSlotsUsedInRound: usedSlots + ids.length,
      cardVerified: false,
      status: 'PENDING',
      createdAt: nowSec,
      updatedAt: nowSec,
    };
  }

  async verifyStakeIntent(
    { intentId, userId, stakeTxHash, onchainStakeRaw },
    nowSec = Math.floor(Date.now() / 1000),
  ) {
    const row = await this.db.prepare('SELECT * FROM quest_card_stake_intents WHERE intent_id = ?').bind(String(intentId || '').trim()).first();
    if (!row) throw new QuestCardError('INTENT_NOT_FOUND', '未找到对应插卡预登记记录', 404);
    if (userId && row.user_id !== String(userId)) throw new QuestCardError('FORBIDDEN', '无权核销他人的插卡记录', 403);
    const cardIds = JSON.parse(row.card_ids_json);
    if (row.status === 'VERIFIED') {
      return {
        intentId: row.intent_id,
        roundId: Number(row.round_id),
        userId: row.user_id,
        walletKey: row.wallet_key,
        walletAddress: row.wallet_address,
        cardIds,
        cardCount: Number(row.card_count),
        highestTier: row.highest_tier,
        totalFaceRaw: row.total_face_raw,
        stakeTxHash: row.stake_tx_hash,
        cardVerified: true,
        status: 'VERIFIED',
        alreadyVerified: true,
        grantedDiscountVoucher: null,
      };
    }
    if (row.status !== 'PENDING') throw new QuestCardError('INVALID_STATE', `intent is ${row.status}`, 409);

    const paid = parsePositiveBigInt(onchainStakeRaw, 'onchainStakeRaw');
    if (paid < BigInt(row.total_face_raw)) {
      throw new QuestCardError('STAKE_AMOUNT_MISMATCH', '链上锁仓金额小于所选冲关卡总额度', 400);
    }
    if (!String(stakeTxHash || '').trim()) throw new QuestCardError('TX_HASH_REQUIRED', 'stakeTxHash required', 400);

    const stmts = [
      this.db
        .prepare("UPDATE quest_card_stake_intents SET status = 'VERIFIED', card_verified = 1, stake_tx_hash = ?, updated_at = ? WHERE intent_id = ? AND status = 'PENDING'")
        .bind(String(stakeTxHash).trim(), nowSec, row.intent_id),
      ...cardIds.map((cid) =>
        this.db.prepare("UPDATE quest_cards SET status = 'CONSUMED', updated_at = ? WHERE card_id = ?").bind(nowSec, cid),
      ),
      this._eventStmt('STAKE_VERIFIED', cardIds[0], row.user_id, { intentId: row.intent_id, stakeTxHash: String(stakeTxHash).trim() }, nowSec),
    ];
    await this.db.batch(stmts);

    const slotSum = await this.db
      .prepare("SELECT COALESCE(SUM(card_count), 0) AS total_slots FROM quest_card_stake_intents WHERE round_id = ? AND user_id = ? AND status = 'VERIFIED'")
      .bind(Number(row.round_id), row.user_id)
      .first();
    let grantedDiscountVoucher = null;
    if (Number(slotSum?.total_slots || 0) >= MAX_SLOTS_PER_ROUND) {
      const nextRoundId = Number(row.round_id) + 1;
      const vid = `qdv_${randomHex(6)}`;
      const ins = await this.db
        .prepare(
          `INSERT OR IGNORE INTO quest_card_discount_vouchers (voucher_id, user_id, valid_round_id, fee_bps, status, used_listing_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'AVAILABLE', NULL, ?, ?)`,
        )
        .bind(vid, row.user_id, nextRoundId, MARKET_DISCOUNT_FEE_BPS, nowSec, nowSec)
        .run();
      if (ins?.meta?.changes) {
        grantedDiscountVoucher = {
          voucherId: vid,
          userId: row.user_id,
          validRoundId: nextRoundId,
          feeBps: MARKET_DISCOUNT_FEE_BPS,
          status: 'AVAILABLE',
          usedListingId: null,
          createdAt: nowSec,
          updatedAt: nowSec,
        };
      }
    }

    return {
      intentId: row.intent_id,
      roundId: Number(row.round_id),
      userId: row.user_id,
      walletKey: row.wallet_key,
      walletAddress: row.wallet_address,
      cardIds,
      cardCount: Number(row.card_count),
      highestTier: row.highest_tier,
      totalFaceRaw: row.total_face_raw,
      stakeTxHash: String(stakeTxHash).trim(),
      cardVerified: true,
      status: 'VERIFIED',
      alreadyVerified: false,
      eligibleForHighTierDrops: QUEST_CARD_TIERS[row.highest_tier].rank >= 3,
      grantedDiscountVoucher,
    };
  }

  async isWalletCardVerifiedForRound(walletAddress, roundId) {
    const wKey = addressKey(walletAddress);
    const res = await this.db
      .prepare('SELECT highest_tier FROM quest_card_stake_intents WHERE wallet_key = ? AND round_id = ? AND card_verified = 1')
      .bind(wKey, Number(roundId))
      .all();
    const rows = res?.results || [];
    if (!rows.length) return { verified: false, highestTier: null, eligibleForHighTierDrops: false };
    let bestTier = rows[0].highest_tier;
    for (const r of rows) {
      if (QUEST_CARD_TIERS[r.highest_tier].rank > QUEST_CARD_TIERS[bestTier].rank) bestTier = r.highest_tier;
    }
    return { verified: true, highestTier: bestTier, eligibleForHighTierDrops: QUEST_CARD_TIERS[bestTier].rank >= 3 };
  }

  async createListing(
    { userId, walletAddress, cardId, askA9Raw },
    nowSec = Math.floor(Date.now() / 1000),
  ) {
    await this._releaseExpiredLocks(nowSec);
    const uid = String(userId || '').trim();
    if (!uid || !walletAddress) throw new QuestCardError('BAD_REQUEST', 'userId and walletAddress required', 400);
    const ask = parsePositiveBigInt(askA9Raw, 'askA9Raw');
    if (ask < MIN_LISTING_PRICE_RAW) throw new QuestCardError('PRICE_TOO_LOW', '挂单价格不得低于 1 A9', 400);

    const card = await this.db.prepare('SELECT * FROM quest_cards WHERE card_id = ?').bind(String(cardId || '').trim()).first();
    if (!card) throw new QuestCardError('CARD_NOT_FOUND', '未找到对应冲关卡', 404);
    if (card.owner_user_id !== uid) throw new QuestCardError('FORBIDDEN', '只能挂售自己持有的冲关卡', 403);
    if (Number(card.tradable) !== 1) throw new QuestCardError('CARD_NOT_TRADABLE', '新人免费白卡或官方兜底绑定卡不可挂售', 400);
    if (card.status !== 'OWNED') throw new QuestCardError('CARD_NOT_AVAILABLE', '该冲关卡当前不可挂售', 409);

    const listingId = `qcl_${randomHex(6)}`;
    const wKey = addressKey(walletAddress);
    const res = await this.db.batch([
      this.db
        .prepare("UPDATE quest_cards SET status = 'LISTED', updated_at = ? WHERE card_id = ? AND owner_user_id = ? AND status = 'OWNED' AND tradable = 1")
        .bind(nowSec, card.card_id, uid),
      this.db
        .prepare(
          `INSERT INTO quest_card_listings (
             listing_id, card_id, seller_user_id, seller_wallet_key, seller_wallet_address,
             tier, face_value_raw, ask_a9_raw, fee_bps, status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?)`,
        )
        .bind(listingId, card.card_id, uid, wKey, walletAddress, card.tier, card.face_value_raw, ask.toString(), MARKET_DEFAULT_FEE_BPS, nowSec, nowSec),
      this._eventStmt('LIST', card.card_id, uid, { listingId, askA9Raw: ask.toString() }, nowSec),
    ]);
    if (!res[0]?.meta?.changes) throw new QuestCardError('CARD_NOT_AVAILABLE', '并发冲突：卡片状态已变更', 409);
    const row = await this.db.prepare('SELECT * FROM quest_card_listings WHERE listing_id = ?').bind(listingId).first();
    return mapListingRow(row);
  }

  async cancelListing({ userId, listingId }, nowSec = Math.floor(Date.now() / 1000)) {
    await this._releaseExpiredLocks(nowSec);
    const row = await this.db.prepare('SELECT * FROM quest_card_listings WHERE listing_id = ?').bind(String(listingId || '').trim()).first();
    if (!row) throw new QuestCardError('LISTING_NOT_FOUND', '未找到对应挂单', 404);
    if (row.seller_user_id !== String(userId || '').trim()) throw new QuestCardError('FORBIDDEN', '只能撤销自己的挂单', 403);
    if (row.status === 'LOCKED') throw new QuestCardError('LISTING_LOCKED', '该挂单已被买家锁定支付中，锁定期内禁止撤单', 409);
    if (row.status !== 'OPEN') throw new QuestCardError('INVALID_STATE', `listing is ${row.status}`, 409);

    const upd = await this.db
      .prepare("UPDATE quest_card_listings SET status = 'CANCELLED', updated_at = ? WHERE listing_id = ? AND status = 'OPEN'")
      .bind(nowSec, row.listing_id)
      .run();
    if (!upd?.meta?.changes) throw new QuestCardError('LISTING_LOCKED', '挂单已被锁定或成交，无法撤单', 409);

    await this.db.batch([
      this.db.prepare("UPDATE quest_cards SET status = 'OWNED', updated_at = ? WHERE card_id = ? AND status = 'LISTED'").bind(nowSec, row.card_id),
      this._eventStmt('CANCEL', row.card_id, row.seller_user_id, { listingId: row.listing_id }, nowSec),
    ]);
    const updated = await this.db.prepare('SELECT * FROM quest_card_listings WHERE listing_id = ?').bind(row.listing_id).first();
    return mapListingRow(updated);
  }

  async updateListingPrice({ userId, listingId, askA9Raw }, nowSec = Math.floor(Date.now() / 1000)) {
    await this._releaseExpiredLocks(nowSec);
    const uid = String(userId || '').trim();
    const row = await this.db.prepare('SELECT * FROM quest_card_listings WHERE listing_id = ?').bind(String(listingId || '').trim()).first();
    if (!row) throw new QuestCardError('LISTING_NOT_FOUND', '未找到对应挂单', 404);
    if (row.seller_user_id !== uid) throw new QuestCardError('FORBIDDEN', '只能修改自己的挂单价格', 403);
    if (row.status === 'LOCKED') throw new QuestCardError('LISTING_LOCKED', '该挂单已被买家锁定支付中，锁定期内禁止改价', 409);
    if (row.status !== 'OPEN') throw new QuestCardError('INVALID_STATE', `listing is ${row.status}`, 409);

    const ask = parsePositiveBigInt(askA9Raw, 'askA9Raw');
    if (ask < MIN_LISTING_PRICE_RAW) throw new QuestCardError('PRICE_TOO_LOW', '挂单价格不得低于 1 A9', 400);
    const split = computeMarketSplit(ask, row.fee_bps);
    const upd = await this.db
      .prepare(
        `UPDATE quest_card_listings
         SET ask_a9_raw = ?, seller_net_a9_raw = ?, team_fee_a9_raw = ?, updated_at = ?
         WHERE listing_id = ? AND seller_user_id = ? AND status = 'OPEN'`,
      )
      .bind(ask.toString(), split.sellerNetA9Raw, split.teamFeeA9Raw, nowSec, row.listing_id, uid)
      .run();
    if (!upd?.meta?.changes) throw new QuestCardError('LISTING_LOCKED', '挂单已被锁定或成交，无法改价', 409);
    await this._eventStmt('REPRICE', row.card_id, uid, { listingId: row.listing_id, askA9Raw: ask.toString(), feeBps: split.feeBps }, nowSec).run();
    const updated = await this.db.prepare('SELECT * FROM quest_card_listings WHERE listing_id = ?').bind(row.listing_id).first();
    return mapListingRow(updated);
  }

  async listUserMarketOrders({ userId, status = null, limit = 50 } = {}, nowSec = Math.floor(Date.now() / 1000)) {
    await this._releaseExpiredLocks(nowSec);
    const uid = String(userId || '').trim();
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
    const sql = status
      ? 'SELECT * FROM quest_card_listings WHERE (seller_user_id = ? OR buyer_user_id = ?) AND status = ? ORDER BY created_at DESC LIMIT ?'
      : 'SELECT * FROM quest_card_listings WHERE seller_user_id = ? OR buyer_user_id = ? ORDER BY created_at DESC LIMIT ?';
    const binds = status ? [uid, uid, status, safeLimit] : [uid, uid, safeLimit];
    const res = await this.db.prepare(sql).bind(...binds).all();
    const items = (res?.results || []).map((r) => ({
      ...mapListingRow(r),
      role: r.seller_user_id === uid ? 'seller' : 'buyer',
    }));
    return { items };
  }

  async listMarketListings({ tier = null, limit = 50, roundId = null } = {}, nowSec = Math.floor(Date.now() / 1000)) {
    await this._releaseExpiredLocks(nowSec);
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
    const filterTier = tier ? normalizeTier(tier) : null;
    const openRes = await this.db.prepare("SELECT * FROM quest_card_listings WHERE status = 'OPEN'").all();
    const openAll = (openRes?.results || []).map(mapListingRow);

    const filtered = openAll
      .filter((l) => (!filterTier ? true : l.tier === filterTier))
      .sort((a, b) => {
        const diff = BigInt(a.askA9Raw) - BigInt(b.askA9Raw);
        if (diff !== 0n) return diff < 0n ? -1 : 1;
        return a.createdAt - b.createdAt;
      })
      .slice(0, safeLimit);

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

    const tradesRes = await this.db
      .prepare("SELECT listing_id, tier, ask_a9_raw, updated_at FROM quest_card_listings WHERE status = 'FILLED' ORDER BY updated_at DESC LIMIT 10")
      .all();
    const recentTrades = (tradesRes?.results || []).map((t) => ({
      listingId: t.listing_id,
      tier: t.tier,
      askA9Raw: t.ask_a9_raw,
      filledAt: Number(t.updated_at),
    }));
    const supplyCaps = roundId ? await this.getRoundSupplyStatus(roundId) : null;
    return { items: filtered, floorByTier, recentTrades, supplyCaps, teamWalletAddress: this.teamWalletAddress };
  }

  async lockListingForBuy(
    { listingId, buyerUserId, buyerWalletAddress, currentRoundId = null },
    nowSec = Math.floor(Date.now() / 1000),
  ) {
    await this._releaseExpiredLocks(nowSec);
    const uid = String(buyerUserId || '').trim();
    if (!uid || !buyerWalletAddress) throw new QuestCardError('BAD_REQUEST', 'buyerUserId and buyerWalletAddress required', 400);
    const row = await this.db.prepare('SELECT * FROM quest_card_listings WHERE listing_id = ?').bind(String(listingId || '').trim()).first();
    if (!row) throw new QuestCardError('LISTING_NOT_FOUND', '未找到对应挂单', 404);
    if (row.status !== 'OPEN') throw new QuestCardError('LISTING_UNAVAILABLE', '该挂单已被抢先锁定或成交', 409);

    const bKey = addressKey(buyerWalletAddress);
    if (row.seller_user_id === uid || row.seller_wallet_key === bKey) {
      throw new QuestCardError('SELF_TRADE_FORBIDDEN', '严禁自买自卖', 400);
    }

    let feeBps = MARKET_DEFAULT_FEE_BPS;
    let appliedVoucherId = null;
    if (currentRoundId) {
      const vRow = await this.db
        .prepare("SELECT * FROM quest_card_discount_vouchers WHERE user_id = ? AND valid_round_id = ? AND status = 'AVAILABLE'")
        .bind(uid, Number(currentRoundId))
        .first();
      if (vRow) {
        feeBps = Number(vRow.fee_bps);
        appliedVoucherId = vRow.voucher_id;
      }
    }

    const split = computeMarketSplit(row.ask_a9_raw, feeBps);
    const memo = `A9MKT:${row.listing_id}:${randomHex(4)}`;
    const lockUntil = nowSec + MARKET_LOCK_TTL_SEC;

    // Pessimistic atomic lock: only ONE concurrent buyer succeeds on WHERE status = 'OPEN'
    const upd = await this.db
      .prepare(
        `UPDATE quest_card_listings
         SET status = 'LOCKED', buyer_user_id = ?, buyer_wallet_key = ?, buyer_wallet_address = ?,
             order_memo = ?, fee_bps = ?, seller_net_a9_raw = ?, team_fee_a9_raw = ?, lock_until = ?, updated_at = ?
         WHERE listing_id = ? AND status = 'OPEN'`,
      )
      .bind(uid, bKey, buyerWalletAddress, memo, split.feeBps, split.sellerNetA9Raw, split.teamFeeA9Raw, lockUntil, nowSec, row.listing_id)
      .run();
    if (!upd?.meta?.changes) {
      throw new QuestCardError('LISTING_UNAVAILABLE', '该挂单已被其他买家抢先锁定', 409);
    }
    await this._eventStmt('LOCK', row.card_id, uid, { listingId: row.listing_id, memo, lockUntil, feeBps: split.feeBps }, nowSec).run();

    const lockedRow = await this.db.prepare('SELECT * FROM quest_card_listings WHERE listing_id = ?').bind(row.listing_id).first();
    return {
      listing: mapListingRow(lockedRow),
      appliedVoucherId,
      frontendCountdownSec: MARKET_FRONTEND_COUNTDOWN_SEC,
      backendLockSec: MARKET_LOCK_TTL_SEC,
      dualTransferPlan: {
        memo,
        sellerTransfer: { to: row.seller_wallet_address, a9AmountRaw: split.sellerNetA9Raw, memo },
        teamFeeTransfer: { to: this.teamWalletAddress, a9AmountRaw: split.teamFeeA9Raw, memo },
      },
    };
  }

  async confirmListingTrade(
    { listingId, buyerUserId, txHash, sellerPaidA9Raw, teamFeePaidA9Raw, memo, currentRoundId = null },
    nowSec = Math.floor(Date.now() / 1000),
  ) {
    const row = await this.db.prepare('SELECT * FROM quest_card_listings WHERE listing_id = ?').bind(String(listingId || '').trim()).first();
    if (!row) throw new QuestCardError('LISTING_NOT_FOUND', '未找到对应挂单', 404);
    if (row.status === 'FILLED') return { listing: mapListingRow(row), alreadyFilled: true };

    const uid = String(buyerUserId || '').trim();
    if (row.status !== 'LOCKED' || row.buyer_user_id !== uid || (row.lock_until && nowSec > Number(row.lock_until))) {
      await this._releaseExpiredLocks(nowSec);
      await this._eventStmt('REFUND_QUEUE', row.card_id, uid, { listingId: row.listing_id, txHash, reason: 'LOCK_EXPIRED_OR_NOT_OWNER', sellerPaidA9Raw, teamFeePaidA9Raw }, nowSec).run();
      throw new QuestCardError('LOCK_EXPIRED', '锁单已超时失效，该笔支付已记入异常核对队列', 409);
    }
    if (!String(txHash || '').trim() || String(memo || '').trim() !== row.order_memo) {
      throw new QuestCardError('PAYMENT_MEMO_MISMATCH', '交易哈希或支付备注不匹配', 400);
    }

    const sPaid = parsePositiveBigInt(sellerPaidA9Raw, 'sellerPaidA9Raw');
    const tPaid = BigInt(String(teamFeePaidA9Raw ?? '0'));
    if (sPaid < BigInt(row.seller_net_a9_raw) || tPaid < BigInt(row.team_fee_a9_raw)) {
      await this._eventStmt('REFUND_QUEUE', row.card_id, uid, { listingId: row.listing_id, txHash, reason: 'UNDERPAID', sellerPaidA9Raw, teamFeePaidA9Raw }, nowSec).run();
      throw new QuestCardError('PAYMENT_UNDERPAID', '实付 A9 金额不足，已记入异常核对队列', 400);
    }

    const stmts = [
      this.db
        .prepare("UPDATE quest_card_listings SET status = 'FILLED', buy_tx_hash = ?, updated_at = ? WHERE listing_id = ? AND status = 'LOCKED' AND buyer_user_id = ?")
        .bind(String(txHash).trim(), nowSec, row.listing_id, uid),
      this.db
        .prepare("UPDATE quest_cards SET owner_user_id = ?, owner_wallet_key = ?, status = 'OWNED', updated_at = ? WHERE card_id = ?")
        .bind(row.buyer_user_id, row.buyer_wallet_key, nowSec, row.card_id),
      this._eventStmt('FILL', row.card_id, uid, { listingId: row.listing_id, txHash: String(txHash).trim(), askA9Raw: row.ask_a9_raw, teamFeeA9Raw: row.team_fee_a9_raw }, nowSec),
    ];
    if (currentRoundId && Number(row.fee_bps) === MARKET_DISCOUNT_FEE_BPS) {
      stmts.push(
        this.db
          .prepare("UPDATE quest_card_discount_vouchers SET status = 'USED', used_listing_id = ?, updated_at = ? WHERE user_id = ? AND valid_round_id = ? AND status = 'AVAILABLE'")
          .bind(row.listing_id, nowSec, uid, Number(currentRoundId)),
      );
    }
    const batchRes = await this.db.batch(stmts);
    if (!batchRes[0]?.meta?.changes) throw new QuestCardError('LOCK_EXPIRED', '并发冲突：挂单状态已变更', 409);

    const updatedListing = await this.db.prepare('SELECT * FROM quest_card_listings WHERE listing_id = ?').bind(row.listing_id).first();
    const updatedCard = await this.db.prepare('SELECT * FROM quest_cards WHERE card_id = ?').bind(row.card_id).first();
    return { listing: mapListingRow(updatedListing), card: mapCardRow(updatedCard), alreadyFilled: false };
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
      { userId, walletAddress, tier: t, tradable: false, fusable: false, sourceKind: 'OFFICIAL_CAP', sourceRef: String(txHash).trim() },
      nowSec,
    );
    await this._eventStmt('OFFICIAL_CAP', card.cardId, userId, { tier: t, txHash, paidA9Raw: paid.toString(), teamWalletAddress: this.teamWalletAddress }, nowSec).run();
    return { card, paidA9Raw: paid.toString(), teamWalletAddress: this.teamWalletAddress };
  }
}
