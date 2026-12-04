import test from 'node:test';
import assert from 'node:assert/strict';
import cfWorker, { checkEdgeRateLimitAsync, resetEdgeRateLimitBuckets } from '../src/cf-worker.mjs';
import {
  MAX_BODY_BYTES, RATE_LIMIT_GROUPS, checkSharedRateLimit,
  classifyRateLimitRoute, resolveClientIp,
} from '../src/rate-limit.mjs';
import { createSqliteD1, FRESH_SCHEMA } from './helpers/test-env.mjs';

const productionEnv = { A9_ENVIRONMENT: 'production', A9_NETWORK: 'mainnet' };
const localEnv = { A9_ENVIRONMENT: 'local', A9_NETWORK: 'testnet', A9_ALLOW_X_FORWARDED_FOR: '1' };

test('生产只信任 cf-connecting-ip，伪造 X-Forwarded-For 无效', () => {
  const headers = { 'x-forwarded-for': '1.2.3.4', 'cf-connecting-ip': '203.0.113.10' };
  assert.equal(resolveClientIp(headers, productionEnv), '203.0.113.10');
  assert.equal(resolveClientIp({ 'x-forwarded-for': '1.2.3.4' }, productionEnv), 'unknown');
  assert.equal(resolveClientIp(headers, localEnv), '203.0.113.10');
  assert.equal(resolveClientIp({ 'x-forwarded-for': '1.2.3.4' }, localEnv), '1.2.3.4');
});

test('资金 / ton-proof / admin / webhook 使用独立额度组', () => {
  assert.equal(classifyRateLimitRoute('POST', '/api/presale/intent'), 'funds');
  assert.equal(classifyRateLimitRoute('POST', '/api/auth/ton-proof/verify'), 'tonProof');
  assert.equal(classifyRateLimitRoute('POST', '/api/admin/prediction/settle'), 'admin');
  assert.equal(classifyRateLimitRoute('POST', '/api/telegram/webhook'), 'webhook');
  assert.notEqual(RATE_LIMIT_GROUPS.funds.limit, RATE_LIMIT_GROUPS.admin.limit);
  assert.equal(RATE_LIMIT_GROUPS.webhook.limit, 2000);
});

test('共享限流适配层优先，溢出桶不影响其它路由', async () => {
  resetEdgeRateLimitBuckets();
  const calls = [];
  const env = {
    A9_RATE_LIMIT_ADAPTER: {
      async check(args) { calls.push(args); return { allowed: false, retryAfter: 7, shared: true }; },
    },
  };
  const blocked = await checkEdgeRateLimitAsync('POST', '/api/presale/intent', '203.0.113.1', 1000, env);
  assert.deepEqual(blocked, { allowed: false, retryAfter: 7, shared: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].group, 'funds');
  assert.equal(await checkSharedRateLimit({}, calls[0]), null, '未配置 adapter 时返回 null 走本地 fallback');
  // 内存限流的溢出分片按 routeKey 隔离
  const local = { A9_RATE_LIMIT_DISABLED: undefined };
  for (let i = 0; i < 25; i += 1) checkEdgeRateLimitAsync('POST', '/api/presale/intent', `1.1.1.${i}`, 2000, local);
  const other = await checkEdgeRateLimitAsync('POST', '/api/auth/ton-proof/verify', '1.1.1.200', 2000, local);
  assert.equal(other.allowed, true, '溢出桶绝不把其它路由一并拒绝');
});

const env = {
  DB: createSqliteD1(FRESH_SCHEMA),
  A9_ENVIRONMENT: 'local', A9_NETWORK: 'testnet', A9_PROTOCOL_VERSION: 'v17',
  A9_PUBLIC_ORIGIN: 'https://app.example', A9_TON_PROOF_DOMAINS: 'app.example',
  A9_ALLOWED_ORIGINS: 'https://app.example',
  A9_JETTON_MASTER_ADDRESS: '0:' + '1'.repeat(64),
  A9_ROUND_CONTROLLER_ADDRESS: '0:' + '2'.repeat(64),
  A9_PRESALE_HOT_WALLET_ADDRESS: '0:' + '3'.repeat(64),
  A9_PILOT_MODE: 'public', A9_PRESALE_OPEN: '0', A9_CHEST_OPEN_ENABLED: '0',
  A9_BROADCAST_ENABLED: '0', A9_CARD_MARKET_ENABLED: '0', A9_CARD_FUSE_ENABLED: '0',
  A9_CARD_OFFICIAL_CAP_ENABLED: '0', A9_CARD_STAKE_ENABLED: '0',
  A9_REQUIRE_RUNNER_HEARTBEAT: '1',
};

test('超大请求体在 Worker 边缘被拒绝（413）', async () => {
  resetEdgeRateLimitBuckets();
  const oversized = 'x'.repeat(MAX_BODY_BYTES + 1);
  const res = await cfWorker.fetch(new Request('https://api.example/api/presale/intent', {
    method: 'POST', headers: { origin: 'https://app.example', 'content-type': 'application/json' }, body: oversized,
  }), env);
  assert.equal(res.status, 413);
  const body = await res.json();
  assert.equal(body.error.code, 'PAYLOAD_TOO_LARGE');
  const ok = await cfWorker.fetch(new Request('https://api.example/api/presale/intent', {
    method: 'POST', headers: { origin: 'https://app.example', 'content-type': 'application/json' }, body: '{}',
  }), env);
  assert.notEqual(ok.status, 413);
});
