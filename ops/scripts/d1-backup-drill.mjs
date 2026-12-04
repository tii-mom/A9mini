#!/usr/bin/env node
/**
 * A9 D1 灾备与完整性恢复演练脚本（纯本地 SQLite 演练，绝不操作 --remote 生产库）。
 * 用法：
 *   node ops/scripts/d1-backup-drill.mjs              # 从现役 0001..0043 重建临时库，并演练非空账本恢复对账
 *   node ops/scripts/d1-backup-drill.mjs --db path    # 仅以只读方式对导出 SQLite 备份副本运行 PRAGMA integrity_check
 */

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createSqliteFileD1 } from '../../worker/src/d1-http-client.mjs';
import { D1PresaleStore } from '../../worker/src/d1-growth-store.mjs';

const ROOT_DIR = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const WORKER_DIR = join(ROOT_DIR, 'worker');
const CORE_TABLES = [
  'presale_orders',
  'presale_payouts',
  'presale_inbound_txs',
  'hot_wallet_payout_debits',
  'quest_cards',
  'quest_card_listings',
  'quest_card_chest_jobs',
  'auth_wallet_sessions',
  'admin_audit_logs',
  'runner_leases',
  'api_idempotency_keys',
  'admin_sessions',
  'admin_auth_failures',
  'cron_stage_leases',
  'cron_stage_runs',
  'hot_wallet_inventory_cursors',
  'wallet_payment_intents',
  'rate_limit_counters',
];

function collectLedgerCounts(db) {
  const counts = {};
  for (const table of CORE_TABLES) {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get();
    counts[table] = Number(row?.n || 0);
  }
  return counts;
}

