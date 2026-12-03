/**
 * a9mini 运行模式与数据源配置
 *
 * mode=demo（默认）：
 *   明确标识的演示模式。允许模拟钱包、模拟余额、随机行情、模拟交易哈希与模拟领取；
 *   所有模拟资金行为都集中在 js/demo-data.js，并且不会写入真实模式的持久化存储。
 *
 * mode=live：
 *   只读数据从 BAM Worker 的 /api/* 获取（API 契约见 js/data.js 的 BAM_SOURCE）。
 *   钱包 SDK / 配置 / 接口任一缺失时给出明确异常与重试入口；资金操作在本阶段一律不可用，
 *   等合约版本交付后再按 v13 接入。
 *
 * 注入方式（任选其一，URL 优先）：
 *   ?mode=live&api=http://127.0.0.1:8799
 *   window.__A9_CONFIG__ = { mode: 'live', apiBase: '...' }
 * 本文件不把 mode 写入 localStorage，避免演示模式状态泄漏到真实模式。
 */

const params = new URLSearchParams(window.location.search);
const injected = window.__A9_CONFIG__ || {};

function readMode() {
  if (injected.lockMode === true) return 'live';
  const raw = params.get('mode') || injected.mode || 'demo';
  return raw === 'live' ? 'live' : 'demo';
}

function readNetwork() {
  const raw = String(injected.network || '').trim().toLowerCase();
  if (raw === 'mainnet' || raw === 'testnet') return raw;
  return null;
}

function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
}

