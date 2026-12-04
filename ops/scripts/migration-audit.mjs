#!/usr/bin/env node
/**
 * 只读迁移审计：检查远端/备份 D1 的迁移记录、必需表与必需列，并与全量迁移清单比对。
 * 严禁执行任何 DDL / DML / wrangler d1 migrations apply。
 *
 * 用法：
 *   node ops/scripts/migration-audit.mjs --db /path/to/backup.sqlite   # 只读本地备份副本
 *   node ops/scripts/migration-audit.mjs --remote                      # 只读 Cloudflare D1 HTTP 查询
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createD1HttpClient } from '../../worker/src/d1-http-client.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const LATEST_MIGRATION = '0043_shared_rate_limit_counters.sql';
export const REQUIRED_TABLES = [
  'auth_wallet_sessions', 'admin_sessions', 'admin_auth_failures', 'admin_audit_logs',
  'runner_leases', 'cron_stage_leases', 'cron_stage_runs',
  'hot_wallet_inventory_cursors', 'wallet_payment_intents', 'rate_limit_counters',
  'quest_card_supply_reservations', 'd1_migrations',
];
export const REQUIRED_COLUMNS = [
  ['auth_wallet_sessions', 'purpose'],
  ['runner_leases', 'lease_epoch'],
  ['admin_audit_logs', 'operator_id'],
  ['admin_audit_logs', 'jti'],
];

function migrationFiles() {
  return readdirSync(join(ROOT, 'worker/migrations'))
    .filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort();
}

function localDb(dbPath) {
  if (!dbPath || !existsSync(dbPath)) throw new Error(`backup SQLite not found: ${dbPath}`);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  return {
    async first(sql, ...args) { return db.prepare(sql).get(...args) || null; },
    async all(sql, ...args) { return db.prepare(sql).all(...args); },
    close() { db.close(); },
  };
}

function remoteDb(env) {
  const { CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_D1_DATABASE_ID: databaseId, CLOUDFLARE_API_TOKEN: apiToken } = env;
  if (!accountId || !databaseId || !apiToken) throw new Error('CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_D1_DATABASE_ID / CLOUDFLARE_API_TOKEN are required for --remote');
  const client = createD1HttpClient({ accountId, databaseId, apiToken });
  return {
    async first(sql, ...args) { return (await client.prepare(sql).bind(...args).first()) || null; },
    async all(sql, ...args) { return (await client.prepare(sql).bind(...args).all()).results || []; },
    close() {},
  };
}

/** 只读审计：任何写操作都不在本脚本的能力范围内。 */
export async function auditMigrationState({ dbPath = null, remote = false, env = process.env } = {}) {
  const db = remote ? remoteDb(env) : localDb(dbPath);
  try {
    const expected = migrationFiles();
    const missingTables = [];
    const present = new Set((await db.all("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => String(r.name)));
    for (const table of REQUIRED_TABLES) if (!present.has(table)) missingTables.push(table);
    const missingColumns = [];
    for (const [table, column] of REQUIRED_COLUMNS) {
      if (!present.has(table)) continue;
      const rows = await db.all(`PRAGMA table_info(${table})`);
      if (!rows.some((r) => String(r.name) === column)) missingColumns.push(`${table}.${column}`);
    }
    let applied = [];
    if (present.has('d1_migrations')) {
      applied = (await db.all('SELECT name FROM d1_migrations ORDER BY name ASC')).map((r) => String(r.name));
    }
    const appliedSet = new Set(applied);
    const missingRecords = expected.filter((name) => !appliedSet.has(name));
    const latest = applied[applied.length - 1] || null;
    return {
      ok: missingTables.length === 0 && missingColumns.length === 0 && missingRecords.length === 0 && latest === LATEST_MIGRATION,
      mode: remote ? 'remote_readonly' : 'backup_readonly',
      expectedMigrationCount: expected.length,
      latestMigration: latest,
      expectedLatestMigration: LATEST_MIGRATION,
      missingTables, missingColumns, missingRecords,
      note: '只读审计；不执行任何迁移或写操作',
    };
  } finally {
    db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = new Set(process.argv.slice(2));
  const dbArg = process.argv.find((a) => a.startsWith('--db='))
    || (process.argv.includes('--db') ? `--db=${process.argv[process.argv.indexOf('--db') + 1]}` : null);
  try {
    const result = await auditMigrationState({
      remote: args.has('--remote'),
      dbPath: dbArg ? dbArg.slice('--db='.length) : null,
    });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.ok ? 0 : 1;
  } catch (e) {
    console.error(JSON.stringify({ ok: false, error: e?.message || String(e) }));
    process.exitCode = 1;
  }
}
