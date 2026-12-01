#!/usr/bin/env node
// 官网本地预览服务器（fixture 模式）。
//
// 目的：在没有生产后端、没有真实钱包的环境里，让四大功能页、路由、只读拦截、双语文案、
// 明暗主题和响应式布局都能被真实浏览器打开并验收。
//
// 明确边界：
// - 这里返回的 /api 数据全部是 fixture，仅用于本地界面与交互验证，不代表任何链上状态；
// - 页面来源、模块与静态资源都来自仓库真实文件（不做替换），只有 runtime-config.js 被改写为
//   apiBase:''（同源），以便请求落到本进程；
// - 不连接任何真实资金接口，也不会创建订单。
//
// 用法：node scripts/dev-server.mjs [--port 4173]
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = Number(process.argv[process.argv.indexOf('--port') + 1]) || 4173;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const A9 = 1_000_000_000n;
const raw = (whole) => (BigInt(whole) * A9).toString();
const nowSec = () => Math.floor(Date.now() / 1000);

const SKUS = [
  { skuId: 'chest_bronze', zh: '青铜宝箱', en: 'Bronze Chest', priceGram: '0.99', priceNano: '990000000', baseA9: '1500', baseA9Raw: raw(1500), guaranteedCardsZh: '1×T2 + 2×T1', guaranteedCardsEn: '1×T2 + 2×T1', rareDropZh: '5% 额外 T2', rareDropEn: '5% extra T2' },
  { skuId: 'chest_silver', zh: '白银宝箱', en: 'Silver Chest', priceGram: '4.99', priceNano: '4990000000', baseA9: '8000', baseA9Raw: raw(8000), guaranteedCardsZh: '2×T2 + 4×T1', guaranteedCardsEn: '2×T2 + 4×T1', rareDropZh: '8% 额外 T3', rareDropEn: '8% extra T3' },
  { skuId: 'chest_gold', zh: '黄金宝箱', en: 'Gold Chest', priceGram: '9.99', priceNano: '9990000000', baseA9: '17000', baseA9Raw: raw(17000), guaranteedCardsZh: '1×T3 + 3×T2', guaranteedCardsEn: '1×T3 + 3×T2', rareDropZh: '10% 额外 T3', rareDropEn: '10% extra T3' },
  { skuId: 'chest_platinum', zh: '铂金宝箱', en: 'Platinum Chest', priceGram: '19.99', priceNano: '19990000000', baseA9: '37000', baseA9Raw: raw(37000), guaranteedCardsZh: '2×T3 + 4×T2', guaranteedCardsEn: '2×T3 + 4×T2', rareDropZh: '6% 额外 T4', rareDropEn: '6% extra T4' },
  { skuId: 'chest_diamond', zh: '钻石宝箱', en: 'Diamond Chest', priceGram: '99.99', priceNano: '99990000000', baseA9: '190000', baseA9Raw: raw(190000), guaranteedCardsZh: '1×T4 + 5×T3', guaranteedCardsEn: '1×T4 + 5×T3', rareDropZh: '4% 额外 T5', rareDropEn: '4% extra T5' },
  { skuId: 'chest_legendary', zh: '传说宝箱', en: 'Legendary Chest', priceGram: '500', priceNano: '500000000000', baseA9: '1000000', baseA9Raw: raw(1000000), guaranteedCardsZh: '2×T4 + 8×T3', guaranteedCardsEn: '2×T4 + 8×T3', rareDropZh: '3% 额外 T5', rareDropEn: '3% extra T5' },
];

const FIXTURE_WALLET = '0:' + 'ab'.repeat(32);

function candles(pattern) {
  const start = nowSec() - 12 * 3600;
  return pattern.map((qualified, i) => ({
    candleIndex: i,
    periodStart: start + i * 3600,
    periodEnd: start + (i + 1) * 3600,
    twapPriceUsdE8: String(qualified ? 3_450_000 : 2_980_000),
    qualified,
  }));
}

