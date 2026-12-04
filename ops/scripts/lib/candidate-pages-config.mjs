// v17 独立候选测试网 Pages 的运行配置生成器（纯函数，无副作用）。
// 目的：候选 runtime-config 的单一来源，可被测试覆盖；部署脚本只负责落盘与上传。
// 硬约束：live + lockMode + testnet；资金总闸默认关闭；必须显式注入独立测试 Bot 句柄，
// 钱包回跳（twaReturnUrl）才不会回落到正式 Bot。
const PRODUCTION_BOT_HANDLE = 'A9_TonBot';
const BOT_HANDLE_RE = /^[A-Za-z0-9_]{5,64}$/;

export const CANDIDATE_TEST_BOT_HANDLE = 'A9_TestnetBot';
export const CANDIDATE_PAGES_ORIGIN = 'https://a9-v17-testnet-candidate.pages.dev';
export const ALLOWED_LIVE_ACTION_KINDS = Object.freeze([
  'presale',
  'promo',
  'card_market',
  'card_fuse',
  'official_cap',
  'stake',
  'claim',
  'early_exit',
]);

function normalizeAllowedLiveActions(raw, liveFundsEnabled) {
  if (raw === undefined) return Object.freeze([]);
  if (!Array.isArray(raw)) throw new Error('allowedLiveActions must be an array');
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !ALLOWED_LIVE_ACTION_KINDS.includes(item)) {
      throw new Error(`allowedLiveActions contains unsupported action: ${String(item)}`);
    }
    if (!out.includes(item)) out.push(item);
  }
  if (!liveFundsEnabled && out.length > 0) {
    throw new Error('allowedLiveActions must be empty when liveFundsEnabled is false');
  }
  return Object.freeze(out);
}

function normalizeHandle(raw) {
  const s = String(raw || '').replace(/^@+/, '').trim();
  return BOT_HANDLE_RE.test(s) ? s : '';
}

function assertHttpsOrigin(raw, label) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { throw new Error(`${label} must be a valid URL`); }
  if (u.protocol !== 'https:') throw new Error(`${label} must be https`);
  if (u.username || u.password || raw.includes('@')) throw new Error(`${label} must not carry credentials`);
  if (u.pathname !== '/' || u.search || u.hash) throw new Error(`${label} must be a bare origin`);
  return u.origin;
}

/** 候选 Pages 不得使用生产域名。 */
export const PRODUCTION_HOSTS = new Set(['app.a9.lat', 'api.a9.lat', 'a9.lat']);
function assertNotProduction(origin, label) {
  const host = new URL(origin).hostname;
  if (PRODUCTION_HOSTS.has(host)) throw new Error(`${label} must not point at a production host`);
}

/**
 * @param {{ apiOrigin: string, liveFundsEnabled?: boolean, allowedLiveActions?: string[], botHandle?: string }} input
 * @returns Readonly<Record<string, unknown>>
 */
export function buildCandidateRuntimeConfig({
  apiOrigin,
  liveFundsEnabled,
  allowedLiveActions = [],
  botHandle = CANDIDATE_TEST_BOT_HANDLE,
} = {}) {
  // 不给默认值：资金总闸必须由调用方显式声明，缺省即报错（失败关闭）。
  if (typeof liveFundsEnabled !== 'boolean') throw new Error('liveFundsEnabled must be an explicit boolean');
  const actions = normalizeAllowedLiveActions(allowedLiveActions, liveFundsEnabled);
  const apiBase = assertHttpsOrigin(apiOrigin, 'apiOrigin');
  assertNotProduction(apiBase, 'apiOrigin');
  if (apiBase !== CANDIDATE_PAGES_ORIGIN) throw new Error('apiOrigin must be the candidate Pages origin for same-origin sessions');
  const handle = normalizeHandle(botHandle);
  if (!handle) throw new Error('botHandle must be a valid Telegram bot username');
  if (handle.toLowerCase() === PRODUCTION_BOT_HANDLE.toLowerCase()) throw new Error(`botHandle must not be the production handle ${PRODUCTION_BOT_HANDLE}`);
  return Object.freeze({
    mode: 'live',
    lockMode: true,
    network: 'testnet',
    apiBase,
    allowedApiOrigins: Object.freeze([apiBase]),
    liveFundsEnabled,
    allowedLiveActions: actions,
    botHandle: handle,
    stakeProtocolVersion: 'v17',
  });
}

export function renderRuntimeConfigJs(cfg, comment = '/** 独立 v17 Testnet 候选环境运行配置（绝非主网）。 */') {
  return `${comment}\nwindow.__A9_CONFIG__ = ${JSON.stringify(cfg, null, 2)};\n`;
}

export function buildCandidateManifest(pagesOrigin) {
  const origin = assertHttpsOrigin(pagesOrigin, 'pagesOrigin');
  assertNotProduction(origin, 'pagesOrigin');
  return {
    url: origin,
    name: 'A9',
    iconUrl: `${origin}/assets/token/a9-token-2048.png`,
    termsOfUseUrl: `${origin}/terms.html`,
    privacyPolicyUrl: `${origin}/privacy.html`,
  };
}

export function buildCandidateTokenMetadata(pagesOrigin, botHandle = CANDIDATE_TEST_BOT_HANDLE) {
  const origin = assertHttpsOrigin(pagesOrigin, 'pagesOrigin');
  assertNotProduction(origin, 'pagesOrigin');
  const handle = normalizeHandle(botHandle);
  if (!handle || handle.toLowerCase() === PRODUCTION_BOT_HANDLE.toLowerCase()) throw new Error('botHandle must be an isolated test bot username');
  return {
    name: 'A9',
    symbol: 'A9',
    decimals: '9',
    description: 'A9 is a token on the TON testnet used in the Price-Unlock protocol. Participants can lock A9 to enter price-challenge rounds and may receive rewards according to the protocol rules.',
    image: `${origin}/assets/token/a9-token-2048.png`,
    websites: [origin],
    social: [`https://t.me/${handle}`],
  };
}
