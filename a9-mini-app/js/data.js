/**
 * 只读数据层：复用 BAM 的 API 契约 / 类型口径 / 焦点轮选择逻辑
 *
 * BAM 版本（对接记录）：见 config.js 的 BAM_SOURCE。
 * 真实模式只读取 /api/config、/api/rounds、/api/rounds/:id：服务端状态 + 时间戳驱动
 * 轮次阶段、倒计时、目标价、判定均价与达标时段；前端不再用本地随机数推演这些值。
 * 演示模式返回 js/demo-data.js 中明确标识的测试数据，页面顶部会显示来源标记。
 */

import { config, apiUrl } from './config.js';
import { loadDemoModule } from './demo-loader.js';
import { L } from './i18n.js';

/** v17.3 涨价解锁（Price-Unlock）唯一前端展示口径常量源（Single Source of Truth） */
export const PROTOCOL_SPECS = Object.freeze({
  version: 'v17.3',
  referralPct: 6,
  stakeReferralPct: 8,
  chestBoostMinPct: 0,
  chestBoostMaxPct: 66.7,
  deliveryFeeGram: 0.06,
  refundGasGram: 0.03,
  stakeGasGram: 0.30,
  claimGasGram: 0.22,
  dualClaimGasGram: 0.34,
  minStakeA9: 100,
  maxRewardMultiplier: 5,
  lockHours: 24,
  first6hHours: 6,
  pushHours: 12,
  passRequired: 8,
  passTotal: 12,
  corridorMinPct: 30,
  corridorMaxPct: 100,
  immediateUnlockPct: 20,
  linearVestingDays: 14,
  dailyUnlockPct: 5.71,
  failEarlyStopLossPct: 5,
  failLateStopLossPct: 10,
  earlyExitBurnPct: 15,
  instantCashoutPct: 30,
  instantCashoutBurnPct: 70,
  promoCapA9: 550_000_000,
  totalSupplyA9: 10_000_000_000,
  rewardPoolA9: 7_000_000_000,
  abortTimeoutDays: 7,
});

/** 与 A9mini/worker 后端契约保持一致的统一端点表。 */
export const ENDPOINTS = Object.freeze({
  health: '/api/health',
  config: '/api/config',
  rounds: '/api/rounds',
  round: (id) => `/api/rounds/${id}`,
  promoClaim: (id) => `/api/promo/claim/${id}`,
  promoBalance: (addr) => `/api/promo/balance/${encodeURIComponent(addr)}`,
  predictionUser: (userId, roundId) => `/api/prediction/user/${encodeURIComponent(userId)}${roundId !== undefined && roundId !== null ? `?roundId=${encodeURIComponent(roundId)}` : ''}`,
  progressionMe: (roundId) => `/api/progression/me${roundId !== undefined && roundId !== null ? `?roundId=${encodeURIComponent(roundId)}` : ''}`,
  progressionClaim: '/api/progression/claim',
  userProfile: (wallet, { fromRound = null, toRound = null, fresh = false } = {}) => {
    const qs = new URLSearchParams();
    if (fromRound !== null && fromRound !== undefined) qs.set('fromRound', String(fromRound));
    if (toRound !== null && toRound !== undefined) qs.set('toRound', String(toRound));
    if (fresh) qs.set('fresh', '1');
    const q = qs.toString();
    return `/api/user/${encodeURIComponent(wallet)}${q ? `?${q}` : ''}`;
  },
  presaleIntent: '/api/presale/intent',
  presaleQuota: (addr) => `/api/presale/quota/${encodeURIComponent(addr)}`,
  presaleOrders: (addr) => `/api/presale/orders/${encodeURIComponent(addr)}`,
  presaleOrderCancel: (id) => `/api/presale/orders/${encodeURIComponent(id)}/cancel`,
  warmupCurrent: (roundId = null) => `/api/warmup/current${roundId ? `?roundId=${encodeURIComponent(roundId)}` : ''}`,
  warmupRewards: '/api/warmup/rewards',
  warmupRewardClaim: (id) => `/api/warmup/rewards/${encodeURIComponent(id)}/claim`,
  warmupRegister: '/api/warmup/register',
  warmupCancel: '/api/warmup/cancel',
  warmupLeaderboard: '/api/warmup/leaderboard',
  teamByWallet: wallet => `/api/team/${encodeURIComponent(wallet)}`,
  teamJoin: '/api/team/join',
  teamBindTg: '/api/team/bind-tg',
  teamVerifyTg: '/api/team/verify-tg',
  referralAttribution: '/api/referral/attribution',
  chestsMe: '/api/chests/me',
  chestsStarter: '/api/chests/starter',
  chestDetail: (id) => `/api/chests/${encodeURIComponent(id)}`,
  chestAssist: (id) => `/api/chests/${encodeURIComponent(id)}/assist`,
  chestOpen: (id) => `/api/chests/${encodeURIComponent(id)}/open`,
  chestsOpenAll: '/api/chests/open-all',
  chestsCritFeed: (limit = 12) => `/api/chests/crit-feed?limit=${encodeURIComponent(limit)}`,
  v17StakeReferralMe: (limit = 50) => `/api/v17/stake-referral/me?limit=${encodeURIComponent(limit)}`,
  v17AirdropDraws: ({ roundId = null, limit = 10 } = {}) => {
    const qs = new URLSearchParams();
    if (roundId !== null && roundId !== undefined) qs.set('roundId', String(roundId));
    if (limit !== null && limit !== undefined) qs.set('limit', String(limit));
    const q = qs.toString();
    return `/api/v17/airdrop/draws${q ? `?${q}` : ''}`;
  },
  me: '/api/me',
  meNotifications: '/api/me/notifications',
  meTelegram: '/api/me/telegram',
  tonProofPayload: '/api/auth/ton-proof/payload',
  tonProofVerify: '/api/auth/ton-proof/verify',
  authSession: '/api/auth/session',
  walletSigningReview: '/api/wallet/signing-review',
  logout: '/api/auth/logout',
  logoutAll: '/api/auth/logout-all',
  cardsClaimNewbie: '/api/cards/claim-newbie',
  vaultActivity: '/api/cards/activity',
  vaultChainActivity: '/api/cards/chain-activity',
  cardSupplyTransparency: '/api/cards/supply-transparency',
  cardsMine: '/api/cards/mine',
  cardsFuse: '/api/cards/fuse',
  cardsStakeIntent: '/api/cards/stake-intent',
  cardsStakeIntentPrepare: (id) => `/api/cards/stake-intent/${encodeURIComponent(id)}/signing-prepare`,
  cardsStakeIntentCancel: (id) => `/api/cards/stake-intent/${encodeURIComponent(id)}/cancel`,
  cardsStakeVerify: '/api/cards/stake-verify',
  marketListings: (tier = null, roundId = null, cursor = null) => {
    const qs = new URLSearchParams();
    if (tier) qs.set('tier', String(tier));
    if (roundId) qs.set('roundId', String(roundId));
    if (cursor) qs.set('cursor', String(cursor));
    const q = qs.toString();
    return `/api/market/listings${q ? `?${q}` : ''}`;
  },
  marketTrades: ({ tier, period, cursor, limit }) => {
    const qs = new URLSearchParams({ tier, period, limit: String(limit) });
    if (cursor) qs.set('cursor', cursor);
    return `/api/market/trades?${qs.toString()}`;
  },
  marketListingCancel: (id) => `/api/market/listings/${encodeURIComponent(id)}/cancel`,
  marketListingPrice: (id) => `/api/market/listings/${encodeURIComponent(id)}`,
  marketListingLock: (id) => `/api/market/listings/${encodeURIComponent(id)}/lock`,
  marketListingPaymentPrepare: (id) => `/api/market/listings/${encodeURIComponent(id)}/payment-prepare`,
  marketListingConfirm: (id) => `/api/market/listings/${encodeURIComponent(id)}/confirm`,
  marketUserOrders: '/api/market/orders/mine',
  marketOfficialCap: '/api/market/official-cap',
  cardPaymentIntents: '/api/cards/payment-intents',
  cardPaymentConfirm: (id) => `/api/cards/payment-intents/${encodeURIComponent(id)}/confirm`,
});

