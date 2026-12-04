import test from 'node:test';
import assert from 'node:assert/strict';
import { createSqliteD1, createMiniflareD1, FRESH_SCHEMA, MIGRATIONS } from './helpers/test-env.mjs';
import { buildSupplyReserveStatements } from '../src/d1-card-supply-reservations.mjs';
import { D1QuestCardEngine } from '../src/d1-quest-card-store.mjs';
import { D1PresaleStore } from '../src/d1-growth-store.mjs';
import { readTransparency } from '../src/card-supply-transparency.mjs';

for (const [name, files] of [['fresh', FRESH_SCHEMA], ['migrated', MIGRATIONS]]) {
  test(`${name}: multi-tier reservation rolls back completely when one tier is exhausted`, async () => {
    const db = createSqliteD1(files);
    await db.prepare("UPDATE quest_card_batch_caps SET max_supply=1,minted_count=1 WHERE pool_key='T2_TRADABLE'").run();
    const statements = buildSupplyReserveStatements(db, { ownerType: 'CHEST', ownerRef: 'order1', requirements: { T1: 2, T2: 1 }, roundId: 1, nowSec: 1 });
    await assert.rejects(db.batch(statements), /NOT NULL/);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM quest_card_supply_reservations').first()).n, 0);
  });

  test(`${name}: the final available unit is reserved at most once`, async () => {
    const db = createSqliteD1(files);
    await db.prepare("UPDATE quest_card_batch_caps SET max_supply=1 WHERE pool_key='T4_TRADABLE'").run();
    const build = ownerRef => buildSupplyReserveStatements(db, { ownerType: 'CHEST', ownerRef, requirements: { T4: 1 }, roundId: 1, nowSec: 1 });
    const results = await Promise.allSettled([db.batch(build('first')), db.batch(build('second'))]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal((await db.prepare("SELECT SUM(reserved_count) AS n FROM quest_card_supply_reservations WHERE status='RESERVED'").first()).n, 1);
  });

  test(`${name}: other issuance cannot consume an already reserved card`, async () => {
    const db = createSqliteD1(files);
    await db.prepare("UPDATE quest_card_batch_caps SET max_supply=1 WHERE pool_key='T1_TRADABLE'").run();
    await db.batch(buildSupplyReserveStatements(db, { ownerType: 'CHEST', ownerRef: 'paid-order', requirements: { T1: 1 }, roundId: 1, nowSec: 1 }));
    const engine = new D1QuestCardEngine({ db });
    await assert.rejects(engine.mintCard({ userId: 'other', tier: 'T1', sourceKind: 'EVENT', roundId: 1 }, 2), { code: 'BATCH_SUPPLY_CAP_REACHED' });
    assert.equal((await db.prepare("SELECT minted_count AS n FROM quest_card_batch_caps WHERE pool_key='T1_TRADABLE'").first()).n, 0);
  });

  test(`${name}: minting fails closed if reservation ledger is missing`, async () => {
    const db = createSqliteD1(files);
    await db.prepare('DROP TABLE quest_card_supply_reservations').run();
    await assert.rejects(new D1QuestCardEngine({ db }).mintCard({ userId: 'user', tier: 'T1', roundId: 1 }, 2), { code: 'MIGRATION_0038_REQUIRED' });
  });

  test(`${name}: a reserved card is consumed and minted atomically`, async () => {
    const db = createSqliteD1(files);
    await db.prepare("UPDATE quest_card_batch_caps SET max_supply=1 WHERE pool_key='T1_TRADABLE'").run();
    await db.batch(buildSupplyReserveStatements(db, { ownerType: 'CHEST', ownerRef: 'order1', requirements: { T1: 1 }, roundId: 1, nowSec: 1 }));
    const engine = new D1QuestCardEngine({ db });
    const args = { userId: 'buyer', tier: 'T1', sourceKind: 'CHEST', sourceRef: 'order1', roundId: 1, supplyReservation: { ownerType: 'CHEST', ownerRef: 'order1' } };
    assert.ok((await engine.mintCard(args, 2)).cardId);
    const row = await db.prepare("SELECT status,reserved_count FROM quest_card_supply_reservations WHERE owner_ref='order1'").first();
    assert.deepEqual(row, { status: 'CONSUMED', reserved_count: 0 });
    await assert.rejects(engine.mintCard(args, 3));
    assert.equal((await db.prepare("SELECT minted_count AS n FROM quest_card_batch_caps WHERE pool_key='T1_TRADABLE'").first()).n, 1);
  });

  test(`${name}: paid chest order reserves all possible cards and unpaid cancellation releases them`, async () => {
    const db = createSqliteD1(files);
    const presale = new D1PresaleStore({ db, hotWalletAddress: `0:${'11'.repeat(32)}`, open: true });
    const wallet = `0:${'22'.repeat(32)}`;
    const order = await presale.createOrderIntent(wallet, null, 1700000000, { skuId: 'chest_bronze' });
    const held = await db.prepare("SELECT pool_key,reserved_count FROM quest_card_supply_reservations WHERE owner_ref=? AND status='RESERVED' ORDER BY pool_key").bind(order.orderId).all();
    assert.deepEqual(held.results, [{ pool_key: 'T1_TRADABLE', reserved_count: 2 }, { pool_key: 'T2_TRADABLE', reserved_count: 2 }]);
    await presale.cancelUnpaidOrder(wallet, order.orderId, 1700000001);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM quest_card_supply_reservations WHERE owner_ref=? AND status='RESERVED'").bind(order.orderId).first()).n, 0);
  });

  test(`${name}: chest delivery consumes reserved cards and releases unused bonus stock`, async () => {
    const db = createSqliteD1(files);
    const presale = new D1PresaleStore({ db, hotWalletAddress: `0:${'11'.repeat(32)}`, open: true });
    const wallet = `0:${'22'.repeat(32)}`;
    const order = await presale.createOrderIntent(wallet, null, 1700000000, { skuId: 'chest_bronze' });
    const cards = new D1QuestCardEngine({ db });
    const result = await cards.mintChestCards({ userId: wallet, walletAddress: wallet, skuId: 'chest_bronze', orderId: order.orderId, roundId: 1, randomFn: () => 0.99 }, 1700000001);
    assert.equal(result.cards.length, 3);
    const rows = await db.prepare("SELECT pool_key,status,reserved_count FROM quest_card_supply_reservations WHERE owner_ref=? ORDER BY pool_key").bind(order.orderId).all();
    assert.deepEqual(rows.results, [
      { pool_key: 'T1_TRADABLE', status: 'CONSUMED', reserved_count: 0 },
      { pool_key: 'T2_TRADABLE', status: 'RELEASED', reserved_count: 0 },
    ]);
    assert.equal((await cards.mintChestCards({ userId: wallet, walletAddress: wallet, skuId: 'chest_bronze', orderId: order.orderId, roundId: 1, randomFn: () => 0 }, 1700000002)).cards.length, 3);
  });

  test(`${name}: insufficient card stock rejects checkout without leaving a payable order`, async () => {
    const db = createSqliteD1(files);
    await db.prepare("UPDATE quest_card_batch_caps SET max_supply=1 WHERE pool_key='T1_TRADABLE'").run();
    const presale = new D1PresaleStore({ db, hotWalletAddress: `0:${'11'.repeat(32)}`, open: true });
    await assert.rejects(presale.createOrderIntent(`0:${'22'.repeat(32)}`, null, 1700000000, { skuId: 'chest_bronze' }), { code: 'CARD_SUPPLY_EXHAUSTED' });
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM presale_orders').first()).n, 0);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM quest_card_supply_reservations').first()).n, 0);
  });

  test(`${name}: a paid round-ten reservation remains deliverable after round eleven starts`, async () => {
    const db = createSqliteD1(files);
    await db.prepare(`INSERT INTO rounds_cache (round_id,status,target_price_usd_e8,twap_24h_usd_e8,stake_open_at,stake_close_at,settled_at,updated_at) VALUES (10,'STAKING_OPEN','130000','100000',1000,1500,0,1000)`).run();
    const presale = new D1PresaleStore({ db, hotWalletAddress: `0:${'11'.repeat(32)}`, open: true });
    const wallet = `0:${'22'.repeat(32)}`;
    const order = await presale.createOrderIntent(wallet, null, 1200, { skuId: 'chest_bronze' });
    await db.prepare(`INSERT INTO rounds_cache (round_id,status,target_price_usd_e8,twap_24h_usd_e8,stake_open_at,stake_close_at,settled_at,updated_at) VALUES (11,'STAKING_OPEN','130000','100000',2000,2500,0,2000)`).run();
    const result = await new D1QuestCardEngine({ db }).mintChestCards({ userId: wallet, walletAddress: wallet, skuId: 'chest_bronze', orderId: order.orderId, roundId: 11, randomFn: () => 0.99 }, 2100);
    assert.equal(result.cards.length, 3);
  });

  test(`${name}: public supply counts distinguish unissued from reserved cards and invalidate cache`, async () => {
    const db = createSqliteD1(files);
    const engine = new D1QuestCardEngine({ db });
    const before = await readTransparency(engine, 1);
    await db.batch(buildSupplyReserveStatements(db, { ownerType: 'CHEST', ownerRef: 'order1', requirements: { T1: 2 }, roundId: 1, nowSec: 1 }));
    const after = await readTransparency(engine, 1);
    const oldPool = before.pools.find(p => p.poolKey === 'T1_TRADABLE');
    const pool = after.pools.find(p => p.poolKey === 'T1_TRADABLE');
    assert.equal(pool.remainingCount, oldPool.remainingCount);
    assert.equal(pool.reservedCount, 2);
    assert.equal(pool.availableCount, pool.remainingCount - 2);
    assert.notEqual(after.liveSnapshotDigest, before.liveSnapshotDigest);
  });
}