function round(id, state, pattern, extra = {}) {
  const secondsRemaining = { STAKING_OPEN: 18_400, OBSERVING: 5_200, LOCK_CLOSED: 0, SUCCEEDED: 0, FAILED: 0 }[state] ?? 0;
  const qualified = pattern.filter(Boolean).length;
  return {
    roundId: id,
    state,
    nextState: state === 'OBSERVING' ? 'SUCCEEDED' : null,
    secondsRemaining,
    targetLocked: state !== 'STAKING_OPEN',
    targetPriceUsdE8: '3120000',
    priceUsdE8: pattern.some(Boolean) ? '3450000' : null,
    priceValid: pattern.some(Boolean),
    priceSampledAt: Date.now() - 90_000,
    lastConfirmedCandleAt: Date.now() - 60_000,
    stakeOpenAt: nowSec() - 40_000,
    stakeCloseAt: nowSec() + 10_000,
    earlyCloseAt: nowSec() - 20_000,
    earlyWindowSeconds: 21_600,
    inFirst6h: false,
    earlySecondsRemaining: 0,
    settledAt: state === 'SUCCEEDED' || state === 'FAILED' ? nowSec() - 3_600 : 0,
    totalAcceptedStakeRaw: raw(2_400_000),
    earlyStakeRaw: raw(900_000),
    totalWeightRaw: raw(2_400_000),
    rewardBudgetRaw: raw(700_000_000),
    candlesSeen: pattern.length,
    qualifiedCandles: qualified,
    candles: candles(pattern),
    candleHash: '0x' + '12'.repeat(32),
    observationStart: nowSec() - 30_000,
    settlementTxHash: null,
    oracleSource: 'toncenter',
    unlock: { model: 'LINEAR_14D', immediateBps: 2000, dailyUnlockBps: 571, vestingSeconds: 1_209_600, lockedTotalRaw: raw(120_000), instantDiscountBps: 3000, lockedSlices: 0, unlockedSlices: 0, burnedSlices: 0 },
    stopLoss: { earlyBurnBps: 500, lateBurnBps: 1000, earlyExitBurnBps: 1500 },
    entryCount: 128,
    updatedAt: Date.now(),
    ...extra,
  };
}

const ROUNDS = [
  round(5, 'SUCCEEDED', [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0]),
  round(6, 'FAILED', [1, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0]),
  // 进行中的轮次只公布已判定的 9 根；后 3 根尚未判定，不能凭空补 K 线。
  round(7, 'OBSERVING', [1, 1, 0, 1, 1, 1, 0, 1, 1]),
];

const CONFIG = {
  protocolVersion: 'v17.0',
  stakeProtocolVersion: 'v17.0',
  maxRoundId: 4294967295,
  network: 'mainnet',
  botHandle: 'A9_TonBot',
  openEnded: true,
  roundCount: null,
  stakeDurationSeconds: 86400,
  earlyWindowSeconds: 21600,
  observationSeconds: 43200,
  abortTimeoutSeconds: 604800,
  candleCount: 12,
  minQualifiedCandles: 8,
  maxRewardCapMultiplier: 5,
  corridorMinBps: 13000,
  corridorMaxBps: 20000,
  unlockModel: 'LINEAR_14D',
  immediateBps: 2000,
  dailyUnlockBps: 571,
  vestingSeconds: 1209600,
  failEarlyBurnBps: 500,
  failLateBurnBps: 1000,
  earlyExitBurnBps: 1500,
  instantDiscountBps: 3000,
  referralRebateBps: null,
  roundRewardRaw: raw(700_000_000),
  teamRoundRaw: raw(120_000_000),
  minStakeRaw: raw(100),
  token: { symbol: 'A9', decimals: 9 },
  syncedAt: Date.now(),
  contracts: { jettonMaster: null, roundController: null, stakingEnabled: true, adminRenounced: null },
  chestMall: {
    enabled: true,
    openEnabled: false,
    skus: SKUS,
    deliveryFeeGram: 0.06,
    refundFeeGram: 0.03,
    freeTiers: [],
  },
  questCards: {
    enabled: true,
    marketEnabled: false,
    fuseEnabled: false,
    officialCapEnabled: false,
    stakeEnabled: false,
    fusionRecipes: {
      T1: { fromTier: 'T1', toTier: 'T2', requiredCount: 10, feeA9Raw: raw(5) },
      T2: { fromTier: 'T2', toTier: 'T3', requiredCount: 15, feeA9Raw: raw(20) },
      T3: { fromTier: 'T3', toTier: 'T4', requiredCount: 20, feeA9Raw: raw(200) },
      T4: { fromTier: 'T4', toTier: 'T5', requiredCount: 25, feeA9Raw: raw(1000) },
    },
    marketFeeBps: 400,
    marketDiscountFeeBps: 200,
  },
  poolState: {
    dataAvailable: true,
    currentRoundId: 7,
    successCount: 2,
    poolRemainingRaw: raw(5_200_000_000),
    carryRaw: raw(120_000_000),
    teamPoolRemainingRaw: raw(960_000_000),
    teamCarryRaw: '0',
    lastSuccessAt: nowSec() - 7200,
    endAt: 0,
    pendingTeamReleaseRaw: '0',
    pendingBurnRaw: '0',
    activeLockedRoundsRaw: raw(2_400_000),
  },
};

