// A9 官网数据层。
//
// 约定（与 a9-mini-app/js/data.js 保持一致）：
// - 端点表与协议常量来自构建期生成的 ./shared/contract.mjs，官网不再各自硬编码；
// - 所有响应信封为 { ok:true, data, ts } / { ok:false, error:{ code, message } }；
// - 读取请求带可取消超时（默认 5s），可做有界重试；写入重试必须复用同一个幂等键；
// - 用户接口、Cookie 响应与订单响应一律 no-store；
// - 401 视为会话失效：清空私有视图并广播事件，绝不回退到「已连接钱包 = 已登录」。
import { ENDPOINTS, PROTOCOL_SPECS } from './shared/contract.mjs';

const ENV = {
  isLocal: typeof location !== 'undefined' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname),
};

function siteConfig() {
  const injected = (typeof window !== 'undefined' && window.__A9_WEB_CONFIG__) || {};
  const apiBase = typeof injected.apiBase === 'string'
    ? injected.apiBase
    : (ENV.isLocal ? '' : 'https://api.a9.lat');
  return {
    apiBase: String(apiBase).replace(/\/$/, ''),
    mode: 'live',
    lockMode: injected.lockMode !== false,
    liveFundsEnabled: injected.liveFundsEnabled === true,
    allowedLiveActions: Array.isArray(injected.allowedLiveActions) ? injected.allowedLiveActions.slice() : [],
    network: injected.network || 'mainnet',
    siteOrigin: injected.siteOrigin || (typeof location !== 'undefined' ? location.origin : 'https://a9.lat'),
    requestTimeoutMs: Number(injected.requestTimeoutMs) || 5000,
  };
}

export const site = siteConfig();
export { PROTOCOL_SPECS };

const SESSION_LOST_EVENT = 'a9:session-lost';

