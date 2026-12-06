import assert from 'node:assert/strict';
import { test } from 'node:test';
import { D1PresaleRepo } from '../src/d1-growth-store.mjs';
import { D1QuestCardEngine } from '../src/d1-quest-card-store.mjs';
import { PresaleEngine, retryPaidChestCardJobs } from '../src/presale-hotwallet.mjs';
import { createSqliteD1, MIGRATIONS } from './helpers/test-env.mjs';

test('Paid chest work is committed with the order and survives interrupted delivery', async () => {
  const db = createSqliteD1(MIGRATIONS);
  await db.batch([
    db.prepare("INSERT INTO rounds_cache(round_id, status, target_price_usd_e8, twap_24h_usd_e8, stake_open_at, stake_close_at, updated_at) VALUES(1, 'ACTIVE', '1', '1', 1000, 87000, 1000)"),
    db.prepare("INSERT INTO rounds_cache(round_id, status, target_price_usd_e8, twap_24h_usd_e8, stake_open_at, stake_close_at, updated_at) VALUES(2, 'ACTIVE', '1', '1', 90000, 176000, 90000)"),
    db.prepare(`INSERT INTO presale_orders(order_id, wallet_address, tg_user_id, ton_nano, a9_amount_raw, memo, status, sku_id, created_at, updated_at)
                VALUES('legacy', 'wallet', 'buyer', '990000000', '1', 'legacy', 'COMPLETED', 'chest_bronze', 9, 9),
                      ('new', 'wallet', 'buyer', '990000000', '1', 'new', 'PAYOUT_SENT', 'chest_bronze', 9, 9)`),
    db.prepare("INSERT INTO presale_payouts(payout_id, order_id, kind, recipient, amount, query_id, status, created_at, updated_at) VALUES('payout', 'new', 'A9', 'wallet', '1', '1', 'SENT', 9, 9)"),
  ]);
  const presale = new D1PresaleRepo({ db });
  assert.equal(await presale.completeA9('payout', 'new', 'confirmed-tx', null, 2000), true);
  assert.equal(await presale.completeA9('payout', 'new', 'confirmed-tx', null, 2001), false);
  const engineReceipt = new PresaleEngine({ repo: presale, hotWalletAddress: 'wallet' });
  assert.equal((await engineReceipt.getOrder('legacy')).cardDeliveryStatus, null);
  assert.equal((await engineReceipt.getOrder('new')).cardDeliveryStatus, 'PENDING');
  const jobs = await db.prepare('SELECT order_id FROM quest_card_chest_jobs').all();
  assert.deepEqual(jobs.results, [{ order_id: 'new' }]);

  const engine = new D1QuestCardEngine({ db });
  let interruption = true;
  const mintChestCards = async (args, nowSec) => {
    assert.equal(args.roundId, 1);
    assert.equal(args.inFirst6h, true);
    await engine.mintChestCards({ ...args, walletAddress: null, randomFn: () => 0.99 }, nowSec);
    if (interruption) {
      interruption = false;
      throw new Error('process interrupted before marking the job complete');
    }
  };
  await retryPaidChestCardJobs({ db, questCardEngine: { mintChestCards }, nowSec: 100000 });
  assert.equal((await db.prepare('SELECT status FROM quest_card_chest_jobs').first()).status, 'PENDING');
  const count = await db.prepare("SELECT COUNT(*) AS count FROM quest_cards WHERE source_ref = 'new'").first();
  assert.ok(count.count > 0);
  const receipt = await engineReceipt.getOrder('new');
  assert.equal(receipt.issuedCards.length, count.count);
  assert.ok(receipt.issuedCards.every(card => /^T[1-5]$/.test(card.tier)));
  await retryPaidChestCardJobs({ db, questCardEngine: { mintChestCards }, nowSec: 100060 });
  assert.equal((await db.prepare('SELECT status FROM quest_card_chest_jobs').first()).status, 'DONE');
  assert.equal((await engineReceipt.listOrders('wallet')).find((order) => order.orderId === 'new').cardDeliveryStatus, 'DONE');
  assert.deepEqual(await db.prepare("SELECT COUNT(*) AS count FROM quest_cards WHERE source_ref = 'new'").first(), count);
});

test('Orders remain readable before the card delivery migration', async () => {
  const db = createSqliteD1(MIGRATIONS.slice(0, 22));
  await db.prepare(`INSERT INTO presale_orders(order_id, wallet_address, ton_nano, a9_amount_raw, memo, status, sku_id, created_at, updated_at)
    VALUES('older', 'wallet', '990000000', '1', 'older', 'COMPLETED', 'chest_bronze', 9, 9)`).run();
  const engine = new PresaleEngine({ repo: new D1PresaleRepo({ db }), hotWalletAddress: 'wallet' });
  assert.equal((await engine.getOrder('older')).cardDeliveryStatus, null);
  assert.equal((await engine.listOrders('wallet'))[0].cardDeliveryStatus, null);
  assert.deepEqual(await engine.listOrders('other-wallet'), []);
});
