#!/usr/bin/env node
/**
 * A9 D1 灾备与完整性恢复演练脚本（纯本地 SQLite 演练，绝不操作 --remote 生产库）。
 * 用法：
 *   node ops/scripts/d1-backup-drill.mjs              # 从 0001..0029 顺序重建临时库并与 schema.sql 比对完整性
 *   node ops/scripts/d1-backup-drill.mjs --db path    # 仅以只读方式对导出 SQLite 备份副本运行 PRAGMA integrity_check
 */

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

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
    assert.ok(migrationFiles.length >= 29, `Expected >=29 migrations, got ${migrationFiles.length}`);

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
  console.log(JSON.stringify(report, null, 2));
}
