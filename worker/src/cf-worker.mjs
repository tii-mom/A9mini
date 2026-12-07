import { listCardReviews } from './card-review-queue.mjs';
import { createTonCenterV17ChainReader } from './v17-finality-verifier.mjs';
import { allowedBrowserOrigin, WalletSessions } from './wallet-sessions.mjs';
// A9 Protocol v15 — Cloudflare Worker production/testnet entrypoint.
// Automatically switches to D1 persistence when env.DB is bound; falls back to memory locally.
import { createApiRouter } from './api.mjs';
import { buildReadiness } from './readiness.mjs';
import { TonCenterClient } from './toncenter.mjs';
import { PromoHotWalletEngine } from './promo-hotwallet.mjs';
import { PresaleHotWalletEngine, retryPaidChestCardJobs, retryPromoCardJobs } from './presale-hotwallet.mjs';
import { runWarmupRewardJobs } from './d1-warmup-reward-holds.mjs';
import { SocialStore } from './social-store.mjs';
import { PredictionEngine, ProgressionEngine } from './growth-engine.mjs';
import { ChestEngine } from './chest-engine.mjs';
import { D1ChestEngine } from './d1-chest-store.mjs';
import { QuestCardEngine } from './quest-card-engine.mjs';
import { D1QuestCardEngine } from './d1-quest-card-store.mjs';
import { D1PromoStore } from './d1-promo-store.mjs';
import { D1SocialStore, D1PredictionEngine, D1ProgressionEngine, D1PresaleStore } from './d1-growth-store.mjs';
import { D1PromoBudgetLedger, MemoryPromoBudgetLedger } from './promo-budget.mjs';
import { resolvePredictionConfig, PredictionConfigError } from './prediction-config.mjs';
import { D1V17RewardEngine, V17RewardEngine } from './v17-rewards.mjs';
import { D1IdentityStore, MemoryIdentityStore } from './auth.mjs';
import { TelegramBroadcaster, D1BroadcastLog, MemoryBroadcastLog } from './tg-broadcaster.mjs';
import { addressKey, parseTonAddress } from './ton-address.mjs';
import { PILOT_ALLOWLIST_VAR, validatePilotAllowlistConfig } from './pilot-allowlist.mjs';
import { AuditLog, clientIpFromHeaders } from './audit-log.mjs';
import { acquireCronLease, releaseCronLease, runCronStage } from './cron-coordinator.mjs';
import {
  MAX_BODY_BYTES, RATE_LIMIT_GROUPS, createD1RateLimitAdapter,
  classifyRateLimitRoute, resolveClientIp,
} from './rate-limit.mjs';

