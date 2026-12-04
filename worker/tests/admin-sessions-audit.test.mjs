import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiRouter } from '../src/api.mjs';
import { D1IdentityStore } from '../src/auth.mjs';
import { D1SocialStore } from '../src/d1-growth-store.mjs';
import { issueAdminSession, verifyAdminSession, revokeAdminSession } from '../src/admin-session.mjs';
import { createSqliteD1, FRESH_SCHEMA, makeV5R1Wallet, signTonProof } from './helpers/test-env.mjs';

const origin = 'https://app.a9.lat';
const now = 1800000000;
const env = { A9_NETWORK: 'testnet', A9_PUBLIC_ORIGIN: origin, A9_PILOT_MODE: 'public', A9_ADMIN_TOKEN: 'emergency-secret' };

function fixture() {
  const db = createSqliteD1(FRESH_SCHEMA);
  const route = createApiRouter({ env, identityStore: new D1IdentityStore({ db }), socialStore: new D1SocialStore({ db }) });
  const request = (method, pathname, { body, headers = {}, at = now } = {}) =>
    route({ method, pathname, query: {}, body, nowSec: at,
      headers: { origin, ...headers } });
  return { db, request };
}

const adminHeaders = (sessionToken, ip = '203.0.113.7') => ({
  'x-a9-admin-session': sessionToken, 'cf-connecting-ip': ip,
});

async function issue(request, { operatorId = 'ops-alice', scope = 'admin:write' } = {}) {
  const res = await request('POST', '/api/admin/sessions', {
    body: { operatorId, scope }, headers: { 'x-a9-admin-token': 'emergency-secret', 'cf-connecting-ip': '203.0.113.7' },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
}

test('短时管理员会话：operatorId/scope/iat/exp/jti 完整，管理写操作无需静态 token', async () => {
  const { db, request } = fixture();
  const session = await issue(request);
  assert.match(session.token, /^[a-f0-9]{64}$/);
  assert.equal(session.operatorId, 'ops-alice');
  assert.equal(session.scope, 'admin:write');
  assert.equal(session.exp - session.iat, 900);
  assert.match(session.jti, /^[a-f0-9]{32}$/);
  const row = await db.prepare('SELECT * FROM admin_sessions WHERE token_hash = ?').bind(session.token).first();
  assert.equal(row, null, '管理员 Token 明文绝不入库');
  const verified = await verifyAdminSession(db, session.token, { nowSec: now });
  assert.equal(verified.operatorId, 'ops-alice');
  assert.equal((await request('POST', '/api/admin/prediction/settle', { body: { roundId: 1, passed: true, actualQualified: 10 } })).status, 401);
  const write = await request('POST', '/api/admin/prediction/settle', {
    body: { roundId: 1, passed: true, actualQualified: 10 }, headers: adminHeaders(session.token),
  });
  assert.notEqual(write.status, 401, '短时会话应被接受');
  const audit = (await db.prepare("SELECT * FROM admin_audit_logs WHERE action = 'admin.session.issue'").all()).results;
  assert.equal(audit.length, 1);
  assert.equal(audit[0].operator_id, 'emergency-backdoor');
});

test('scope、过期、撤销与锁定均拒绝；伪造 body.operator 无效', async () => {
  const { db, request } = fixture();
  const readOnly = await issue(request, { scope: 'admin:read' });
  assert.equal((await request('POST', '/api/admin/prediction/settle', {
    body: { roundId: 1, passed: true, actualQualified: 10 }, headers: adminHeaders(readOnly.token),
  })).status, 401, '只读 scope 不得管理写');
  const write = await issue(request);
  assert.equal(await revokeAdminSession(db, write.token, now), true);
  assert.equal((await request('POST', '/api/admin/prediction/settle', {
    body: { roundId: 1, passed: true, actualQualified: 10, operator: 'mallory' }, headers: adminHeaders(write.token),
  })).status, 401);
  const expired = await issueAdminSession(db, { operatorId: 'ops-expired', scope: 'admin:write', nowSec: now - 1000 });
  assert.equal(await verifyAdminSession(db, expired.token, { nowSec: now + 1 }), null);
  // 连续失败按 IP 锁定
  for (let i = 0; i < 5; i += 1) {
    await request('POST', '/api/admin/prediction/settle', {
      body: { roundId: 1, passed: true, actualQualified: 10 }, headers: adminHeaders('a'.repeat(64), '198.51.100.9'),
    });
  }
  const locked = await request('POST', '/api/admin/prediction/settle', {
    body: { roundId: 1, passed: true, actualQualified: 10 }, headers: adminHeaders(write.token, '198.51.100.9'),
  });
  assert.equal(locked.status, 429, '失败次数达到阈值后短时锁定');
});

test('管理写操作与审计原子提交：审计表缺失时会话吊销回滚', async () => {
  const { db, request } = fixture();
  const wallet = await makeV5R1Wallet();
  const issued = await request('POST', '/api/auth/ton-proof/payload');
  const cookie = issued.cookies[0].split(';')[0];
  const proof = await signTonProof(wallet, { payload: issued.body.data.payload, domain: 'app.a9.lat', timestamp: now });
  const login = await request('POST', '/api/auth/ton-proof/verify', {
    body: { address: wallet.address, network: '-3', publicKey: wallet.pubHex, proof },
    headers: { cookie },
  });
  assert.equal(login.status, 200);
  const session = await issue(request);
  db.exec('DROP TABLE admin_audit_logs');
  const res = await request('POST', '/api/admin/sessions/revoke', {
    body: { walletAddress: wallet.address }, headers: adminHeaders(session.token),
  });
  assert.equal(res.status, 500, JSON.stringify(res.body));
  const still = await db.prepare('SELECT COUNT(*) AS n FROM auth_wallet_sessions WHERE revoked_at IS NULL').first();
  assert.equal(Number(still.n), 1, '审计写失败必须回滚业务写');
});