export class ApiError extends Error {
  constructor(code, message, status = 0, retryable = false) {
    super(message || code);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

/** 面向用户的安全文案；内部错误码绝不原样透出。 */
const MESSAGES = {
  zh: {
    NETWORK: '网络连接失败，请检查网络后重试。',
    TIMEOUT: '请求超时，请稍后重试。',
    UNAUTHORIZED: '登录已失效，请重新验证钱包。',
    ORIGIN_FORBIDDEN: '当前站点来源未被接口允许。',
    RATE_LIMITED: '请求过于频繁，请稍后再试。',
    PENDING_ORDER_LIMIT: '未支付订单已达上限，请先完成或等待订单过期。',
    IDEMPOTENCY_CONFLICT: '同一请求编号已被用于不同的下单参数，请刷新后重试。',
    PILOT_ACCESS_DENIED: '当前仅向获准的测试账户开放该操作。',
    PRESALE_CLOSED: '宝箱商城当前未开放下单。',
    PRESALE_DISABLED: '宝箱商城尚未配置完成。',
    CHEST_DISABLED: '宝箱功能尚未开放。',
    CARD_MARKET_DISABLED: '冲关卡二级交易暂未开放。',
    CARD_FUSE_DISABLED: '冲关卡合成暂未开放。',
    CARD_STAKE_DISABLED: '插卡参赛暂未开放。',
    QUEST_CARDS_DISABLED: '冲关卡功能尚未开放。',
    SOCIAL_DISABLED: '战队功能尚未开放。',
    NOT_FOUND: '没有找到对应的数据。',
    PRODUCTION_CONFIG_INCOMPLETE: '服务端配置未就绪，暂时无法提供数据。',
    CANDIDATE_CONFIG_INCOMPLETE: '服务端配置未就绪，暂时无法提供数据。',
    PILOT_ALLOWLIST_INVALID: '服务端灰度名单配置有误，写操作已停止。',
    DEPLOYMENT_NOT_READY: '服务端配置未就绪，请稍后重试。',
    AUTH_NETWORK_NOT_CONFIGURED: '服务端钱包网络未配置。',
    PROOF_INVALID: '钱包验证未通过，请重新验证。',
    WALLET_MISMATCH: '当前钱包与已验证会话不一致，请重新验证。',
  },
  en: {
    NETWORK: 'Network request failed. Check your connection and retry.',
    TIMEOUT: 'The request timed out. Please retry.',
    UNAUTHORIZED: 'Your session expired. Verify the wallet again.',
    ORIGIN_FORBIDDEN: 'This site origin is not allowed by the API.',
    RATE_LIMITED: 'Too many requests. Please retry shortly.',
    PENDING_ORDER_LIMIT: 'Too many unpaid orders. Finish one or wait for expiry.',
    IDEMPOTENCY_CONFLICT: 'This request id was already used with different order details.',
    PILOT_ACCESS_DENIED: 'This action is limited to approved test accounts.',
    PRESALE_CLOSED: 'Chest mall ordering is currently closed.',
    PRESALE_DISABLED: 'The chest mall is not configured yet.',
    CHEST_DISABLED: 'Chests are not available yet.',
    CARD_MARKET_DISABLED: 'Quest card trading is not open yet.',
    CARD_FUSE_DISABLED: 'Quest card fusion is not open yet.',
    CARD_STAKE_DISABLED: 'Card staking is not open yet.',
    QUEST_CARDS_DISABLED: 'Quest cards are not available yet.',
    SOCIAL_DISABLED: 'Squads are not available yet.',
    NOT_FOUND: 'No data for this request.',
    PRODUCTION_CONFIG_INCOMPLETE: 'Server configuration is incomplete; data is unavailable.',
    CANDIDATE_CONFIG_INCOMPLETE: 'Server configuration is incomplete; data is unavailable.',
    PILOT_ALLOWLIST_INVALID: 'The server allowlist is misconfigured; writes are stopped.',
    DEPLOYMENT_NOT_READY: 'Server configuration is not ready. Retry later.',
    AUTH_NETWORK_NOT_CONFIGURED: 'The server wallet network is not configured.',
    PROOF_INVALID: 'Wallet verification failed. Verify again.',
    WALLET_MISMATCH: 'The connected wallet differs from the verified session.',
  },
};

export function messageFor(errorOrCode, lang = 'zh') {
  const code = typeof errorOrCode === 'string' ? errorOrCode : errorOrCode?.code;
  const table = MESSAGES[lang === 'en' ? 'en' : 'zh'];
  if (code && table[code]) return table[code];
  const status = typeof errorOrCode === 'object' ? errorOrCode?.status : 0;
  if (status >= 500) return table.DEPLOYMENT_NOT_READY;
  return lang === 'en' ? 'Something went wrong. Please retry.' : '请求未完成，请重试。';
}

const INTERNAL_PATTERN = /PRODUCTION_CONFIG|D1_|ENV\.|wrangler|sqlite|stack|worker\/src\/|node_modules|TypeError|ReferenceError|SQLITE_/i;

function url(pathname) {
  if (/^https?:\/\//.test(pathname)) return pathname;
  return `${site.apiBase}${pathname}`;
}

async function fetchJson(pathname, {
  method = 'GET', body = null, timeoutMs = site.requestTimeoutMs, retries = 0, headers = null, signal = null,
} = {}) {
  const attemptsAllowed = Math.max(0, retries) + 1;
  let lastError = null;
  for (let attempt = 0; attempt < attemptsAllowed; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener?.('abort', onAbort, { once: true });
    try {
      const init = {
        method,
        credentials: 'include',
        cache: 'no-store',
        signal: controller.signal,
        headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(headers || {}) },
      };
      if (body !== null && body !== undefined) init.body = JSON.stringify(body);
      const res = await fetch(url(pathname), init);
      let payload = null;
      try { payload = await res.json(); } catch { payload = null; }
      if (!payload || typeof payload.ok !== 'boolean') {
        throw new ApiError('DEPLOYMENT_NOT_READY', 'unexpected response envelope', res.status, res.status >= 500);
      }
      if (!payload.ok) {
        const code = String(payload.error?.code || (res.status === 401 ? 'UNAUTHORIZED' : 'API_ERROR'));
        const userMessage = INTERNAL_PATTERN.test(String(payload.error?.message || ''))
          ? messageFor(code) : (payload.error?.message || messageFor(code));
        const retryable = res.status === 429 || res.status >= 500;
        throw new ApiError(code, userMessage, res.status, retryable);
      }
      return payload;
    } catch (e) {
      const aborted = e?.name === 'AbortError';
      const err = e instanceof ApiError
        ? e
        : new ApiError(aborted ? 'TIMEOUT' : 'NETWORK', aborted ? 'request timed out' : 'network error', 0, true);
      lastError = err;
      if (err.code === 'UNAUTHORIZED') {
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SESSION_LOST_EVENT));
        throw err;
      }
      const canRetry = err.retryable && attempt + 1 < attemptsAllowed && !signal?.aborted;
      if (!canRetry) throw err;
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
    }
  }
  throw lastError || new ApiError('NETWORK', 'network error', 0, true);
}

export const api = {
  get: (pathname, opts = {}) => fetchJson(pathname, { ...opts, method: 'GET' }),
  post: (pathname, body = null, opts = {}) => fetchJson(pathname, { ...opts, method: 'POST', body }),
  onSessionLost: (handler) => {
    const listener = () => handler();
    window.addEventListener(SESSION_LOST_EVENT, listener);
    return () => window.removeEventListener(SESSION_LOST_EVENT, listener);
  },
};