const ME = {
  accountId: FIXTURE_WALLET,
  walletKey: FIXTURE_WALLET,
  walletAddress: FIXTURE_WALLET,
  network: '-239',
  referralCode: 'A9K3RM',
};

const CARDS = {
  cards: [
    { cardId: 'c1', tier: 'T2', labelZh: '精良卡', labelEn: 'Rare card', faceValueRaw: raw(300), tradable: true, fusable: true, status: 'OWNED', sourceKind: 'CHEST_MALL', createdAt: nowSec() - 5000 },
    { cardId: 'c2', tier: 'T1', labelZh: '普通卡', labelEn: 'Common card', faceValueRaw: raw(100), tradable: false, fusable: true, status: 'OWNED', sourceKind: 'NEWBIE_FREE', createdAt: nowSec() - 4000 },
    { cardId: 'c3', tier: 'T3', labelZh: '稀有卡', labelEn: 'Epic card', faceValueRaw: raw(900), tradable: true, fusable: true, status: 'LISTED', sourceKind: 'CHEST_MALL', createdAt: nowSec() - 3000 },
  ],
  summaryByTier: {
    T1: { owned: 1, tradableOwned: 0, fusableOwned: 1, listed: 0 },
    T2: { owned: 1, tradableOwned: 1, fusableOwned: 1, listed: 0 },
    T3: { owned: 0, tradableOwned: 0, fusableOwned: 0, listed: 1 },
    T4: { owned: 0, tradableOwned: 0, fusableOwned: 0, listed: 0 },
    T5: { owned: 0, tradableOwned: 0, fusableOwned: 0, listed: 0 },
  },
  newbieClaimed: true,
  discountVouchers: [],
  pendingStakeIntents: [],
};

const PORTFOLIO = {
  walletAddress: FIXTURE_WALLET,
  jettonWallet: null,
  a9BalanceRaw: raw(32_000),
  balanceAvailable: true,
  ticketsAvailable: true,
  onchainAvailable: true,
  tickets: [
    { roundId: 7, amountRaw: raw(12000), claimableTotalRaw: raw(14400), lockedRemainingRaw: raw(9600), state: 'OBSERVING', updatedAt: nowSec() - 600 },
    { roundId: 6, amountRaw: raw(5000), claimableTotalRaw: raw(0), lockedRemainingRaw: raw(0), state: 'FAILED', updatedAt: nowSec() - 86400 },
  ],
  claimableRaw: raw(14400),
  lockedRaw: raw(9600),
  ticketRange: { fromRound: 1, toRound: 7, currentRoundId: 7 },
  promo: null,
  presaleQuota: { unlockedQuotaTon: null, usedQuotaTon: 0, availQuotaTon: null, minOrderTon: 5, maxOrderTon: 500 },
  team: { teamId: 'team-1', name: '蜗牛冲锋队', captainWallet: FIXTURE_WALLET, tgGroupHandle: 'a9_snails', bindStatus: 'bound', memberCount: 37, tgMemberCount: 32, role: 'captain', createdAt: nowSec() - 900000, updatedAt: nowSec() - 900 },
  privateDataVisible: true,
};

const ORDERS = [
  { orderId: 'ord_9f2c1a7d3b', skuId: 'chest_silver', tonNano: '4990000000', a9AmountRaw: raw(8000), status: 'PENDING_PAYMENT', createdAt: nowSec() - 600 },
  { orderId: 'ord_1c8e4b2a9f', skuId: 'chest_bronze', tonNano: '990000000', a9AmountRaw: raw(1500), status: 'COMPLETED', createdAt: nowSec() - 172800 },
];

const LISTINGS = {
  listings: [
    { listingId: 'lst_1', cardId: 'card_9', tier: 'T2', faceValueRaw: raw(300), askA9Raw: raw(260), feeBps: 400, status: 'OPEN', sellerWalletAddress: '0:' + '33'.repeat(32), createdAt: nowSec() - 1200 },
    { listingId: 'lst_2', cardId: 'card_10', tier: 'T3', faceValueRaw: raw(900), askA9Raw: raw(840), feeBps: 400, status: 'OPEN', sellerWalletAddress: '0:' + '44'.repeat(32), createdAt: nowSec() - 2400 },
  ],
  floorByTier: { T1: { openCount: 0, floorA9Raw: null }, T2: { openCount: 1, floorA9Raw: raw(260) }, T3: { openCount: 1, floorA9Raw: raw(840) } },
  recentTrades: [],
};

const apiCalls = [];

