// A9 限流边界：生产只信 cf-connecting-ip；XFF 仅在显式本地测试模式启用。
// 本地内存桶仅作测试/开发 fallback；生产可注入共享适配层（Durable Object / Cloudflare Rate Limiting）。

export const MAX_BODY_BYTES = 1_048_576;

export function isStrictDeployEnv(env = {}) {
  const e = String(env.A9_ENVIRONMENT || '').trim().toLowerCase();
  const net = String(env.A9_NETWORK || '').trim().toLowerCase();
  return e === 'production' || e === 'candidate' || net === 'mainnet';
}

/** 生产环境绝不采信客户端可伪造的 X-Forwarded-For。 */
export function resolveClientIp(headers, env = {}) {
  const get = (name) => {
    if (typeof headers?.get === 'function') return headers.get(name);
    for (const [k, v] of Object.entries(headers || {})) if (String(k).toLowerCase() === name) return v;
    return null;
  };
  const cfIp = String(get('cf-connecting-ip') || '').trim();
  if (cfIp) return cfIp;
  const allowXff = env.A9_ALLOW_X_FORWARDED_FOR === '1' && !isStrictDeployEnv(env);
  if (allowXff) {
    const xff = String(get('x-forwarded-for') || '').trim();
    if (xff) return xff.split(',')[0].trim();
  }
  return 'unknown';
}

export const RATE_LIMIT_GROUPS = Object.freeze({
  funds: { limit: 20, windowSec: 60 },
  tonProof: { limit: 20, windowSec: 60 },
  admin: { limit: 60, windowSec: 60 },
  webhook: { limit: 2000, windowSec: 60 },
  general: { limit: 60, windowSec: 60 },
});

export function classifyRateLimitRoute(method, pathname) {
  const p = String(pathname || '');
  const m = String(method || '').toUpperCase();
  if (p === '/api/telegram/webhook') return 'webhook';
  if (p.startsWith('/api/admin/')) return 'admin';
  if (p.startsWith('/api/auth/ton-proof/')) return 'tonProof';
  if (/^\/api\/(presale|market|cards|chests|cards|prediction|progression)\//.test(p) && m !== 'GET') return 'funds';
  return 'general';
}

/** 共享限流适配层接口：adapter.check({ key, group, limit, windowSec, nowSec }) -> { allowed, retryAfter? }。 */
export async function checkSharedRateLimit(env, { key, group, limit, windowSec, nowSec }) {
  const adapter = env?.A9_RATE_LIMIT_ADAPTER;
  if (!adapter || typeof adapter.check !== 'function') return null;
  return adapter.check({ key, group, limit, windowSec, nowSec });
}

export function assertProductionRateLimitConfig(env = {}) {
  if (!isStrictDeployEnv(env)) return { ok: true };
  const adapter = env.A9_RATE_LIMIT_ADAPTER;
  const cfConfigured = Boolean(adapter && typeof adapter.check === 'function');
  if (!cfConfigured && env.A9_REQUIRE_SHARED_RATE_LIMIT === '1') {
    return { ok: false, code: 'SHARED_RATE_LIMIT_REQUIRED' };
  }
  return { ok: true, shared: cfConfigured };
}