/** 无网络时应保留页面内最后一次真实结果，并标记为过期；绝不填充样例数据。 */
function withStale(previous, next, fetchedAt) {
  return { data: next, fetchedAt, stale: false, previous: previous || null };
}

function stalify(previous, error) {
  return { data: previous?.data ?? null, fetchedAt: previous?.fetchedAt ?? null, stale: Boolean(previous?.data), error };
}

export const store = {
  config: null,
  rounds: null,
  me: null,
  portfolio: null,
  cards: null,
  chests: null,
  listings: null,
  orders: null,
  presaleOrders: null,
  team: null,
  lastError: null,
};

export async function loadConfig({ signal = null } = {}) {
  try {
    const res = await api.get(ENDPOINTS.config, { signal, timeoutMs: 6000 });
    store.config = withStale(store.config, res.data, res.ts);
    return store.config;
  } catch (e) {
    store.config = stalify(store.config, e);
    return store.config;
  }
}

export async function loadRounds({ signal = null } = {}) {
  try {
    const res = await api.get(ENDPOINTS.rounds, { signal, timeoutMs: 6000 });
    const list = Array.isArray(res.data) ? res.data : [];
    store.rounds = withStale(store.rounds, list, res.ts);
    return store.rounds;
  } catch (e) {
    store.rounds = stalify(store.rounds, e);
    return store.rounds;
  }
}

export async function loadRoundDetail(roundId, { signal = null } = {}) {
  const res = await api.get(ENDPOINTS.round(roundId), { signal });
  return res.data;
}

export async function loadMe({ signal = null } = {}) {
  try {
    const res = await api.get(ENDPOINTS.me, { signal });
    store.me = withStale(store.me, res.data, res.ts);
    return store.me;
  } catch (e) {
    if (e.code === 'UNAUTHORIZED') { store.me = null; return null; }
    store.me = stalify(store.me, e);
    return store.me;
  }
}

export async function loadPortfolio(wallet, { signal = null } = {}) {
  try {
    const res = await api.get(ENDPOINTS.userProfile(wallet), { signal, timeoutMs: 8000 });
    store.portfolio = withStale(store.portfolio, res.data, res.ts);
    return store.portfolio;
  } catch (e) {
    store.portfolio = stalify(store.portfolio, e);
    return store.portfolio;
  }
}

export async function loadCards({ signal = null } = {}) {
  try {
    const res = await api.get(ENDPOINTS.cardsMine, { signal, timeoutMs: 8000 });
    store.cards = withStale(store.cards, res.data, res.ts);
    return store.cards;
  } catch (e) {
    store.cards = stalify(store.cards, e);
    return store.cards;
  }
}

export async function loadChests({ signal = null } = {}) {
  try {
    const res = await api.get(ENDPOINTS.chestsMe, { signal, timeoutMs: 8000 });
    store.chests = withStale(store.chests, res.data, res.ts);
    return store.chests;
  } catch (e) {
    store.chests = stalify(store.chests, e);
    return store.chests;
  }
}

export async function loadListings({ signal = null } = {}) {
  try {
    const res = await api.get(ENDPOINTS.marketListings(), { signal });
    store.listings = withStale(store.listings, res.data, res.ts);
    return store.listings;
  } catch (e) {
    store.listings = stalify(store.listings, e);
    return store.listings;
  }
}

export async function loadMarketOrders({ signal = null } = {}) {
  try {
    const res = await api.get(ENDPOINTS.marketUserOrders, { signal });
    store.orders = withStale(store.orders, res.data, res.ts);
    return store.orders;
  } catch (e) {
    store.orders = stalify(store.orders, e);
    return store.orders;
  }
}

export async function loadTeam(wallet, { signal = null } = {}) {
  try {
    const res = await api.get(ENDPOINTS.teamByWallet(wallet), { signal });
    store.team = withStale(store.team, res.data, res.ts);
    return store.team;
  } catch (e) {
    store.team = stalify(store.team, e);
    return store.team;
  }
}

export async function loadPresaleOrders(wallet, { signal = null } = {}) {
  try {
    const res = await api.get(ENDPOINTS.presaleOrders(wallet), { signal, timeoutMs: 8000 });
    store.presaleOrders = withStale(store.presaleOrders, res.data, res.ts);
    return store.presaleOrders;
  } catch (e) {
    store.presaleOrders = stalify(store.presaleOrders, e);
    return store.presaleOrders;
  }
}

/** 钱包切换 / 断开 / 会话失效时清空一切私有结果，防止串号。 */
export function clearPrivateState() {
  store.me = null;
  store.portfolio = null;
  store.cards = null;
  store.chests = null;
  store.orders = null;
  store.presaleOrders = null;
  store.team = null;
}