export function runBackupDrill({ dbPath = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'a9-d1-drill-'));
  try {
    if (dbPath) {
      const absPath = resolve(dbPath);
      if (!existsSync(absPath)) throw new Error(`Backup SQLite file not found: ${absPath}`);
      // 复制到临时隔离副本后校验，避免锁定或污染源备份文件
      const copyPath = join(dir, 'backup-copy.sqlite');
      copyFileSync(absPath, copyPath);
      const db = new DatabaseSync(copyPath, { readOnly: true });
      try {
        const integrity = db.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
        assert.deepEqual(integrity, ['ok'], `SQLite integrity_check failed: ${JSON.stringify(integrity)}`);
        const counts = collectLedgerCounts(db);
        return { ok: true, mode: 'snapshot_verify', dbPath: absPath, integrity, counts };
      } finally {
        db.close();
      }
    }

    const migrationsDir = join(WORKER_DIR, 'migrations');
    const migrationFiles = readdirSync(migrationsDir)
      .filter((name) => /^\d{4}_.+\.sql$/.test(name))
      .sort();
    assert.ok(migrationFiles.length >= 43, `Expected >=43 migrations, got ${migrationFiles.length}`);
    assert.equal(migrationFiles[migrationFiles.length - 1], '0043_shared_rate_limit_counters.sql');

    const migDb = new DatabaseSync(join(dir, 'migrated.sqlite'));
    const freshDb = new DatabaseSync(join(dir, 'fresh.sqlite'));
    try {
      for (const file of migrationFiles) {
        migDb.exec(readFileSync(join(migrationsDir, file), 'utf8'));
      }
      freshDb.exec(readFileSync(join(WORKER_DIR, 'schema.sql'), 'utf8'));

      const q = "SELECT type, name FROM sqlite_master WHERE type IN ('table','index','trigger') AND name NOT LIKE 'sqlite_%' ORDER BY type, name";
      const migObjs = migDb.prepare(q).all().map((r) => `${r.type}:${r.name}`);
      const freshObjs = freshDb.prepare(q).all().map((r) => `${r.type}:${r.name}`);
      assert.deepEqual(migObjs, freshObjs, 'Migrated schema objects diverge from worker/schema.sql');

      for (const [table, column] of [
        ['auth_wallet_sessions', 'purpose'],
        ['runner_leases', 'lease_epoch'],
        ['admin_audit_logs', 'operator_id'],
        ['admin_audit_logs', 'jti'],
      ]) {
        const cols = migDb.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name);
        assert.ok(cols.includes(column), `${table}.${column} is missing in migration chain`);
      }
      const integrity = migDb.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
      assert.deepEqual(integrity, ['ok']);
      const counts = collectLedgerCounts(migDb);
      return {
        ok: true,
        mode: 'migration_parity_drill',
        migrationsCount: migrationFiles.length,
        latestMigration: migrationFiles[migrationFiles.length - 1],
        objectsCount: migObjs.length,
        integrity,
        counts,
      };
    } finally {
      migDb.close();
      freshDb.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Non-empty ledger -> backup -> mock chain pays -> restore old backup -> reconcile without sending again. */
export async function runPayoutRestoreDrill() {
  const dir = mkdtempSync(join(tmpdir(), 'a9-funded-restore-'));
  const livePath = join(dir, 'ledger.sqlite');
  const backupPath = join(dir, 'before-payment.sqlite');
  const restoredPath = join(dir, 'restored.sqlite');
  let db;
  try {
    db = createSqliteFileD1(livePath);
    db.exec(readFileSync(join(WORKER_DIR, 'schema.sql'), 'utf8'));
    const hotWalletAddress = '0:' + '11'.repeat(32);
    const buyer = '0:' + '22'.repeat(32);
    const now = 1700000000;
    const makeEngine = () => new D1PresaleStore({ db, hotWalletAddress, open: true });
    let engine = makeEngine();
    const order = await engine.createOrderIntent(buyer, null, now, { skuId: 'chest_bronze' });
    await engine.ingestInbound({ txHash: 'drill-inbound', from: buyer, to: hotWalletAddress,
      valueNano: order.payTonNano, memo: order.memo, finality: 'finalized', utime: now + 1 }, now + 1);
    await engine.queueConfirmedPayouts(now + 2);
    const before = await db.prepare('SELECT status FROM presale_payouts').first();
    assert.equal(before.status, 'PENDING');
    db.close(); db = null;
    copyFileSync(livePath, backupPath);

    const paidOnChain = new Map();
    let broadcasts = 0;
    const verifier = async (p) => paidOnChain.has(p.queryId)
      ? { state: 'CONFIRMED', txHash: paidOnChain.get(p.queryId) }
      : { state: 'NOT_FOUND' };
    const broadcaster = async (instruction) => {
      broadcasts += 1;
      const txHash = 'aa'.repeat(32);
      paidOnChain.set(instruction.queryId, txHash);
      return { txHash };
    };
    db = createSqliteFileD1(livePath); engine = makeEngine();
    await engine.processPayouts(now + 600, { a9Broadcaster: broadcaster, verifier });
    assert.equal((await engine.getOrder(order.orderId)).status, 'COMPLETED');
    db.close(); db = null;

    copyFileSync(backupPath, restoredPath);
    db = createSqliteFileD1(restoredPath); engine = makeEngine();
    const restoredCounts = {};
    for (const table of ['presale_orders', 'presale_payouts', 'presale_inbound_txs']) {
      restoredCounts[table] = Number((await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n);
      assert.ok(restoredCounts[table] > 0);
    }
    const result = await engine.processPayouts(now + 1200, { a9Broadcaster: broadcaster, verifier });
    assert.equal(result.broadcast, 0);
    assert.equal(result.confirmed, 1);
    assert.equal(broadcasts, 1, 'restoring the old snapshot must not broadcast the already-paid payout');
    assert.equal((await engine.getOrder(order.orderId)).status, 'COMPLETED');
    assert.equal((await db.prepare('SELECT status FROM presale_payouts').first()).status, 'CONFIRMED');
    return { ok: true, mode: 'isolated_funded_restore', chainEvidence: 'local_mock_only', restoredCounts,
      originalBroadcasts: 1, broadcastsAfterRestore: result.broadcast, reconciled: result.confirmed };
  } finally {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  let dbPath = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--db' && args[i + 1]) {
      dbPath = args[i + 1];
      i += 1;
    }
  }
  const report = runBackupDrill({ dbPath });
  if (!dbPath) report.fundedRestore = await runPayoutRestoreDrill();
  console.log(JSON.stringify(report, null, 2));
}