const INTERNAL_ERROR_PATTERN = /PRODUCTION_CONFIG|D1_|A9_DB|KV_|R2_|ENV\.|wrangler|sqlite|stack|at\s+\S+\s*\(|binding|round_controller|jetton_master|hot_wallet|worker\/src\/|node_modules|TypeError|ReferenceError|SyntaxError|ECONNREFUSED|ENOTFOUND|SQLITE_|CF-RAY/i;

const INTERNAL_ERROR_CODES = new Set([
  'PRODUCTION_CONFIG_INCOMPLETE',
  'SERVICE_UNAVAILABLE',
  'INTERNAL_ERROR',
  'DB_ERROR',
  'D1_ERROR',
  'CONFIG_ERROR',
  'UPSTREAM_ERROR',
  'BAD_GATEWAY',
  'GATEWAY_TIMEOUT',
  'API_ERROR',
]);

/**
 * 将接口/网络异常映射为面向用户的安全文案，严禁透出内部绑定名、堆栈、SQL 或上游错误原文。
 */
export function sanitizeUserErrorMessage(errorOrCode, rawMessage = '', status = null) {
  const errObj = (errorOrCode && typeof errorOrCode === 'object') ? errorOrCode : null;
  const code = String(errObj ? (errObj.code || '') : (errorOrCode || '')).trim().toUpperCase();
  const httpStatus = errObj ? (errObj.status ?? status) : status;
  const candidate = String(errObj ? (errObj.message || '') : (rawMessage || '')).trim();

  if (httpStatus === 408 || code === 'TIMEOUT') {
    return L('请求超时，请稍后重试或先看规则。', 'Request timed out. Please retry or read the rules.');
  }
  if (code === 'NETWORK' || httpStatus === 0) {
    return L('网络连接异常，请检查网络后重试。', 'Network connection unavailable. Please retry.');
  }
  if (code === 'BAD_RESPONSE') {
    return L('数据暂不可用，请稍后重试。', 'Response data unavailable. Please retry.');
  }
  if (code === 'PENDING_ORDER_LIMIT') {
    return L('待支付订单已达上限，请查看已有订单。', 'You have reached the unpaid order limit. Please check your existing orders.');
  }
  if (code === 'IDEMPOTENCY_CONFLICT') {
    return L('订单请求与上次不一致，请重新下单。', 'Order request differs from the previous attempt. Please start again.');
  }
  // 出账守护离线或热钱包库存不足：属于发币服务问题，不得误报为轮次不可用
  if (code === 'PAYOUT_RUNNER_OFFLINE' || code === 'RUNNER_UNAVAILABLE') {
    return L('发币服务维护中，暂不可下单，请稍后再试。', 'Payout service is under maintenance. Please try again later.');
  }
  if (code === 'HOT_WALLET_LOW_INVENTORY') {
    return L('本档位库存补充中，请稍后再试或选择其他档位。', 'This tier is being restocked. Please retry later or choose another tier.');
  }
  if (code === 'CARD_SUPPLY_EXHAUSTED') {
    return L('本档位卡片库存不足，请选择其他宝箱。', 'This chest is out of cards. Please choose another chest.');
  }
  if (code === 'CARD_INVENTORY_RECONCILIATION_REQUIRED' || code === 'MIGRATION_0038_REQUIRED') {
    return L('宝箱暂不可购买，请稍后重试。', 'Chest purchases are temporarily unavailable. Please try again later.');
  }
  if (code === 'PRESALE_CLOSED' || code === 'PRESALE_DISABLED') {
    return L('宝箱商城付费通道暂未开放，请等待官方开启通知。', 'Chest Mall paid orders are not open yet.');
  }
  if (httpStatus === 429 || code === 'RATE_LIMITED') {
    return L('操作过于频繁，请稍后再试。', 'Too many requests. Please try again shortly.');
  }
  if ((typeof httpStatus === 'number' && httpStatus >= 500) || INTERNAL_ERROR_CODES.has(code) || INTERNAL_ERROR_PATTERN.test(candidate)) {
    return L('轮次暂不可用，请稍后重试或先看规则。', 'Round temporarily unavailable. Please retry or read the rules.');
  }
  if (candidate && candidate.length <= 160 && !candidate.includes('\n')) {
    return candidate;
  }
  return L('轮次暂不可用，请稍后重试或先看规则。', 'Round temporarily unavailable. Please retry or read the rules.');
}

export class ApiError extends Error {
  constructor(code, message, status = null, upstreamMessage = null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.upstreamMessage = upstreamMessage;
  }
}

let serverClockOffsetMs = 0;

/** 返回经服务端信封 ts 校偏后的当前毫秒时间戳，抗客户端设备时钟偏差与后台休眠。 */
export function serverNowMs() {
  return Date.now() + serverClockOffsetMs;
}

/** 飞行中请求去重（仅限只读请求） */
const inflightRequests = new Map();
/** 内存短缓存（仅限显式启用 cacheTtlMs 的只读接口，绝不写入 localStorage/sessionStorage） */
const SHORT_READ_CACHE_TTL_MS = 8_000;
const SHORT_READ_CACHE_MAX = 64;
const shortReadCache = new Map();

let walletSession = null;
let sessionEpoch = 0;
let iframeBearer = null;
let proofAttempt = null;
let authRevision = 0;

function isEmbedded() {
  try { return window.self !== window.top; } catch { return true; }
}

export function getWalletSession() {
  return walletSession;
}

export function hasWalletSession() {
  return Boolean(walletSession);
}

export function setWalletSession(session) {
  if (!session) {
    iframeBearer = null;
    authRevision += 1;
  }
  if (walletSession?.walletKey === session?.walletKey && walletSession?.network === session?.network) return;
  walletSession = session;
  sessionEpoch += 1;
  shortReadCache.clear();
  inflightRequests.clear();
  if (typeof window.dispatchEvent === 'function') window.dispatchEvent(new Event('a9:wallet-session-changed'));
}

function requireWalletSession() {
  if (!hasWalletSession()) throw new ApiError('AUTH_REQUIRED', L('请连接并验证钱包', 'Connect and verify your wallet'));
}

function invalidateShortReadCache(pathFragment) {
  if (!pathFragment) return;
  for (const cache of [shortReadCache, inflightRequests]) {
    for (const key of cache.keys()) {
      if (key.includes(pathFragment)) cache.delete(key);
    }
  }
}

/** 生成请求去重键：纳入路径、方法、认证身份、有效头与超时 */
function makeRequestKey(path, method, epoch, extraHeaders, timeoutMs) {
  const headers = Object.entries(extraHeaders || {}).map(([key, value]) => [key.toLowerCase(), String(value)]).sort(([a], [b]) => a.localeCompare(b));
  // This key stays in memory only; never log it or persist authentication data.
  return JSON.stringify([config.isDemo, config.network, apiUrl(path), method, epoch, timeoutMs, headers]);
}

/** BAM ApiResponse<T> 信封：{ ok, data, ts } | { ok:false, error:{code,message} } */
async function request(path, { timeoutMs = config.timeoutMs, method = 'GET', body: payload, headers: extraHeaders = null, fresh = false, cacheTtlMs = 0 } = {}) {
  // 只读请求去重：同一路径、方法、身份、头、超时在途时复用 Promise
  const epoch = sessionEpoch;
  const isReadOnly = payload === undefined && (method === 'GET' || method === 'HEAD');
  const requestKey = isReadOnly && !fresh ? makeRequestKey(path, method, epoch, extraHeaders, timeoutMs) : null;

  if (isReadOnly && requestKey && cacheTtlMs > 0) {
    const cached = shortReadCache.get(requestKey);
    if (cached) {
      if (Date.now() < cached.expiresAt) return cached.data;
      shortReadCache.delete(requestKey);
    }
  }

  if (isReadOnly && requestKey && inflightRequests.has(requestKey)) {
    return inflightRequests.get(requestKey);
  }

  // apiBase 为空表示同源（本地 dev-server 已把 /api/* 代理到 BAM worker），不是配置缺失。
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);

  const executeRequest = async () => {
    try {
      const init = { method, signal: controller.signal, credentials: 'include', headers: { ...(extraHeaders || {}) } };
      if (iframeBearer && !Object.keys(init.headers).some((key) => key.toLowerCase() === 'authorization')) {
        init.headers.authorization = `Bearer ${iframeBearer}`;
      }
      if (fresh) init.cache = 'no-store';
      if (payload !== undefined) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(payload);
      }
      const res = await fetch(apiUrl(path), init);
      let body;
      try {
        body = await res.json();
      } catch (_) {
        const fallbackCode = res.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'BAD_RESPONSE';
        throw new ApiError(fallbackCode, sanitizeUserErrorMessage(fallbackCode, '', res.status), res.status);
      }
      if (!body || typeof body !== 'object' || !('ok' in body)) {
        throw new ApiError('BAD_RESPONSE', sanitizeUserErrorMessage('BAD_RESPONSE', '', res.status), res.status);
      }
      if (isReadOnly && epoch !== sessionEpoch) {
        throw new ApiError('SESSION_CHANGED', L('钱包已切换，请刷新', 'Wallet changed. Refresh to continue.'));
      }
      if (res.status === 401 && walletSession && epoch === sessionEpoch) setWalletSession(null);
      if (typeof body.ts === 'number' && Number.isFinite(body.ts) && body.ts > 1_000_000_000_000) {
        serverClockOffsetMs = body.ts - Date.now();
      }
      if (!body.ok) {
        const errCode = body.error?.code || (res.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'API_ERROR');
        const rawMsg = typeof body.error?.message === 'string' ? body.error.message : '';
        throw new ApiError(errCode, sanitizeUserErrorMessage(errCode, rawMsg, res.status), res.status, rawMsg || null);
      }
      return body.data;
    } catch (e) {
      if (timedOut) throw new ApiError('NETWORK', sanitizeUserErrorMessage('TIMEOUT', '', 408), 408);
      if (e instanceof ApiError) throw e;
      throw new ApiError('NETWORK', sanitizeUserErrorMessage('NETWORK', '', 0), 0);
    } finally {
      clearTimeout(timer);
    }
  };

  const promise = executeRequest();

  // 只读请求缓存飞行中 Promise，捕获 rejection 避免未处理错误
  if (isReadOnly && requestKey) {
    inflightRequests.set(requestKey, promise);
    promise.then((data) => {
      if (inflightRequests.get(requestKey) !== promise) return;
      inflightRequests.delete(requestKey);
      if (cacheTtlMs > 0 && epoch === sessionEpoch) {
        if (shortReadCache.size >= SHORT_READ_CACHE_MAX) {
          const oldestKey = shortReadCache.keys().next().value;
          if (oldestKey !== undefined) shortReadCache.delete(oldestKey);
        }
        shortReadCache.set(requestKey, { data, expiresAt: Date.now() + cacheTtlMs });
      }
    }, () => {
      // 失败或完成后清理，允许重试
      if (inflightRequests.get(requestKey) === promise) inflightRequests.delete(requestKey);
    });
  }

  return promise;
}

/** 焦点轮：进行中最高轮 → 最近已开启轮 → 第一轮（与 BAM buildRoundDetail/focusRound 一致）。 */
export function pickFocusRound(rounds) {
  const list = Array.isArray(rounds) ? rounds : [];
  const opened = list.filter(r => r.state !== 'UNOPENED');
  const active = opened.filter(r => ['STAKING_OPEN', 'STAKING_CLOSED', 'OBSERVING', 'ORACLE_PAUSED', 'SETTLING_SUCCESS', 'SETTLING_FAILURE'].includes(r.state));
  if (active.length) return active[active.length - 1];
  if (opened.length) return opened[opened.length - 1];
  return list[0] || null;
}

let lastGoodSnapshot = null;
let currentView = null;
let snapshotSeq = 0;
let primeConsumed = false;

/** 首屏 prime 只启动一次真实数据契约；这里消费同一份结果，避免重复 config/rounds。 */
function takePrimeSnapshot() {
  if (primeConsumed || typeof window === 'undefined' || !window.__A9_PRIME_SNAPSHOT__) return null;
  primeConsumed = true;
  return window.__A9_PRIME_SNAPSHOT__;
}

/** Share only the in-flight public configuration read, including across initial routes. */
let pendingPublicConfig;
export function fetchPublicConfig() {
  if (!pendingPublicConfig) {
    pendingPublicConfig = request(ENDPOINTS.config, { fresh: true }).finally(() => {
      pendingPublicConfig = null;
    });
  }
  return pendingPublicConfig;
}

/** Start the public first-screen reads using the same API and timeout rules as the app. */
export async function loadPrimeLiveSnapshot() {
  let detailRequest;
  const [config, rounds] = await Promise.all([
    fetchPublicConfig(),
    request(ENDPOINTS.rounds, { fresh: true }).then(rounds => {
      const focus = pickFocusRound(rounds);
      if (focus) {
        detailRequest = request(ENDPOINTS.round(focus.roundId), { fresh: true });
        // Hydration consumes this promise later, including its original error.
        detailRequest.catch(() => {});
      }
      return rounds;
    }),
  ]);
  return { kind: 'live', config, rounds, ...(detailRequest && { detailRequest }) };
}

/** 读取内存中的最近一次成功快照（绝不使用 sessionStorage/localStorage 持久化）。 */
export function getLastGoodSnapshot() {
  return lastGoodSnapshot;
}

/** 读取只读快照。先并发拉取 config + rounds 并可选通过 onPartial 先行渲染，再补齐当前轮详情 detail；失败时保留内存 lastGoodSnapshot 并标记 stale。 */
export async function loadSnapshot({ onPartial, fresh = false } = {}) {
  const reqSeq = ++snapshotSeq;
  if (config.isDemo) {
    const prime = await takePrimeSnapshot();
    if (prime?.kind === 'demo' && prime.snapshot) {
      if (reqSeq === snapshotSeq) lastGoodSnapshot = prime.snapshot;
      return prime.snapshot;
    }
    const demo = await loadDemoModule();
    const fixture = demo.demoFixture('early');
    if (reqSeq === snapshotSeq) lastGoodSnapshot = fixture;
    return fixture;
  }

  try {
    let prime;
    try {
      prime = await takePrimeSnapshot();
    } catch (error) {
      if (error?.code !== 'SESSION_CHANGED') throw error;
    }
    let protocolConfig, rounds;
    if (prime?.kind === 'live' && prime.config && Array.isArray(prime.rounds)) {
      protocolConfig = prime.config;
      rounds = prime.rounds;
    } else {
      [protocolConfig, rounds] = await Promise.all([
        fresh ? request(ENDPOINTS.config, { fresh }) : fetchPublicConfig(),
        request(ENDPOINTS.rounds, { fresh })
      ]);
    }
    if (!protocolConfig || !Array.isArray(rounds)) {
      throw new ApiError('BAD_RESPONSE', sanitizeUserErrorMessage('BAD_RESPONSE'));
    }
    const focus = pickFocusRound(rounds);
    if (!focus) {
      const snapshot = {
        source: 'api',
        label: L('实时数据', 'Live'),
        fetchedAt: Date.now(),
        config: protocolConfig,
        rounds,
        detail: null,
        stale: false,
        partial: false,
      };
      if (reqSeq === snapshotSeq) lastGoodSnapshot = snapshot;
      return snapshot;
    }

    const partialSnapshot = {
      source: 'api',
      label: L('实时数据', 'Live'),
      fetchedAt: Date.now(),
      config: protocolConfig,
      rounds,
      detail: focus,
      stale: false,
      partial: true,
    };
    if (reqSeq === snapshotSeq && typeof onPartial === 'function') {
      try { onPartial(partialSnapshot); } catch (_) {}
    }

    let detail = null;
    try {
      detail = await (prime?.detailRequest ?? request(ENDPOINTS.round(focus.roundId), { fresh }));
    } catch (detailError) {
      const safeReason = sanitizeUserErrorMessage(detailError);
      if (lastGoodSnapshot && Number(lastGoodSnapshot.detail?.roundId) === Number(focus.roundId)) {
        return {
          ...lastGoodSnapshot,
          config: protocolConfig,
          rounds,
          stale: true,
          detailStale: true,
          staleReason: safeReason,
          error: detailError,
        };
      }
      const fallbackPartial = {
        ...partialSnapshot,
        partial: false,
        stale: true,
        detailStale: true,
        staleReason: safeReason,
        error: detailError,
      };
      if (reqSeq === snapshotSeq) lastGoodSnapshot = fallbackPartial;
      return fallbackPartial;
    }

    const snapshot = {
      source: 'api',
      label: L('实时数据', 'Live'),
      fetchedAt: Date.now(),
      config: protocolConfig,
      rounds,
      detail,
      stale: false,
      partial: false,
    };
    if (reqSeq === snapshotSeq) lastGoodSnapshot = snapshot;
    return snapshot;
  } catch (error) {
    if (lastGoodSnapshot) {
      return { ...lastGoodSnapshot, stale: true, staleReason: sanitizeUserErrorMessage(error), error };
    }
    throw error;
  }
}

