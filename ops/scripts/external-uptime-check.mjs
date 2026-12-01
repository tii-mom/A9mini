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
  maxMs = 4000,
  timeoutMs = 8000,
  fetchImpl = globalThis.fetch,
} = {}) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(cleanBase)) {
    throw new Error('baseUrl must start with http:// or https://');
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
  return {
    ok: true,
    baseUrl: cleanBase,
    health: { status: health.status, latencyMs: health.latencyMs, version: health.data.version || null },
    config: {
      status: config.status,
      latencyMs: config.latencyMs,
      network: config.data.network || null,
      protocolVersion: config.data.protocolVersion || null,
      dataAvailable: Boolean(config.data.poolState?.dataAvailable),
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  let baseUrl = process.env.A9_UPTIME_URL || '';
  let maxMs = Number(process.env.A9_UPTIME_MAX_MS || 4000);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--base-url' && args[i + 1]) {
      baseUrl = args[i + 1];
      i += 1;
    } else if (args[i] === '--max-ms' && args[i + 1]) {
      maxMs = Number(args[i + 1]);
      i += 1;
    }
  }
  try {
    const result = await checkUptime({ baseUrl, maxMs });
    console.log(JSON.stringify(result, null, 2));
  } catch (e) {
    console.error(JSON.stringify({ ok: false, error: e?.message || String(e) }));
    process.exitCode = 1;
  }
}