test('real D1 transaction: two orders cannot reserve the last card', async (t) => {
  const fixture = await createMiniflareD1(MIGRATIONS);
  if (!fixture) return t.skip('Miniflare is not installed');
  try {
    const { db } = fixture;
    await db.prepare("UPDATE quest_card_batch_caps SET max_supply=1 WHERE pool_key='T4_TRADABLE'").run();
    const build = ownerRef => buildSupplyReserveStatements(db, { ownerType: 'CHEST', ownerRef, requirements: { T4: 1 }, roundId: 1, nowSec: 1 });
    const results = await Promise.allSettled([db.batch(build('first')), db.batch(build('second'))]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal((await db.prepare("SELECT SUM(reserved_count) AS n FROM quest_card_supply_reservations WHERE status='RESERVED'").first()).n, 1);
  } finally {
    await fixture.dispose();
  }
});

test('chest order with referrer reserves both buyer and referrer global stock and releases/consumes atomically', async () => {
  const db = createSqliteD1(FRESH_SCHEMA);
  const hot = `0:${'11'.repeat(32)}`;
  const buyer = `0:${'22'.repeat(32)}`;
  const presale = new D1PresaleStore({ db, hotWalletAddress: hot, open: true });
  const cards = new D1QuestCardEngine({ db });
  const referrer = `0:${'33'.repeat(32)}`;
  // 青铜箱买家需 2 T1 + 2 T2，邀请人另需 2 T1，总计需 4 T1；仅给 3 T1 时必须拒单
  await db.prepare("UPDATE quest_card_batch_caps SET max_supply=3 WHERE pool_key='T1_TRADABLE'").run();
  await assert.rejects(
    presale.createOrderIntent(buyer, null, 100, { skuId: 'chest_bronze', referrerId: referrer, idempotencyKey: 'ref-cap-1' }),
    { code: 'CARD_SUPPLY_EXHAUSTED' },
  );
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM presale_orders').first()).n, 0);

  // 给足 4 T1 后下单成功，全局预留表合计占 4 T1（买家 2 + 邀请人 2）
  await db.prepare("UPDATE quest_card_batch_caps SET max_supply=4 WHERE pool_key='T1_TRADABLE'").run();
  const order = await presale.createOrderIntent(buyer, null, 100, { skuId: 'chest_bronze', referrerId: referrer, idempotencyKey: 'ref-cap-2' });
  const t1Reserved = await db.prepare("SELECT SUM(reserved_count) AS n FROM quest_card_supply_reservations WHERE pool_key='T1_TRADABLE' AND status='RESERVED'").first();
  assert.equal(Number(t1Reserved.n), 4);

  // 未付款取消后，买家与邀请人的全局预留一并归零释放
  await presale.cancelUnpaidOrder(buyer, order.orderId, 105);
  const afterCancel = await db.prepare("SELECT COALESCE(SUM(reserved_count), 0) AS n FROM quest_card_supply_reservations WHERE owner_ref IN (?, ?) AND status='RESERVED'")
    .bind(order.orderId, `${order.orderId}:ref`).first();
  assert.equal(Number(afterCancel.n), 0);

  // 重新下单并履约邀请奖励：核销 :ref 全局预留且不超发
  const order2 = await presale.createOrderIntent(buyer, null, 110, { skuId: 'chest_bronze', referrerId: referrer, idempotencyKey: 'ref-cap-3' });
  const resv = await cards._chestReferralReservation(order2.orderId, [{ tier: 'T1', count: 2, tradable: true, fusable: true }]);
  assert.equal(resv.supplyReservation?.ownerRef, `${order2.orderId}:ref`);
  const issued = await cards.issuePromoCards({
    channel: 'CHEST_REFERRAL', sourceRef: order2.orderId, recipientUserId: referrer, walletAddress: referrer,
    skuId: 'chest_bronze', cards: [{ tier: 'T1', count: 2, tradable: true, fusable: true }], ...resv,
  }, 120);
  assert.equal(issued.minted, true);
  const refRow = await db.prepare("SELECT status, reserved_count FROM quest_card_supply_reservations WHERE owner_ref = ?").bind(`${order2.orderId}:ref`).first();
  assert.equal(refRow.status, 'CONSUMED');
  assert.equal(Number(refRow.reserved_count), 0);
});

test('buyer channel budget in quest_card_supply_budgets blocks overselling even when global pool has room', async () => {
  const db = createSqliteD1(FRESH_SCHEMA);
  const hot = `0:${'11'.repeat(32)}`;
  const buyer = `0:${'22'.repeat(32)}`;
  const presale = new D1PresaleStore({ db, hotWalletAddress: hot, open: true });
  // 全局 T1 池有 300,000，但买家渠道预算仅剩 1 张（青铜箱需要 2 张 T1）
  await db.prepare("INSERT INTO quest_card_supply_budgets(batch_id, owner_type, pool_key, max_count) VALUES ('batch_1','CHEST','T1_TRADABLE',1)").run();
  await assert.rejects(
    presale.createOrderIntent(buyer, null, 200, { skuId: 'chest_bronze', idempotencyKey: 'buyer-budget-1' }),
    { code: 'CARD_SUPPLY_EXHAUSTED' },
  );
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM presale_orders').first()).n, 0);
});