/** USD_E8 → USD number。无效值或 0 返回 null，绝不能把 0 当成真实价格展示。 */
export function e8ToUsd(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n / 1e8;
}

/** raw（9 位精度）→ A9 数值，仅展示用。 */
export function rawToA9(raw, decimals = 9) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return n / Math.pow(10, decimals);
}

const STAGE_BY_STATE = {
  UNOPENED: 'warmup',
  STAKING_OPEN: 'participation',
  STAKING_CLOSED: 'participation',
  OBSERVING: 'observation',
  ORACLE_PAUSED: 'observation',
  SETTLING_SUCCESS: 'observation',
  SUCCEEDED: 'settlement_success',
  SETTLING_FAILURE: 'observation',
  FAILED_PERMANENT: 'settlement_burn',
  TECHNICAL_ABORTED: 'halted'
};

function buildRoundViewInternal(snapshot, { updateCurrentView = true } = {}) {
  const d = snapshot.detail || {};
  const c = snapshot.config || {};
  const pool = c.poolState;
  const confirmedUnopened = snapshot.source === 'api' && !snapshot.stale && !snapshot.partial &&
    snapshot.detail == null && Array.isArray(snapshot.rounds) && snapshot.rounds.length === 0 &&
    pool?.dataAvailable === true && (pool.currentRoundId === 0 || pool.currentRoundId === '0');
  const decimals = c.token?.decimals ?? 9;
  const candleCount = c.candleCount || 12;
  const minQualified = c.minQualifiedCandles || 8;
  const target = d.targetLocked === false ? null : e8ToUsd(d.targetPriceUsdE8);
  const judgePrice = d.priceValid === false ? null : e8ToUsd(d.priceUsdE8);
  const finiteNonNegIntOrNull = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 ? n : null;
  };
  const seen = finiteNonNegIntOrNull(d.candlesSeen);
  const confirmed = Array.isArray(d.candles) ? d.candles.length : seen;
  const qualified = Number.isInteger(d.qualifiedCandles) && d.qualifiedCandles >= 0 && d.qualifiedCandles <= candleCount ? d.qualifiedCandles : null;
  const liveIndex = d.state === 'OBSERVING' && d.live?.candleIndex != null ? Number(d.live.candleIndex) : -1;
  const toMillis = value => Number(value) > 0 ? Number(value) * (Number(value) < 1e12 ? 1000 : 1) : null;
  const slotMs = Number(c.candleSeconds ?? 3600) * 1000;
  const observationStart = toMillis(d.observationStart ?? d.stakeCloseAt);
  const observationEndAt = toMillis(d.observationEndAt ?? d.observationEnd)
    ?? (observationStart && slotMs > 0 ? observationStart + candleCount * slotMs : null);
  const activeCandleEndAt = Number.isInteger(liveIndex) && liveIndex >= 0 && liveIndex < candleCount
    ? (toMillis(d.live?.periodEnd) ?? (observationStart && slotMs > 0 ? observationStart + (liveIndex + 1) * slotMs : null))
    : null;
  const livePrice = d.live ? e8ToUsd(d.live.twapPriceUsdE8) : judgePrice;

  const confirmedMap = new Map(
    (d.candles || []).map(x => {
      const idx0 = Number(x.candleIndex);
      const pStart = toMillis(x.periodStart) ?? (observationStart && slotMs > 0 && Number.isInteger(idx0) ? observationStart + idx0 * slotMs : null);
      const pEnd = toMillis(x.periodEnd) ?? (pStart !== null && slotMs > 0 ? pStart + slotMs : null);
      return [idx0, {
        index: idx0 + 1,
        status: typeof x.qualified === 'boolean' ? 'closed' : 'unknown',
        confirmed: typeof x.qualified === 'boolean',
        tentative: false,
        bull: typeof x.qualified === 'boolean' ? x.qualified : null,
        p: e8ToUsd(x.twapPriceUsdE8),
        periodStart: pStart,
        periodEnd: pEnd,
        coverageBps: x.coverageBps ?? null,
        digest: x.dataDigest ?? null
      }];
    })
  );

  const periodEnded = ['SUCCEEDED','FAILED_PERMANENT','TECHNICAL_ABORTED','SETTLING_SUCCESS','SETTLING_FAILURE'].includes(d.state);
  const candles = [];
  for (let i = 0; i < candleCount; i++) {
    const fallbackStart = observationStart && slotMs > 0 ? observationStart + i * slotMs : null;
    const fallbackEnd = fallbackStart !== null && slotMs > 0 ? fallbackStart + slotMs : null;
    if (confirmedMap.has(i)) {
      candles.push(confirmedMap.get(i));
    } else if (i === liveIndex) {
      candles.push({
        index: i + 1,
        status: 'active',
        confirmed: false,
        tentative: true,
        bull: Boolean(d.live?.qualifiedTentative),
        p: livePrice,
        periodStart: toMillis(d.live?.periodStart) ?? fallbackStart,
        periodEnd: toMillis(d.live?.periodEnd) ?? fallbackEnd,
        progressBps: Number(d.live?.progressBps) || 0
      });
    } else {
      const missing = !Array.isArray(d.candles) || periodEnded || (seen !== null && i < seen) ||
        (d.state === 'OBSERVING' && (liveIndex < 0 || i < liveIndex));
      candles.push({
        index: i + 1,
        status: missing ? 'unknown' : 'pending',
        confirmed: false,
        tentative: false,
        bull: null,
        p: null,
        periodStart: fallbackStart,
        periodEnd: fallbackEnd
      });
    }
  }

  const rawCandleHash = typeof d.candleHash === 'string' && d.candleHash.trim() && d.candleHash.trim() !== '0x0'
    ? d.candleHash.trim()
    : null;
  const rawSettlementTxHash = typeof (d.settlementTxHash ?? d.settleTxHash ?? d.finalityTxHash) === 'string' &&
    String(d.settlementTxHash ?? d.settleTxHash ?? d.finalityTxHash).trim()
    ? String(d.settlementTxHash ?? d.settleTxHash ?? d.finalityTxHash).trim()
    : null;
  const settledAt = toMillis(d.settledAt);
  const oracleSource = typeof (d.oracleSource ?? d.priceSource) === 'string' && String(d.oracleSource ?? d.priceSource).trim()
    ? String(d.oracleSource ?? d.priceSource).trim()
    : null;

  const view = {
    stage: STAGE_BY_STATE[d.state] || null,
    rawState: d.state || null,
    currentRound: Number(d.roundId) || null,
    openEnded: c.openEnded !== false,
    totalRounds: c.openEnded !== false ? null : (Number(c.roundCount) || null),
    targetPrice: target,
    // The v17 Worker maps priceUsdE8 to the immutable opening TWAP. Prefer explicit basis fields.
    roundBasePrice: target === null ? null
      : e8ToUsd(d.roundBasePriceUsdE8 ?? d.twap24hUsdE8 ?? (c.protocolVersion === 'v17' ? d.priceUsdE8 : null))
        ?? (Number(d.roundId) === 1 ? e8ToUsd(c.p0UsdE8) : null),
    twap24h: judgePrice,
    livePrice: livePrice ?? judgePrice,
    priceValid: d.priceValid !== false,
    priceChangePct: null,
    stakeOpenAt: d.stakeOpenAt ?? null,
    stakeCloseAt: d.stakeCloseAt ?? null,
    earlyCloseAt: d.earlyCloseAt ?? (d.stakeOpenAt ? Number(d.stakeOpenAt) + Number(d.earlyWindowSeconds || c.earlyWindowSeconds || 21600) : null),
    earlyWindowSeconds: Number(d.earlyWindowSeconds || c.earlyWindowSeconds || 21600),
    inFirst6h: Boolean(d.inFirst6h),
    earlySecondsRemaining: finiteNonNegIntOrNull(d.earlySecondsRemaining),
    earlyStakeRaw: d.earlyStakeRaw ?? null,
    observationStart,
    observationEndAt,
    settledAt,
    candleHash: rawCandleHash,
    finalityProof: {
      candleHash: rawCandleHash,
      settledAt,
      txHash: rawSettlementTxHash,
      oracleSource,
    },
    countdownSec: d.secondsRemaining === null || d.secondsRemaining === undefined ? null : Number(d.secondsRemaining),
    nextState: d.nextState || null,
    candlesSeen: seen,
    candlesConfirmed: confirmed,
    qualifiedCandles: qualified,
    minQualifiedCandles: minQualified,
    needMore: qualified === null ? null : Math.max(0, minQualified - qualified),
    candles,
    candleSeconds: Number(c.candleSeconds ?? 3600) || 3600,
    activeCandleEndAt,
    activeCandleSec: activeCandleEndAt ? Math.max(0, Math.ceil((activeCandleEndAt - serverNowMs()) / 1000)) : null,
    priceSampledAt: toMillis(d.live?.sampledAt ?? d.live?.priceSampledAt ?? d.priceSampledAt ?? d.twapUpdatedAt),
    lastConfirmedCandleAt: (() => {
      const closedTimes = candles.filter(x => x.status === 'closed' && x.p !== null && x.periodEnd).map(x => x.periodEnd);
      return closedTimes.length ? Math.max(...closedTimes) : toMillis(d.lastConfirmedCandleAt);
    })(),
    lastValidPriceAt: (() => {
      const liveSampled = toMillis(d.live?.sampledAt ?? d.live?.priceSampledAt);
      const detailSampled = toMillis(d.priceSampledAt ?? d.twapUpdatedAt);
      const closedTimes = candles.filter(x => x.status === 'closed' && x.p !== null && x.periodEnd).map(x => x.periodEnd);
      const lastClosed = closedTimes.length ? Math.max(...closedTimes) : toMillis(d.lastConfirmedCandleAt);
      if (d.state === 'OBSERVING' && d.priceValid !== false && livePrice !== null && liveSampled) {
        return liveSampled;
      }
      if (lastClosed) return lastClosed;
      if (d.priceValid !== false && (livePrice !== null || judgePrice !== null) && detailSampled) {
        return detailSampled;
      }
      return null;
    })(),
    syncedAt: toMillis(d.updatedAt ?? c.syncedAt ?? snapshot.fetchedAt),
    rewardBudgetRaw: nonNegativeRaw(d.rewardBudgetRaw) !== null ? String(d.rewardBudgetRaw) : null,
    nextRoundCarryRaw: c.poolState?.dataAvailable === true && Number(c.poolState.currentRoundId) === Number(d.roundId)
      ? (c.poolState.carryRaw ?? null) : null,
    rewardBudgetA9: rawToA9(d.rewardBudgetRaw, decimals),
    totalStakedRaw: nonNegativeRaw(d.totalAcceptedStakeRaw) !== null ? String(d.totalAcceptedStakeRaw) : null,
    totalWeightRaw: nonNegativeRaw(d.totalWeightRaw) !== null ? String(d.totalWeightRaw) : null,
    stakerCount: finiteNonNegIntOrNull(d.stakerCount ?? d.entryCount),
    entryCount: finiteNonNegIntOrNull(d.entryCount),
    successCount: Number.isInteger(c.poolState?.successCount) ? c.poolState.successCount : null,
    unlock: d.unlock || null,
    poolState: c.poolState || null,
    promoHotWallet: c.promoHotWallet || null,
    chestMall: c.chestMall || null,
    protocolConfig: c,
    result: d.result || null,
    updatedAt: d.updatedAt ?? c.syncedAt ?? null,
    source: snapshot.source,
    sourceLabel: snapshot.label,
    fetchedAt: snapshot.fetchedAt,
    stale: Boolean(snapshot.stale),
    detailLoading: Boolean(snapshot.partial),
    detailStale: Boolean(snapshot.detailStale),
    staleReason: snapshot.staleReason || null,
    confirmedUnopened,
    roundAvailability: confirmedUnopened
      ? 'unopened'
      : snapshot.stale
        ? 'stale'
        : (d.state || d.roundId)
          ? 'ready'
          : 'unavailable',
    stakingEnabled: Boolean(c.contracts?.stakingEnabled),
    rounds: Array.isArray(snapshot.rounds) ? snapshot.rounds : [],
  };
  if (updateCurrentView) currentView = view;
  return view;
}

