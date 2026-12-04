import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/cf-worker.mjs';
import {
  acquireCronLease, getLastCronStageResults, releaseCronLease,
  resetCronStageResults, runCronStage,
} from '../src/cron-coordinator.mjs';
import { createSqliteD1, FRESH_SCHEMA } from './helpers/test-env.mjs';

test('同一阶段不能被两个 Cron 实例同时执行', async () => {
  const db = createSqliteD1(FRESH_SCHEMA);
  resetCronStageResults();
  let releaseFirst = null;
  const first = runCronStage({
    db, stage: 'cleanup', nowSec: 1000, run: async () => {
      await new Promise((resolve) => { releaseFirst = resolve; });
      return { backlog: 1 };
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  const second = await runCronStage({ db, stage: 'cleanup', nowSec: 1000, run: async () => ({ backlog: 0 }) });
  assert.equal(second.status, 'SKIPPED_REENTRY');
  releaseFirst();
  const firstResult = await first;
  assert.equal(firstResult.status, 'OK');
  assert.equal(firstResult.backlog, 1);
  const rows = (await db.prepare('SELECT * FROM cron_stage_runs WHERE stage = ?').bind('cleanup').all()).results;
  assert.equal(rows.length, 1);
  assert.ok(rows[0].duration_ms >= 0);
  assert.equal(rows[0].status, 'OK');
});

test('阶段超时不会抛错，租约释放后下一轮可执行', async () => {
  const db = createSqliteD1(FRESH_SCHEMA);
  resetCronStageResults();
  const timedOut = await runCronStage({
    db, stage: 'round_sync', nowSec: 2000, timeoutSec: 0.02,
    run: async () => { await new Promise((r) => setTimeout(r, 200)); return { backlog: 0 }; },
  });
  assert.equal(timedOut.status, 'FAILED');
  assert.match(timedOut.error, /CRON_STAGE_TIMEOUT/);
  assert.equal(await db.prepare('SELECT 1 FROM cron_stage_leases WHERE stage = ?').bind('round_sync').first(), null);
  const next = await runCronStage({ db, stage: 'round_sync', nowSec: 2001, run: async () => ({ backlog: 3 }) });
  assert.equal(next.status, 'OK');
  assert.equal(next.backlog, 3);
});

test('租约失效（epoch 被接管）时旧 owner 无法释放新租约', async () => {
  const db = createSqliteD1(FRESH_SCHEMA);
  const lease = await acquireCronLease(db, 'market_reconcile', 3000, 300);
  await db.prepare('UPDATE cron_stage_leases SET owner_id = ?, lease_epoch = lease_epoch + 1 WHERE stage = ?')
    .bind('new-owner', 'market_reconcile').run();
  await releaseCronLease(db, lease, 3000);
  const current = await db.prepare('SELECT owner_id,lease_epoch FROM cron_stage_leases WHERE stage = ?').bind('market_reconcile').first();
  assert.equal(current.owner_id, 'new-owner');
  assert.equal(Number(current.lease_epoch), 2);
});

test('单阶段失败不阻塞后续告警哨兵阶段', async () => {
  const db = createSqliteD1(FRESH_SCHEMA);
  resetCronStageResults();
  await runCronStage({ db, stage: 'telegram_retry', nowSec: 4000, run: async () => { throw new Error('tg down'); } });
  const sentinel = await runCronStage({ db, stage: 'alert_sentinel', nowSec: 4000, run: async () => ({ backlog: 2 }) });
  assert.equal(sentinel.status, 'OK');
  assert.equal(getLastCronStageResults().telegram_retry.status, 'FAILED');
  assert.equal(getLastCronStageResults().alert_sentinel.status, 'OK');
});

test('scheduled 全局租约拒绝重入', async () => {
  const db = createSqliteD1(FRESH_SCHEMA);
  const env = {
    DB: db, A9_ENVIRONMENT: 'testnet', A9_NETWORK: 'testnet', A9_PROTOCOL_VERSION: 'v17',
    A9_PUBLIC_ORIGIN: 'https://test.example', A9_TON_PROOF_DOMAINS: 'test.example',
    A9_ALLOWED_ORIGINS: 'https://test.example', A9_PRESALE_HOT_WALLET_ADDRESS: '0:' + '1'.repeat(64),
    A9_JETTON_MASTER_ADDRESS: '0:' + '2'.repeat(64), A9_ROUND_CONTROLLER_ADDRESS: '0:' + '3'.repeat(64),
  };
  const first = worker.scheduled(null, env);
  const second = await worker.scheduled(null, env);
  assert.equal(second.skipped, true);
  assert.equal(second.reason, 'CRON_REENTRY');
  await first.catch(() => {});
});
