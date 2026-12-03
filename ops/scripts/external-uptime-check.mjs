#!/usr/bin/env node
/**
 * A9 外部可用性与只读健康探活脚本。
 * 并行检测 /api/health 与 /api/config：校验 HTTP 200、ok=true、协议版本与响应延迟。
 * 用法：
 *   node ops/scripts/external-uptime-check.mjs --base-url https://api.a9.lat --max-ms 3000
 */

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function checkUptime({
  baseUrl,
  daemonUrl = '',
  maxMs = 4000,
  timeoutMs = 8000,
  maxQueueAgeSec = 600,
  fetchImpl = globalThis.fetch,
  expectedNetwork = 'mainnet',
  expectedProtocolVersion = 'v17',
  expectedPhase = 'auto',
  nowSec = Math.floor(Date.now() / 1000),
} = {}) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  const cleanDaemon = String(daemonUrl || '').trim().replace(/\/+$/, '');
  if (!['mainnet','testnet'].includes(expectedNetwork) || expectedProtocolVersion !== 'v17'
      || !['auto','readonly','funds'].includes(expectedPhase)) throw new Error('invalid expected network, protocolVersion or phase');
  if (!/^https?:\/\//i.test(cleanBase)) {
    throw new Error('baseUrl must start with http:// or https://');
  }
  if (cleanDaemon && !/^https?:\/\//i.test(cleanDaemon)) {
    throw new Error('daemonUrl must start with http:// or https://');
  }
  const budgetMs = Math.max(100, Math.floor(Number(maxMs) || 4000));
  const reqTimeoutMs = Math.max(200, Math.floor(Number(timeoutMs) || 8000));

  async function probeEndpoint(path) {
    const started = Date.now();
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(reqTimeoutMs)
      : undefined;
    const res = await fetchImpl(`${cleanBase}${path}`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      ...(signal ? { signal } : {}),
    });
    const latencyMs = Date.now() - started;
    const body = await res.json().catch(() => null);
    if (!res.ok || !body || body.ok !== true || !body.data) {
      throw new Error(`Probe ${path} failed: status=${res.status}`);
    }
    if (latencyMs > budgetMs) {
      throw new Error(`Probe ${path} latency ${latencyMs}ms exceeded ${budgetMs}ms budget`);
    }
    return { path, status: res.status, latencyMs, data: body.data };
  }

  const [health, config] = await Promise.all([
    probeEndpoint('/api/health'),
    probeEndpoint('/api/config'),
  ]);
  const checks = health.data.checks;
  if (health.data.alive !== true || health.data.ready !== true || checks?.ready !== true)
    throw new Error('service is alive but not business-ready');
  if (config.data.network !== expectedNetwork || checks.network !== expectedNetwork)
    throw new Error('unexpected network');
  if (config.data.protocolVersion !== expectedProtocolVersion || checks.protocolVersion !== expectedProtocolVersion)
    throw new Error('unexpected protocolVersion');
  if (!['readonly','funds'].includes(checks.phase) || (expectedPhase !== 'auto' && checks.phase !== expectedPhase))
    throw new Error('unexpected readiness phase');
  if (config.data.poolState?.dataAvailable !== true || checks.chain?.dataAvailable !== true)
    throw new Error('chain data unavailable');
  for (const syncedAt of [config.data.syncedAt, checks.chain.syncedAt]) {
    const ageSec = (nowSec * 1000 - Number(syncedAt)) / 1000;
    if (!(Number(syncedAt) > 0) || ageSec < -5 || ageSec > 60) throw new Error('chain data missing or stale');
  }
  const roundId = config.data.poolState.currentRoundId;
  if (!Number.isSafeInteger(roundId) || roundId < 0 || checks.chain.state !== (roundId === 0 ? 'NO_ROUND' : 'AVAILABLE'))
    throw new Error('invalid round readiness state');
  let matchedRunner = null;
  if (checks.phase === 'funds' || checks.runner?.required) {
    const maxAge = Math.min(180, Number(checks.runner?.maxAgeSec || 120));
    matchedRunner = checks.runnerHeartbeats?.find((r) => r.role === 'payout_daemon' && r.network === expectedNetwork
      && r.meta?.status === 'ok' && r.meta.executeLive !== false && Number(r.lastSeenAt) > 0 && nowSec >= Number(r.lastSeenAt)
      && nowSec - Number(r.lastSeenAt) <= maxAge) || null;
    if (checks.runner?.required !== true || checks.runner.status !== 'READY' || !matchedRunner) {
      throw new Error('payout runner not ready');
    }
    const queueBudget = Number(maxQueueAgeSec);
    if (Number.isFinite(queueBudget) && queueBudget > 0 && matchedRunner.meta?.queue) {
      const oldestPayout = Number(matchedRunner.meta.queue.oldestPayoutAgeSec || 0);
      const oldestOrder = Number(matchedRunner.meta.queue.oldestConfirmedOrderAgeSec || 0);
      if (oldestPayout > queueBudget || oldestOrder > queueBudget) {
        throw new Error(`payout queue backlog age exceeded ${queueBudget}s budget (payout=${oldestPayout}s, order=${oldestOrder}s)`);
      }
    }
  } else if (checks.runner?.status !== 'NOT_REQUIRED' && checks.runner?.status !== 'READY') {
    throw new Error('missing runner readiness state');
  }
  let daemonProbe = null;
  if (cleanDaemon) {
    const started = Date.now();
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(reqTimeoutMs)
      : undefined;
    const dRes = await fetchImpl(`${cleanDaemon}/readyz`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      ...(signal ? { signal } : {}),
    });
    const dLatencyMs = Date.now() - started;
    const dBody = await dRes.json().catch(() => null);
    if (!dRes.ok || !dBody || dBody.ready !== true) {
      throw new Error(`Probe daemon /readyz failed: status=${dRes.status}`);
    }
    if (dLatencyMs > budgetMs) {
      throw new Error(`Probe daemon /readyz latency ${dLatencyMs}ms exceeded ${budgetMs}ms budget`);
    }
    daemonProbe = { status: dRes.status, latencyMs: dLatencyMs, ready: true, reasons: dBody.reasons || [] };
  }
  return {
    ok: true,
    ready: true,
    phase: checks.phase,
    baseUrl: cleanBase,
    health: { status: health.status, latencyMs: health.latencyMs, version: health.data.version || null },
    config: {
      status: config.status,
      latencyMs: config.latencyMs,
      network: config.data.network || null,
      protocolVersion: config.data.protocolVersion || null,
      dataAvailable: Boolean(config.data.poolState?.dataAvailable),
    },
    ...(daemonProbe ? { daemon: daemonProbe } : {}),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  let baseUrl = process.env.A9_UPTIME_URL || '';
  let daemonUrl = process.env.A9_DAEMON_URL || '';
  let maxMs = Number(process.env.A9_UPTIME_MAX_MS || 4000);
  let maxQueueAgeSec = Number(process.env.A9_UPTIME_MAX_QUEUE_AGE_SEC || 600);
  let expectedNetwork = process.env.A9_UPTIME_NETWORK || 'mainnet';
  let expectedPhase = process.env.A9_UPTIME_PHASE || 'auto';
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--base-url' && args[i + 1]) {
      baseUrl = args[i + 1];
      i += 1;
    } else if (args[i] === '--daemon-url' && args[i + 1]) {
      daemonUrl = args[i + 1];
      i += 1;
    } else if (args[i] === '--max-ms' && args[i + 1]) {
      maxMs = Number(args[i + 1]);
      i += 1;
    } else if (args[i] === '--max-queue-age-sec' && args[i + 1]) {
      maxQueueAgeSec = Number(args[i + 1]);
      i += 1;
    } else if (args[i] === '--network' && args[i + 1]) {
      expectedNetwork = args[++i];
    } else if (args[i] === '--phase' && args[i + 1]) {
      expectedPhase = args[++i];
    }
  }
  try {
    const result = await checkUptime({ baseUrl, daemonUrl, maxMs, maxQueueAgeSec, expectedNetwork, expectedPhase });
    console.log(JSON.stringify(result, null, 2));
  } catch (e) {
    console.error(JSON.stringify({ ok: false, error: e?.message || String(e) }));
    process.exitCode = 1;
  }
}