/** BAM RoundDetail → a9mini 首页视图模型。服务端值优先，缺失值用 null（UI 显示明确状态）。 */
export function mapRoundView(snapshot) {
  return buildRoundViewInternal(snapshot, { updateCurrentView: true });
}

/**
 * 将单轮详情映射为独立只读战报视图（绝不覆写主快照 currentView / lastGoodSnapshot）。
 */
export function mapRoundDetailToView(detail, protocolConfig = {}, {
  source = 'api',
  label = null,
  fetchedAt = Date.now(),
  rounds = [],
  requestedRoundId = null,
  currentRoundId = null,
} = {}) {
  const view = buildRoundViewInternal({
    source,
    label: label || (source === 'fixture' ? L('测试数据', 'Demo') : L('实时数据', 'Live')),
    fetchedAt,
    config: protocolConfig || {},
    rounds: Array.isArray(rounds) ? rounds : [],
    detail,
    stale: false,
    partial: false,
  }, { updateCurrentView: false });
  const returnedRoundId = Number.isInteger(Number(detail?.roundId)) && Number(detail.roundId) > 0
    ? Number(detail.roundId)
    : null;
  const reqId = Number.isInteger(Number(requestedRoundId)) && Number(requestedRoundId) > 0
    ? Number(requestedRoundId)
    : returnedRoundId;
  const curId = Number.isInteger(Number(currentRoundId)) && Number(currentRoundId) > 0
    ? Number(currentRoundId)
    : null;
  const missingSlotCount = (view.candles || []).filter(c => c.status === 'unknown').length;
  return {
    ...view,
    requestedRoundId: reqId,
    returnedRoundId,
    currentRoundId: curId,
    isHistorical: Boolean(reqId !== null && curId !== null && reqId !== curId),
    hasMissingSamples: missingSlotCount > 0,
    missingSlotCount,
  };
}

/**
 * 只读读取指定轮次战报（复用 ENDPOINTS.round(id)，绝不覆盖当前轮主快照）。
 * 明确区分 requestedRoundId（链接请求轮号）、returnedRoundId（接口返回轮号）、currentRoundId（当前轮号），
 * 并对轮号不匹配、不存在、缺采样、读取失败分别返回规范状态。
 */
export async function fetchRoundReport(roundId, {
  fresh = false,
  protocolConfig = null,
  currentRoundId = null,
  rounds = null,
} = {}) {
  const requestedRoundId = Number(roundId);
  const curId = Number.isInteger(Number(currentRoundId)) && Number(currentRoundId) > 0
    ? Number(currentRoundId)
    : (Number.isInteger(Number(currentView?.currentRound)) && Number(currentView.currentRound) > 0
        ? Number(currentView.currentRound)
        : null);
  const resolvedConfig = protocolConfig || currentView?.protocolConfig || lastGoodSnapshot?.config || {};
  const resolvedRounds = Array.isArray(rounds) ? rounds : (currentView?.rounds || lastGoodSnapshot?.rounds || []);

  if (!Number.isInteger(requestedRoundId) || requestedRoundId < 1) {
    return {
      ok: false,
      status: 'invalid_id',
      requestedRoundId: Number.isFinite(requestedRoundId) ? requestedRoundId : null,
      returnedRoundId: null,
      currentRoundId: curId,
      hasMissingSamples: false,
      missingSlotCount: 0,
      view: null,
      rawDetail: null,
      errorMessage: L('链接中的轮次编号无效。', 'Invalid round number in link.'),
    };
  }

  try {
    let detail = null;
    let source = 'api';
    if (config.isDemo) {
      const demo = await loadDemoModule();
      detail = typeof demo.demoRoundReport === 'function' ? demo.demoRoundReport(requestedRoundId) : null;
      source = 'fixture';
      if (!detail) {
        return {
          ok: false,
          status: 'not_found',
          requestedRoundId,
          returnedRoundId: null,
          currentRoundId: curId,
          hasMissingSamples: false,
          missingSlotCount: 0,
          view: null,
          rawDetail: null,
          errorMessage: L(`未找到第 ${requestedRoundId} 关的历史战报。`, `Stage ${requestedRoundId} report was not found.`),
        };
      }
    } else {
      detail = await request(ENDPOINTS.round(requestedRoundId), { fresh });
    }

    if (!detail || typeof detail !== 'object') {
      return {
        ok: false,
        status: 'error',
        requestedRoundId,
        returnedRoundId: null,
        currentRoundId: curId,
        hasMissingSamples: false,
        missingSlotCount: 0,
        view: null,
        rawDetail: null,
        errorMessage: L(`第 ${requestedRoundId} 关战报数据格式异常，请稍后重试。`, `Stage ${requestedRoundId} report returned malformed data.`),
      };
    }

    const returnedRoundId = Number.isInteger(Number(detail.roundId)) && Number(detail.roundId) > 0
      ? Number(detail.roundId)
      : null;

    if (returnedRoundId !== requestedRoundId) {
      return {
        ok: false,
        status: 'round_mismatch',
        requestedRoundId,
        returnedRoundId,
        currentRoundId: curId,
        hasMissingSamples: false,
        missingSlotCount: 0,
        view: null,
        rawDetail: detail,
        errorMessage: L(
          `请求第 ${requestedRoundId} 关战报，但接口返回了第 ${returnedRoundId ?? '未知'} 关，已拦截展示以防串轮。`,
          `Requested Stage ${requestedRoundId}, but the API returned Stage ${returnedRoundId ?? 'unknown'}. Blocked to prevent round mismatch.`
        ),
      };
    }

    const view = mapRoundDetailToView(detail, resolvedConfig, {
      source,
      fetchedAt: Date.now(),
      rounds: resolvedRounds,
      requestedRoundId,
      currentRoundId: curId,
    });

    return {
      ok: true,
      status: view.hasMissingSamples ? 'missing_samples' : 'ready',
      requestedRoundId,
      returnedRoundId,
      currentRoundId: curId,
      hasMissingSamples: view.hasMissingSamples,
      missingSlotCount: view.missingSlotCount,
      view,
      rawDetail: detail,
      errorMessage: null,
    };
  } catch (err) {
    const isNotFound = err?.status === 404 || String(err?.code || '').toUpperCase() === 'NOT_FOUND';
    return {
      ok: false,
      status: isNotFound ? 'not_found' : 'error',
      requestedRoundId,
      returnedRoundId: null,
      currentRoundId: curId,
      hasMissingSamples: false,
      missingSlotCount: 0,
      view: null,
      rawDetail: null,
      error: err,
      errorMessage: isNotFound
        ? L(`未找到第 ${requestedRoundId} 关的历史战报记录。`, `Stage ${requestedRoundId} report was not found.`)
        : sanitizeUserErrorMessage(err),
    };
  }
}

/**
 * 防乱序历史轮次加载控制器：快速连续请求不同轮次时，旧请求晚返回会被静默丢弃，
 * 保证视图始终停留在最新请求的轮次且不污染主快照。
 */
export function createHistoricalRoundLoader(fetcher = fetchRoundReport) {
  let seq = 0;
  let activeRoundId = null;
  return {
    getActiveRoundId() {
      return activeRoundId;
    },
    cancel() {
      seq += 1;
      activeRoundId = null;
    },
    async load(roundId, opts = {}) {
      const mySeq = ++seq;
      const targetId = Number(roundId);
      activeRoundId = Number.isInteger(targetId) && targetId > 0 ? targetId : null;
      const result = await fetcher(roundId, opts);
      if (mySeq !== seq) {
        return { ignored: true, seq: mySeq, latestSeq: seq, requestedRoundId: targetId, result: null };
      }
      return { ignored: false, seq: mySeq, latestSeq: seq, requestedRoundId: targetId, result };
    },
  };
}

function assertFundsAllowedInMode() {
  if (!config.isDemo && !config.liveFundsEnabled) {
    throw new ApiError(
      'LIVE_FUNDS_DISABLED',
      L('当前真实模式处于只读验收阶段，资金订单与钱包交易暂未开放', 'Live mode is currently read-only; fund orders and wallet signing are disabled')
    );
  }
}

/** 保留旧调用的明确错误码，避免旧客户端尝试建单。 */
export async function requestPromoClaimIntent() {
  assertFundsAllowedInMode();
  throw new ApiError('PROMO_A9_RETIRED', L('在金库查看推广获得的冲关卡', 'View your referral Quest Cards in Vault.'));
}

/** 查询当前钱包的历史推广余额（真实只读接口；支持 8 秒内存短缓存与 fresh 强制刷新）。 */
export async function fetchPromoBalance(walletAddress, { fresh = false } = {}) {
  if (!walletAddress) return null;
  const path = ENDPOINTS.promoBalance(walletAddress);
  if (fresh) invalidateShortReadCache(path);
  try {
    return await request(path, { fresh, cacheTtlMs: fresh ? 0 : SHORT_READ_CACHE_TTL_MS });
  } finally {
    if (fresh) invalidateShortReadCache(path);
  }
}

/** 查询单笔历史推广领奖单状态。 */
export async function fetchPromoClaim(claimId, { fresh = false } = {}) {
  if (typeof claimId !== 'string' || !/^[a-f0-9]{12}$/i.test(claimId)) return null;
  return request(ENDPOINTS.promoClaim(claimId.toLowerCase()), { fresh });
}

/** 查询当前钱包的宝箱商城/固定兑换额度（真实只读接口）。 */
export async function fetchPresaleQuota(walletAddress) {
  if (!walletAddress) return null;
  return request(ENDPOINTS.presaleQuota(walletAddress));
}

/** 查询当前钱包的宝箱商城/固定兑换订单与退款明细（真实只读接口）。 */
export async function fetchPresaleOrders(walletAddress, { fresh = false } = {}) {
  if (!walletAddress) return [];
  return request(ENDPOINTS.presaleOrders(walletAddress), { fresh });
}

/** 自助取消本人尚未入账的待支付宝箱订单；取消后若仍收到该笔付款，按过期规则原路退款。 */
export async function cancelPresaleOrder(orderId) {
  if (config.isDemo || !orderId) return null;
  return request(ENDPOINTS.presaleOrderCancel(orderId), { method: 'POST', body: {} });
}

