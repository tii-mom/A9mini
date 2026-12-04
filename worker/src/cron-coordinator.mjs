// A9 Cron 协调（迁移 0041）：全局租约 + 各阶段独立租约，保证同阶段不被两个 Cron 实例重入。
// 单阶段失败或超时绝不阻塞告警哨兵；每次执行都落耗时、成功/失败、积压数量。
import { randomHex } from './auth.mjs';

const lastResults = new Map();
const changes = (r) => Number(r?.meta?.changes ?? r?.changes ?? 0);

export function getLastCronStageResults() {
  return Object.fromEntries(lastResults);
}

export function resetCronStageResults() {
  lastResults.clear();
}

export async function acquireCronLease(db, stage, nowSec, ttlSec = 300) {
  if (!db) return { key: stage, owner: `memory:${stage}`, epoch: 1, until: nowSec + ttlSec };
  const owner = randomHex(16);
  const until = Number(nowSec) + Math.max(10, Number(ttlSec || 300));
  const res = await db.prepare(`INSERT INTO cron_stage_leases(stage,owner_id,lease_epoch,lease_until,updated_at) VALUES(?,?,1,?,?)
    ON CONFLICT(stage) DO UPDATE SET owner_id=excluded.owner_id,lease_epoch=cron_stage_leases.lease_epoch+1,
      lease_until=excluded.lease_until,updated_at=excluded.updated_at
    WHERE cron_stage_leases.lease_until <= ?`)
    .bind(String(stage), owner, until, Number(nowSec), Number(nowSec)).run();
  if (changes(res) !== 1) return null;
  const row = await db.prepare('SELECT lease_epoch FROM cron_stage_leases WHERE stage = ?').bind(String(stage)).first();
  return { key: String(stage), owner, epoch: Number(row?.lease_epoch || 0), until };
}

export async function releaseCronLease(db, lease, nowSec = 0) {
  if (!lease || lease.owner?.startsWith('memory:')) return;
  await db.prepare('DELETE FROM cron_stage_leases WHERE stage = ? AND owner_id = ? AND lease_epoch = ?')
    .bind(lease.key, lease.owner, Number(lease.epoch)).run();
}

async function recordRun(db, { stage, owner, startedAt, finishedAt, status, backlog, error }) {
  const durationMs = Math.max(0, Number(finishedAt - startedAt) * 1000);
  lastResults.set(stage, { stage, status, durationMs, backlog: Number(backlog || 0), error: error || null });
  if (!db) return;
  try {
    await db.prepare(`INSERT INTO cron_stage_runs(stage,owner_id,started_at,finished_at,duration_ms,status,backlog,detail_json)
      VALUES(?,?,?,?,?,?,?,?)`)
      .bind(String(stage), owner || null, startedAt, finishedAt, durationMs, String(status),
        Number(backlog || 0), error ? JSON.stringify({ error: String(error).slice(0, 500) }) : null).run();
  } catch {
    // 运行记录失败不改变阶段业务结果；租约释放仍由 finally 保证。
  }
}

/**
 * 执行单个 Cron 阶段。永不抛错：返回结构化结果，调用方据此决定是否继续告警哨兵。
 * run({ nowSec, batchLimit }) 可返回 { backlog } 供监控。
 */
export async function runCronStage({
  db = null, stage, nowSec = Math.floor(Date.now() / 1000), ttlSec = 300,
  batchLimit = 50, timeoutSec = 120, run,
} = {}) {
  const name = String(stage || '');
  if (!name || typeof run !== 'function') throw new Error('stage and run are required');
  const startedAt = Number(nowSec);
  const lease = await acquireCronLease(db, name, startedAt, ttlSec);
  if (!lease) {
    const result = { stage: name, status: 'SKIPPED_REENTRY', durationMs: 0, backlog: 0, error: null };
    lastResults.set(name, result);
    return result;
  }
  let timer = null;
  let timedOut = false;
  try {
    const work = Promise.resolve().then(() => run({ nowSec: startedAt, batchLimit, lease }));
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { timedOut = true; reject(new Error(`CRON_STAGE_TIMEOUT:${name}`)); },
        Math.max(0.01, Number(timeoutSec || 120)) * 1000);
      if (typeof timer.unref === 'function') timer.unref();
    });
    const detail = await Promise.race([work, timeout]);
    const finishedAt = Number(nowSec) + Math.floor(Math.max(0, Date.now() % 1000) / 1000);
    await recordRun(db, { stage: name, owner: lease.owner, startedAt, finishedAt, status: 'OK', backlog: detail?.backlog || 0 });
    return { stage: name, status: 'OK', durationMs: Math.max(0, finishedAt - startedAt) * 1000,
      backlog: Number(detail?.backlog || 0), error: null, detail };
  } catch (e) {
    const finishedAt = Number(nowSec);
    const error = timedOut ? `CRON_STAGE_TIMEOUT:${name}` : (e?.message || String(e));
    await recordRun(db, { stage: name, owner: lease.owner, startedAt, finishedAt, status: 'FAILED', backlog: 0, error });
    return { stage: name, status: 'FAILED', durationMs: 0, backlog: 0, error };
  } finally {
    if (timer) clearTimeout(timer);
    await releaseCronLease(db, lease, Number(nowSec));
  }
}
