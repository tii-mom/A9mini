import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { auditMigrationState, LATEST_MIGRATION, REQUIRED_TABLES } from './migration-audit.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const MIGRATIONS = readdirSync(join(ROOT, 'worker/migrations'))
  .filter((n) => /^\d{4}_.+\.sql$/.test(n)).sort();

function buildBackup({ withTracking = true, dropColumn = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'a9-migration-audit-'));
  const path = join(dir, 'backup.sqlite');
  const db = new DatabaseSync(path);
  for (const file of MIGRATIONS) db.exec(readFileSync(join(ROOT, 'worker/migrations', file), 'utf8'));
  if (withTracking) {
    db.exec('CREATE TABLE d1_migrations(name TEXT PRIMARY KEY)');
    for (const file of MIGRATIONS) db.prepare('INSERT INTO d1_migrations(name) VALUES(?)').run(file);
  }
  if (dropColumn) db.exec('ALTER TABLE admin_audit_logs DROP COLUMN jti');
  db.close();
  return path;
}

test('只读审计：全量迁移记录的备份返回 ok', async () => {
  const result = await auditMigrationState({ dbPath: buildBackup() });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.latestMigration, LATEST_MIGRATION);
  assert.equal(result.expectedMigrationCount, MIGRATIONS.length);
  assert.deepEqual(result.missingTables, []);
  assert.ok(REQUIRED_TABLES.length > 5);
});

test('缺失迁移记录 / 跟踪表 / 必需列均被审计发现', async () => {
  const noTracking = await auditMigrationState({ dbPath: buildBackup({ withTracking: false }) });
  assert.equal(noTracking.ok, false);
  assert.ok(noTracking.missingTables.includes('d1_migrations'));
  const missingColumn = await auditMigrationState({ dbPath: buildBackup({ dropColumn: true }) });
  assert.equal(missingColumn.ok, false);
  assert.ok(missingColumn.missingColumns.includes('admin_audit_logs.jti'));
});

test('脚本绝不执行迁移：备份文件在审计前后字节一致', async () => {
  const path = buildBackup();
  const before = readFileSync(path);
  await auditMigrationState({ dbPath: path });
  assert.deepEqual(readFileSync(path), before);
  writeFileSync(path + '.marker', 'readonly');
});