export function getEffectiveUserId(user) {
  if (!config.isDemo) return walletSession?.walletKey || null;
  return user?.connected && user?.address ? String(user.address) : 'demo_user_01';
}

export async function fetchMe({ fresh = false } = {}) {
  if (config.isDemo) return null;
  try {
    return await request(ENDPOINTS.me, { fresh });
  } catch (error) {
    if (error.status === 401) return null;
    throw error;
  }
}

export function reviewWalletTransaction(body) {
  requireWalletSession();
  return request(ENDPOINTS.walletSigningReview, { method: 'POST', body, fresh: true });
}

export async function requestTonProofPayload() {
  if (!isEmbedded()) return request(ENDPOINTS.tonProofPayload, { method: 'POST', body: {} });
  const attempt = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  proofAttempt = attempt;
  try {
    return await request(ENDPOINTS.tonProofPayload, { method: 'POST', body: { transport: 'bearer', attempt } });
  } catch (error) {
    if (proofAttempt === attempt) proofAttempt = null;
    throw error;
  }
}

export async function submitTonProof({ address, network, publicKey, walletStateInit, proof }) {
  const embedded = isEmbedded();
  const attempt = proofAttempt;
  const revision = authRevision;
  if (embedded && !attempt) throw new ApiError('AUTH_REQUIRED', L('请重新连接钱包', 'Reconnect your wallet'));
  try {
    const result = await request(ENDPOINTS.tonProofVerify, {
      method: 'POST', body: { address, network, publicKey, walletStateInit, proof, ...(embedded ? { transport: 'bearer', attempt } : {}) },
    });
    if (embedded) {
      if (proofAttempt !== attempt || authRevision !== revision || !/^[a-f0-9]{64}$/.test(result?.bearerToken || '')) {
        throw new ApiError('AUTH_REQUIRED', L('请重新连接钱包', 'Reconnect your wallet'));
      }
      iframeBearer = result.bearerToken;
      const { bearerToken, ...session } = result;
      return session;
    }
    return result;
  } finally {
    if (proofAttempt === attempt) proofAttempt = null;
  }
}

export async function logoutWalletSession({ all = false } = {}) {
  const token = iframeBearer;
  proofAttempt = null;
  setWalletSession(null);
  iframeBearer = null;
  if (!config.isDemo) await request(all ? ENDPOINTS.logoutAll : ENDPOINTS.logout, {
    method: 'POST',
    body: token ? { transport: 'bearer' } : {},
    headers: token ? { authorization: `Bearer ${token}` } : null,
  });
}

/** 读取旧活动账户及通用待激活奖励余额（保留历史履约）。 */
export async function fetchPredictionUser(userId, roundId) {
  if (!userId) return { userId: null, pendingActivationRaw: '0', activatedRaw: '0', currentBet: null };
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoPredictionUser(userId, roundId);
  }
  return request(ENDPOINTS.predictionUser(userId, roundId));
}

// 旧预言奖励激活入口与旧推广领奖单一起退役。
export const activatePredictionReward = requestPromoClaimIntent;

/** 阶段三：每日集章成长进度读取（非金融成长数据） */
export async function fetchProgressionUser(userId, roundId = null) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoProgressionUser(userId || 'demo_user_01', roundId);
  }
  if (!hasWalletSession()) return null;
  return request(ENDPOINTS.progressionMe(roundId));
}

/** 阶段三：每日集章任务与成就领取（服务端幂等防重领） */
export async function claimProgressionTask({ userId, taskKey, roundId = null }) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    try {
      return demo.demoProgressionClaim({ userId: userId || 'demo_user_01', taskKey, roundId });
    } catch (e) {
      throw new ApiError('DEMO_CLAIM_ERR', e.message);
    }
  }
  requireWalletSession();
  return request(ENDPOINTS.progressionClaim, {
    method: 'POST',
    body: { taskKey: String(taskKey), roundId: roundId ? Number(roundId) : null }
  });
}

/** 全链路归因辅助：仅当 referrerId 非空时附加到请求体 */
function withReferrer(body, referrerId) {
  const clean = String(referrerId || '').trim();
  return clean ? { ...body, referrerId: clean } : body;
}

/** 统一规范化 /api/warmup/current 返回结构（严守 P0-G：未知/缺失字段严格保留 null，绝不伪造 0 或硬编码 2-5 阶梯） */
export function normalizeWarmupCurrent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const cfg = raw.config && typeof raw.config === 'object' ? raw.config : {};
  const st = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
  const optNonNegNum = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const optFiniteNum = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const roundId = optFiniteNum(raw.roundId ?? cfg.roundId ?? st.roundId);
  const totalRegistered = optNonNegNum(st.totalRegistered);
  const targetUsers = optNonNegNum(cfg.targetUsers);
  const progressPct = (totalRegistered !== null && targetUsers !== null && targetUsers > 0)
    ? Math.max(0, Math.min(100, Math.round((totalRegistered / targetUsers) * 100)))
    : null;
  const chest = raw.myWarmupChest || null;
  let chestTotalA9Raw = null;
  if (chest) {
    try {
      chestTotalA9Raw = (BigInt(String(chest.baseA9Raw || '0')) + BigInt(String(chest.boostA9Raw || '0'))).toString();
    } catch (_) {
      chestTotalA9Raw = typeof chest.baseA9Raw === 'string' ? chest.baseA9Raw : null;
    }
  }
  const openAtRaw = optFiniteNum(cfg.plannedOpenAt ?? cfg.plannedOpenAtMs);
  const plannedOpenAtMs = openAtRaw !== null && openAtRaw > 0
    ? (openAtRaw < 1e12 ? openAtRaw * 1000 : openAtRaw)
    : null;
  return {
    roundId: roundId !== null && roundId >= 1 ? roundId : null,
    currentOnchainRoundId: optFiniteNum(raw.currentOnchainRoundId),
    open: Boolean(raw.open ?? true) && String(cfg.status || 'OPEN') === 'OPEN',
    config: {
      ...cfg,
      roundId: roundId !== null && roundId >= 1 ? roundId : null,
      status: String(cfg.status || 'OPEN'),
      targetUsers,
      plannedOpenAt: openAtRaw !== null && openAtRaw > 0 ? openAtRaw : null,
      plannedOpenAtMs,
      chestMinInvites: optFiniteNum(cfg.chestMinInvites),
      chestMaxInvites: optFiniteNum(cfg.chestMaxInvites),
    },
    stats: {
      roundId: roundId !== null && roundId >= 1 ? roundId : null,
      totalRegistered,
      walletBoundCount: optNonNegNum(st.walletBoundCount),
      activeWalletCount: optNonNegNum(st.activeWalletCount),
      remindEnabledCount: optNonNegNum(st.remindEnabledCount),
      targetUsers,
      progressPct,
    },
    myReservation: raw.myReservation || null,
    isReserved: Boolean(raw.myReservation && raw.myReservation.status === 'ACTIVE'),
    myWarmupChest: chest ? { ...chest, totalA9Raw: chestTotalA9Raw } : null,
    inviteDeepLink: typeof raw.inviteDeepLink === 'string' ? raw.inviteDeepLink : '',
    rewardCampaign: raw.rewardCampaign && typeof raw.rewardCampaign === 'object' ? {
      enabled: raw.rewardCampaign.enabled === true,
      remainingSlots: optNonNegNum(raw.rewardCampaign.remainingSlots),
      confirmationSeconds: optNonNegNum(raw.rewardCampaign.confirmationSeconds),
      perRoundLimit: optNonNegNum(raw.rewardCampaign.perRoundLimit),
      campaignLimit: optNonNegNum(raw.rewardCampaign.campaignLimit),
    } : null,
  };
}

/** 读取当前/下一轮预热预约总人数、目标进度与个人预热宝箱状态 */
export async function fetchWarmupCurrent(roundId = null) {
  const raw = config.isDemo ? (await loadDemoModule()).demoWarmupCurrent() : await request(ENDPOINTS.warmupCurrent(roundId));
  return normalizeWarmupCurrent(raw);
}

export async function fetchWarmupRewards() {
  if (config.isDemo) return { items: [] };
  const data = await request(ENDPOINTS.warmupRewards);
  if (!Array.isArray(data?.items)) throw new ApiError('BAD_RESPONSE', L('奖励数据暂不可用', 'Reward data unavailable'));
  return data;
}

export async function claimWarmupReward(eligibilityId) {
  if (!/^wrh_[a-f0-9]+$/.test(String(eligibilityId || ''))) throw new ApiError('BAD_REQUEST', L('奖励编号无效', 'Invalid reward ID'));
  if (config.isDemo) throw new ApiError('BAD_REQUEST', L('演示模式不可领取', 'Unavailable in demo mode'));
  return request(ENDPOINTS.warmupRewardClaim(eligibilityId), { method: 'POST', body: {} });
}

/** 预热报名（零门槛 TG 预约，支持透传 roundId、referrerId、可选 intentTier 与 remindEnabled） */
export async function registerWarmup({ roundId = null, walletAddress = null, userId = null, referrerId = null, intentTier = undefined, remindEnabled = undefined } = {}) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoWarmupRegister({ intentTier, remindEnabled });
  }
  const payload = {
    roundId: roundId ? Number(roundId) : undefined,
    walletAddress: walletAddress || null,
    userId: userId || null
  };
  if (intentTier !== undefined) payload.intentTier = intentTier;
  if (remindEnabled !== undefined) payload.remindEnabled = Boolean(remindEnabled);
  return request(ENDPOINTS.warmupRegister, {
    method: 'POST',
    body: withReferrer(payload, referrerId)
  });
}

/** 取消本轮开局预热报名 */
export async function cancelWarmup({ roundId = null, walletAddress = null, userId = null } = {}) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoWarmupCancel();
  }
  return request(ENDPOINTS.warmupCancel, {
    method: 'POST',
    body: { roundId: roundId ? Number(roundId) : undefined, walletAddress: walletAddress || null, userId: userId || null }
  });
}

export async function fetchWalletTeam(wallet) {
  if (!wallet) return null;
  return request(ENDPOINTS.teamByWallet(wallet));
}

/** 加入团队（Demo 模式纯本地返回、绝不发网络写请求；Live 模式透传 referrerId） */
export async function joinTeam({ teamId, walletAddress, userId, referrerId }) {
  const cleanId = String(teamId || '').trim();
  if (!cleanId) throw new ApiError('BAD_REQUEST', L('请输入有效的战队编号', 'Enter a valid Squad ID'));
  if (config.isDemo) {
    return {
      teamId: cleanId,
      name: cleanId,
      role: 'member',
      bindStatus: 'unbound',
      memberCount: 1,
      tgMemberCount: 0,
      simulated: true,
    };
  }
  return request(ENDPOINTS.teamJoin, {
    method: 'POST',
    body: withReferrer({ teamId: cleanId, walletAddress: walletAddress || null, userId: userId || null }, referrerId)
  });
}

/** 请求生成宝箱商城订单支付单（固定 A9 经热钱包直发，live 只读阶段统一拦截，不发网络订单请求）。 */
export async function requestPresaleIntent(walletAddress, tonAmount, referrerId = null) {
  assertFundsAllowedInMode();
  return request(ENDPOINTS.presaleIntent, {
    method: 'POST',
    body: withReferrer({ walletAddress, tonAmount }, referrerId)
  });
}

/** 阶段五：战队队长提交 Telegram 群名进入待核验状态（verifying，绝不直接置为 bound） */
export async function bindTeamGroupTg({ teamId, name = null, tgGroupHandle }) {
  requireWalletSession();
  return request(ENDPOINTS.teamBindTg, {
    method: 'POST',
    body: { teamId: String(teamId), name: name ? String(name) : undefined, tgGroupHandle: String(tgGroupHandle) }
  });
}

/** 阶段五：战队队长发起 Telegram 群真实权限核验 */
export async function verifyTeamGroupTg({ teamId }) {
  requireWalletSession();
  return request(ENDPOINTS.teamVerifyTg, {
    method: 'POST',
    body: { teamId: String(teamId) }
  });
}