function parseHttpUrl(raw) {
  const str = String(raw || '').trim();
  if (!str) return null;
  if (/^\/\//.test(str)) return null; // reject protocol-relative URLs
  try {
    const u = new URL(str);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    return u;
  } catch (_) {
    return null;
  }
}

function buildAllowedApiOrigins() {
  const allowed = new Set();
  const pageOrigin = window.location?.origin;
  if (pageOrigin && pageOrigin !== 'null') allowed.add(pageOrigin);

  const injectedUrl = parseHttpUrl(injected.apiBase);
  if (injectedUrl) allowed.add(injectedUrl.origin);

  if (Array.isArray(injected.allowedApiOrigins)) {
    for (const item of injected.allowedApiOrigins) {
      const parsed = parseHttpUrl(item);
      if (parsed) allowed.add(parsed.origin);
    }
  }
  return allowed;
}

function isEnglishLocale() {
  try {
    const lang = String(typeof navigator !== 'undefined' ? (navigator.language || '') : '').toLowerCase();
    return Boolean(lang) && !lang.startsWith('zh');
  } catch (_) {
    return false;
  }
}

function resolveApiBase() {
  const deployedRaw = String(injected.apiBase || '').trim();
  const deployedUrl = parseHttpUrl(deployedRaw);
  const deployedBase = deployedUrl ? deployedUrl.href.replace(/\/+$/, '') : '';

  const paramRaw = params.get('api');
  if (!paramRaw || !paramRaw.trim()) {
    return { apiBase: deployedBase, apiOverrideRejected: false, apiOverrideError: null };
  }

  const en = isEnglishLocale();
  const candidate = parseHttpUrl(paramRaw);
  if (!candidate) {
    return {
      apiBase: deployedBase,
      apiOverrideRejected: true,
      apiOverrideError: en
        ? 'Query param ?api is not a valid HTTP(S) URL; ignored and fell back to deployed config'
        : 'URL 参数 api 不是合法的 HTTP(S) 地址，已忽略并回退至部署配置'
    };
  }

  const allowedOrigins = buildAllowedApiOrigins();
  const localDevLoopback = isLoopbackHost(window.location?.hostname) && isLoopbackHost(candidate.hostname);

  if (allowedOrigins.has(candidate.origin) || localDevLoopback) {
    return {
      apiBase: candidate.href.replace(/\/+$/, ''),
      apiOverrideRejected: false,
      apiOverrideError: null
    };
  }

  return {
    apiBase: deployedBase,
    apiOverrideRejected: true,
    apiOverrideError: en
      ? `Untrusted API origin (${candidate.origin}) blocked; only deployed allowlisted origins are trusted`
      : `未受信任的 API 数据源 (${candidate.origin}) 已被拦截，仅信任部署配置允许的数据源`
  };
}

export const V15_SOURCE = Object.freeze({
  project: 'A9mini',
  protocolVersion: 'v17',
  contractsDir: 'A9mini/v17/',
  workerDir: 'A9mini/worker/',
  spec: '4 合约极简架构（标准零魔改 TEP-74 Jetton + O(1) 涨价解锁 RoundController + StakeTicket）+ 宝箱商城固定 A9 直发与推广冲关卡奖励',
  note: 'v17.0 涨价解锁已锁定为唯一主网基准；live 资金入口默认关闭并限制非信任 API URL 覆盖。'
});

// 保留别名兼容旧引用
export const BAM_SOURCE = V15_SOURCE;

function resolveStakeProtocolVersion(raw) {
  if (raw === undefined || raw === null || raw === '') return 'v17';
  const v = String(raw).trim().toLowerCase();
  if (v === 'v17' || v === 'v16') return v;
  throw new Error(`不支持的质押协议版本配置: ${raw}（仅允许 v17 或 v16）`);
}

const resolvedMode = readMode();
const resolvedNetwork = readNetwork();
const resolvedApi = resolveApiBase();

const actions = injected.allowedLiveActions;
const ALLOWED_LIVE_ACTION_KINDS = Object.freeze([
  'presale',
  'promo',
  'card_market',
  'card_fuse',
  'official_cap',
  'stake',
  'claim',
  'early_exit',
]);
const allowedLiveActions = Object.freeze(
  Array.isArray(actions) && Array.from(actions).every(action => ALLOWED_LIVE_ACTION_KINDS.includes(action))
    ? [...new Set(actions)] : []
);

export const MIN_POLL_MS = 5000;
export const MAX_POLL_MS = 300000;
export const DEFAULT_POLL_MS = 15000;

/** 夹紧轮询与超时周期：lockMode 下拒绝 URL ?poll= 降频，非 lockMode 亦不得低于 5 秒。 */
export function resolvePollMs({ paramPoll = null, injectedPollMs = null, lockMode = false } = {}) {
  const clamp = (n) => Math.max(MIN_POLL_MS, Math.min(MAX_POLL_MS, Math.floor(n)));
  const inj = Number(injectedPollMs);
  const fallback = Number.isFinite(inj) && inj > 0 ? clamp(inj) : DEFAULT_POLL_MS;
  if (lockMode) return fallback;
  const raw = Number(paramPoll);
  return Number.isFinite(raw) && raw > 0 ? clamp(raw) : fallback;
}

export function resolveTimeoutMs({ paramTimeout = null, injectedTimeoutMs = null } = {}) {
  const inj = Number(injectedTimeoutMs);
  const fallback = Number.isFinite(inj) && inj > 0 ? Math.min(60000, Math.floor(inj)) : 15000;
  const raw = Number(paramTimeout);
  return Number.isFinite(raw) && raw > 0 ? Math.min(60000, raw) : fallback;
}

export const config = Object.freeze({
  mode: resolvedMode,
  lockMode: injected.lockMode === true,
  network: resolvedNetwork,
  expectedChainId: resolvedNetwork === 'mainnet' ? '-239' : (resolvedNetwork === 'testnet' ? '-3' : null),
  apiBase: resolvedApi.apiBase,
  apiOverrideRejected: resolvedApi.apiOverrideRejected,
  apiOverrideError: resolvedApi.apiOverrideError,
  isDemo: resolvedMode === 'demo',
  // 真实资金签名总闸：仅允许由受信任部署配置 window.__A9_CONFIG__.liveFundsEnabled === true 显式开启，
  // 绝不接受 URL 参数覆盖，默认严格保持 false（只读验收态）。
  liveFundsEnabled: resolvedMode === 'live' && injected.liveFundsEnabled === true,
  allowedLiveActions,
  stakeProtocolVersion: resolveStakeProtocolVersion(injected.stakeProtocolVersion),
  timeoutMs: resolveTimeoutMs({ paramTimeout: params.get('timeout'), injectedTimeoutMs: injected.timeoutMs, lockMode: injected.lockMode === true }),
  pollMs: resolvePollMs({ paramPoll: params.get('poll'), injectedPollMs: injected.pollMs, lockMode: injected.lockMode === true }),
});

export function apiUrl(path) {
  return `${config.apiBase}${path}`;
}