function timingSafeEqualStr(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (!x || !y || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function isStrictDeployEnv(env = {}) {
  const e = String(env.A9_ENVIRONMENT || '').trim().toLowerCase();
  const net = String(env.A9_NETWORK || '').trim().toLowerCase();
  return e === 'production' || e === 'candidate' || net === 'mainnet';
}

function resolveCorsOrigin(request, env) {
  return allowedBrowserOrigin(request.headers.get('origin'), env);
}

function corsHeaders(contentType = 'application/json; charset=utf-8', extra = {}, origin = null) {
  return {
    'content-type': contentType,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    // HSTS：仅声明当前主机。includeSubDomains 需要先确认所有子域（含候选域、内部运维域）
    // 都已强制 HTTPS 才能开启，否则会让纯 HTTP 子域直接不可访问。
    'strict-transport-security': 'max-age=31536000',
    ...(origin ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' } : {}),
    'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization, x-a9-admin-token, x-a9-admin-session, x-telegram-init-data, x-idempotency-key',
    vary: 'Origin',
    ...extra,
  };
}

export function buildNormalizedOgCacheUrl(url) {
  const u = new URL(url.origin + url.pathname);
  const ratio = String(url.searchParams.get('ratio') || '').trim().toLowerCase();
  if (ratio === '16x9' || ratio === '9x16') {
    u.searchParams.set('ratio', ratio);
  }
  return u.toString();
}

const CHAIN_CACHE_TTL_SEC = 15;
const CHAIN_CACHE_STALE_MAX_SEC = 60;

export function routeNeedsChainState(pathname, request = null, body = null, env = {}) {
  if (pathname === '/api/telegram/webhook') {
    const expected = String(env?.A9_TG_WEBHOOK_SECRET || '').trim();
    const provided = String(request?.headers?.get?.('x-telegram-bot-api-secret-token') || '').trim();
    if (!expected || !timingSafeEqualStr(provided, expected)) return false;
    const text = String(body?.message?.text || body?.edited_message?.text || '').trim();
    return /^\/status(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text);
  }
  return (
    pathname === '/api/health' ||
    pathname === '/api/admin/health' ||
    pathname === '/api/config' ||
    pathname === '/api/rounds' ||
    pathname.startsWith('/api/rounds/') ||
    pathname.startsWith('/api/user/') ||
    pathname === '/api/prediction/bet' ||
    pathname.startsWith('/api/prediction/user/') ||
    pathname.startsWith('/api/prediction/activate') ||
    pathname.startsWith('/api/progression/') ||
    pathname.startsWith('/api/warmup/') ||
    pathname.startsWith('/api/admin/warmup/') ||
    pathname === '/api/admin/prediction/settle' ||
    pathname === '/api/cards/stake-intent' ||
    pathname === '/api/cards/stake-verify' ||
    pathname === '/api/cards/supply-transparency' ||
    pathname.startsWith('/api/market/listings') ||
    pathname.startsWith('/c/')
  );
}

const STATUS_NAME_TO_CODE = { UNOPENED: 0, ACTIVE: 1, SUCCEEDED: 2, FAILED: 3, ABORTED: 4 };
const STATUS_CODE_TO_NAME = ['UNOPENED', 'ACTIVE', 'SUCCEEDED', 'FAILED', 'ABORTED'];

async function readCandlesFromD1(db, minRoundId) {
  const candlesByRound = new Map();
  if (!db) return candlesByRound;
  try {
    const cRes = await db
      .prepare('SELECT * FROM round_candles WHERE round_id >= ? ORDER BY round_id ASC, candle_index ASC')
      .bind(Number(minRoundId || 0))
      .all();
    for (const c of cRes?.results || []) {
      const rId = Number(c.round_id);
      if (!candlesByRound.has(rId)) candlesByRound.set(rId, []);
      candlesByRound.get(rId).push({
        candleIndex: Number(c.candle_index),
        periodStart: Number(c.period_start),
        periodEnd: Number(c.period_end),
        twapPriceUsdE8: String(c.twap_price_usd_e8),
        qualified: Number(c.qualified) === 1,
      });
    }
  } catch {
    // ignore D1 candle read failure
  }
  return candlesByRound;
}

export async function readCachedRoundsFromD1(db, nowSec) {
  try {
    const rRes = await db
      .prepare('SELECT * FROM rounds_cache ORDER BY round_id DESC LIMIT 12')
      .all();
    const rows = (rRes?.results || []).slice().sort((a, b) => Number(a.round_id || 0) - Number(b.round_id || 0));
    if (!rows.length) return null;
    const latestUpdated = Math.max(...rows.map((r) => Number(r.updated_at || 0)));
    if (nowSec - latestUpdated > CHAIN_CACHE_TTL_SEC) return null;

    const minRoundId = Number(rows[0].round_id || 0);
    const candlesByRound = await readCandlesFromD1(db, minRoundId);

    const rounds = rows.map((r) => ({
      roundId: Number(r.round_id),
      round: {
        status: STATUS_NAME_TO_CODE[String(r.status)] ?? Number(r.status || 0),
        targetPriceUsdE8: String(r.target_price_usd_e8 || '0'),
        twap24hUsdE8: String(r.twap_24h_usd_e8 || '0'),
        stakeOpenAt: Number(r.stake_open_at || 0),
        stakeCloseAt: Number(r.stake_close_at || 0),
        settledAt: Number(r.settled_at || 0),
        totalStakeRaw: String(r.total_stake_raw || '0'),
        earlyStakeRaw: String(r.early_stake_raw || '0'),
        totalWeightRaw: String(r.total_weight_raw || r.total_stake_raw || '0'),
        rewardBudgetRaw: String(r.reward_budget_raw || '0'),
        qualifiedCandles: Number(r.qualified_candles || 0),
        candleHash: String(r.candle_hash || '0x0'),
        immediateBps: Number(r.immediate_bps || 2000),
        vestingSeconds: Number(r.vesting_seconds || 1209600),
        earlyWindowSeconds: Number(r.early_window_seconds || 21600),
        lockedSlices: Number(r.locked_slices || 0),
        unlockedSlices: Number(r.unlocked_slices || 0),
        burnedSlices: Number(r.burned_slices || 0),
        lockedTotalRaw: String(r.locked_total_raw || '0'),
        stakeCount: Number(r.stake_count || 0),
      },
      candles: candlesByRound.get(Number(r.round_id)) || [],
    }));
    return rounds;
  } catch {
    return null;
  }
}

export async function writeCandlesToD1(db, roundId, candles) {
  if (!db || !Array.isArray(candles) || !candles.length) return 0;
  const rId = Number(roundId);
  const stmts = candles.map((c) =>
    db
      .prepare(
        `INSERT INTO round_candles (
           round_id, candle_index, period_start, period_end, twap_price_usd_e8, qualified
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(round_id, candle_index) DO UPDATE SET
           period_start = excluded.period_start,
           period_end = excluded.period_end,
           twap_price_usd_e8 = excluded.twap_price_usd_e8,
           qualified = excluded.qualified`,
      )
      .bind(
        rId,
        Number(c.candleIndex),
        Number(c.periodStart),
        Number(c.periodEnd),
        String(c.twapPriceUsdE8),
        c.qualified ? 1 : 0,
      ),
  );
  await db.batch(stmts);
  return stmts.length;
}

async function writeRoundsCacheToD1(db, rounds, nowSec) {
  if (!db || !rounds.length) return;
  try {
    const stmts = rounds.map(({ roundId, round }) =>
      db
        .prepare(
          `INSERT INTO rounds_cache (
             round_id, status, target_price_usd_e8, twap_24h_usd_e8, stake_open_at, stake_close_at,
             settled_at, total_stake_raw, early_stake_raw, total_weight_raw, reward_budget_raw, qualified_candles,
             candle_hash, immediate_bps, vesting_seconds, early_window_seconds, unlock_model,
             locked_slices, unlocked_slices, burned_slices, locked_total_raw,
             stake_count, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(round_id) DO UPDATE SET
             status = excluded.status,
             target_price_usd_e8 = excluded.target_price_usd_e8,
             twap_24h_usd_e8 = excluded.twap_24h_usd_e8,
             stake_open_at = excluded.stake_open_at,
             stake_close_at = excluded.stake_close_at,
             settled_at = excluded.settled_at,
             total_stake_raw = excluded.total_stake_raw,
             early_stake_raw = excluded.early_stake_raw,
             total_weight_raw = excluded.total_weight_raw,
             reward_budget_raw = excluded.reward_budget_raw,
             qualified_candles = excluded.qualified_candles,
             candle_hash = excluded.candle_hash,
             immediate_bps = excluded.immediate_bps,
             vesting_seconds = excluded.vesting_seconds,
             early_window_seconds = excluded.early_window_seconds,
             unlock_model = excluded.unlock_model,
             locked_slices = excluded.locked_slices,
             unlocked_slices = excluded.unlocked_slices,
             burned_slices = excluded.burned_slices,
             locked_total_raw = excluded.locked_total_raw,
             stake_count = excluded.stake_count,
             updated_at = excluded.updated_at`,
        )
        .bind(
          Number(roundId),
          STATUS_CODE_TO_NAME[Number(round.status)] || String(round.status),
          String(round.targetPriceUsdE8 || '0'),
          String(round.twap24hUsdE8 || '0'),
          Number(round.stakeOpenAt || 0),
          Number(round.stakeCloseAt || 0),
          Number(round.settledAt || 0),
          String(round.totalStakeRaw || '0'),
          String(round.earlyStakeRaw || '0'),
          String(round.totalWeightRaw || round.totalStakeRaw || '0'),
          String(round.rewardBudgetRaw || '0'),
          Number(round.qualifiedCandles || 0),
          String(round.candleHash || '0x0'),
          Number(round.immediateBps || 2000),
          Number(round.vestingSeconds || 1209600),
          Number(round.earlyWindowSeconds || 21600),
          'LINEAR_14D',
          Number(round.lockedSlices || 0),
          Number(round.unlockedSlices || 0),
          Number(round.burnedSlices || 0),
          String(round.lockedTotalRaw || '0'),
          Number(round.stakeCount || 0),
          nowSec,
        ),
    );
    await db.batch(stmts);
  } catch (e) {
    console.error('[a9mini-v15-worker] writeRoundsCacheToD1 error:', e?.message || e);
  }
}

// Module-scoped fallbacks for ephemeral preview/dev environments without D1 bindings
const memBudgetLedger = new MemoryPromoBudgetLedger();
const memSocialStore = new SocialStore();
const memQuestCardEngine = new QuestCardEngine();
const memChestEngine = new ChestEngine({ budgetLedger: memBudgetLedger, questCardEngine: memQuestCardEngine });
const memPredictionEngine = new PredictionEngine({ budgetLedger: memBudgetLedger, questCardEngine: memQuestCardEngine });
const memProgressionEngine = new ProgressionEngine();
const memV17RewardEngine = new V17RewardEngine();
const memIdentityStore = new MemoryIdentityStore();
const memWalletSessions = new WalletSessions();
const memBroadcastLog = new MemoryBroadcastLog();
// 按 `${apiBase}:${rcAddr}` 分桶存储链上缓存，防止同 isolate 多环境配置串数据
const memChainCacheByTarget = new Map();
// 钱包链上持仓 10 秒短缓存 + 并发去重（显式 ?fresh=1 或 no-store 时绕过，保障签名前永远读最新链上状态）
const USER_PORTFOLIO_CACHE_TTL_SEC = 10;
const USER_PORTFOLIO_CACHE_MAX = 500;
const memUserPortfolioCache = new Map();
const memUserPortfolioInflight = new Map();

function buildBroadcaster(env, { socialStore, identityStore, hasD1, beforeSend }) {
  return new TelegramBroadcaster({
    enabled: env.A9_BROADCAST_ENABLED === '1',
    botToken: env.A9_BOT_TOKEN || '',
    botHandle: env.A9_TG_BOT_HANDLE || 'A9_TonBot',
    publicOrigin: env.A9_PUBLIC_ORIGIN || '',
    apiOrigin: env.A9_API_ORIGIN || env.A9_PUBLIC_ORIGIN || '',
    officialChannelId: env.A9_OFFICIAL_CHANNEL_ID || '',
    whaleMinGram: env.A9_BROADCAST_WHALE_MIN_GRAM || '50',
    socialStore,
    identityStore,
    dedupLog: hasD1 ? new D1BroadcastLog({ db: env.DB }) : memBroadcastLog,
    fetchImpl: beforeSend && (async (...args) => {
      await beforeSend();
      return globalThis.fetch(...args);
    }),
  });
}

const CANDIDATE_REQUIRED_VARS = [
  'A9_JETTON_MASTER_ADDRESS',
  'A9_ROUND_CONTROLLER_ADDRESS',
  'A9_PRESALE_HOT_WALLET_ADDRESS',
  'A9_PUBLIC_ORIGIN',
  'A9_TON_PROOF_DOMAINS',
  'A9_ALLOWED_ORIGINS',
];

const CANDIDATE_REQUIRED_TIMING_VARS = [
  'A9_STAKE_SECONDS',
  'A9_EARLY_WINDOW_SECONDS',
  'A9_OBS_SECONDS',
  'A9_ABORT_TIMEOUT_SECONDS',
  'A9_VESTING_SECONDS',
];

export function validateCandidateEnv(env = {}) {
  // 灰度白名单语法校验：非空非法条目属于部署配置错误，必须在入口直接拦截（fail-closed）。
  // 空白名单是合法配置（表示暂不放行任何写操作），因此这里只校验条目可解析性。
  const allowlistCheck = validatePilotAllowlistConfig(env);
  if (!allowlistCheck.ok) {
    return { ok: false, missing: [`${PILOT_ALLOWLIST_VAR}:invalid_entry@${allowlistCheck.invalid.join(',')}`], code: allowlistCheck.code };
  }
  // 预言奖池与首败配置合法性校验：明确区分缺省与非法值，非法配置 fail-closed
  try {
    resolvePredictionConfig(env);
  } catch (e) {
    if (e instanceof PredictionConfigError) {
      return { ok: false, missing: [e.message], code: e.code || 'BAD_PREDICTION_CONFIG' };
    }
    throw e;
  }
  // P1-3 双热钱包强制隔离校验：只要两项同时配置，严禁归一化后指向同一钱包地址
  const promoHot = String(env.A9_PROMO_HOT_WALLET_ADDRESS || '').trim();
  const presaleHot = String(env.A9_PRESALE_HOT_WALLET_ADDRESS || '').trim();
  if (promoHot && presaleHot && addressKey(promoHot) === addressKey(presaleHot)) {
    return {
      ok: false,
      missing: ['A9_PRESALE_HOT_WALLET_ADDRESS!=A9_PROMO_HOT_WALLET_ADDRESS'],
      code: 'HOT_WALLET_ISOLATION_VIOLATION',
    };
  }
  const envName = String(env.A9_ENVIRONMENT || '').trim().toLowerCase();
  const netName = String(env.A9_NETWORK || '').trim().toLowerCase();
  const rawProtoVer = String(env.A9_PROTOCOL_VERSION || '').trim().toLowerCase();
  const protoVer = rawProtoVer || 'v17';
  const isProduction = envName === 'production' || netName === 'mainnet';
  if (isProduction) {
    const missing = [];
    // 生产环境严禁无 D1 绑定时静默退回内存 Store
    if (!env.DB) missing.push('DB');
    // 主网/生产默认按 v17/v16 强检全部关键合约与域名白名单，防漏配 A9_PROTOCOL_VERSION 绕过门禁
    if (protoVer === 'v17' || protoVer === 'v16') {
      for (const key of CANDIDATE_REQUIRED_VARS) {
        if (!String(env[key] || '').trim()) missing.push(key);
      }
    }
    // 若开启兑换/购箱写入口，必须具备独立预售热钱包与域名白名单
    if (env.A9_PRESALE_OPEN === '1') {
      if (!String(env.A9_PRESALE_HOT_WALLET_ADDRESS || '').trim() && !missing.includes('A9_PRESALE_HOT_WALLET_ADDRESS')) {
        missing.push('A9_PRESALE_HOT_WALLET_ADDRESS');
      }

      if (!String(env.A9_PUBLIC_ORIGIN || '').trim() && !String(env.A9_TON_PROOF_DOMAINS || '').trim()) {
        missing.push('A9_PUBLIC_ORIGIN|A9_TON_PROOF_DOMAINS');
      }
    }
    // 若开启任一冲关卡资金通道，必须显式配置团队钱包与 TonCenter（fail-closed）
    const anyCardFundOpen = env.A9_CARD_MARKET_ENABLED === '1' || env.A9_CARD_FUSE_ENABLED === '1' || env.A9_CARD_OFFICIAL_CAP_ENABLED === '1' || env.A9_CARD_STAKE_ENABLED === '1';
    if (anyCardFundOpen) {
      if (!String(env.A9_TEAM_WALLET_ADDRESS || '').trim()) missing.push('A9_TEAM_WALLET_ADDRESS');
      if (!String(env.TONCENTER_API_BASE || '').trim()) missing.push('TONCENTER_API_BASE');

    }
    if (missing.length) {
      return { ok: false, missing, code: 'PRODUCTION_CONFIG_INCOMPLETE' };
    }
    // 主网/生产环境额外强检所有已配置合约/热钱包地址为 Basechain(workchain=0) 非 testOnly，且禁止指向 testnet TonCenter
    const invalid = [];
    for (const addrKey of [
      'A9_JETTON_MASTER_ADDRESS',
      'A9_ROUND_CONTROLLER_ADDRESS',
      'A9_PROMO_HOT_WALLET_ADDRESS',
      'A9_PRESALE_HOT_WALLET_ADDRESS',
      'A9_TEAM_WALLET_ADDRESS',
    ]) {
      const val = String(env[addrKey] || '').trim();
      if (!val) continue;
      const parsed = parseTonAddress(val);
      if (!parsed || parsed.workchain !== 0 || (netName === 'mainnet' && parsed.testOnly === true)) {
        invalid.push(`${addrKey}:invalid_mainnet_basechain`);
      }
    }
    if (netName === 'mainnet') {
      for (const rpcKey of ['TONCENTER_API_BASE', 'TONCENTER_V3_API_BASE']) {
        const rpc = String(env[rpcKey] || '').trim().toLowerCase();
        if (rpc && rpc.includes('testnet.toncenter.com')) {
          invalid.push(`${rpcKey}:testnet_endpoint_on_mainnet`);
        }
      }
    }
    if (invalid.length) {
      return { ok: false, missing: invalid, code: 'PRODUCTION_CONFIG_INVALID' };
    }
    return { ok: true, missing: [], code: null };
  }
  const isCandidate = envName === 'candidate' || rawProtoVer === 'v17' || rawProtoVer === 'v16';
  if (isCandidate) {
    const missing = [];
    if (!env.DB) missing.push('DB');
    for (const key of CANDIDATE_REQUIRED_VARS) {
      if (!String(env[key] || '').trim()) missing.push(key);
    }
    // 独立候选环境必须显式配置全部 5 项时序参数，杜绝漏配后静默回退主网默认值（86400/21600/43200/604800/1209600）
    if (envName === 'candidate') {
      const parsedTiming = {};
      for (const key of CANDIDATE_REQUIRED_TIMING_VARS) {
        const raw = String(env[key] ?? '').trim();
        const num = Number(raw);
        if (!raw || !Number.isInteger(num) || num <= 0) {
          missing.push(key);
        } else {
          parsedTiming[key] = num;
        }
      }
      if (
        parsedTiming.A9_STAKE_SECONDS &&
        parsedTiming.A9_EARLY_WINDOW_SECONDS &&
        parsedTiming.A9_EARLY_WINDOW_SECONDS > parsedTiming.A9_STAKE_SECONDS
      ) {
        missing.push('A9_EARLY_WINDOW_SECONDS<=A9_STAKE_SECONDS');
      }
      if (parsedTiming.A9_OBS_SECONDS && parsedTiming.A9_OBS_SECONDS % 12 !== 0) {
        missing.push('A9_OBS_SECONDS%12==0');
      }
    }
    // 独立候选环境不得静默回落到正式 Bot 句柄：句柄为空或等于正式句柄时失败关闭，
    // 否则候选的 Bot 回复按钮、深链与播报会以 @A9_TonBot 生成链接。
    if (envName === 'candidate') {
      const candidateHandle = String(env.A9_TG_BOT_HANDLE || '').trim().replace(/^@+/, '').toLowerCase();
      if (!candidateHandle) missing.push('A9_TG_BOT_HANDLE');
      // 归一化后大小写不敏感：a9_tonbot / A9_TONBOT / @A9_TonBot 都视为正式句柄
      else if (candidateHandle === 'a9_tonbot') missing.push('A9_TG_BOT_HANDLE!=A9_TonBot');
    }
    return { ok: missing.length === 0, missing, code: 'CANDIDATE_CONFIG_INCOMPLETE' };
  }
  return { ok: true, missing: [], code: null };
}

export const validateDeployEnv = validateCandidateEnv;

// Per-isolate lightweight sliding-window rate limiter for D1 write endpoints & OG image misses.
// 双层抗饱和设计：
// 1) 精确 IP 桶受全局上限（8,000）与单路由配额（2,000）双重保护，严禁淘汰活跃高频/已封禁桶（防键轮换洗白）；
// 2) 当单路由或全局精确桶满且无法回收低频桶时，新客户端优雅落入该路由专属 64 槽稳定哈希分片兜底桶，
//    不误杀正常新客户端，同时保持有界内存与总配额上限。
const RATE_LIMIT_BUCKETS = new Map();
const RATE_LIMIT_ROUTE_COUNTS = new Map();
const RATE_LIMIT_OVERFLOW_BUCKETS = new Map();
const RATE_LIMIT_MAX_BUCKETS = 8000;
const RATE_LIMIT_MAX_PER_ROUTE = 2000;
const RATE_LIMIT_OVERFLOW_SHARDS = 64;
const RATE_LIMIT_RULES = Object.freeze([
  { method: 'POST', prefix: '/api/auth/ton-proof/payload', limit: 20, windowSec: 60 },
  { method: 'POST', prefix: '/api/auth/ton-proof/verify', limit: 20, windowSec: 60 },
  { method: 'POST', prefix: '/api/me/notifications', limit: 30, windowSec: 60 },
  { method: 'POST', prefix: '/api/telegram/webhook', limit: 2000, windowSec: 60 },
  { method: 'POST', prefix: '/api/admin/', limit: 60, windowSec: 60 },
  { method: 'GET', prefix: '/api/admin/', limit: 60, windowSec: 60 },
  { method: 'POST', prefix: '/api/warmup/register', limit: 30, windowSec: 60 },
  { method: 'POST', prefix: '/api/warmup/cancel', limit: 30, windowSec: 60 },
  { method: 'POST', prefix: '/api/warmup/rewards/', limit: 20, windowSec: 60 },
  { method: 'GET', prefix: '/api/warmup/rewards', limit: 60, windowSec: 60 },
  { method: 'POST', prefix: '/api/prediction/bet', limit: 30, windowSec: 60 },
  { method: 'POST', prefix: '/api/prediction/activate', limit: 20, windowSec: 60 },
  { method: 'POST', prefix: '/api/presale/intent', limit: 20, windowSec: 60 },
  { method: 'POST', prefix: '/api/presale/orders/', limit: 20, windowSec: 60 },
  { method: 'POST', prefix: '/api/promo/intent', limit: 20, windowSec: 60 },
  { method: 'POST', prefix: '/api/team/bind-tg', limit: 20, windowSec: 60 },
  { method: 'POST', prefix: '/api/team/verify-tg', limit: 20, windowSec: 60 },
  { method: 'POST', prefix: '/api/team/join', limit: 30, windowSec: 60 },
  { method: 'POST', prefix: '/api/progression/claim', limit: 30, windowSec: 60 },
  { method: 'POST', prefix: '/api/referral/attribution', limit: 30, windowSec: 60 },
  { method: 'GET', prefix: '/api/chests/me', limit: 60, windowSec: 60 },
  { method: 'POST', prefix: '/api/chests/starter', limit: 30, windowSec: 60 },
  { method: 'POST', prefix: '/api/chests/open-all', limit: 10, windowSec: 60 },
  { method: 'POST', prefix: '/api/chests/', limit: 30, windowSec: 60 },
  { method: 'GET', prefix: '/api/cards/chain-activity', limit: 10, windowSec: 60 },
  { method: 'GET', prefix: '/api/cards/activity', limit: 30, windowSec: 60 },
  { method: 'GET', prefix: '/api/cards/', limit: 60, windowSec: 60 },
  { method: 'POST', prefix: '/api/cards/', limit: 30, windowSec: 60 },
  { method: 'GET', prefix: '/api/market/', limit: 60, windowSec: 60 },
  { method: 'POST', prefix: '/api/market/', limit: 30, windowSec: 60 },
  { method: 'PATCH', prefix: '/api/market/', limit: 30, windowSec: 60 },
  { method: 'DELETE', prefix: '/api/market/', limit: 30, windowSec: 60 },
  { method: 'GET', prefix: '/api/v17/', limit: 60, windowSec: 60 },
  { method: 'GET', prefix: '/api/user/', limit: 30, windowSec: 60 },
  { method: 'GET', prefix: '/c/img/', limit: 60, windowSec: 60 },
]);

function extractClientIp(request, env = {}) {
  return resolveClientIp(request?.headers, env);
}

export async function checkEdgeRateLimitAsync(method, pathname, clientIp, nowSec, env = {}, request = null) {
  const group = classifyRateLimitRoute(method, pathname);
  const rule = RATE_LIMIT_GROUPS[group] || RATE_LIMIT_GROUPS.general;
  const args = { key: `${group}:${clientIp}`, group, limit: rule.limit, windowSec: rule.windowSec, nowSec };
  // 生产/候选环境：若要求共享限流，则从 D1 绑定创建共享适配器并绑定同一额度。
  // A9_RATE_LIMIT_ADAPTER 若被显式注入优先；否则在 A9_SHARED_RATE_LIMIT_D1=1 时用 DB 构建。
  const strictShared = isStrictDeployEnv(env) && env.A9_SHARED_RATE_LIMIT_D1 === '1';
  const required = strictShared || env.A9_REQUIRE_SHARED_RATE_LIMIT === '1';
  let adapter = env.A9_RATE_LIMIT_ADAPTER;
  if (!adapter && strictShared && env.DB) adapter = createD1RateLimitAdapter(env.DB);
  const critical = ['funds', 'tonProof', 'admin', 'webhook'].includes(group);
  if (adapter && typeof adapter.check === 'function') {
    try {
      const shared = await adapter.check(args);
      if (shared) return shared;
    } catch (e) {
      // 共享后端不可用：关键入口 fail-closed，绝不静默退回单实例内存桶（否则多实例额度翻倍）。
      if (required && critical) {
        return { allowed: false, retryAfter: 30, reason: 'RATE_LIMIT_BACKEND_UNAVAILABLE', shared: false };
      }
      // 本地/测试环境或非关键组允许退回内存桶。
      return checkEdgeRateLimit(method, pathname, clientIp, nowSec, env);
    }
  }
  // 强制要求共享限流但无可用适配器：关键入口 fail-closed，general 组保持可访问避免整站不可用。
  if (required && critical && !adapter) {
    return { allowed: false, retryAfter: 30, reason: 'SHARED_RATE_LIMIT_REQUIRED', shared: false };
  }
  return checkEdgeRateLimit(method, pathname, clientIp, nowSec, env);
}

function fnv1aShard(input, shards) {
  let h = 2166136261;
  const str = String(input || '');
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % shards;
}

function deleteExactBucket(key, routeKey) {
  if (!RATE_LIMIT_BUCKETS.delete(key)) return false;
  const prev = RATE_LIMIT_ROUTE_COUNTS.get(routeKey) || 0;
  if (prev <= 1) RATE_LIMIT_ROUTE_COUNTS.delete(routeKey);
  else RATE_LIMIT_ROUTE_COUNTS.set(routeKey, prev - 1);
  return true;
}

function pruneExactBuckets(nowSec, targetRouteKey) {
  // 1) 先清理全部已过期精确桶与过期分片桶
  for (const [k, rec] of RATE_LIMIT_BUCKETS) {
    if (rec.resetAt <= nowSec) deleteExactBucket(k, rec.routeKey);
  }
  for (const [k, rec] of RATE_LIMIT_OVERFLOW_BUCKETS) {
    if (rec.resetAt <= nowSec) RATE_LIMIT_OVERFLOW_BUCKETS.delete(k);
  }
  const routeFull = () => (RATE_LIMIT_ROUTE_COUNTS.get(targetRouteKey) || 0) >= RATE_LIMIT_MAX_PER_ROUTE;
  const globalFull = () => RATE_LIMIT_BUCKETS.size >= RATE_LIMIT_MAX_BUCKETS;
  if (!routeFull() && !globalFull()) return;

  // 2) 若仍触顶，仅淘汰一次性低频桶（count <= 1），绝不淘汰活跃/已封禁桶（防止攻击者借轮换 IP 洗白额度）
  let evicted = 0;
  for (const [k, rec] of RATE_LIMIT_BUCKETS) {
    if (rec.count > 1) continue;
    if (routeFull() && !globalFull() && rec.routeKey !== targetRouteKey) continue;
    deleteExactBucket(k, rec.routeKey);
    evicted += 1;
    if (!routeFull() && !globalFull() && evicted >= 64) break;
  }
}

export function checkEdgeRateLimit(method, pathname, clientIp, nowSec, env = {}) {
  if (env.A9_RATE_LIMIT_DISABLED === '1') return { allowed: true };
  const rule = RATE_LIMIT_RULES.find((r) => r.method === method && (r.prefix.endsWith('/') ? pathname.startsWith(r.prefix) : pathname === r.prefix));
  if (!rule) return { allowed: true };
  const routeKey = `${rule.method}:${rule.prefix}`;
  const key = `${routeKey}:${clientIp}`;
  const known = RATE_LIMIT_BUCKETS.get(key);

  if (!known) {
    const routeCount = RATE_LIMIT_ROUTE_COUNTS.get(routeKey) || 0;
    if (routeCount >= RATE_LIMIT_MAX_PER_ROUTE || RATE_LIMIT_BUCKETS.size >= RATE_LIMIT_MAX_BUCKETS) {
      pruneExactBuckets(nowSec, routeKey);
    }
    const stillRouteFull = (RATE_LIMIT_ROUTE_COUNTS.get(routeKey) || 0) >= RATE_LIMIT_MAX_PER_ROUTE;
    const stillGlobalFull = RATE_LIMIT_BUCKETS.size >= RATE_LIMIT_MAX_BUCKETS;
    if (stillRouteFull || stillGlobalFull) {
      // 优雅降级到该路由专属 64 槽哈希分片兜底桶：新客户端不被全站拒服，已有高频/封禁精确桶亦绝不被挤出
      const shard = fnv1aShard(clientIp, RATE_LIMIT_OVERFLOW_SHARDS);
      const shardKey = `__overflow__:${routeKey}:${shard}`;
      const curShard = RATE_LIMIT_OVERFLOW_BUCKETS.get(shardKey);
      if (!curShard || curShard.resetAt <= nowSec) {
        RATE_LIMIT_OVERFLOW_BUCKETS.set(shardKey, { count: 1, resetAt: nowSec + rule.windowSec });
        return { allowed: true, overflowShard: true };
      }
      if (curShard.count >= rule.limit) {
        return { allowed: false, retryAfter: Math.max(1, curShard.resetAt - nowSec), reason: 'LIMIT_REACHED', overflowShard: true };
      }
      curShard.count += 1;
      return { allowed: true, overflowShard: true };
    }
    RATE_LIMIT_BUCKETS.set(key, { count: 1, resetAt: nowSec + rule.windowSec, routeKey });
    RATE_LIMIT_ROUTE_COUNTS.set(routeKey, (RATE_LIMIT_ROUTE_COUNTS.get(routeKey) || 0) + 1);
    return { allowed: true };
  }

  if (known.resetAt <= nowSec) {
    known.count = 1;
    known.resetAt = nowSec + rule.windowSec;
    return { allowed: true };
  }
  if (known.count >= rule.limit) {
    return { allowed: false, retryAfter: Math.max(1, known.resetAt - nowSec), reason: 'LIMIT_REACHED' };
  }
  known.count += 1;
  return { allowed: true };
}

/** 测试与运维自检用：清空进程内限流桶（isolate 局部状态）。 */
export function resetEdgeRateLimitBuckets() {
  RATE_LIMIT_BUCKETS.clear();
  RATE_LIMIT_ROUTE_COUNTS.clear();
  RATE_LIMIT_OVERFLOW_BUCKETS.clear();
}

/** 当前 isolate 内活跃精确桶数量，用于验证容量上限行为。 */
export function edgeRateLimitBucketCount() {
  return RATE_LIMIT_BUCKETS.size;
}

/** 当前 isolate 内溢出哈希分片桶数量，用于验证有界内存保护。 */
export function edgeRateLimitOverflowCount() {
  return RATE_LIMIT_OVERFLOW_BUCKETS.size;
}

export default {
  async fetch(request, env = {}, ctx = null) {
    const corsOrigin = resolveCorsOrigin(request, env);
    const url = new URL(request.url);
    // 边缘层 403/429/503 拦截改走结构化无阻塞日志，禁止在未鉴权异常路径同步写 D1 造成写放大
    const logEdgeReject = (action, statusCode, detail = null) => {
      try {
        console.warn(JSON.stringify({
          level: 'warn',
          source: 'a9mini-edge',
          action,
          path: url.pathname,
          method: request.method,
          statusCode,
          clientIp: clientIpFromHeaders(request.headers),
          detail,
        }));
      } catch {}
    };
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders('application/json; charset=utf-8', {}, corsOrigin) });
    }
    if (!['GET', 'HEAD'].includes(request.method) && url.pathname.startsWith('/api/') &&
        !url.pathname.startsWith('/api/admin/') && url.pathname !== '/api/telegram/webhook' && !corsOrigin) {
      logEdgeReject('edge.origin_forbidden', 403, { code: 'ORIGIN_FORBIDDEN' });
      return new Response(JSON.stringify({ ok: false, error: { code: 'ORIGIN_FORBIDDEN', message: 'request origin is not allowed' } }),
        { status: 403, headers: corsHeaders(undefined, { 'cache-control': 'no-store' }, corsOrigin) });
    }
    const candCheck = validateDeployEnv(env);
    if (!candCheck.ok) {
      logEdgeReject('edge.config_rejected', 503, { code: candCheck.code || 'CANDIDATE_CONFIG_INCOMPLETE' });
      return new Response(
        JSON.stringify({
          ok: false,
          error: {
            code: candCheck.code || 'CANDIDATE_CONFIG_INCOMPLETE',
            message: `Deployment environment missing required bindings/config: ${candCheck.missing.join(', ')}`,
            missing: candCheck.missing,
          },
        }),
        { status: 503, headers: corsHeaders('application/json; charset=utf-8', {}, corsOrigin) },
      );
    }
    const nowSecPre = Math.floor(Date.now() / 1000);
    const isOgImg = request.method === 'GET' && url.pathname.startsWith('/c/img/');
    const edgeCache = isOgImg && typeof caches !== 'undefined' && caches?.default ? caches.default : null;
    const edgeCacheKey = edgeCache ? new Request(buildNormalizedOgCacheUrl(url), { method: 'GET' }) : null;
    if (edgeCache && edgeCacheKey) {
      try {
        const cachedResp = await edgeCache.match(edgeCacheKey);
        if (cachedResp) return cachedResp;
      } catch {
        // Ignore cache read failures and fall through to origin render
      }
    }
    const rl = await checkEdgeRateLimitAsync(request.method, url.pathname, extractClientIp(request, env), nowSecPre, env, request);
    if (!rl.allowed) {
      logEdgeReject('edge.rate_limited', 429, { code: 'RATE_LIMITED', retryAfter: rl.retryAfter, reason: rl.reason || null });
      return new Response(
        JSON.stringify({
          ok: false,
          error: { code: 'RATE_LIMITED', message: 'too many requests, please retry shortly' },
          ts: Date.now(),
        }),
        { status: 429, headers: corsHeaders('application/json; charset=utf-8', { 'retry-after': String(rl.retryAfter) }, corsOrigin) },
      );
    }
    const query = Object.fromEntries(url.searchParams.entries());
    const headers = Object.fromEntries(request.headers.entries());
    let body = null;
    if (['POST', 'PATCH', 'DELETE'].includes(request.method)) {
      const declared = Number(request.headers.get('content-length') || 0);
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        return new Response(JSON.stringify({ ok: false, error: { code: 'PAYLOAD_TOO_LARGE', message: 'request body exceeds the size limit' }, ts: Date.now() }),
          { status: 413, headers: corsHeaders(undefined, { 'cache-control': 'no-store' }, corsOrigin) });
      }
      const reader = request.body?.getReader();
      const decoder = new TextDecoder('utf-8', { fatal: true });
      const parts = [];
      let bytes = 0;
      try {
        if (reader) {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            bytes += chunk.value.byteLength;
            if (bytes > MAX_BODY_BYTES) {
              reader.cancel().catch(() => {});
              return new Response(JSON.stringify({ ok: false, error: { code: 'PAYLOAD_TOO_LARGE', message: 'request body exceeds the size limit' }, ts: Date.now() }),
                { status: 413, headers: corsHeaders(undefined, { 'cache-control': 'no-store' }, corsOrigin) });
            }
            parts.push(decoder.decode(chunk.value, { stream: true }));
          }
        }
        parts.push(decoder.decode());
        const raw = parts.join('');
        body = raw ? JSON.parse(raw) : {};
      } catch {
        return new Response(JSON.stringify({ ok: false, error: { code: 'INVALID_JSON', message: 'request body must be valid UTF-8 JSON' }, ts: Date.now() }),
          { status: 400, headers: corsHeaders(undefined, { 'cache-control': 'no-store' }, corsOrigin) });
      } finally {
        reader?.releaseLock();
      }
    }

    const tc = env.TONCENTER_API_BASE
      ? new TonCenterClient({
          apiBase: env.TONCENTER_API_BASE,
          v3ApiBase: env.TONCENTER_V3_API_BASE || null,
          apiKey: env.TONCENTER_API_KEY || '',
          testnet: String(env.A9_NETWORK || '').trim().toLowerCase() === 'testnet',
        })
      : null;

    const rcAddr = env.A9_ROUND_CONTROLLER_ADDRESS || null;
    const jmAddr = env.A9_JETTON_MASTER_ADDRESS || null;
    const hasD1 = Boolean(env.DB);
    const nowSec = Math.floor(Date.now() / 1000);

    // 无链上数据源时不伪造剩余奖池或轮次（P0-G）。
    let ps = { dataAvailable: false, currentRoundId: null, successCount: null, poolRemainingRaw: null, carryRaw: null, teamPoolRemainingRaw: null, teamCarryRaw: null };
    let rounds = [];
    let chainError = false;

    if (tc && rcAddr && routeNeedsChainState(url.pathname, request, body, env)) {
      const cacheKey = `${env.TONCENTER_API_BASE || ''}:${rcAddr}`;
      const cached = memChainCacheByTarget.get(cacheKey) || null;
      const memFresh = cached?.ps && (nowSec - cached.fetchedAt) <= CHAIN_CACHE_TTL_SEC;
      if (memFresh) {
        ps = cached.ps;
        rounds = cached.rounds;
      } else {
        const d1Rounds = hasD1 ? await readCachedRoundsFromD1(env.DB, nowSec) : null;
        try {
          const jmState = jmAddr ? await tc.fetchJettonMasterState(jmAddr).catch(() => null) : null;
          ps = {
            dataAvailable: true,
            ...(await tc.fetchProtocolState(rcAddr)),
            syncedAt: nowSec * 1000,
            adminRenounced: typeof jmState?.adminRenounced === 'boolean' ? jmState.adminRenounced : null,
          };
          if (d1Rounds && d1Rounds.length && d1Rounds[d1Rounds.length - 1].roundId === ps.currentRoundId) {
            rounds = d1Rounds;
          } else if (ps.currentRoundId > 0) {
            const startId = Math.max(1, ps.currentRoundId - 5);
            const candlesByRound = hasD1 ? await readCandlesFromD1(env.DB, startId) : new Map();
            const fetched = [];
            for (let rId = startId; rId <= ps.currentRoundId; rId += 1) {
              const rd = await tc.fetchRound(rcAddr, rId);
              const existingCandles =
                candlesByRound.get(rId) ||
                d1Rounds?.find((x) => x.roundId === rId)?.candles ||
                [];
              fetched.push({ roundId: rId, round: rd, candles: existingCandles });
            }
            rounds = fetched;
            if (hasD1) await writeRoundsCacheToD1(env.DB, rounds, nowSec);
          }
          if (url.pathname === '/api/admin/prediction/settle') {
            const targetRid = Number(body?.roundId || 0);
            if (Number.isInteger(targetRid) && targetRid >= 1 && targetRid <= Number(ps.currentRoundId || 0) && !rounds.some((r) => r.roundId === targetRid)) {
              const extraRd = await tc.fetchRound(rcAddr, targetRid);
              rounds = [...rounds, { roundId: targetRid, round: extraRd, candles: [] }];
            }
          }
          memChainCacheByTarget.set(cacheKey, { fetchedAt: nowSec, ps, rounds });
        } catch {
          chainError = true;
          // 仅允许在最大容忍窗口（60s）内短时降级读缓存，超时后绝不拿陈旧快照冒充实时状态
          if (cached?.ps && (nowSec - cached.fetchedAt) <= CHAIN_CACHE_STALE_MAX_SEC) {
            ps = cached.ps;
            rounds = cached.rounds;
          } else {
            ps = { dataAvailable: false, currentRoundId: null, successCount: null, poolRemainingRaw: null, carryRaw: null, teamPoolRemainingRaw: null, teamCarryRaw: null };
          }
        }
      }
    }

    const stateStore = {
      getTiming: () => ({
        stakeDurationSeconds: Number(env.A9_STAKE_SECONDS || 86400),
        observationSeconds: Number(env.A9_OBS_SECONDS || 43200),
        vestingSeconds: Number(env.A9_VESTING_SECONDS || 1209600),
        earlyWindowSeconds: Number(env.A9_EARLY_WINDOW_SECONDS || 21600),
        abortTimeoutSeconds: Number(env.A9_ABORT_TIMEOUT_SECONDS || 604800),
      }),
      getProtocolState: () => ps,
      listRounds: () => rounds,
      getRound: (id) => rounds.find((r) => r.roundId === Number(id)) || null,
    };

    const budgetLedger = hasD1 ? new D1PromoBudgetLedger({ db: env.DB }) : memBudgetLedger;
    // 推广热钱包已下线，但保留历史余额、订单与对账记录的鉴权只读查询（即使未配置 A9_PROMO_HOT_WALLET_ADDRESS 也不返回 503）
    const promoEngine = hasD1
      ? new D1PromoStore({
          db: env.DB,
          hotWalletAddress: env.A9_PROMO_HOT_WALLET_ADDRESS || 'RETIRED_PROMO_HOT_WALLET',
          userFeeNano: env.A9_PROMO_USER_FEE_NANO || '60000000',
          transferGasNano: env.A9_PROMO_TRANSFER_GAS_NANO || '50000000',
        })
      : (env.A9_PROMO_HOT_WALLET_ADDRESS
          ? new PromoHotWalletEngine({
              hotWalletAddress: env.A9_PROMO_HOT_WALLET_ADDRESS,
              userFeeNano: env.A9_PROMO_USER_FEE_NANO || '60000000',
              transferGasNano: env.A9_PROMO_TRANSFER_GAS_NANO || '50000000',
            })
          : null);
    const onWalletRebound = !hasD1 && promoEngine
      ? ({ fromWalletAddress, toWalletAddress, nowSec: rebindNow }) => promoEngine.mergeBalance(fromWalletAddress, toWalletAddress, rebindNow)
      : null;
    const canPromoteRebind = promoEngine && typeof promoEngine.hasPendingClaim === 'function'
      ? async ({ fromWalletAddress, nowSec: rebindNow }) => !(await promoEngine.hasPendingClaim(fromWalletAddress, rebindNow))
      : null;
    const identityStore = hasD1
      ? new D1IdentityStore({ db: env.DB, promoEngine, canPromoteRebind, strictAtomicRebind: true })
      : memIdentityStore;
    if (!hasD1) {
      if (onWalletRebound) identityStore.onWalletRebound = onWalletRebound;
      if (canPromoteRebind) identityStore.canPromoteRebind = canPromoteRebind;
    }
    const socialStore = hasD1 ? new D1SocialStore({ db: env.DB }) : memSocialStore;
    // 阶段 5 硬闭环：实盘/测试网环境强制链上实单核验，绑定独立 A9 JettonMaster；
    // 本地单测（默认无 TONCENTER_API_BASE / 非 production|candidate）保持 Memory 兼容默认关闭。
    const requireOnchainVerification = env.A9_ENVIRONMENT === 'production'
      || env.A9_ENVIRONMENT === 'candidate'
      || Boolean(env.TONCENTER_API_BASE && env.A9_JETTON_MASTER_ADDRESS);
    const onchainTransferVerifier = (tc && jmAddr)
      ? (args) => tc.verifyA9JettonTransfers({ ...args, jettonMasterAddress: jmAddr })
      : null;
    // 严格部署环境（production/candidate/mainnet）禁止静默回落到默认主网团队钱包地址
    const configuredTeamWallet = String(env.A9_TEAM_WALLET_ADDRESS || '').trim() || (isStrictDeployEnv(env) ? null : undefined);
    const questCardEngineOpts = {
      teamWalletAddress: configuredTeamWallet,
      onchainTransferVerifier,
      noPaymentVerifier: tc ? ({ stake = false, ...args }) => tc.verifyMarketNoPayment({ ...args,
        jettonMasterAddress: jmAddr, ...(stake && { paymentRecipients: [rcAddr] }),
      }, env.DB) : null,
      stakeDepositVerifier: tc && rcAddr && jmAddr ? (intent) => tc.verifyQuestCardStake(rcAddr, intent, jmAddr, env.DB) : null,
      requireOnchainVerification,
    };
    const questCardEngine = hasD1
      ? new D1QuestCardEngine({ db: env.DB, ...questCardEngineOpts })
      : (requireOnchainVerification
        // 实盘/测试网即使意外缺少 D1，也不能回退到默认关闭核验的内存引擎。
        ? new QuestCardEngine(questCardEngineOpts)
        : memQuestCardEngine);
    const predCfg = resolvePredictionConfig(env);
    const predOpts = {
      defaultPoolA9Raw: predCfg.defaultPoolA9RawStr,
      firstLossBonusRaw: predCfg.firstLossBonusRaw,
      firstLossCapRaw: predCfg.firstLossCapRaw,
      budgetLedger,
      questCardEngine,
    };
    const predictionEngine = hasD1 ? new D1PredictionEngine({ db: env.DB, ...predOpts }) : memPredictionEngine;
    const progressionEngine = hasD1 ? new D1ProgressionEngine({ db: env.DB }) : memProgressionEngine;
    const chestEngine = hasD1 ? new D1ChestEngine({ db: env.DB, budgetLedger, questCardEngine }) : memChestEngine;
    const v17RewardEngine = hasD1 ? new D1V17RewardEngine({ db: env.DB }) : memV17RewardEngine;
    const broadcaster = buildBroadcaster(env, { socialStore, identityStore, hasD1 });

    // 兑换业务必须显式配置独立热钱包，不再静默回退到推广热钱包；默认关闭，须显式设置 A9_PRESALE_OPEN=1 才开启。
    const presaleHotAddr = env.A9_PRESALE_HOT_WALLET_ADDRESS || null;
    const presaleOpts = {
      hotWalletAddress: presaleHotAddr,
      promoHotWalletAddress: env.A9_PROMO_HOT_WALLET_ADDRESS || null,
      network: env.A9_NETWORK || null,
      jettonMasterAddress: env.A9_JETTON_MASTER_ADDRESS || null,
      inventoryMaxStaleSec: Number(env.A9_RUNNER_HEARTBEAT_MAX_STALE_SEC || 120),
      requireInventorySnapshot: env.A9_REQUIRE_RUNNER_HEARTBEAT === '1',
      rateA9PerTon: BigInt(env.A9_PRESALE_RATE_A9_PER_TON || '2002'),
      minOrderTon: BigInt(env.A9_PRESALE_MIN_ORDER_TON || '5'),
      maxOrderTon: BigInt(env.A9_PRESALE_MAX_ORDER_TON || '500'),
      defaultQuotaTon: env.A9_PRESALE_DEFAULT_QUOTA_TON ? BigInt(env.A9_PRESALE_DEFAULT_QUOTA_TON) : null,
      open: env.A9_PRESALE_OPEN === '1',
      deliveryFeeNano: env.A9_PRESALE_DELIVERY_FEE_NANO || undefined,
      refundFeeNano: env.A9_PRESALE_REFUND_FEE_NANO || undefined,
      userFaultFeeNano: env.A9_PRESALE_USER_FAULT_FEE_NANO || null,
      promoEngine,
      socialStore,
      identityStore,
      chestEngine,
      budgetLedger,
      broadcaster,
      questCardEngine,
      getCurrentRoundMeta: () => {
        try {
          const state = stateStore?.getProtocolState?.() || {};
          const timing = stateStore?.getTiming?.() || {};
          const rId = Number(state.currentRoundId || 0);
          return {
            roundId: rId > 0 ? rId : null,
            inFirst6h: Boolean(state.inFirst6h ?? timing.inFirst6h ?? false),
          };
        } catch {
          return { roundId: null, inFirst6h: false };
        }
      },
    };
    const presaleEngine = presaleHotAddr
      ? (hasD1 ? new D1PresaleStore({ db: env.DB, ...presaleOpts }) : new PresaleHotWalletEngine(presaleOpts))
      : null;

    const readRunnerHeartbeats = hasD1
      ? async () => {
          try {
            const res = await env.DB
              .prepare('SELECT runner_id, role, network, last_seen_at, meta_json FROM runner_heartbeats ORDER BY last_seen_at DESC')
              .all();
            return (res?.results || []).map((r) => {
              let meta = null;
              if (r.meta_json) {
                try { meta = JSON.parse(String(r.meta_json)); } catch { meta = { status: 'invalid' }; }
              }
              return {
                runnerId: String(r.runner_id),
                role: String(r.role),
                network: String(r.network || ''),
                lastSeenAt: Number(r.last_seen_at || 0),
                meta,
              };
            });
          } catch {
            return [];
          }
        }
      : async () => [];

    const healthChecker = async ({ nowSec: checkNow }) => {
      const cacheKey = rcAddr ? `${env.TONCENTER_API_BASE || ''}:${rcAddr}` : null;
      const cached = cacheKey ? memChainCacheByTarget.get(cacheKey) : null;
      const cacheAgeSec = cached?.fetchedAt ? Math.max(0, checkNow - cached.fetchedAt) : null;
      let dbOk = !hasD1;
      let dbError = null;
      if (hasD1) {
        try {
          const row = await env.DB.prepare('SELECT 1 AS ok').first();
          dbOk = Number(row?.ok) === 1;
        } catch (e) {
          dbOk = false;
          dbError = e?.message || 'D1 health probe failed';
        }
      }
      const runnerHeartbeats = dbOk && hasD1 ? await readRunnerHeartbeats() : [];
      let pendingOrders = false;
      const missingMigrations = [];
      if (dbOk && hasD1) {
        try {
          pendingOrders = Boolean(await env.DB.prepare(`SELECT 1 AS hit FROM presale_orders
            WHERE status NOT IN ('COMPLETED','REFUNDED','EXPIRED','CANCELLED','DUST_IGNORED','PAYMENT_EXCEPTION','NEEDS_REVIEW') LIMIT 1`).first());
        } catch { dbOk = false; }
      }
      if (dbOk && hasD1) {
        try {
          const tableRows = await env.DB.prepare(`SELECT name FROM sqlite_master
            WHERE type = 'table' AND name IN ('auth_wallet_sessions','quest_card_batch_caps','quest_card_supply_anchors',
              'quest_card_supply_reservations','admin_sessions','admin_auth_failures','runner_leases',
              'cron_stage_leases','cron_stage_runs','hot_wallet_inventory_cursors','wallet_payment_intents',
              'rate_limit_counters','d1_migrations')`).all();
          const present = new Set((tableRows?.results || []).map((r) => String(r?.name || '')));
          if (!present.has('auth_wallet_sessions')) missingMigrations.push('MIGRATION_0026_MISSING');
          if (!present.has('quest_card_batch_caps') || !present.has('quest_card_supply_anchors')) {
            missingMigrations.push('MIGRATION_0031_MISSING');
          }
          if (!present.has('quest_card_supply_reservations')) missingMigrations.push('MIGRATION_0038_MISSING');
          if (!present.has('admin_sessions') || !present.has('admin_auth_failures')) missingMigrations.push('MIGRATION_0040_MISSING');
          if (!present.has('cron_stage_leases') || !present.has('cron_stage_runs')) missingMigrations.push('MIGRATION_0041_MISSING');
          if (!present.has('hot_wallet_inventory_cursors') || !present.has('wallet_payment_intents')) missingMigrations.push('MIGRATION_0042_MISSING');
          if (!present.has('rate_limit_counters')) missingMigrations.push('MIGRATION_0043_MISSING');
          const requiredColumns = [
            ['auth_wallet_sessions', 'purpose', '0039'],
            ['runner_leases', 'lease_epoch', '0041'],
            ['admin_audit_logs', 'operator_id', '0040'],
          ];
          for (const [table, column, version] of requiredColumns) {
            const rows = await env.DB.prepare(`PRAGMA table_info(${table})`).all();
            if (!(rows?.results || []).some((r) => String(r?.name || '') === column)) {
              missingMigrations.push(`MIGRATION_${version}_MISSING_COLUMN:${table}.${column}`);
            }
          }
          if (!present.has('d1_migrations')) {
            missingMigrations.push('MIGRATION_TRACKING_MISSING');
          } else {
            const m0032 = await env.DB.prepare(`SELECT 1 AS hit FROM d1_migrations
              WHERE name = '0032_reconcile_genesis_card_counts.sql' LIMIT 1`).first();
            if (!m0032) missingMigrations.push('MIGRATION_0032_MISSING');
            const latest = await env.DB.prepare(`SELECT name FROM d1_migrations ORDER BY name DESC LIMIT 1`).first();
            if (!latest?.name) missingMigrations.push('MIGRATION_TRACKING_EMPTY');
            else if (String(latest.name) !== '0043_shared_rate_limit_counters.sql'
              && env.A9_REQUIRE_LATEST_MIGRATION === '1') {
              missingMigrations.push('MIGRATION_LATEST_MISMATCH');
            }
          }
        } catch { dbOk = false; }
      }
      const readiness = buildReadiness({ env, ps, dbOk, dbBound: hasD1, heartbeats: runnerHeartbeats, pendingOrders, chainError, missingMigrations, nowSec: checkNow });
      return {
        ok: readiness.ready,
        ...readiness,
        db: { bound: hasD1, ok: dbOk, ...(dbError ? { error: dbError } : {}) },
        cacheAgeSec,
        runnerHeartbeats,
      };
    };

    const bypassUserCache = query.fresh === '1' || /no-store|no-cache/i.test(String(headers['cache-control'] || ''));
    const userReader = (tc && (jmAddr || rcAddr))
      ? (wallet, rangeOpts = {}) => {
          let roundIds = Array.isArray(rangeOpts?.roundIds) && rangeOpts.roundIds.length
            ? rangeOpts.roundIds
            : null;
          if (!roundIds) {
            const cur = Number(ps.currentRoundId || 0);
            if (cur > 0) {
              const startId = Math.max(1, cur - 7);
              roundIds = [];
              for (let id = startId; id <= cur; id += 1) roundIds.push(id);
            } else {
              roundIds = rounds.map((r) => r.roundId);
            }
          }
          const cacheKey = `${env.TONCENTER_API_BASE || ''}:${jmAddr || ''}:${rcAddr || ''}:${wallet}:${roundIds.join(',')}`;
          const bypass = bypassUserCache || rangeOpts?.fresh === true;
          if (!bypass) {
            const cached = memUserPortfolioCache.get(cacheKey);
            if (cached && (nowSec - cached.fetchedAt) <= USER_PORTFOLIO_CACHE_TTL_SEC) {
              return Promise.resolve(cached.data);
            }
            const inflight = memUserPortfolioInflight.get(cacheKey);
            if (inflight) return inflight;
          }
          const p = tc.fetchUserPortfolio(wallet, {
            jettonMasterAddress: jmAddr,
            roundControllerAddress: rcAddr,
            roundIds,
          }).then((res) => {
            if (res && res.onchainAvailable) {
              if (memUserPortfolioCache.size >= USER_PORTFOLIO_CACHE_MAX) {
                const oldest = memUserPortfolioCache.keys().next().value;
                if (oldest !== undefined) memUserPortfolioCache.delete(oldest);
              }
              memUserPortfolioCache.set(cacheKey, { fetchedAt: nowSec, data: res });
            }
            return res;
          }).finally(() => {
            if (memUserPortfolioInflight.get(cacheKey) === p) memUserPortfolioInflight.delete(cacheKey);
          });
          if (!bypass) memUserPortfolioInflight.set(cacheKey, p);
          return p;
        }
      : null;

    const candleWriter = hasD1
      ? async (roundId, candles) => {
          await writeCandlesToD1(env.DB, roundId, candles);
          if (rcAddr) {
            memChainCacheByTarget.delete(`${env.TONCENTER_API_BASE || ''}:${rcAddr}`);
          }
        }
      : null;

    const router = createApiRouter({
      env,
      stateStore,
      promoEngine,
      presaleEngine,
      socialStore,
      predictionEngine,
      progressionEngine,
      chestEngine,
      questCardEngine,
      budgetLedger,
      v17RewardEngine,
      rewardChainReader: tc && rcAddr && hasD1 ? createTonCenterV17ChainReader({ tonCenter: tc }) : null,
      userReader,
      identityStore,
      walletSessions: hasD1 ? undefined : memWalletSessions,
      publicKeyResolver: tc ? (addr) => tc.fetchWalletPublicKey(addr) : null,
      walletStateResolver: tc ? (addr) => tc.fetchWalletAccountState(addr) : null,
      supplyAnchorVerifier: tc ? (args) => tc.verifySupplyAnchorTx(args) : null,
      broadcaster,
      healthChecker,
      runnerHeartbeatReader: readRunnerHeartbeats,
      candleWriter,
    });
    const out = await router({ method: request.method, pathname: url.pathname, query, body, headers, origin: url.origin });

    if (out.rawBody !== undefined) {
      const extra = {};
      if (out.contentType?.startsWith('image/')) {
        extra['cache-control'] = 'public, max-age=60, s-maxage=60';
      }
      if (out.contentType?.startsWith('text/html') || out.contentType?.startsWith('image/svg+xml')) {
        extra['content-security-policy'] = "default-src 'none'; img-src 'self' data: https:; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'";
      }
      const resp = new Response(out.rawBody, {
        status: out.status,
        headers: corsHeaders(out.contentType || 'text/plain; charset=utf-8', extra, corsOrigin),
      });
      if (edgeCache && edgeCacheKey && out.status === 200 && out.contentType?.startsWith('image/')) {
        const putPromise = edgeCache.put(edgeCacheKey, resp.clone()).catch(() => {});
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(putPromise);
        else await putPromise;
      }
      return resp;
    }
    // 公开只读共享缓存白名单：仅限无用户身份的公开成功 GET 响应，且请求未携带任何私人凭证、响应不写 Cookie。
    const hasPrivateAuthHeader = Boolean(
      request.headers.get('cookie') ||
      request.headers.get('authorization') ||
      request.headers.get('x-a9-session') ||
      request.headers.get('x-telegram-init-data') ||
      request.headers.get('x-a9-admin-token'),
    );
    const hasSetCookies = Array.isArray(out.cookies) && out.cookies.length > 0;
    const isPublicReadRoute = request.method === 'GET' && out.status === 200 && query.fresh !== '1' && !hasPrivateAuthHeader && !hasSetCookies && (
      url.pathname === '/api/config' ||
      url.pathname === '/api/rounds' ||
      /^\/api\/rounds\/\d+$/.test(url.pathname) ||
      url.pathname === '/api/market/trades' ||
      url.pathname === '/api/cards/supply-transparency' ||
      url.pathname === '/api/chests/crit-feed' ||
      url.pathname === '/api/v17/airdrop/draws'
    );
    const jsonExtraHeaders = isPublicReadRoute
      ? { 'cache-control': 'public, max-age=5, s-maxage=5, stale-while-revalidate=15' }
      : { 'cache-control': 'no-store' };
    const responseHeaders = new Headers(corsHeaders('application/json; charset=utf-8', jsonExtraHeaders, corsOrigin));
    for (const cookie of out.cookies ?? []) responseHeaders.append('set-cookie', cookie);
    return new Response(JSON.stringify(out.body), { status: out.status, headers: responseHeaders });
  },

  /** Cloudflare Cron 定时巡检：同步链上最新轮次写入 D1 缓存、自动结算预言池并幂等推送战队 TG 群战报。 */
  async scheduled(_controller, env = {}, executionCtx = null) {
    const cronNow = Math.floor(Date.now() / 1000);
    let globalLease = null;
    // D1 写入由阶段数据库校验租约，Telegram 请求发送前也检查当前租约。
    const fence = (ctx) => async () => {
      if (!ctx || typeof ctx.isActive !== 'function' || !(await ctx.isActive())) {
        const err = new Error('CRON_LEASE_REVOKED');
        err.code = 'CRON_LEASE_REVOKED';
        throw err;
      }
    };
    const runStage = (options) => runCronStage({ ...options,
      defer: typeof executionCtx?.waitUntil === 'function' ? (promise) => executionCtx.waitUntil(promise) : null });
    const runAlertStage = async (syncedRounds = []) => runStage({
      db: env.DB, stage: 'alert_sentinel', batchLimit: 50, run: async (ctx) => {
        const db = ctx.db;
        if (env.DB) {
          await fence(ctx)();
          try {
            const broadcaster = buildBroadcaster({ ...env, DB: db }, { hasD1: Boolean(db), beforeSend: fence(ctx) });
            await runAdminAlertSentinel({ db, env, broadcaster, syncedRounds,
              nowSec: Math.floor(Date.now() / 1000), obsSec: Number(env.A9_OBS_SECONDS || 43200) });
          } catch (alertErr) {
            console.error('[a9mini-v15-worker] admin alert sentinel error:', alertErr?.message || alertErr);
          }
        }
        return { backlog: 0 };
      },
    });
    if (env.DB) {
      try {
        globalLease = await acquireCronLease(env.DB, 'cron:global', cronNow, 300);
      } catch (error) {
        await runAlertStage();
        throw error;
      }
      if (!globalLease) return { skipped: true, reason: 'CRON_REENTRY' };
    }
    try {
    await runStage({ db: env.DB, stage: 'cleanup', batchLimit: 500, run: async (ctx) => {
      const db = ctx.db;
      const guard = fence(ctx);
      if (env.DB) {
        const now = Math.floor(Date.now() / 1000);
        // 每分钟有界分批（LIMIT 500）按索引清理，彻底消除 OR 全表扫描与百万行删表锁竞争。
        const CLEANUP_BATCH_LIMIT = 500;
        for (const [sql, binds] of [
          ['DELETE FROM auth_wallet_proof_payloads WHERE rowid IN (SELECT rowid FROM auth_wallet_proof_payloads WHERE expires_at <= ? LIMIT ?)', [now, CLEANUP_BATCH_LIMIT]],
          ['DELETE FROM auth_wallet_sessions WHERE rowid IN (SELECT rowid FROM auth_wallet_sessions WHERE expires_at <= ? LIMIT ?)', [now, CLEANUP_BATCH_LIMIT]],
          ['DELETE FROM auth_wallet_sessions WHERE rowid IN (SELECT rowid FROM auth_wallet_sessions WHERE revoked_at IS NOT NULL LIMIT ?)', [CLEANUP_BATCH_LIMIT]],
          ['DELETE FROM auth_ton_proof_payloads WHERE rowid IN (SELECT rowid FROM auth_ton_proof_payloads WHERE expires_at < ? LIMIT ?)', [now - 86400, CLEANUP_BATCH_LIMIT]],
          ['DELETE FROM api_idempotency_keys WHERE rowid IN (SELECT rowid FROM api_idempotency_keys WHERE expires_at < ? LIMIT ?)', [now - 86400, CLEANUP_BATCH_LIMIT]],
          ['DELETE FROM telegram_webhook_updates WHERE rowid IN (SELECT rowid FROM telegram_webhook_updates WHERE received_at < ? LIMIT ?)', [now - 7 * 86400, CLEANUP_BATCH_LIMIT]],
          ['DELETE FROM rate_limit_counters WHERE rowid IN (SELECT rowid FROM rate_limit_counters WHERE window_start < ? LIMIT ?)', [now - 86400, CLEANUP_BATCH_LIMIT]],
        ]) {
          await guard();
          try {
            await db.prepare(sql).bind(...binds).run();
          } catch (cleanupErr) {
            if (!/no such table/i.test(String(cleanupErr?.message || cleanupErr))) {
              console.error('[a9-worker] scheduled cleanup failed:', cleanupErr?.message || cleanupErr);
            }
          }
        }
      }
      return { backlog: 0 };
    } });
    const candCheck = validateCandidateEnv(env);
    if (!candCheck.ok) {
      await runAlertStage();
      throw new Error(`Candidate scheduled job aborted: missing ${candCheck.missing.join(', ')}`);
    }
    await runStage({ db: env.DB, stage: 'telegram_retry', batchLimit: 50, run: async (ctx) => {
      const db = ctx.db;
      await fence(ctx)();
      await buildBroadcaster({ ...env, DB: db }, { hasD1: Boolean(db), socialStore: null, identityStore: null, beforeSend: fence(ctx) })
        .retryPendingDeliveries({ nowSec: Math.floor(Date.now() / 1000) }).catch((error) => {
          console.error('[a9mini-worker] Telegram delivery retry failed:', error?.message || error);
        });
      return { backlog: 0 };
    } });
    const rewardNetwork = String(env.A9_NETWORK || '').trim().toLowerCase();
    await runStage({ db: env.DB, stage: 'warmup_reward', batchLimit: 50, run: async (ctx) => {
      const db = ctx.db;
      await fence(ctx)();
      if (env.DB && ['mainnet', 'testnet'].includes(rewardNetwork)) {
        try {
          const result = await runWarmupRewardJobs({ db, network: rewardNetwork,
            cardEngine: new D1QuestCardEngine({ db }), nowSec: Math.floor(Date.now() / 1000) });
          if (result.errors) console.error('[a9-worker] warmup reward jobs need retry:', result.errors);
        } catch (error) {
          console.error('[a9-worker] warmup reward jobs failed:', error?.message || error);
        }
      }
      return { backlog: 0 };
    } });
    if (!env.TONCENTER_API_BASE || !env.A9_ROUND_CONTROLLER_ADDRESS) {
      await runAlertStage();
      return;
    }
    const tc = new TonCenterClient({
      apiBase: env.TONCENTER_API_BASE,
      v3ApiBase: env.TONCENTER_V3_API_BASE || null,
      apiKey: env.TONCENTER_API_KEY || '',
      testnet: String(env.A9_NETWORK || '').trim().toLowerCase() === 'testnet',
    });
    const hasD1 = Boolean(env.DB);
    await runStage({ db: env.DB, stage: 'market_reconcile', batchLimit: 50, run: async (ctx) => {
      const db = ctx.db;
      // New-order switches never disable reconciliation of existing obligations.
      if (hasD1 && env.A9_TEAM_WALLET_ADDRESS && env.A9_JETTON_MASTER_ADDRESS) {
        await fence(ctx)();
        try {
          const paidCardEngine = new D1QuestCardEngine({
            db,
            teamWalletAddress: env.A9_TEAM_WALLET_ADDRESS,
            requireOnchainVerification: true,
            onchainTransferVerifier: (args) => tc.verifyA9JettonTransfers({
              ...args, jettonMasterAddress: env.A9_JETTON_MASTER_ADDRESS,
            }),
          });
          await paidCardEngine.reconcileExpiredPaidCardIntents(Math.floor(Date.now() / 1000),
            (args) => tc.verifyMarketNoPayment({ ...args, jettonMasterAddress: env.A9_JETTON_MASTER_ADDRESS }, db));
        } catch (error) {
          console.error('[a9mini-worker] card payment reconciliation failed:', error?.message || error);
        }
      }
      // 即便二级市场关闭期间，定时任务也继续核验并释放存量过期锁单
      if (hasD1 && env.A9_TEAM_WALLET_ADDRESS && env.A9_JETTON_MASTER_ADDRESS) {
        await fence(ctx)();
        const questCards = new D1QuestCardEngine({
          db,
          teamWalletAddress: env.A9_TEAM_WALLET_ADDRESS,
          requireOnchainVerification: true,
          onchainTransferVerifier: (args) => tc.verifyA9JettonTransfers({
            ...args,
            jettonMasterAddress: env.A9_JETTON_MASTER_ADDRESS,
          }),
        });
        try {
          await questCards.reconcileExpiredMarketPayments(Math.floor(Date.now() / 1000), {
            verifyNoPayment: (args) => tc.verifyMarketNoPayment({ ...args, jettonMasterAddress: env.A9_JETTON_MASTER_ADDRESS }, db),
          });
        } catch (error) {
          console.error('[a9mini-worker] market reconciliation failed:', error?.message || error);
        }
      }
      if (hasD1 && env.A9_ROUND_CONTROLLER_ADDRESS) {
        await fence(ctx)();
        try {
          await new D1QuestCardEngine({
            db,
            requireOnchainVerification: true,
            stakeDepositVerifier: env.A9_JETTON_MASTER_ADDRESS
              ? (intent) => tc.verifyQuestCardStake(env.A9_ROUND_CONTROLLER_ADDRESS, intent, env.A9_JETTON_MASTER_ADDRESS, db)
              : null,
          }).reconcilePreparedStakes(Math.floor(Date.now() / 1000), {
            verifyNoPayment: (args) => tc.verifyMarketNoPayment({ ...args, jettonMasterAddress: env.A9_JETTON_MASTER_ADDRESS,
              paymentRecipients: [env.A9_ROUND_CONTROLLER_ADDRESS] }, db),
          });
        } catch (error) {
          console.error('[a9mini-worker] stake reconciliation failed:', error?.message || error);
        }
      }
      return { backlog: 0 };
    } });
    const obsSec = Number(env.A9_OBS_SECONDS || 43200);
    const nowSec = Math.floor(Date.now() / 1000);
    await runStage({ db: env.DB, stage: 'card_rebroadcast', batchLimit: 50, run: async (ctx) => {
      const db = ctx.db;
      const identityStore = hasD1 ? new D1IdentityStore({ db }) : memIdentityStore;
      const cronQuestCardEngine = hasD1
        ? new D1QuestCardEngine({ db, teamWalletAddress: env.A9_TEAM_WALLET_ADDRESS || null })
        : memQuestCardEngine;
      const broadcaster = buildBroadcaster({ ...env, DB: db }, {
        identityStore, hasD1, beforeSend: fence(ctx),
      });
      // 买家掉卡与购箱返佣发卡补跑：独立于行情同步和 A9_PRESALE_OPEN 开关（关单后仍可完成售后）
      if (hasD1) {
        await fence(ctx)();
        try {
          await retryPaidChestCardJobs({ db, questCardEngine: cronQuestCardEngine, nowSec });
        } catch (cardJobErr) {
          console.error('[a9mini-v15-worker] retryPaidChestCardJobs error:', cardJobErr?.message || cardJobErr);
        }
        await fence(ctx)();
        try {
          await retryPromoCardJobs({ db, questCardEngine: cronQuestCardEngine, identityStore, broadcaster, nowSec });
        } catch (promoJobErr) {
          console.error('[a9mini-v15-worker] retryPromoCardJobs error:', promoJobErr?.message || promoJobErr);
        }
      }
      return { backlog: 0 };
    } });
    const roundSync = await runStage({ db: env.DB, stage: 'round_sync', batchLimit: 12, run: async (ctx) => {
      const db = ctx.db;
      const synced = [];
      const budgetLedger = hasD1 ? new D1PromoBudgetLedger({ db }) : memBudgetLedger;
      const identityStore = hasD1 ? new D1IdentityStore({ db }) : memIdentityStore;
      const socialStore = hasD1 ? new D1SocialStore({ db }) : memSocialStore;
      const cronQuestCardEngine = hasD1
        ? new D1QuestCardEngine({ db, teamWalletAddress: env.A9_TEAM_WALLET_ADDRESS || null })
        : memQuestCardEngine;
      const predCfg = resolvePredictionConfig(env);
      const predictionEngine = hasD1
        ? new D1PredictionEngine({
            db,
            defaultPoolA9Raw: predCfg.defaultPoolA9RawStr,
            firstLossBonusRaw: predCfg.firstLossBonusRaw,
            firstLossCapRaw: predCfg.firstLossCapRaw,
            budgetLedger,
            questCardEngine: cronQuestCardEngine,
          })
        : memPredictionEngine;
      const broadcaster = buildBroadcaster({ ...env, DB: db }, { socialStore, identityStore, hasD1, beforeSend: fence(ctx) });

      const guard = fence(ctx);
      try {
        const ps = await tc.fetchProtocolState(env.A9_ROUND_CONTROLLER_ADDRESS);
        if (ps?.currentRoundId && ps.currentRoundId > 0) {
          const startId = Math.max(1, ps.currentRoundId - 5);
          const candlesByRound = hasD1 ? await readCandlesFromD1(db, startId) : new Map();
          for (let rId = startId; rId <= ps.currentRoundId; rId += 1) {
            const rd = await tc.fetchRound(env.A9_ROUND_CONTROLLER_ADDRESS, rId);
            const roundCandles = candlesByRound.get(rId) || [];
            synced.push({ roundId: rId, round: rd, candles: roundCandles });
            if (rId >= Math.max(1, ps.currentRoundId - 1)) {
              if (rd.status === 2 || rd.status === 3) {
                await guard();
                try {
                  const stats = await predictionEngine.getRoundStats(rId);
                  if (!stats.settled) {
                    await predictionEngine.settleRoundBets(rId, rd.status === 2, Number(rd.qualifiedCandles || 0));
                  }
                } catch (settleErr) {
                  console.error(`[a9mini-v15-worker] round #${rId} prediction settle error:`, settleErr?.message || settleErr);
                }
              }
              await guard();
              try {
                await broadcaster.processRoundSnapshot({
                  roundId: rId,
                  round: rd,
                  candles: roundCandles,
                  nowSec,
                  observationSeconds: obsSec,
                  dmLimit: 10,
                });
              } catch (bcErr) {
                console.error(`[a9mini-v15-worker] round #${rId} broadcast error:`, bcErr?.message || bcErr);
              }
            }
          }
          if (hasD1) { await guard(); await writeRoundsCacheToD1(db, synced, nowSec); }
          const jmAddr = env.A9_JETTON_MASTER_ADDRESS || null;
          const jmState = jmAddr ? await tc.fetchJettonMasterState(jmAddr).catch(() => null) : null;
          const cacheKey = `${env.TONCENTER_API_BASE || ''}:${env.A9_ROUND_CONTROLLER_ADDRESS}`;
          await guard();
          memChainCacheByTarget.set(cacheKey, {
            fetchedAt: nowSec,
            ps: {
              dataAvailable: true,
              ...ps,
              syncedAt: nowSec * 1000,
              adminRenounced: typeof jmState?.adminRenounced === 'boolean' ? jmState.adminRenounced : null,
            },
            rounds: synced,
          });
        }
      } catch (e) {
        if (e?.code === 'CRON_LEASE_REVOKED') throw e;
        console.error('[a9mini-v15-worker] scheduled sync error:', e?.message || e);
      } finally {
        try {
          if (typeof predictionEngine.reclaimExpiredVouchers === 'function'
            && (!ctx || typeof ctx.isActive !== 'function' || await ctx.isActive())) {
            await predictionEngine.reclaimExpiredVouchers(nowSec * 1000, { budgetLedger, limit: 50 });
          }
        } catch (reclaimErr) {
          console.error('[a9mini-v15-worker] expired voucher reclaim error:', reclaimErr?.message || reclaimErr);
        }
      }
      return { backlog: 0, synced };
    } });
    // 告警哨兵独立阶段：任何前置阶段失败/超时都不影响它运行（fallback 传空轮次快照）。
    await runAlertStage(roundSync.detail?.synced ?? []);
    } finally {
      if (globalLease) await releaseCronLease(env.DB, globalLease, Math.floor(Date.now() / 1000));
    }
  },
};