/** 阶段五：提交 Telegram startapp 深链邀请归因 */
export async function submitStartAppAttribution({ startParam, ref = null, referrerId = null }) {
  if (!hasWalletSession()) return null;
  return request(ENDPOINTS.referralAttribution, {
    method: 'POST',
    body: { startapp: startParam || null, ref, referrerId }
  });
}

/** 读取用户统一持仓与额度（A9 JettonWallet / 质押凭证 / 推广 / 商城 / 战队），支持可选历史轮次分页与 8 秒内存短缓存。 */
export async function fetchUserPortfolio(walletAddress, { fromRound = null, toRound = null, fresh = false } = {}) {
  const cachePath = walletAddress ? `/api/user/${encodeURIComponent(walletAddress)}` : null;
  if (fresh) invalidateShortReadCache(cachePath);
  try {
    return await request(ENDPOINTS.userProfile(walletAddress, { fromRound, toRound, fresh }), {
      fresh,
      cacheTtlMs: fresh ? 0 : SHORT_READ_CACHE_TTL_MS,
    });
  } finally {
    if (fresh) invalidateShortReadCache(cachePath);
  }
}

/**
 * v17 涨价解锁口径奖励估算（非承诺）：
 * 全员 1 A9 = 1 份公平平分，单轮封顶 5x，可分奖励 = min(本轮预算, 全轮总锁仓 × 5)，结算后以链上实际为准。
 */
function nonNegativeRaw(value) {
  return /^\d+$/.test(String(value)) ? BigInt(value) : null;
}

export function stakeTicketAmount(portfolio, roundId) {
  if (portfolio?.ticketsAvailable !== true || !Array.isArray(portfolio.tickets)) return null;
  const ticket = portfolio.tickets.find(t => String(t.roundId) === String(roundId));
  if (!ticket) return 0n;
  if (ticket.pending || ticket.exited || !/^\d+$/.test(ticket.amountRaw)) return null;
  return BigInt(ticket.amountRaw);
}

export function formatNanoTokenAmount(raw, unit) {
  const amount = nonNegativeRaw(raw);
  if (amount === null) return '—';
  const whole = (amount / 1_000_000_000n).toLocaleString('en-US');
  const fraction = String(amount % 1_000_000_000n).padStart(9, '0').replace(/0+$/, '');
  return `${whole}${fraction ? '.' + fraction : ''} ${unit}`;
}

export function formatRoundA9(raw) {
  return formatNanoTokenAmount(raw, 'A9');
}

/** Formats either issued card rows or reward specs without treating card value as an A9 balance. */
export function formatQuestCardReward(cards) {
  const counts = new Map();
  for (const card of Array.isArray(cards) ? cards : []) {
    const tier = String(card?.tier || '');
    const count = Number(card?.count ?? 1);
    if (!/^T[1-5]$/.test(tier) || !Number.isSafeInteger(count) || count < 1) continue;
    counts.set(tier, (counts.get(tier) || 0) + count);
  }
  return [...counts].map(([tier, count]) => `${count.toLocaleString('en-US')}×${tier}`).join(' + ');
}

export function formatPromoReward(reward, legacyAmountRaw) {
  const cards = formatQuestCardReward(reward?.cards) || formatQuestCardReward(reward?.issuedCards);
  if (reward?.status === 'PENDING_BIND') {
    const pending = L('绑定钱包后可认领', 'Available after wallet binding');
    return cards ? `${cards} · ${pending}` : pending;
  }
  if (cards) return cards;
  if (reward?.rewardMode === 'QUEST_CARDS') return L('未发卡', 'No cards issued');
  return formatRoundA9(legacyAmountRaw);
}

// Display-only rounding for previews and summaries. Transactions use raw amounts.
export function fmtUsdOrDash(value, digits = 6) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const text = n.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: Math.max(digits, 8),
  });
  return /[1-9]/.test(text) ? `$${text}` : '—';
}

export function formatEstimatedA9(raw, { gain = false } = {}) {
  const amount = nonNegativeRaw(raw);
  if (amount === null) return '—';
  const cent = 10_000_000n;
  if (amount > 0n && amount < cent) return '<0.01 A9';
  const rounded = ((amount + cent / 2n) / cent) * cent;
  const label = formatRoundA9(rounded);
  return gain && amount > 0n ? '+' + label : label;
}

export function parseA9InputToRaw(input) {
  if (typeof input === 'bigint') return input >= 0n ? input : null;
  if (input === null || input === undefined) return null;
  const s = String(input).trim();
  if (!s) return null;
  const parts = /^(\d+)(?:\.(\d{1,9}))?$/.exec(s);
  if (!parts) return null;
  return BigInt(parts[1]) * 1_000_000_000n + BigInt((parts[2] || '').padEnd(9, '0'));
}

function calcPoolShareRaw(budgetRaw, totalStakeRaw, userStakeRaw) {
  if (budgetRaw === null || totalStakeRaw === null || userStakeRaw === null) return { rewardRaw: null, capHit: false };
  if (totalStakeRaw <= 0n || userStakeRaw <= 0n) return { rewardRaw: null, capHit: false };
  const cap = totalStakeRaw * BigInt(PROTOCOL_SPECS.maxRewardMultiplier);
  const distributable = budgetRaw < cap ? budgetRaw : cap;
  return { rewardRaw: (distributable * userStakeRaw) / totalStakeRaw, capHit: budgetRaw > cap };
}

function calcStopLossRaw(earlyRaw, lateRaw) {
  const total = earlyRaw + lateRaw;
  const earlyRef = (earlyRaw * 9500n) / 10000n;
  const lateRef = (lateRaw * 9000n) / 10000n;
  const refundRaw = earlyRef + lateRef;
  return { refundRaw, burnRaw: total - refundRaw };
}

function calcEarlyExitRaw(totalRaw) {
  const refundRaw = (totalRaw * 8500n) / 10000n;
  return { refundRaw, burnRaw: totalRaw - refundRaw };
}

function splitRewardImmLinear(rewardRaw, immBps = 2000n) {
  if (rewardRaw === null) return { immediateRaw: null, linearRaw: null };
  const immediateRaw = (rewardRaw * immBps) / 10000n;
  return { immediateRaw, linearRaw: rewardRaw - immediateRaw };
}

/**
 * 统一 BigInt 资金试算（全路径整数运算，无 Number 精度截断）：
 * - existing: 已有仓位，分母 S = totalStakedRaw，占比 H / S
 * - addition: 本次新增单独份额，分母 S' = S + A，占比 A / (S + A)
 * - combined: 追加后本人总仓，分母 S' = S + A，占比 (H + A) / (S + A)，并区分净增量 (combined - existing)
 * 兼容旧票缺分仓字段（earlyAmountRaw 与 lateAmountRaw 均缺省时按 Worker 口径视为普通仓 10% 止损）。
 */
export function calculateStakePreview({ view = currentView, existingTicket = null, addAmountRaw = 0n, inFirst6h = false } = {}) {
  const addRaw = typeof addAmountRaw === 'bigint' ? addAmountRaw : (nonNegativeRaw(addAmountRaw) ?? 0n);
  const gas = {
    stakeGasGram: PROTOCOL_SPECS.stakeGasGram,
    claimGasGram: PROTOCOL_SPECS.claimGasGram,
    dualClaimGasGram: PROTOCOL_SPECS.dualClaimGasGram,
  };

  // 解析已有票据分仓（严格对齐 Worker computeTicketClaimPreview）
  let existingTotalRaw = 0n;
  let existingEarlyRaw = 0n;
  let existingLateRaw = 0n;
  let splitSource = 'none';
  let splitIncomplete = false;
  if (existingTicket && !existingTicket.exited) {
    const amt = nonNegativeRaw(existingTicket.amountRaw) ?? 0n;
    const hasEarlyKey = existingTicket.earlyAmountRaw !== undefined && existingTicket.earlyAmountRaw !== null && existingTicket.earlyAmountRaw !== '';
    const hasLateKey = existingTicket.lateAmountRaw !== undefined && existingTicket.lateAmountRaw !== null && existingTicket.lateAmountRaw !== '';
    if (!hasEarlyKey && !hasLateKey) {
      existingEarlyRaw = 0n;
      existingLateRaw = amt;
      existingTotalRaw = amt;
      splitSource = amt > 0n ? 'legacy_standard' : 'none';
    } else if (hasEarlyKey && hasLateKey) {
      const eVal = nonNegativeRaw(existingTicket.earlyAmountRaw);
      const lVal = nonNegativeRaw(existingTicket.lateAmountRaw);
      if (eVal !== null && lVal !== null) {
        existingEarlyRaw = eVal;
        existingLateRaw = lVal;
        existingTotalRaw = (eVal + lVal) > 0n ? (eVal + lVal) : amt;
        splitSource = 'exact';
      } else {
        existingEarlyRaw = eVal ?? 0n;
        existingLateRaw = lVal ?? (eVal === null ? amt : 0n);
        existingTotalRaw = existingEarlyRaw + existingLateRaw > 0n ? existingEarlyRaw + existingLateRaw : amt;
        splitSource = 'incomplete';
        splitIncomplete = true;
      }
    } else {
      const eVal = hasEarlyKey ? nonNegativeRaw(existingTicket.earlyAmountRaw) : 0n;
      const lVal = hasLateKey ? nonNegativeRaw(existingTicket.lateAmountRaw) : 0n;
      existingEarlyRaw = eVal ?? 0n;
      existingLateRaw = lVal ?? 0n;
      existingTotalRaw = existingEarlyRaw + existingLateRaw > 0n ? existingEarlyRaw + existingLateRaw : amt;
      splitSource = 'incomplete';
      splitIncomplete = true;
    }
  }

  const budgetRaw = view ? nonNegativeRaw(view.rewardBudgetRaw) : null;
  const currentTotalStakeRaw = view ? nonNegativeRaw(view.totalStakedRaw) : null;
  const immBps = BigInt(Number(view?.unlock?.immediateBps || 2000));

  let status = 'ok';
  if (!view || view.detailLoading) status = 'unready';
  else if (view.stale || view.detailStale) status = 'stale';
  else if (budgetRaw === null || currentTotalStakeRaw === null) status = 'unready';
  else if (addRaw <= 0n && currentTotalStakeRaw <= 0n) status = 'zero_denominator';

  const rewardReady = status === 'ok';

  // 1) 已有仓位（分母 S = currentTotalStakeRaw）
  const existingShare = (rewardReady && existingTotalRaw > 0n && currentTotalStakeRaw > 0n)
    ? calcPoolShareRaw(budgetRaw, currentTotalStakeRaw, existingTotalRaw)
    : { rewardRaw: null, capHit: false };
  const existingSplit = splitRewardImmLinear(existingShare.rewardRaw, immBps);
  const existingFail = calcStopLossRaw(existingEarlyRaw, existingLateRaw);
  const existingExit = calcEarlyExitRaw(existingTotalRaw);

  // 2) 本次新增（分母 S' = S + A）
  const nextTotalStakeRaw = currentTotalStakeRaw !== null ? (currentTotalStakeRaw + addRaw) : null;
  const addEarlyRaw = inFirst6h ? addRaw : 0n;
  const addLateRaw = inFirst6h ? 0n : addRaw;
  const addShare = (rewardReady && addRaw > 0n && nextTotalStakeRaw !== null && nextTotalStakeRaw > 0n)
    ? calcPoolShareRaw(budgetRaw, nextTotalStakeRaw, addRaw)
    : { rewardRaw: null, capHit: false };
  const addSplit = splitRewardImmLinear(addShare.rewardRaw, immBps);
  const addFail = calcStopLossRaw(addEarlyRaw, addLateRaw);
  const addExit = calcEarlyExitRaw(addRaw);

  // 3) 追加后本人总仓（分母 S' = S + A，总仓 H' = H + A）
  const combinedEarlyRaw = existingEarlyRaw + addEarlyRaw;
  const combinedLateRaw = existingLateRaw + addLateRaw;
  const combinedTotalRaw = existingTotalRaw + addRaw;
  const combinedShare = (rewardReady && combinedTotalRaw > 0n && nextTotalStakeRaw !== null && nextTotalStakeRaw > 0n)
    ? calcPoolShareRaw(budgetRaw, nextTotalStakeRaw, combinedTotalRaw)
    : { rewardRaw: null, capHit: false };
  const combinedSplit = splitRewardImmLinear(combinedShare.rewardRaw, immBps);
  const combinedFail = calcStopLossRaw(combinedEarlyRaw, combinedLateRaw);
  const combinedExit = calcEarlyExitRaw(combinedTotalRaw);
  const netRewardDeltaRaw = (combinedShare.rewardRaw !== null && existingShare.rewardRaw !== null)
    ? (combinedShare.rewardRaw - existingShare.rewardRaw)
    : (existingTotalRaw === 0n ? combinedShare.rewardRaw : null);

  return {
    status,
    gas,
    denominators: {
      currentTotalStakeRaw: currentTotalStakeRaw !== null ? currentTotalStakeRaw.toString() : null,
      nextTotalStakeRaw: nextTotalStakeRaw !== null ? nextTotalStakeRaw.toString() : null,
      budgetRaw: budgetRaw !== null ? budgetRaw.toString() : null,
      capHitCurrent: existingShare.capHit,
      capHitNext: combinedShare.capHit || addShare.capHit,
    },
    existing: {
      principalRaw: existingTotalRaw.toString(),
      earlyRaw: existingEarlyRaw.toString(),
      lateRaw: existingLateRaw.toString(),
      splitSource,
      splitIncomplete,
      winRewardRaw: existingShare.rewardRaw !== null ? existingShare.rewardRaw.toString() : null,
      winImmediateRaw: existingSplit.immediateRaw !== null ? existingSplit.immediateRaw.toString() : null,
      winLinearRaw: existingSplit.linearRaw !== null ? existingSplit.linearRaw.toString() : null,
      failRefundRaw: existingFail.refundRaw.toString(),
      failBurnRaw: existingFail.burnRaw.toString(),
      earlyExitRefundRaw: existingExit.refundRaw.toString(),
      earlyExitBurnRaw: existingExit.burnRaw.toString(),
    },
    addition: {
      principalRaw: addRaw.toString(),
      inFirst6h: Boolean(inFirst6h),
      newShareRewardRaw: addShare.rewardRaw !== null ? addShare.rewardRaw.toString() : null,
      winImmediateRaw: addSplit.immediateRaw !== null ? addSplit.immediateRaw.toString() : null,
      winLinearRaw: addSplit.linearRaw !== null ? addSplit.linearRaw.toString() : null,
      failRefundRaw: addFail.refundRaw.toString(),
      failBurnRaw: addFail.burnRaw.toString(),
      earlyExitRefundRaw: addExit.refundRaw.toString(),
      earlyExitBurnRaw: addExit.burnRaw.toString(),
    },
    combined: {
      principalRaw: combinedTotalRaw.toString(),
      earlyRaw: combinedEarlyRaw.toString(),
      lateRaw: combinedLateRaw.toString(),
      winRewardRaw: combinedShare.rewardRaw !== null ? combinedShare.rewardRaw.toString() : null,
      winImmediateRaw: combinedSplit.immediateRaw !== null ? combinedSplit.immediateRaw.toString() : null,
      winLinearRaw: combinedSplit.linearRaw !== null ? combinedSplit.linearRaw.toString() : null,
      netRewardDeltaRaw: netRewardDeltaRaw !== null ? netRewardDeltaRaw.toString() : null,
      failRefundRaw: combinedFail.refundRaw.toString(),
      failBurnRaw: combinedFail.burnRaw.toString(),
      earlyExitRefundRaw: combinedExit.refundRaw.toString(),
      earlyExitBurnRaw: combinedExit.burnRaw.toString(),
    },
  };
}

