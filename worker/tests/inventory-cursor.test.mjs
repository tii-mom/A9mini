import test from 'node:test';
import assert from 'node:assert/strict';
import { createPayoutDaemon, getInventoryCursor, saveInventoryCursor, INVENTORY_SCAN_BATCH } from '../src/payout-daemon.mjs';
import { createSqliteD1, FRESH_SCHEMA } from './helpers/test-env.mjs';

const HOT = '0:' + '1'.repeat(64);
const MASTER = '0:' + '2'.repeat(64);
const JETTON = '0:' + '3'.repeat(64);
const env = {
  A9_NETWORK: 'testnet', TONCENTER_API_BASE: 'https://testnet.toncenter.invalid',
  A9_PRESALE_HOT_WALLET_ADDRESS: HOT, A9_JETTON_MASTER_ADDRESS: MASTER,
  A9_CHECK_HOT_WALLET_INVENTORY: '1', A9_REQUIRE_RUNNER_HEARTBEAT: '1',
  A9_SQLITE_PATH: '/tmp/a9-inventory-cursor-test.sqlite',
};

async function seedPayouts(db, count) {
  for (let i = 0; i < count; i += 1) {
    const id = String(i + 1).padStart(4, '0');
    await db.prepare(`INSERT INTO presale_payouts
      (payout_id,order_id,kind,recipient,amount,query_id,status,attempts,tx_hash,created_at,updated_at)
      VALUES(?,NULL,'A9',?,?,'1','CONFIRMED',0,?,?,?)`)
      .bind(`a9:ord${id}`, '0:' + '4'.repeat(64), '1000000000', `hash-${id}`, 1000 + i, 1000 + i).run();
  }
}

function mockTonCenter({ failAt = -1 } = {}) {
  let calls = 0;
  return {
    calls: () => calls,
    fetchInboundTransfers: async () => [],
    fetchAccountBalanceNano: async () => 1000000000000n,
    fetchHotWalletInventoryState: async () => ({ jettonWallet: JETTON, walletLt: '9000', a9BalanceRaw: '1000000000000000' }),
    fetchHotWalletPayoutDebitLt: async (_wallet, _owner, hash) => {
      calls += 1;
      if (calls === failAt) throw new Error('simulated RPC timeout');
      return String(7000 + Number(hash.split('-')[1]));
    },
  };
}

function daemon(db, tc, runnerId) {
  return createPayoutDaemon({
    db, env: { ...env, A9_RUNNER_ID: runnerId }, tonCenter: tc,
    presaleA9Broadcaster: () => { throw new Error('must not broadcast in dry run'); },
  });
}

test('持久化 keyset 游标：每轮 8 笔，201 笔最终全部扫描且不饥饿', async () => {
  const db = createSqliteD1(FRESH_SCHEMA);
  await seedPayouts(db, 201);
  const tc = mockTonCenter();
  const d = daemon(db, tc, 'daemon-1');
  const rounds = Math.ceil(201 / INVENTORY_SCAN_BATCH) + 2;
  for (let i = 0; i < rounds; i += 1) {
    const out = await d.runOnce(2000 + i);
    assert.equal(out.inventory.presale.ok, true, JSON.stringify(out.inventory.presale));
  }
  const rows = (await db.prepare('SELECT COUNT(*) AS n FROM hot_wallet_payout_debits').first()).n;
  assert.equal(Number(rows), 201, '所有 201 笔回执都必须最终被扫描到');
  const cursor = await getInventoryCursor(db, `testnet:${'0:' + '2'.repeat(64)}:${'0:' + '3'.repeat(64)}`);
  assert.deepEqual(cursor, { createdAt: 0, payoutId: '' }, '扫完一轮后游标重置，尾部记录不会永久饥饿');
});

test('daemon 重启后从上次游标继续（500/1000 笔同样可扫描）', async () => {
  const db = createSqliteD1(FRESH_SCHEMA);
  await seedPayouts(db, 500);
  const first = daemon(db, mockTonCenter(), 'daemon-restart-1');
  await first.runOnce(3000);
  const scannedFirst = Number((await db.prepare('SELECT COUNT(*) AS n FROM hot_wallet_payout_debits').first()).n);
  assert.equal(scannedFirst, INVENTORY_SCAN_BATCH);
  const cursor = await getInventoryCursor(db, `testnet:${'0:' + '2'.repeat(64)}:${'0:' + '3'.repeat(64)}`);
  assert.ok(cursor.payoutId, '游标必须持久化');
  const second = daemon(db, mockTonCenter(), 'daemon-restart-2');
  await second.runOnce(3001);
  const scannedSecond = Number((await db.prepare('SELECT COUNT(*) AS n FROM hot_wallet_payout_debits').first()).n);
  assert.equal(scannedSecond, INVENTORY_SCAN_BATCH * 2, '重启后从上次游标继续，绝不从头重复扫描');
  await saveInventoryCursor(db, 'manual', { createdAt: 9999, payoutId: 'a9:ord9999' });
  assert.deepEqual(await getInventoryCursor(db, 'manual'), { createdAt: 9999, payoutId: 'a9:ord9999' });
});

test('链上回执查询失败时库存探测 fail-closed，停止发放新资金订单', async () => {
  const db = createSqliteD1(FRESH_SCHEMA);
  await seedPayouts(db, 1000);
  const tc = mockTonCenter({ failAt: 3 });
  const d = daemon(db, tc, 'daemon-failclosed');
  const out = await d.runOnce(4000);
  assert.equal(out.inventory.presale.ok, false);
  assert.match(out.inventory.presale.reason, /HOT_WALLET_RECEIPT_QUERY_FAILED/);
  assert.equal(out.errors.some((e) => /HOT_WALLET_RECEIPT_QUERY_FAILED/.test(e)), true);
  const saved = Number((await db.prepare('SELECT COUNT(*) AS n FROM hot_wallet_payout_debits').first()).n);
  assert.equal(saved, 2, '失败点之前的回执保留，失败后不得继续推进游标');
  const heartbeat = await db.prepare('SELECT meta_json FROM runner_heartbeats WHERE runner_id = ?').bind('daemon-failclosed').first();
  assert.equal(JSON.parse(heartbeat.meta_json).status, 'degraded', '异常库存不得刷新健康心跳，下单门禁据此 fail-closed');
});