export const ADMIN_ALERT_RATE_LIMIT_SEC = 1800; // 30 minutes
export const ADMIN_ALERT_HEARTBEAT_STALE_SEC = 180; // 3 minutes

async function evaluateAdminAlertTransition({
  db,
  broadcaster,
  adminChatId,
  alertKey,
  isFiring,
  firingText,
  recoveryText,
  detail = null,
  nowSec,
  rateLimitSec = ADMIN_ALERT_RATE_LIMIT_SEC,
  dedupOnce = false,
}) {
  const detailJson = detail ? JSON.stringify(detail) : null;
  await db
    .prepare(
      `INSERT OR IGNORE INTO admin_alert_state (alert_key, status, last_sent_at, last_recovered_at, detail_json, updated_at)
       VALUES (?, 'OK', 0, 0, NULL, ?)`,
    )
    .bind(alertKey, nowSec)
    .run();

  const cur = await db
    .prepare('SELECT status, last_sent_at, last_recovered_at, detail_json, updated_at FROM admin_alert_state WHERE alert_key = ?')
    .bind(alertKey)
    .first();
  if (!cur) return { alertKey, action: 'skipped' };

  const prevStatus = String(cur.status || 'OK');
  const prevLastSentAt = Number(cur.last_sent_at || 0);
  const prevLastRecoveredAt = Number(cur.last_recovered_at || 0);
  const prevDetailJson = cur.detail_json ?? null;
  const prevUpdatedAt = Number(cur.updated_at || 0);

  if (isFiring) {
    if (prevLastSentAt > 0) {
      if (dedupOnce) return { alertKey, action: 'deduped' };
      if (nowSec - prevLastSentAt < rateLimitSec) return { alertKey, action: 'rate_limited' };
    }
    // 原子并发占位：同一巡检窗口只有一个实例能抢到发送权
    const claim = await db
      .prepare(
        `UPDATE admin_alert_state
         SET status = 'FIRING', last_sent_at = ?, detail_json = ?, updated_at = ?
         WHERE alert_key = ? AND status = ? AND last_sent_at = ? AND updated_at = ?`,
      )
      .bind(nowSec, detailJson, nowSec, alertKey, prevStatus, prevLastSentAt, prevUpdatedAt)
      .run();
    const claimed = Number(claim?.meta?.changes ?? claim?.changes ?? 0) === 1;
    if (!claimed) return { alertKey, action: 'concurrent_skip' };

    const sendRes = await broadcaster.sendAdminAlert({ chatId: adminChatId, text: firingText });
    if (!sendRes?.sent) {
      // 发送失败立即回滚占位，保证下次巡检立即重试
      await db
        .prepare(
          `UPDATE admin_alert_state
           SET status = ?, last_sent_at = ?, detail_json = ?, updated_at = ?
           WHERE alert_key = ? AND last_sent_at = ?`,
        )
        .bind(prevStatus, prevLastSentAt, prevDetailJson, prevUpdatedAt, alertKey, nowSec)
        .run()
        .catch(() => {});
      return { alertKey, action: 'send_failed_rolled_back', error: sendRes?.error || sendRes?.reason || 'SEND_FAILED' };
    }
    return { alertKey, action: 'fired' };
  }

  // Not firing: if previously FIRING, send recovery notice and reset to OK
  if (prevStatus !== 'FIRING') return { alertKey, action: 'ok' };
  const recClaim = await db
    .prepare(
      `UPDATE admin_alert_state
       SET status = 'OK', last_recovered_at = ?, detail_json = ?, updated_at = ?
       WHERE alert_key = ? AND status = 'FIRING' AND updated_at = ?`,
    )
    .bind(nowSec, detailJson, nowSec, alertKey, prevUpdatedAt)
    .run();
  const claimed = Number(recClaim?.meta?.changes ?? recClaim?.changes ?? 0) === 1;
  if (!claimed) return { alertKey, action: 'concurrent_skip' };

  if (recoveryText) {
    const sendRes = await broadcaster.sendAdminAlert({ chatId: adminChatId, text: recoveryText });
    if (!sendRes?.sent) {
      await db
        .prepare(
          `UPDATE admin_alert_state
           SET status = 'FIRING', last_recovered_at = ?, detail_json = ?, updated_at = ?
           WHERE alert_key = ? AND last_recovered_at = ?`,
        )
        .bind(prevLastRecoveredAt, prevDetailJson, prevUpdatedAt, alertKey, nowSec)
        .run()
        .catch(() => {});
      return { alertKey, action: 'recovery_send_failed_rolled_back', error: sendRes?.error || sendRes?.reason || 'SEND_FAILED' };
    }
  }
  return { alertKey, action: 'recovered' };
}

