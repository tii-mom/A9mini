import { addressAliases } from './ton-address.mjs';

// Private, read-only activity derived from persisted user-owned records.
export async function readVaultActivity(db, { accountId, walletKey, category = 'all', cursor = null, limit = 20 }) {
  const allowed = new Set(['all', 'chest', 'round', 'cards']);
  if (!allowed.has(category)) throw new TypeError('invalid category');
  const pageSize = Math.min(50, Math.max(1, Number.isInteger(Number(limit)) ? Number(limit) : 20));
  let beforeTime = 999999999999;
  let beforeId = '\uffff';
  if (cursor) {
    const match = /^(\d{1,12}):([A-Za-z0-9_:.-]{1,160})$/.exec(String(cursor));
    if (!match) throw new TypeError('invalid cursor');
    beforeTime = Number(match[1]);
    beforeId = match[2];
  }
  const statements = [];
  const binds = [];
  if (category === 'all' || category === 'chest') {
    const aliases = addressAliases(walletKey).flatMap(address => [address, address.replace(/-/g, '+').replace(/_/g, '/')]);
    const uniqueAliases = [...new Set(aliases)];
    const marks = uniqueAliases.map(() => '?').join(',');
    statements.push(`SELECT 'order:' || o.order_id AS id, o.created_at AS time, 'chest' AS category, 'purchase' AS type,
      json_object('status', o.status, 'sku', o.sku_id, 'inboundHash', o.inbound_tx_hash,
      'payoutHash', o.payout_tx_hash, 'paidNano', i.value_nano, 'baseRaw', o.a9_amount_raw,
      'bonusRaw', o.bonus_a9_raw, 'refundNano', o.refund_ton_nano,
      'refundHash', (SELECT p.tx_hash FROM presale_payouts p WHERE p.order_id = o.order_id AND p.kind = 'REFUND' AND p.status = 'CONFIRMED' ORDER BY p.updated_at DESC LIMIT 1),
      'deliveredCards', (SELECT COUNT(*) FROM quest_card_chest_drop_plans p WHERE p.order_id = o.order_id AND p.status = 'MINTED'),
      'deliveryStatus', (SELECT j.status FROM quest_card_chest_jobs j WHERE j.order_id = o.order_id)) AS detail
      FROM presale_orders o LEFT JOIN presale_inbound_txs i ON i.tx_hash = o.inbound_tx_hash
      WHERE o.wallet_key = ? OR (o.wallet_key IS NULL AND (o.wallet_address IN (${marks}) OR lower(o.wallet_address) = ?))`);
    binds.push(walletKey, ...uniqueAliases, walletKey);
    statements.push(`SELECT 'chest:' || chest_id AS id, opened_at AS time, 'chest' AS category, 'open' AS type,
      json_object('tier', tier, 'source', source) AS detail FROM user_chests WHERE owner_user_id = ? AND opened_at IS NOT NULL`);
    binds.push(accountId);
    statements.push(`SELECT 'assist:' || chest_id || ':' || helper_wallet_key AS id, created_at AS time, 'chest' AS category, 'assist' AS type,
      json_object('chestId', chest_id) AS detail FROM chest_assists WHERE helper_user_id = ?`);
    binds.push(accountId);
  }
  if (category === 'all' || category === 'round') {
    statements.push(`SELECT 'stake:' || intent_id AS id, created_at AS time, 'round' AS category, 'stake' AS type,
      json_object('roundId', round_id, 'cardCount', card_count, 'amountRaw', total_face_raw,
      'status', status, 'txHash', stake_tx_hash) AS detail FROM quest_card_stake_intents WHERE user_id = ? AND wallet_key = ?`);
    binds.push(accountId, walletKey);
  }
  if (category === 'all' || category === 'cards') {
    statements.push(`SELECT 'market:' || listing_id AS id, created_at AS time, 'cards' AS category, 'market' AS type,
      json_object('tier', tier, 'status', status, 'role', CASE WHEN seller_user_id = ? THEN 'seller' ELSE 'buyer' END,
      'amountRaw', ask_a9_raw, 'txHash', buy_tx_hash) AS detail FROM quest_card_listings WHERE seller_user_id = ? OR buyer_user_id = ?`);
    binds.push(accountId, accountId, accountId);
    statements.push(`SELECT 'event:' || e.event_id AS id, e.created_at AS time, 'cards' AS category, e.event_type AS type,
      json_object('detail', e.detail_json, 'tier', c.tier) AS detail FROM quest_card_events e
      LEFT JOIN quest_cards c ON c.card_id = e.card_id
      WHERE e.actor_user_id = ? AND e.event_type IN ('FUSE','OFFICIAL_CAP','REPRICE','CANCEL')
        AND NOT (
          e.event_type IN ('FUSE','OFFICIAL_CAP')
          AND e.card_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM quest_card_paid_intents pi WHERE pi.output_card_id = e.card_id AND pi.kind = e.event_type)
        )`);
    binds.push(accountId);
    statements.push(`SELECT 'payment:' || p.intent_id AS id, p.created_at AS time, 'cards' AS category, 'card_payment' AS type,
      json_object('kind', p.kind, 'tier', p.tier, 'amountRaw', p.amount_raw, 'requiredCount', p.required_count,
      'status', CASE WHEN p.output_card_id IS NOT NULL THEN 'COMPLETED' WHEN p.cancelled_at IS NOT NULL THEN 'CANCELLED' ELSE 'PENDING' END,
      'txHash', (SELECT tx_hash FROM quest_card_used_tx_hashes h WHERE h.ref_id = p.output_card_id AND h.purpose = p.kind ORDER BY h.created_at LIMIT 1)) AS detail
      FROM quest_card_paid_intents p WHERE p.user_id = ? AND p.wallet_key = ?`);
    binds.push(accountId, walletKey);
  }
  const sql = `SELECT * FROM (${statements.join(' UNION ALL ')}) WHERE time IS NOT NULL
    AND (time < ? OR (time = ? AND id < ?)) ORDER BY time DESC, id DESC LIMIT ?`;
  const result = await db.prepare(sql).bind(...binds, beforeTime, beforeTime, beforeId, pageSize + 1).all();
  const rows = result?.results || [];
  const items = rows.slice(0, pageSize).map((row) => ({
    id: row.id, time: Number(row.time), category: row.category, type: row.type,
    detail: JSON.parse(row.detail),
  }));
  const last = items.at(-1);
  return { items, nextCursor: rows.length > pageSize && last ? `${last.time}:${last.id}` : null };
}