export function estimateRewardRaw(amountA9Input, view = currentView, { mode = 'new' } = {}) {
  if (!view || view.stale || view.detailStale || view.detailLoading) return null;
  const amount = parseA9InputToRaw(amountA9Input);
  const budget = nonNegativeRaw(view.rewardBudgetRaw);
  const currentStake = nonNegativeRaw(view.totalStakedRaw);
  if (amount === null || amount <= 0n || budget === null || currentStake === null) return null;

  const totalStake = mode === 'existing' ? currentStake : (currentStake + amount);
  if (totalStake <= 0n) return null;
  const cap = totalStake * BigInt(PROTOCOL_SPECS.maxRewardMultiplier);
  return ((budget < cap ? budget : cap) * amount / totalStake).toString();
}

export function estimateRewardA9(amountA9Input, view = currentView, opts = {}) {
  return rawToA9(estimateRewardRaw(amountA9Input, view, opts));
}

export function fetchWarmupRank(roundId) {
  return request(ENDPOINTS.warmupLeaderboard + '?roundId=' + encodeURIComponent(roundId));
}

/** 宝箱商城：读取当前用户的宝箱库存与订单配送状态 */
export async function fetchMyChests() {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoChestsMe();
  }
  if (!hasWalletSession()) return null;
  return request(ENDPOINTS.chestsMe);
}

/** 宝箱商城：首次领取新手青铜宝箱（激活免费宝箱链） */
export async function claimStarterChests() {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoClaimStarterChests();
  }
  requireWalletSession();
  return request(ENDPOINTS.chestsStarter, { method: 'POST', body: {} });
}

/** 宝箱助力落地页：公开读取指定宝箱进度 */
export async function fetchChestById(chestId) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoGetChest(chestId);
  }
  return request(ENDPOINTS.chestDetail(chestId));
}

/** 宝箱助力：连接已激活 TON 钱包为好友助力，立得可秒开的新手青铜宝箱（2 张绑定 T1） */
export async function assistChestById(chestId, walletAddress = null) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    try { return demo.demoAssistChest(chestId); } catch (e) { throw new ApiError('DEMO_ASSIST_ERR', e.message); }
  }
  requireWalletSession();
  return request(ENDPOINTS.chestAssist(chestId), { method: 'POST', body: { walletAddress: walletAddress || null } });
}

/** 宝箱开箱：领取免费宝箱奖励或商城膨胀增量 A9（live 只读阶段统一拦截，不发写请求） */
export async function openChestById(chestId, stateForDemo = null, walletAddress = null) {
  const cid = String(chestId || '').trim();
  if (config.isDemo) {
    const demo = await loadDemoModule();
    try {
      if (cid.startsWith('ch_demo_wu_') || cid.startsWith('demo_warmup_chest_')) {
        return demo.demoOpenWarmupChest(stateForDemo, cid);
      }
      return demo.demoOpenChest(stateForDemo, cid);
    } catch (e) { throw new ApiError('DEMO_OPEN_ERR', e.message); }
  }
  if (cid.startsWith('ch_demo_') || cid.startsWith('demo_')) {
    throw new ApiError('MODE_MISMATCH', L('演示宝箱不可在真实模式下开启', 'Demo chests cannot be opened in Live mode'));
  }
  assertFundsAllowedInMode();
  requireWalletSession();
  return request(ENDPOINTS.chestOpen(chestId), { method: 'POST', body: { walletAddress: walletAddress || null } });
}

/** 宝箱批量一键开启（支持全开或按档位全开；live 只读阶段统一拦截） */
export async function openAllChests({ tier = null, stateForDemo = null, walletAddress = null } = {}) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    try { return demo.demoOpenAllChests(stateForDemo, tier); } catch (e) { throw new ApiError('DEMO_OPEN_ALL_ERR', e.message); }
  }
  assertFundsAllowedInMode();
  requireWalletSession();
  return request(ENDPOINTS.chestsOpenAll, {
    method: 'POST',
    body: { walletAddress: walletAddress || null, tier: tier || null }
  });
}

/** 宝箱商城实时手气爆棚捷报（公开只读；Live 模式空态返回空数组，绝不伪造） */
export async function fetchChestCritFeed(limit = 12) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoChestCritFeed(limit)?.items || [];
  }
  const data = await request(ENDPOINTS.chestsCritFeed(limit));
  return Array.isArray(data?.items) ? data.items : [];
}

/** 宝箱商城下单（live 只读阶段统一拦截，不发网络订单请求） */
const pendingChestIntents = new Map();

function chestIntentKey(identity) {
  const existing = pendingChestIntents.get(identity);
  if (existing) return existing;
  const source = globalThis.crypto;
  if (!source?.getRandomValues) throw new ApiError('RANDOM_UNAVAILABLE', L('无法安全创建订单，请换用支持的钱包浏览器。', 'Cannot securely create an order in this browser.'));
  const key = Array.from(source.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (pendingChestIntents.size >= 20) pendingChestIntents.delete(pendingChestIntents.keys().next().value);
  pendingChestIntents.set(identity, key);
  return key;
}

export async function requestChestPurchaseIntent({ walletAddress, skuId, openMode = 'INSTANT', referrerId = null }) {
  assertFundsAllowedInMode();
  const identity = JSON.stringify([config.network, walletAddress, skuId, openMode, referrerId]);
  const key = chestIntentKey(identity);
  try {
    const order = await request(ENDPOINTS.presaleIntent, {
      method: 'POST',
      headers: { 'x-idempotency-key': key },
      body: withReferrer({ walletAddress, skuId, openMode }, referrerId)
    });
    if (pendingChestIntents.get(identity) === key) pendingChestIntents.delete(identity);
    return order;
  } catch (error) {
    if (error?.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429 && pendingChestIntents.get(identity) === key) pendingChestIntents.delete(identity);
    throw error;
  }
}

/** 读取 Telegram 私聊结算提醒偏好（Demo 返回模拟，Live 无钱包会话时返回 null） */
export async function fetchNotificationPrefs() {
  if (config.isDemo) {
    return {
      tgUserId: 'demo',
      settlementPush: true,
      hourlyCandlePush: false,
      subscribedExplicitly: true,
      updatedAt: null,
    };
  }
  if (!hasWalletSession()) return null;
  return request(ENDPOINTS.meNotifications);
}

/** 更新 Telegram 私聊结算提醒开关（真实持久化到服务端） */
export async function linkTelegramNotifications(initData) {
  requireWalletSession();
  if (config.isDemo || !initData) throw new Error(L('请在 Telegram 小程序内关联身份', 'Open the Telegram Mini App to link your identity'));
  return request(ENDPOINTS.meTelegram, { method: 'POST', body: { initData } });
}

export async function updateNotificationPrefs({ settlementPush }) {
  if (config.isDemo) {
    return {
      tgUserId: 'demo',
      settlementPush: Boolean(settlementPush),
      hourlyCandlePush: false,
      subscribedExplicitly: true,
      updatedAt: Math.floor(Date.now() / 1000),
    };
  }
  requireWalletSession();
  return request(ENDPOINTS.meNotifications, {
    method: 'POST',
    body: { settlementPush: Boolean(settlementPush) },
  });
}

/** 好友通关返佣明细。Live 读取服务端记录，无钱包会话时返回 null。 */
export async function fetchMyStakeReferrals(limit = 50) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoStakeReferralsMe(limit);
  }
  if (!hasWalletSession()) return null;
  return request(ENDPOINTS.v17StakeReferralMe(limit));
}

/** v17.3 每轮等权空投抽奖公示（公开只读；Live 空态返回空数组，绝不回退演示数据） */
export async function fetchRoundAirdropDraws({ roundId = null, limit = 10 } = {}) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoRoundAirdropDraws(limit);
  }
  return request(ENDPOINTS.v17AirdropDraws({ roundId, limit }));
}