/**
 * 一人运营私人 TG 告警哨兵：
 * 独立于 A9_BROADCAST_ENABLED，仅当配置了 A9_ADMIN_ALERT_TG_ID 时激活。
 * 巡检 4 项：
 *  1) payout-daemon 超过 3 分钟无心跳；
 *  2) presale_hot_wallet 扣预留后的可用 GRAM / A9 低于低水位（探测失败单独报「库存未知」）；
 *  3) 商城新进入 NEEDS_REVIEW 订单与 quest_card_promo_jobs 新进入 NEEDS_REVIEW 任务聚合告警；
 *  4) 当前链上仍 ACTIVE 且已过观察期末的轮次按轮去重提醒打开本地控制台扫码结算。
 */
export async function runAdminAlertSentinel({
  db,
  env = {},
  broadcaster,
  syncedRounds = [],
  nowSec = Math.floor(Date.now() / 1000),
  obsSec = Number(env.A9_OBS_SECONDS || 43200),
  rateLimitSec = ADMIN_ALERT_RATE_LIMIT_SEC,
} = {}) {
  const adminChatId = String(env.A9_ADMIN_ALERT_TG_ID || '').trim();
  if (!adminChatId || !db || !broadcaster || typeof broadcaster.sendAdminAlert !== 'function') {
    return { skipped: true, reason: 'ADMIN_ALERT_DISABLED', results: [] };
  }
  // 缺表时静默跳过，不阻断主巡检
  try {
    await db.prepare('SELECT 1 FROM admin_alert_state LIMIT 1').first();
  } catch (e) {
    if (/no such table/i.test(String(e?.message || e))) {
      return { skipped: true, reason: 'TABLE_MISSING', results: [] };
    }
    throw e;
  }

  const results = [];
  const envTag = String(env.A9_ENVIRONMENT || env.A9_NETWORK || 'default').toUpperCase();
  const expectedNet = String(env.A9_NETWORK || '').trim().toLowerCase();

  // 1) payout-daemon 心跳检查（超过 3 分钟即报）
  let newestHbAt = 0;
  let newestHbMeta = null;
  try {
    const hbRes = await db
      .prepare("SELECT runner_id, role, network, last_seen_at, meta_json FROM runner_heartbeats WHERE role IN ('payout_daemon', 'daemon', 'presale') ORDER BY last_seen_at DESC")
      .all();
    for (const r of hbRes?.results || []) {
      const rNet = String(r.network || '').trim().toLowerCase();
      if (expectedNet && rNet && rNet !== expectedNet) continue;
      const ts = Number(r.last_seen_at || 0);
      if (ts > newestHbAt) {
        newestHbAt = ts;
        try { newestHbMeta = r.meta_json ? JSON.parse(String(r.meta_json)) : null; } catch { newestHbMeta = null; }
      }
    }
  } catch {
    newestHbAt = 0;
  }
  const hbAgeSec = newestHbAt > 0 ? Math.max(0, nowSec - newestHbAt) : null;
  const hbStale = newestHbAt === 0 || hbAgeSec > ADMIN_ALERT_HEARTBEAT_STALE_SEC;
  results.push(await evaluateAdminAlertTransition({
    db,
    broadcaster,
    adminChatId,
    alertKey: 'payout_daemon_heartbeat',
    isFiring: hbStale,
    firingText: `[A9 告警][${envTag}] payout-daemon 心跳超时：${hbAgeSec === null ? '从未上报心跳' : `已 ${hbAgeSec} 秒（>${ADMIN_ALERT_HEARTBEAT_STALE_SEC}s）无心跳`}，请检查本地/守护进程状态。`,
    recoveryText: `[A9 恢复][${envTag}] payout-daemon 心跳已恢复正常（最新心跳距今 ${hbAgeSec ?? 0} 秒）。`,
    detail: { newestHbAt, hbAgeSec },
    nowSec,
    rateLimitSec,
  }));

  // 2) presale_hot_wallet 扣预留后的可用 GRAM / A9 低水位 & 探测失败「库存未知」
  const mainnet = expectedNet === 'mainnet';
  const minGramNano = BigInt(env.A9_HOT_WALLET_ALERT_GRAM_NANO
    || (mainnet ? '2000000000' : env.A9_HOT_WALLET_MIN_GRAM_NANO || '100000000'));
  const minA9Raw = BigInt(env.A9_PRESALE_ALERT_A9_RAW
    || (mainnet ? '2000000000000000' : env.A9_PRESALE_MIN_A9_RAW || '2500000000000'));
  const inv = newestHbMeta?.inventory?.presale || null;
  const probeFailed = !inv
    || inv.probeFailed === true
    || (inv.ok === false && /probe|unknown|unavailable|error|rpc/i.test(String(inv.reason || '')))
    || (inv.gramAvailableNano === undefined && inv.gramNano === undefined && inv.a9AvailableRaw === undefined && inv.a9Raw === undefined);

  results.push(await evaluateAdminAlertTransition({
    db,
    broadcaster,
    adminChatId,
    alertKey: 'presale_hot_wallet_unknown',
    isFiring: probeFailed,
    firingText: `[A9 告警][${envTag}] presale_hot_wallet 库存未知：无法读取热钱包可用 GRAM/A9 余额（${inv?.reason || '心跳缺少库存探测数据'}），请立即核查 RPC 或热钱包状态。`,
    recoveryText: `[A9 恢复][${envTag}] presale_hot_wallet 库存探测已恢复正常。`,
    detail: { reason: inv?.reason || (inv ? 'MISSING_FIELDS' : 'NO_INVENTORY_SNAPSHOT') },
    nowSec,
    rateLimitSec,
  }));

  if (!probeFailed) {
    const gramAvailRaw = inv.gramAvailableNano ?? inv.gramNano ?? null;
    const a9AvailRaw = inv.a9AvailableRaw ?? inv.a9Raw ?? null;
    const gramLow = gramAvailRaw !== null && /^\d+$/.test(String(gramAvailRaw)) && BigInt(gramAvailRaw) < minGramNano;
    const a9Low = a9AvailRaw !== null && /^\d+$/.test(String(a9AvailRaw)) && BigInt(a9AvailRaw) < minA9Raw;
    const invLow = Boolean(gramLow || a9Low || inv.ok === false);
    results.push(await evaluateAdminAlertTransition({
      db,
      broadcaster,
      adminChatId,
      alertKey: 'presale_hot_wallet_inventory',
      isFiring: invLow,
      firingText: [
        `[A9 告警][${envTag}] presale_hot_wallet 可用余额低于低水位：`,
        `可用 GRAM(nano): ${gramAvailRaw ?? 'N/A'}（阈值 ${minGramNano.toString()}）`,
        `可用 A9(raw): ${a9AvailRaw ?? 'N/A'}（阈值 ${minA9Raw.toString()}）`,
        inv.reason ? `原因: ${inv.reason}` : null,
      ].filter(Boolean).join('\n'),
      recoveryText: `[A9 恢复][${envTag}] presale_hot_wallet 可用 GRAM/A9 库存已恢复至安全水位以上。`,
      detail: { gramAvailRaw, a9AvailRaw, gramLow, a9Low },
      nowSec,
      rateLimitSec,
    }));
  }

  // 3) 商城 NEEDS_REVIEW 订单 + quest_card_promo_jobs NEEDS_REVIEW 异常任务聚合告警
  let reviewOrders = [];
  let reviewJobs = [];
  try {
    const ordRes = await db
      .prepare("SELECT order_id FROM presale_orders WHERE status = 'NEEDS_REVIEW' ORDER BY updated_at DESC LIMIT 50")
      .all();
    reviewOrders = (ordRes?.results || []).map((r) => String(r.order_id));
  } catch {}
  try {
    const jobRes = await db
      .prepare("SELECT job_id, channel, source_ref FROM quest_card_promo_jobs WHERE status = 'NEEDS_REVIEW' ORDER BY updated_at DESC LIMIT 50")
      .all();
    reviewJobs = (jobRes?.results || []).map((r) => `${r.channel}:${r.source_ref}(${r.job_id})`);
  } catch {}
  const cardReviews = await listCardReviews(db);
  const hasReview = reviewOrders.length > 0 || reviewJobs.length > 0 || cardReviews.length > 0;
  results.push(await evaluateAdminAlertTransition({
    db,
    broadcaster,
    adminChatId,
    alertKey: 'needs_review_queue',
    isFiring: hasReview,
    firingText: [
      `[A9 告警][${envTag}] 存在待人工复核异常项（NEEDS_REVIEW）：`,
      `商城异常订单 (${reviewOrders.length}): ${reviewOrders.slice(0, 5).join(', ') || '无'}`,
      `卡片订单待复核: ${cardReviews.slice(0, 5).map((r) => r.id).join(', ') || '无'}`,
      `推广发卡异常任务 (${reviewJobs.length}): ${reviewJobs.slice(0, 5).join(', ') || '无'}`,
    ].join('\n'),
    recoveryText: `[A9 恢复][${envTag}] 商城订单与推广发卡 NEEDS_REVIEW 队列已全部清零。`,
    detail: { orderIds: reviewOrders, jobIds: reviewJobs, cardReviews },
    nowSec,
    rateLimitSec,
  }));

  // 4) 当前链上仍 ACTIVE 且已过观察期末的轮次，按轮去重提醒打开本地控制台扫码结算
  let candidateRounds = Array.isArray(syncedRounds) && syncedRounds.length ? syncedRounds : [];
  if (!candidateRounds.length) {
    try {
      const cached = await db.prepare('SELECT round_id, status, stake_close_at FROM rounds_cache ORDER BY round_id DESC LIMIT 6').all();
      candidateRounds = (cached?.results || []).map((r) => ({
        roundId: Number(r.round_id),
        round: {
          status: STATUS_NAME_TO_CODE[String(r.status)] ?? Number(r.status || 0),
          stakeCloseAt: Number(r.stake_close_at || 0),
        },
      }));
    } catch {}
  }
  const activeDueIds = new Set();
  for (const item of candidateRounds) {
    const rId = Number(item?.roundId || 0);
    const rd = item?.round || null;
    if (!rId || !rd) continue;
    const status = Number(rd.status);
    const stakeCloseAt = Number(rd.stakeCloseAt || 0);
    const obsEnd = stakeCloseAt > 0 ? stakeCloseAt + Number(obsSec || 43200) : 0;
    if (status === 1 && obsEnd > 0 && nowSec >= obsEnd) {
      activeDueIds.add(rId);
      results.push(await evaluateAdminAlertTransition({
        db,
        broadcaster,
        adminChatId,
        alertKey: `round_settle_due:${rId}`,
        isFiring: true,
        firingText: `[A9 提醒][${envTag}] 第 #${rId} 轮已过 12H 观察期末（obsEnd=${obsEnd}）且链上仍为 ACTIVE，请打开本地控制台扫码执行结算。`,
        recoveryText: `[A9 恢复][${envTag}] 第 #${rId} 轮已完成结算。`,
        detail: { roundId: rId, obsEnd },
        nowSec,
        rateLimitSec,
        dedupOnce: true,
      }));
    }
  }
  // 清理已结算的 round_settle_due:* 状态并发送恢复通知
  try {
    const firingDueRes = await db
      .prepare("SELECT alert_key FROM admin_alert_state WHERE alert_key LIKE 'round_settle_due:%' AND status = 'FIRING'")
      .all();
    for (const r of firingDueRes?.results || []) {
      const key = String(r.alert_key);
      const rId = Number(key.split(':')[1] || 0);
      if (rId > 0 && !activeDueIds.has(rId)) {
        const matched = candidateRounds.find((x) => Number(x.roundId) === rId);
        if (matched && Number(matched.round?.status) !== 1) {
          results.push(await evaluateAdminAlertTransition({
            db,
            broadcaster,
            adminChatId,
            alertKey: key,
            isFiring: false,
            firingText: '',
            recoveryText: `[A9 恢复][${envTag}] 第 #${rId} 轮已完成结算，状态已退出 ACTIVE。`,
            detail: { roundId: rId, status: Number(matched.round?.status) },
            nowSec,
            rateLimitSec,
          }));
        }
      }
    }
  } catch {}

  return { skipped: false, results };
}