function json(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-a9-fixture': '1',
    ...extraHeaders,
  });
  res.end(payload);
}

function ok(res, data) { json(res, 200, { ok: true, data, ts: Date.now() }); }

function hasSession(req) {
  return /(?:^|;\s*)a9_fixture_session=1(?:;|$)/.test(req.headers.cookie || '');
}

async function handleApi(req, res, pathname) {
  apiCalls.push(`${req.method} ${pathname}`);
  if (req.method === 'GET' && pathname === '/api/config') return ok(res, CONFIG);
  if (req.method === 'GET' && pathname === '/api/rounds') return ok(res, ROUNDS);
  const roundMatch = pathname.match(/^\/api\/rounds\/(\d+)$/);
  if (req.method === 'GET' && roundMatch) {
    const item = ROUNDS.find((r) => r.roundId === Number(roundMatch[1]));
    if (!item) return json(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'round not found' } });
    return ok(res, item);
  }
  if (pathname === '/api/auth/session') {
    return ok(res, hasSession(req)
      ? { authenticated: true, walletKey: FIXTURE_WALLET, walletAddress: FIXTURE_WALLET, network: '-239' }
      : { authenticated: false });
  }
  if (pathname === '/api/me') {
    if (!hasSession(req)) return json(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'no session' } });
    return ok(res, ME);
  }
  if (pathname.startsWith('/api/user/')) {
    if (!hasSession(req)) {
      return ok(res, { ...PORTFOLIO, tickets: [], claimableRaw: null, lockedRaw: null, privateDataVisible: false, team: null });
    }
    return ok(res, PORTFOLIO);
  }
  if (pathname === '/api/cards/mine') {
    if (!hasSession(req)) return json(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'no session' } });
    return ok(res, CARDS);
  }
  if (pathname.startsWith('/api/presale/orders/')) {
    if (!hasSession(req)) return json(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'no session' } });
    return ok(res, ORDERS);
  }
  if (pathname === '/api/market/listings') return ok(res, LISTINGS);
  if (pathname === '/api/market/orders/mine') {
    if (!hasSession(req)) return json(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'no session' } });
    return ok(res, { orders: [] });
  }
  if (pathname.startsWith('/api/team/')) {
    if (!hasSession(req)) return json(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'no session' } });
    const { teamId, name, captainWallet, tgGroupHandle, bindStatus, memberCount, tgMemberCount, role } = PORTFOLIO.team;
    return ok(res, { teamId, name, captainWallet, tgGroupHandle, bindStatus, memberCount, tgMemberCount, role });
  }
  if (pathname === '/api/auth/logout' || pathname === '/api/auth/logout-all') {
    return json(res, 200, { ok: true, data: { revoked: pathname.endsWith('all') ? 1 : true, alreadyLoggedOut: false }, ts: Date.now() },
      { 'set-cookie': 'a9_fixture_session=; Path=/; Max-Age=0' });
  }
  if (pathname === '/api/auth/ton-proof/payload') {
    return json(res, 200, { ok: true, data: { payload: 'f'.repeat(64), expiresAt: nowSec() + 900 }, ts: Date.now() });
  }
  if (pathname === '/api/_fixture/calls') {
    return ok(res, apiCalls.slice());
  }
  return json(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'fixture route missing' } });
}

const LOCAL_RUNTIME_CONFIG = `// fixture dev server override: same-origin API, funds gate stays closed.
window.__A9_WEB_CONFIG__ = Object.freeze({
  apiBase: '',
  siteOrigin: location.origin,
  network: 'mainnet',
  mode: 'live',
  lockMode: true,
  liveFundsEnabled: false,
  allowedLiveActions: Object.freeze([]),
  requestTimeoutMs: 5000,
});
`;

async function serveStatic(res, filePath) {
  try {
    const info = await stat(filePath);
    if (info.isDirectory()) return serveStatic(res, path.join(filePath, 'index.html'));
    const body = await readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname.startsWith('/api/')) {
    await handleApi(req, res, url.pathname);
    return;
  }
  if (url.pathname === '/js/runtime-config.js') {
    res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-store' });
    res.end(LOCAL_RUNTIME_CONFIG);
    return;
  }
  const relative = url.pathname === '/' ? '/index.html' : url.pathname;
  const resolved = path.join(ROOT, path.normalize(relative).replace(/^(\.\.[/\\])+/, ''));
  if (!resolved.startsWith(ROOT)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  await serveStatic(res, resolved);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[a9-official] fixture preview: http://127.0.0.1:${PORT}/`);
  console.log('[a9-official] all /api data is fixture data, never real balances or chain state');
});