/** 冲关卡：查询我的冲关卡资产与按档位统计 */
export async function fetchMyQuestCards() {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoQuestCardsMine();
  }
  requireWalletSession();
  const mine = await request(ENDPOINTS.cardsMine, { fresh: true });
  if (!Array.isArray(mine?.cards)) throw new Error(L('卡片库存数据不完整，请重试', 'Incomplete card inventory; please retry'));
  return mine;
}

/** 冲关卡：新人免费领取 20 张非卖 T1 白卡（每个验证钱包限领 1 次） */
export async function claimNewbieQuestCards() {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoClaimNewbieQuestCards();
  }
  requireWalletSession();
  return request(ENDPOINTS.cardsClaimNewbie, { method: 'POST', body: {} });
}

/** 冲关卡批次限量、守恒统计与存证，只读取服务端公开汇总。 */
export async function fetchQuestCardSupplyTransparency() {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoQuestCardSupplyTransparency();
  }
  return request(ENDPOINTS.cardSupplyTransparency, { fresh: true });
}

/** 创建冲关卡阶梯合成或官方购卡付款单。 */
export function createCardPaymentIntent({ kind, tier, cardIds, walletAddress }) {
  assertFundsAllowedInMode();
  return request(ENDPOINTS.cardPaymentIntents, { method: 'POST', body: { kind, tier, cardIds, walletAddress } });
}

export function listCardPaymentIntents() {
  return request(ENDPOINTS.cardPaymentIntents, { fresh: true });
}

/** Private activity history for the wallet session. */
export async function fetchVaultActivity({ category = 'all', cursor = null } = {}) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoVaultActivity({ category, cursor });
  }
  requireWalletSession();
  const query = new URLSearchParams({ category });
  if (cursor) query.set('cursor', cursor);
  return request(`${ENDPOINTS.vaultActivity}?${query}`, { fresh: true });
}

export async function fetchVaultChainActivity({ cursor = null } = {}) {
  requireWalletSession();
  const query = new URLSearchParams();
  if (cursor) query.set('cursor', cursor);
  return request(`${ENDPOINTS.vaultChainActivity}${cursor ? `?${query}` : ''}`, { fresh: true, timeoutMs: 30000 });
}

export function confirmCardPaymentIntent(intentId, walletAddress) {
  return request(ENDPOINTS.cardPaymentConfirm(intentId), { method: 'POST', body: { walletAddress } });
}

export async function fuseQuestCards({ cardIds, walletAddress = null, fusionFeeTxHash = null, fusionFeeMemo = null }) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    const { store } = await import('./store.js');
    return demo.demoFuseQuestCards(store.state, cardIds);
  }
  assertFundsAllowedInMode();
  return request(ENDPOINTS.cardsFuse, { method: 'POST', body: { cardIds, walletAddress, fusionFeeTxHash, fusionFeeMemo } });
}

/** 冲关卡：单轮 3 卡槽插卡预登记 */
export async function createQuestCardStakeIntent({ roundId, cardIds, walletAddress = null }) {
  if (config.isDemo) {
    const total = (Array.isArray(cardIds) ? cardIds.length : 0);
    return { intentId: `qsi_demo_${Date.now()}`, roundId, cardIds, cardCount: total, status: 'PENDING' };
  }
  assertFundsAllowedInMode();
  return request(ENDPOINTS.cardsStakeIntent, { method: 'POST', body: { roundId, cardIds, walletAddress } });
}

export async function prepareQuestCardStakeSigning(intentId, walletAddress) {
  assertFundsAllowedInMode();
  return request(ENDPOINTS.cardsStakeIntentPrepare(intentId), { method: 'POST', body: { walletAddress } });
}

/** 冲关卡：取消未核销的插卡预登记（钱包拒签或用户取消时立即释放卡槽） */
export async function cancelQuestCardStakeIntent(intentId) {
  if (config.isDemo) {
    return { intentId, status: 'CANCELLED', alreadyCancelled: false };
  }
  return request(ENDPOINTS.cardsStakeIntentCancel(intentId), { method: 'POST', body: {} });
}

/** 冲关卡：链上锁仓确认后核销插卡预登记（售后核验，不依赖新入口开关） */
export async function verifyQuestCardStakeIntent({ intentId, stakeTxHash, onchainStakeRaw, walletAddress = null }) {
  if (config.isDemo) {
    return { intentId, status: 'VERIFIED', cardVerified: true, grantedDiscountVoucher: null };
  }
  return request(ENDPOINTS.cardsStakeVerify, {
    method: 'POST',
    body: { intentId, stakeTxHash, onchainStakeRaw, walletAddress },
  });
}

/** 冲关卡交易：公开只读挂单列表、地板价、余量与成交跑马灯 */
export async function fetchQuestCardMarket({ tier = null, roundId = null, cursor = null } = {}) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    const { store } = await import('./store.js');
    return demo.demoQuestCardMarket(tier, Number(store.state.round?.currentRound) || 3);
  }
  const data = await request(ENDPOINTS.marketListings(tier, roundId, cursor), { fresh: true });
  if (!Array.isArray(data?.items)) throw new ApiError('INVALID_LISTINGS', L('挂单数据不完整，请重试', 'Incomplete listings; please retry'));
  return data;
}

export async function fetchQuestCardTradeHistory({ tier, period = '7d', cursor = null, limit = 50 } = {}) {
  let data;
  if (config.isDemo) {
    const demo = await loadDemoModule();
    data = demo.demoQuestCardTradeHistory({ tier, period, cursor, limit });
  } else {
    data = await request(ENDPOINTS.marketTrades({ tier, period, cursor, limit }), { fresh: true });
  }
  const expectedStart = Number.isSafeInteger(data?.rangeEnd)
    ? period === 'today' ? Math.floor(data.rangeEnd / 86400) * 86400 : Math.max(0, data.rangeEnd - 7 * 86400)
    : null;
  const pageSize = Number(limit);
  if (!Array.isArray(data?.items) || typeof data.hasMore !== 'boolean'
      || !Number.isSafeInteger(data.rangeStart) || !Number.isSafeInteger(data.rangeEnd)
      || data.rangeEnd <= 0 || !['today', '7d'].includes(period)
      || data.rangeStart !== expectedStart || data.tier !== tier || data.period !== period
      || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100 || data.items.length > pageSize
      || (data.hasMore ? data.items.length !== pageSize || typeof data.nextCursor !== 'string'
        || !data.nextCursor || data.nextCursor === cursor : data.nextCursor !== null)
      || data.items.some((item, index) => !item || typeof item.listingId !== 'string' || !item.listingId
        || item.tier !== tier || typeof item.askA9Raw !== 'string' || !/^\d+$/.test(item.askA9Raw)
        || BigInt(item.askA9Raw) <= 0n || !Number.isSafeInteger(item.filledAt)
        || item.filledAt <= 0 || item.filledAt < data.rangeStart || item.filledAt > data.rangeEnd
        || (index > 0 && (item.filledAt > data.items[index - 1].filledAt
          || (item.filledAt === data.items[index - 1].filledAt && item.listingId >= data.items[index - 1].listingId))))
      || new Set(data.items.map((item) => item.listingId)).size !== data.items.length) {
    throw new ApiError('INVALID_TRADE_HISTORY', L('成交记录不完整，请重试', 'Incomplete trade history; please retry'));
  }
  return data;
}

/** 冲关卡交易：挂单卖 A9 */
export async function createQuestCardListing({ cardId, askA9Raw, walletAddress = null }) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoListQuestCard(cardId, askA9Raw);
  }
  assertFundsAllowedInMode();
  return request(ENDPOINTS.marketListings(), { method: 'POST', body: { cardId, askA9Raw, walletAddress } });
}

/** 冲关卡交易：撤单（售后允许在关闸后继续撤回已上架 OPEN 挂单） */
export async function cancelQuestCardListing(listingId) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoCancelQuestCardListing(listingId);
  }
  return request(ENDPOINTS.marketListingCancel(listingId), { method: 'POST', body: {} });
}

/** 冲关卡交易：寄售中改价（LOCKED 由服务端拒绝）。 */
export async function updateQuestCardListingPrice(listingId, { askA9Raw }) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    return demo.demoUpdateQuestCardListingPrice(listingId, askA9Raw);
  }
  assertFundsAllowedInMode();
  return request(ENDPOINTS.marketListingPrice(listingId), { method: 'PATCH', body: { askA9Raw } });
}

/** 统一规范化 Demo/Live 订单字段（role: 'buyer' | 'seller', listingId, lockUntil, feeBps, paymentSubmitted, reconcileStatus） */
export function normalizeMarketOrder(o) {
  if (!o || typeof o !== 'object') return null;
  const rawRole = String(o.role || '').toLowerCase();
  const role = (rawRole === 'buyer' || rawRole === 'buy') ? 'buyer' : 'seller';
  const listingId = o.listingId || o.orderId || '';
  const lockUntil = o.lockUntil ?? o.expiresAt ?? null;
  return {
    ...o,
    listingId,
    orderId: o.orderId || listingId,
    role,
    lockUntil: lockUntil ? Number(lockUntil) : null,
    expiresAt: lockUntil ? Number(lockUntil) : null,
    feeBps: Number(o.feeBps || 400),
    paymentSubmitted: Boolean(o.paymentSubmitted),
    reconcileStatus: o.reconcileStatus || null,
  };
}

/** 冲关卡交易：我的买单/卖单（Demo/Live 统一契约）。 */
export async function listMarketUserOrders({ status = null, limit = 50, offset = 0 } = {}) {
  if (!config.isDemo) requireWalletSession();
  let raw;
  if (config.isDemo) {
    const demo = await loadDemoModule();
    raw = demo.demoMarketUserOrders({ role: 'all', status, limit });
  } else {
    const qs = new URLSearchParams();
    if (status) qs.set('status', String(status));
    if (limit !== null && limit !== undefined) qs.set('limit', String(limit));
    if (offset > 0) qs.set('offset', String(offset));
    const q = qs.toString();
    raw = await request(`${ENDPOINTS.marketUserOrders}${q ? `?${q}` : ''}`, { fresh: true });
  }
  const list = Array.isArray(raw) ? raw : raw?.items;
  if (!Array.isArray(list)) throw new ApiError('INVALID_ORDERS', L('订单数据不完整，请重试', 'Incomplete orders; please retry'));
  const items = list.map(normalizeMarketOrder);
  if (items.some(item => !item)) throw new ApiError('INVALID_ORDERS', L('订单数据不完整，请重试', 'Incomplete orders; please retry'));
  return { items, nextOffset: raw?.nextOffset ?? null };
}

/** 冲关卡交易：3 分钟原子锁单（前端显示 2 分钟倒计时，返回双消息直付方案） */
export async function lockQuestCardListing(listingId, { walletAddress = null, roundId = null } = {}) {
  if (config.isDemo) {
    const demo = await loadDemoModule();
    const { store } = await import('./store.js');
    return demo.demoBuyQuestCardListing(listingId, store.state);
  }
  assertFundsAllowedInMode();
  return request(ENDPOINTS.marketListingLock(listingId), { method: 'POST', body: { walletAddress, roundId } });
}

export async function prepareQuestCardListingPayment(listingId, { memo, walletAddress }) {
  assertFundsAllowedInMode();
  return request(ENDPOINTS.marketListingPaymentPrepare(listingId), {
    method: 'POST',
    body: { memo, walletAddress },
  });
}

/** 冲关卡交易：确认双消息 A9 支付到账并过户（支持关闸后对既有原单再次核验） */
export async function confirmQuestCardListing(listingId, { txHash = null, sellerPaidA9Raw = null, teamFeePaidA9Raw = null, memo, walletAddress = null, roundId = null, paymentSubmitted = false }) {
  return request(ENDPOINTS.marketListingConfirm(listingId), {
    method: 'POST',
    body: { txHash, sellerPaidA9Raw, teamFeePaidA9Raw, memo, walletAddress, roundId, paymentSubmitted: Boolean(paymentSubmitted) },
  });
}
