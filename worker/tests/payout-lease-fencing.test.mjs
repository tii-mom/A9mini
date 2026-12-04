import test from 'node:test';
import assert from 'node:assert/strict';
import { D1PresaleRepo } from '../src/d1-presale-repo.mjs';
import { PresaleEngine } from '../src/presale-hotwallet.mjs';
import { createSqliteD1, FRESH_SCHEMA } from './helpers/test-env.mjs';

const HOT = '0:' + '1'.repeat(64);
const KEY = `presale_payout:${HOT}`;

function fixture() {
  const db = createSqliteD1(FRESH_SCHEMA);
  const repo = new D1PresaleRepo({ db });
  const engine = new PresaleEngine({ hotWalletAddress: HOT, repo });
  return { db, repo, engine };
}

async function seedPayout(db, { status = 'BROADCASTING', attempts = 1, queryId = '12345' } = {}) {
  await db.prepare(`INSERT INTO presale_orders(order_id,wallet_address,ton_nano,a9_amount_raw,memo,status,inbound_tx_hash,created_at,updated_at)
    VALUES('ord1',?,?,?,'buy:test','PAYOUT_PENDING','in1',1000,1000)`)
    .bind('0:' + '2'.repeat(64), '1000000000', '1000000000').run();
  await db.prepare(`INSERT INTO presale_payouts(payout_id,order_id,inbound_tx_hash,kind,recipient,amount,query_id,status,attempts,created_at,updated_at)
    VALUES('a9:ord1','ord1','in1','A9',?,?,?,?,?,1000,1000)`)
    .bind('0:' + '2'.repeat(64), '1000000000', queryId, status, attempts).run();
}

test('lease_epoch 单调递增：旧 owner 在过期后接管只能拿到新 epoch', async () => {
  const { repo } = fixture();
  assert.equal(await repo.acquireRunnerLease(KEY, 'daemon-A', 120, 1000), true);
  const first = await repo.getRunnerLease(KEY);
  assert.deepEqual({ owner: first.owner, epoch: first.epoch }, { owner: 'daemon-A', epoch: 1 });
  assert.equal(await repo.acquireRunnerLease(KEY, 'daemon-B', 120, 1000), false, '租约未过期不允许抢占');
  assert.equal(await repo.renewRunnerLease(KEY, 'daemon-A', 120, 1050, 1), true);
  assert.equal(await repo.renewRunnerLease(KEY, 'daemon-A', 120, 1050, 0), false, '旧 epoch 无权续租');
  assert.equal(await repo.releaseRunnerLease(KEY, 'daemon-A', 0), false, '旧 epoch 无权释放');
  assert.equal(await repo.acquireRunnerLease(KEY, 'daemon-B', 120, 1200), true);
  const second = await repo.getRunnerLease(KEY);
  assert.equal(second.owner, 'daemon-B');
  assert.equal(second.epoch, 2);
  assert.ok(second.epoch > first.epoch);
});

test('旧 daemon 的 lease epoch 无法回写 payout 与订单状态', async () => {
  const { db, repo } = fixture();
  await seedPayout(db);
  assert.equal(await repo.acquireRunnerLease(KEY, 'daemon-old', 120, 1000), true);
  const oldLease = { key: KEY, owner: 'daemon-old', epoch: 1 };
  // 新 owner 接管（epoch=2）之后，旧 daemon 的所有状态写入必须被拒绝。
  await db.prepare('UPDATE runner_leases SET owner_id=?,lease_epoch=2,lease_until=? WHERE lease_key=?')
    .bind('daemon-new', 1300, KEY).run();
  const ok = await repo.markPayoutSent('a9:ord1', 'A9', 'ord1', 'in1', 'hash-from-old', 1100, { lease: oldLease });
  assert.equal(ok, false);
  const payout = await repo.getPayout('a9:ord1');
  assert.equal(payout.status, 'BROADCASTING');
  assert.equal(payout.txHash, null);
  const order = await repo.getOrder('ord1');
  assert.equal(order.status, 'PAYOUT_PENDING');
  assert.equal(order.payoutTxHash, null);
  // 新 epoch 可以正常推进
  const newLease = { key: KEY, owner: 'daemon-new', epoch: 2 };
  assert.equal(await repo.markPayoutSent('a9:ord1', 'A9', 'ord1', 'in1', 'hash-from-new', 1101, { lease: newLease }), true);
  assert.equal((await repo.getPayout('a9:ord1')).status, 'SENT');
  assert.equal((await repo.getOrder('ord1')).status, 'PAYOUT_SENT');
});

test('claimPayout 带租约 fencing，无法覆盖新 daemon 已领取的 BROADCASTING', async () => {
  const { db, repo } = fixture();
  await seedPayout(db, { status: 'PENDING', attempts: 0, queryId: '1' });
  assert.equal(await repo.acquireRunnerLease(KEY, 'daemon-old', 120, 1000), true);
  const claimed = await repo.claimPayout('a9:ord1', ['PENDING'], { status: 'BROADCASTING', attempts: 1, queryId: '999', updatedAt: 1001 },
    { expectAttempts: 0, lease: { key: KEY, owner: 'daemon-old', epoch: 1 } });
  assert.equal(claimed, true);
  assert.equal((await repo.getPayout('a9:ord1')).queryId, '999');
  assert.equal(await repo.claimPayout('a9:ord1', ['PENDING'], { status: 'BROADCASTING', attempts: 1, queryId: '999', updatedAt: 1002 },
    { expectAttempts: 0, lease: { key: KEY, owner: 'daemon-old', epoch: 1 } }), false);
});

test('缺失 runner_leases 列时资金路径 fail-closed（不静默放行）', async () => {
  const { db, repo } = fixture();
  const noEpoch = createSqliteD1(FRESH_SCHEMA);
  noEpoch.exec('CREATE TABLE legacy_leases AS SELECT lease_key,owner_id,lease_until,updated_at FROM runner_leases');
  noEpoch.exec('DROP TABLE runner_leases');
  noEpoch.exec('ALTER TABLE legacy_leases RENAME TO runner_leases');
  const legacyRepo = new D1PresaleRepo({ db: noEpoch });
  await assert.rejects(() => legacyRepo.acquireRunnerLease(KEY, 'daemon', 120, 1000));
  assert.ok(repo, '对照仓库仍然可用');
});

test('双 daemon 并发：只有一个持有租约，另一个必须跳过本轮出账', async () => {
  const db = createSqliteD1(FRESH_SCHEMA);
  await seedPayout(db, { status: 'PENDING', attempts: 0, queryId: '42' });
  const engineA = new PresaleEngine({ hotWalletAddress: HOT, repo: new D1PresaleRepo({ db }), requireRunnerLease: true });
  const engineB = new PresaleEngine({ hotWalletAddress: HOT, repo: new D1PresaleRepo({ db }), requireRunnerLease: true });
  let broadcasts = 0;
  const broadcaster = async () => { broadcasts += 1; return { txHash: `hash-${broadcasts}` }; };
  const [a, b] = await Promise.all([
    engineA.processPayouts(1000, { a9Broadcaster: broadcaster, batchLimit: 1 }),
    engineB.processPayouts(1000, { a9Broadcaster: broadcaster, batchLimit: 1 }),
  ]);
  assert.equal([a.skipped, b.skipped].filter(Boolean).length, 1, '两个 daemon 必须恰好一个被租约挡下');
  assert.equal(broadcasts, 1, '同一 payout 不得被两个实例重复广播');
});
