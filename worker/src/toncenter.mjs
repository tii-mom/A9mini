// A9 Protocol v15/v16 — Zero-dependency TonCenter v2/v3 HTTP client for live chain sync,
// cursor-paginated inbound scanning & downstream payout verification.
import { addressKey } from './ton-address.mjs';
import { parseBoc } from './ton-cell.mjs';
import { derivePayoutQueryId, derivePayoutCandidateQueryIds, MAX_PAYOUT_ATTEMPTS } from './presale-hotwallet.mjs';

const VALID_ACCOUNT_STATES = new Set(['active', 'uninitialized', 'frozen']);
const OP_JETTON_TRANSFER_NOTIFICATION = 0x7362d09c;
// 按 apiBase 共享实例间节流槽位，避免同进程并发多实例突破 TonCenter 配额。
const SHARED_NEXT_ALLOWED_AT = new Map();

function deriveV3Base(v2Base) {
  const clean = String(v2Base || '').replace(/\/+$/, '');
  if (/\/api\/v3$/i.test(clean)) return clean;
  if (/\/api\/v2$/i.test(clean)) return clean.replace(/\/api\/v2$/i, '/api/v3');
  return `${clean}/v3`;
}

// A successful HTTP status is not proof of a successful indexer query. Never
// turn an error envelope, missing list, or malformed page into an empty scan.
function payoutPage(body, field, pageSize) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || body.ok === false || body.success === false || body.error
      || (body.errors && (!Array.isArray(body.errors) || body.errors.length))
      || (Number(body.code) >= 400)) return null;
  const rows = Object.hasOwn(body, field) ? body[field] : body.result;
  if (!Array.isArray(rows) || rows.length > pageSize
      || rows.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) return null;
  const unsignedInteger = (value) => (typeof value === 'string' && /^\d+$/.test(value))
    || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  if (rows.some((row) => typeof row.destination !== 'string' || !row.destination.trim()
      || !unsignedInteger(field === 'messages' ? row.value : row.amount)
      || (field === 'jetton_transfers' && !unsignedInteger(row.query_id)))) return null;
  return rows;
}

function readStandardAddress(cell, bitOffset) {
  if (!cell || cell.bits < bitOffset + 267) return null;
  if (cell.readBits(bitOffset, 2) !== 2n || cell.readBits(bitOffset + 2, 1) !== 0n) return null;
  let workchain = Number(cell.readBits(bitOffset + 3, 8));
  if (workchain > 127) workchain -= 256;
  const hash = cell.readBits(bitOffset + 11, 256).toString(16).padStart(64, '0');
  return { address: `${workchain}:${hash}`, nextOffset: bitOffset + 267 };
}

/** Decode the upstream TEP-74 TransferNotification enough to prove the payer. */
export function decodeTransferNotification(bodyBoc) {
  try {
    const roots = parseBoc(bodyBoc);
    if (roots.length !== 1 || roots[0].bits < 32 + 64 + 4) return null;
    const cell = roots[0];
    if (Number(cell.readBits(0, 32)) !== OP_JETTON_TRANSFER_NOTIFICATION) return null;
    const queryId = cell.readBits(32, 64);
    const amountBytes = Number(cell.readBits(96, 4));
    if (amountBytes > 15 || cell.bits < 100 + amountBytes * 8) return null;
    const amountRaw = cell.readBits(100, amountBytes * 8).toString();
    const sender = readStandardAddress(cell, 100 + amountBytes * 8);
    if (!sender) return null;
    return { queryId, amountRaw, transferInitiator: sender.address };
  } catch {
    return null;
  }
}

// The HTTP and Cron paths can examine the same order concurrently. A stale
// observer may neither move a newer checkpoint backwards nor remove it.
async function openScanCheckpoint(db, id, type, account) {
  const prior = db && await db.prepare(
    'SELECT detail_json FROM quest_card_events WHERE event_id = ? AND event_type = ?',
  ).bind(id, type).first();
  return {
    value: prior && JSON.parse(prior.detail_json),
    async save(value) {
      if (prior) {
        await db.prepare('UPDATE quest_card_events SET detail_json = ? WHERE event_id = ? AND detail_json = ?')
          .bind(JSON.stringify(value), id, prior.detail_json).run();
      } else if (db) {
        await db.prepare(`INSERT OR IGNORE INTO quest_card_events
          (event_id,event_type,actor_user_id,detail_json,created_at) VALUES(?,?,?,?,?)`)
          .bind(id, type, account, JSON.stringify(value), Math.floor(Date.now() / 1000)).run();
      }
    },
    async clear() {
      if (!prior) return true;
      const removed = await db.prepare('DELETE FROM quest_card_events WHERE event_id = ? AND detail_json = ?')
        .bind(id, prior.detail_json).run();
      return removed.meta?.changes === 1;
    },
  };
}

export class TonCenterClient {
  constructor({ apiBase, v3ApiBase = null, apiKey = '', testnet = false, preferV3Inbound = null, fetchImpl = globalThis.fetch, minIntervalMs = null, maxRetries = 3, timeoutMs = 8000 } = {}) {
    if (!apiBase) throw new Error('TONCENTER_API_BASE is required');
    this.apiBase = apiBase.replace(/\/+$/, '');
    this.v3ApiBase = v3ApiBase ? String(v3ApiBase).replace(/\/+$/, '') : deriveV3Base(this.apiBase);
    this.apiKey = apiKey;
    this.testnet = Boolean(testnet) || /testnet/i.test(this.apiBase);
    // 真实 TonCenter 节点优先使用基于索引库的 v3 /transactions 扫链，避免 v2 archival=false 命中剪枝块报 HTTP 500 并提供真实 mc_block_seqno 终局性
    this.preferV3Inbound = preferV3Inbound !== null ? Boolean(preferV3Inbound) : /toncenter\.com/i.test(this.apiBase);
    // Cloudflare workerd 禁止将 globalThis.fetch 挂载到实例上以 this.fetch(...) 方式调用（会触发 Illegal invocation）
    this.fetch = fetchImpl === globalThis.fetch && typeof globalThis.fetch === 'function'
      ? (...args) => globalThis.fetch(...args)
      : fetchImpl;
    this.minIntervalMs = minIntervalMs ?? (apiKey ? 0 : 1100);
    this.maxRetries = maxRetries;
    this.timeoutMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : 8000;
    this._nextAllowedAt = 0;
  }

  async _requestUrl(fullUrl, pathLabel, options = {}) {
    const headers = { 'content-type': 'application/json', ...(options.headers || {}) };
    if (this.apiKey) headers['X-API-Key'] = this.apiKey;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      if (this.minIntervalMs > 0) {
        const now = Date.now();
        const sharedNext = SHARED_NEXT_ALLOWED_AT.get(this.apiBase) || 0;
        const slot = Math.max(now, this._nextAllowedAt, sharedNext);
        const nextAllowed = slot + this.minIntervalMs;
        this._nextAllowedAt = nextAllowed;
        SHARED_NEXT_ALLOWED_AT.set(this.apiBase, nextAllowed);
        const wait = slot - now;
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      }
      const signal = options.signal || (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(this.timeoutMs) : undefined);
      let res;
      try {
        res = await this.fetch(fullUrl, { ...options, headers, ...(signal ? { signal } : {}) });
      } catch (e) {
        if (attempt < this.maxRetries) {
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          continue;
        }
        throw new Error(`TonCenter network/timeout error on ${pathLabel}: ${e?.message || e}`);
      }
      if (res.ok) {
        try {
          return await res.json();
        } catch (e) {
          if (attempt < this.maxRetries) {
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            continue;
          }
          throw new Error(`TonCenter JSON parse error on ${pathLabel}: ${e?.message || e}`);
        }
      }
      try { res.body?.cancel?.(); } catch {}
      if ((res.status === 429 || res.status === 503) && attempt < this.maxRetries) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        continue;
      }
      if ((res.status === 500 || res.status === 502 || res.status === 504 || res.status === 542) && attempt < this.maxRetries) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        continue;
      }
      throw new Error(`TonCenter HTTP ${res.status} on ${pathLabel}`);
    }
    throw new Error(`TonCenter request exhausted retries on ${pathLabel}`);
  }

  async _request(path, options = {}) {
    return this._requestUrl(`${this.apiBase}${path}`, path, options);
  }

  async _requestV3(path, options = {}) {
    return this._requestUrl(`${this.v3ApiBase}${path}`, `v3:${path}`, options);
  }

  /** Call a TON get-method via TonCenter v2 /runGetMethod and return stack array. */
  async runGetMethod(address, method, stack = []) {
    const body = await this._request('/runGetMethod', {
      method: 'POST',
      body: JSON.stringify({ address, method, stack }),
    });
    if (!body?.ok || body?.result?.exit_code !== 0) {
      const err = new Error(`runGetMethod ${method} failed (exit=${body?.result?.exit_code})`);
      if (body?.ok && body?.result && typeof body.result.exit_code === 'number') {
        err.isTvmError = true;
        err.exitCode = body.result.exit_code;
      }
      throw err;
    }
    if (!Array.isArray(body.result.stack)) {
      throw new Error(`runGetMethod ${method} returned invalid stack`);
    }
    return body.result.stack;
  }

  /** Read a deployed wallet's ed25519 public key (get_public_key) as 64-char hex, or null. */
  async fetchWalletPublicKey(walletAddress) {
    const s = await this.runGetMethod(walletAddress, 'get_public_key');
    const n = TonCenterClient.parseStrictNum(s[0], { allowNegative: false });
    if (n === null || n <= 0n) return null;
    return n.toString(16).padStart(64, '0');
  }

  /**
   * 读取链上账户活跃状态与当前已部署代码 BoC（供 WalletTg 校验及未部署账户判零核查使用）。
   * 严格要求 body.result.state 存在且属于已知状态（active / uninitialized / frozen），
   * 缺失或非法时显式抛错，绝不默认当作 uninitialized。
   */
  async fetchWalletAccountState(walletAddress) {
    const q = new URLSearchParams({ address: walletAddress });
    const body = await this._request(`/getAddressInformation?${q.toString()}`, { method: 'GET' });
    if (!body?.ok || !body?.result || typeof body.result !== 'object') {
      throw new Error('getAddressInformation returned invalid response');
    }
    const rawState = typeof body.result.state === 'string' ? body.result.state.trim() : '';
    if (!VALID_ACCOUNT_STATES.has(rawState)) {
      throw new Error(`getAddressInformation missing or invalid account state: ${rawState || '<empty>'}`);
    }
    const rawBalance = body.result.balance !== undefined && body.result.balance !== null
      ? String(body.result.balance).trim()
      : '';
    const balanceNano = /^\d+$/.test(rawBalance) ? rawBalance : null;
    return {
      state: rawState,
      balanceNano,
      codeBoc: typeof body.result.code === 'string' && body.result.code.length > 0 ? body.result.code : null,
    };
  }

  /** Read native GRAM balance (in nano) of an account; throws if RPC response omits valid balance. */
  async fetchAccountBalanceNano(walletAddress) {
    const info = await this.fetchWalletAccountState(walletAddress);
    if (info.balanceNano === null) {
      throw new Error('getAddressInformation missing valid numeric balance');
    }
    return BigInt(info.balanceNano);
  }

  /**
   * Read JettonMaster.get_jetton_data() and strictly distinguish exact addr_none$00 / TVM null /
   * empty TVM list (renounced) from active admin address or malformed stack items.
   * Never infer renouncement from mintable === 0 alone.
   */
  async fetchJettonMasterState(jettonMasterAddress) {
    const s = await this.runGetMethod(jettonMasterAddress, 'get_jetton_data');
    if (!Array.isArray(s) || s.length < 3) {
      throw new Error(`get_jetton_data returned truncated stack (len=${s?.length ?? 0})`);
    }
    const supply = TonCenterClient.parseStrictNum(s[0], { allowNegative: false });
    const mintableFlag = TonCenterClient.parseStrictNum(s[1], { allowNegative: true });
    if (supply === null || (mintableFlag !== 0n && mintableFlag !== -1n)) {
      throw new Error('get_jetton_data returned invalid supply or mintable flag');
    }
    const addrItem = s[2];
    if (!Array.isArray(addrItem) || addrItem.length < 1) {
      throw new Error('get_jetton_data missing admin_address stack item');
    }
    let adminAddress = null;
    const itemKind = addrItem[0];
    if (itemKind === 'list') {
      const payload = addrItem[1];
      if (!payload || typeof payload !== 'object' || !Array.isArray(payload.elements) || payload.elements.length !== 0) {
        throw new Error('get_jetton_data admin_address list must be empty TVM null list');
      }
      adminAddress = null;
    } else if (itemKind === 'null') {
      adminAddress = null;
    } else if (itemKind === 'slice' || itemKind === 'cell') {
      const addrBoc = addrItem[1]?.bytes;
      if (typeof addrBoc !== 'string' || !addrBoc) {
        throw new Error('get_jetton_data missing admin_address slice BOC');
      }
      const roots = parseBoc(addrBoc);
      if (roots.length !== 1) throw new Error('get_jetton_data admin_address BOC must have 1 root');
      const root = roots[0];
      if (root.bits === 2 && root.refs.length === 0 && root.readBits(0, 2) === 0n) {
        adminAddress = null;
      } else {
        adminAddress = decodeAddressFromCellBoc(addrBoc, { testnet: this.testnet });
        if (!adminAddress) throw new Error('get_jetton_data admin_address is neither addr_none nor addr_std');
      }
    } else {
      throw new Error(`get_jetton_data unsupported admin_address stack type: ${String(itemKind)}`);
    }
    const mintable = mintableFlag === -1n;
    return {
      totalSupplyRaw: supply.toString(),
      mintable,
      adminAddress,
      adminRenounced: !mintable && adminAddress === null,
    };
  }

  /**
   * 严格解析 TonCenter stack 中的数值项 ['num', '0x...' | '-0x...' | '123'] -> BigInt | null。
   * 缺失、类型错误、空字符串、非法格式或不允许负数时返回 null（绝不静默当 0n）。
   */
  static parseStrictNum(item, { allowNegative = false } = {}) {
    if (!Array.isArray(item) || item.length < 2 || item[0] !== 'num' || typeof item[1] !== 'string') {
      return null;
    }
    const raw = item[1].trim();
    if (!raw || !/^-?(?:0[xX][0-9a-fA-F]+|\d+)$/.test(raw)) return null;
    let val;
    try {
      val = (raw.startsWith('-0x') || raw.startsWith('-0X'))
        ? -BigInt(raw.slice(1))
        : BigInt(raw);
    } catch {
      return null;
    }
    if (!allowNegative && val < 0n) return null;
    return val;
  }

  /** Parse num entry from TonCenter stack: ['num', '0x...' | '-0x...'] -> BigInt */
  static parseNum(item) {
    const parsed = TonCenterClient.parseStrictNum(item, { allowNegative: true });
    return parsed === null ? 0n : parsed;
  }

  /** Read v16.2 RoundController.get_protocol_state() directly from chain (strict stack validation). */
  async fetchProtocolState(roundControllerAddress) {
    const s = await this.runGetMethod(roundControllerAddress, 'get_protocol_state');
    if (!Array.isArray(s) || s.length < 9) {
      throw new Error(`get_protocol_state returned truncated stack (len=${s?.length ?? 0})`);
    }
    const reqNum = (idx, label) => {
      const v = TonCenterClient.parseStrictNum(s[idx], { allowNegative: false });
      if (v === null) throw new Error(`get_protocol_state invalid ${label} at stack[${idx}]`);
      return v;
    };
    const isV162 = s.length >= 10;
    const pendingTeamReleaseRaw = isV162 ? reqNum(8, 'pendingTeamReleaseRaw').toString() : '0';
    const pendingBurnRaw = isV162 ? reqNum(9, 'pendingBurnRaw').toString() : '0';
    const activeLockedRounds = isV162 ? 0n : reqNum(8, 'activeLockedRounds');
    return {
      currentRoundId: Number(reqNum(0, 'currentRoundId')),
      successCount: Number(reqNum(1, 'successCount')),
      poolRemainingRaw: reqNum(2, 'poolRemainingRaw').toString(),
      carryRaw: reqNum(3, 'carryRaw').toString(),
      teamPoolRemainingRaw: reqNum(4, 'teamPoolRemainingRaw').toString(),
      teamCarryRaw: reqNum(5, 'teamCarryRaw').toString(),
      lastSuccessAt: Number(reqNum(6, 'lastSuccessAt')),
      endAt: Number(reqNum(7, 'endAt')),
      pendingTeamReleaseRaw,
      pendingBurnRaw,
      activeLockedRounds: activeLockedRounds <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(activeLockedRounds) : null,
      activeLockedRoundsRaw: activeLockedRounds.toString(),
    };
  }

  /** Read RoundController.get_round(roundId) directly from chain (16-item v17, 15-item v16.2 & legacy 17-item stack). */
  async fetchRound(roundControllerAddress, roundId) {
    const s = await this.runGetMethod(roundControllerAddress, 'get_round', [['num', String(roundId)]]);
    if (!Array.isArray(s) || (s.length !== 16 && s.length !== 15 && s.length < 17)) {
      throw new Error(`get_round(${roundId}) returned truncated stack (len=${s?.length ?? 0})`);
    }
    const reqNum = (idx, label) => {
      const v = TonCenterClient.parseStrictNum(s[idx], { allowNegative: false });
      if (v === null) throw new Error(`get_round(${roundId}) invalid ${label} at stack[${idx}]`);
      return v;
    };
    const isV17 = s.length === 16;
    const isV162 = s.length === 15;
    const totalStakeRaw = reqNum(6, 'totalStakeRaw').toString();
    const slot7Raw = reqNum(7, isV17 ? 'earlyStakeRaw' : 'totalWeightRaw').toString();
    return {
      status: Number(reqNum(0, 'status')),
      targetPriceUsdE8: reqNum(1, 'targetPriceUsdE8').toString(),
      twap24hUsdE8: reqNum(2, 'twap24hUsdE8').toString(),
      stakeOpenAt: Number(reqNum(3, 'stakeOpenAt')),
      stakeCloseAt: Number(reqNum(4, 'stakeCloseAt')),
      settledAt: Number(reqNum(5, 'settledAt')),
      totalStakeRaw,
      earlyStakeRaw: isV17 ? slot7Raw : '0',
      totalWeightRaw: isV17 ? totalStakeRaw : slot7Raw,
      rewardBudgetRaw: reqNum(8, 'rewardBudgetRaw').toString(),
      qualifiedCandles: Number(reqNum(9, 'qualifiedCandles')),
      candleHash: `0x${reqNum(10, 'candleHash').toString(16).padStart(64, '0')}`,
      immediateBps: Number(reqNum(11, 'immediateBps')),
      vestingSeconds: (isV17 || isV162) ? Number(reqNum(12, 'vestingSeconds')) : 3456000,
      earlyWindowSeconds: isV17 ? Number(reqNum(13, 'earlyWindowSeconds')) : 21600,
      lockedSlices: (isV17 || isV162) ? 0 : Number(reqNum(12, 'lockedSlices')),
      unlockedSlices: (isV17 || isV162) ? 0 : Number(reqNum(13, 'unlockedSlices')),
      burnedSlices: (isV17 || isV162) ? 0 : Number(reqNum(14, 'burnedSlices')),
      lockedTotalRaw: reqNum(isV17 ? 14 : (isV162 ? 13 : 15), 'lockedTotalRaw').toString(),
      stakeCount: Number(reqNum(isV17 ? 15 : (isV162 ? 14 : 16), 'stakeCount')),
    };
  }

  /**
   * 判定 TON 标准的「未初始化账户 non-bounceable 纯收款」：
   * 账户处于 uninit/nonexist 时收到 bounce=false 的普通 GRAM 转账，TVM 会跳过 compute（no_state）
   * 并按 TL-B 标记 description.aborted=true，但资金已全额记入 credit_ph 且未发生 bounce。
   * 仅当全部 5 项条件严格同时满足时才视为合法入账，其余任何 aborted 均继续拒绝。
   */
  _isUninitNoStateCredit(tx, inMsg, valBig) {
    const d = tx?.description;
    if (!d || d.aborted !== true || d.destroyed === true) return false;
    if (d.bounce) return false;
    if (inMsg?.bounced === true || inMsg?.bounce !== false) return false;
    const c = d.compute_ph;
    if (!c || c.skipped !== true || c.reason !== 'no_state') return false;
    try {
      const credited = BigInt(String(d.credit_ph?.credit ?? '0'));
      return credited > 0n && credited === valBig;
    } catch {
      return false;
    }
  }

  /**
   * 规范化单条 TonCenter v2 交易记录。
   * 仅当未发生 bounced/aborted（或满足严格 uninit no_state 纯收款）且具备完整 txHash 时作为有效入账候选。
   */
  _normalizeInboundTx(tx, hotWalletAddress, { requireMasterchainFinality = false } = {}) {
    const inMsg = tx?.in_msg;
    if (!inMsg || !inMsg.source) return null;
    const hash = tx.transaction_id?.hash;
    if (!hash) return null;
    const lt = tx.transaction_id?.lt ? String(tx.transaction_id.lt) : null;
    const memo = typeof inMsg.message === 'string' ? inMsg.message.trim() : '';
    const mcConfirmed = tx.finality === 'finalized'
      || Number(tx.mc_block_seqno || 0) > 0
      || (tx.finality === undefined && !requireMasterchainFinality);
    const valBig = BigInt(String(inMsg.value || '0'));
    const rawAborted = Boolean(tx.description?.aborted);
    const effectiveAborted = rawAborted && !this._isUninitNoStateCredit(tx, inMsg, valBig);
    return {
      txHash: hash,
      lt,
      finality: mcConfirmed ? 'finalized' : 'pending',
      to: inMsg.destination || hotWalletAddress,
      from: inMsg.source,
      valueNano: String(inMsg.value || '0'),
      memo,
      bounced: Boolean(inMsg.bounced),
      aborted: effectiveAborted,
      utime: Number(tx.utime || 0),
    };
  }

  /**
   * Fetch recent inbound TON transfers to a hot wallet (promo or presale).
   * Preserves real destination, bounced, and aborted flags so failed bouncebacks
   * are never mistaken for new customer deposits.
   */
  async fetchInboundTransfers(hotWalletAddress, limit = 30) {
    const q = new URLSearchParams({ address: hotWalletAddress, limit: String(limit), archival: 'false' });
    const body = await this._request(`/getTransactions?${q.toString()}`, { method: 'GET' });
    if (!body?.ok || !Array.isArray(body.result)) return [];
    const out = [];
    for (const tx of body.result) {
      const norm = this._normalizeInboundTx(tx, hotWalletAddress);
      if (norm) out.push(norm);
    }
    return out;
  }

  _normalizeV3InboundTx(tx, hotWalletAddress, { requireMasterchainFinality = true } = {}) {
    const inMsg = tx?.in_msg;
    if (!inMsg || !inMsg.source || !tx?.hash || !tx?.lt) return null;
    if (tx?.emulated === true) return null;
    if (inMsg.bounced === true) return null;
    const val = BigInt(inMsg.value || '0');
    if (val <= 0n) return null;
    if (tx?.description?.aborted === true && !this._isUninitNoStateCredit(tx, inMsg, val)) return null;

    const mcSeqno = Number(tx.mc_block_seqno || 0);
    const hasMcFinality = Number.isFinite(mcSeqno) && mcSeqno > 0;
    if (requireMasterchainFinality && !hasMcFinality) return null;

    let memo = '';
    const decoded = inMsg.message_content?.decoded;
    if (decoded && typeof decoded.comment === 'string') {
      memo = decoded.comment.trim();
    } else if (typeof inMsg.comment === 'string') {
      memo = inMsg.comment.trim();
    }
    return {
      txHash: String(tx.hash),
      lt: String(tx.lt),
      utime: Number(tx.now || 0),
      to: String(inMsg.destination || tx.account || hotWalletAddress),
      from: String(inMsg.source),
      valueNano: val.toString(),
      memo,
      finality: hasMcFinality ? 'finalized' : 'unconfirmed',
      mcBlockSeqno: hasMcFinality ? mcSeqno : null,
    };
  }

  async _fetchInboundTransfersSinceV3(
    hotWalletAddress,
    { cursorLt = null, cursorHash = null, pageSize = 50, maxPages = 20, startUtime = 0 } = {},
  ) {
    if (!Number.isSafeInteger(startUtime) || startUtime < 0) throw new Error('Invalid inbound scan startUtime');
    pageSize = Math.min(100, Math.max(1, Math.floor(Number(pageSize) || 50)));
    maxPages = Math.min(100, Math.max(1, Math.floor(Number(maxPages) || 20)));
    const stopLt = cursorLt ? BigInt(cursorLt) : 0n;
    let currentStartLt = stopLt;
    const collected = [];
    let newestCursor = null;
    let truncated = false;
    let hasUnfinalized = false;
    const seenPages = new Set();
    for (let page = 0; page < maxPages; page += 1) {
      // A cold scan starts at the explicit ledger epoch (genesis by default), never at the newest page.
      // Every saved prefix is contiguous; the existing chain_scan_cursors table is sufficient to resume it.
      const params = new URLSearchParams({ account: hotWalletAddress, limit: String(pageSize),
        start_lt: currentStartLt.toString(), sort: 'asc' });
      if (!cursorLt && startUtime > 0) params.set('start_utime', String(startUtime));
      const body = await this._requestV3(`/transactions?${params}`, { method: 'GET' });
      if (!body || body.ok === false || body.success === false || body.error
          || (body.errors && (!Array.isArray(body.errors) || body.errors.length)) || Number(body.code) >= 400
          || !Array.isArray(body.transactions)
          || body.transactions.length > pageSize) throw new Error('Invalid inbound transaction page');
      const rows = body.transactions;
      const fingerprint = JSON.stringify(rows);
      if (rows.length && seenPages.has(fingerprint)) throw new Error('Repeated inbound transaction page');
      seenPages.add(fingerprint);
      let lastLt = null;
      for (const tx of rows) {
        if (!tx?.hash || !/^[1-9]\d*$/.test(String(tx.lt || '')))
          throw new Error('Invalid inbound transaction boundary');
        const lt = BigInt(tx.lt);
        if (lt < currentStartLt || (lastLt !== null && lt <= lastLt))
          throw new Error('Non-monotonic inbound transaction page');
        lastLt = lt;
        if (!Number.isSafeInteger(tx.mc_block_seqno) || tx.mc_block_seqno <= 0) {
          hasUnfinalized = true;
          break;
        }
        if (cursorLt && lt === stopLt) {
          if (cursorHash && tx.hash !== cursorHash) throw new Error('Inbound cursor hash mismatch');
          continue;
        }
        newestCursor = { lt: String(tx.lt), hash: String(tx.hash) };
        const normalized = this._normalizeV3InboundTx(tx, hotWalletAddress, { requireMasterchainFinality: true });
        if (normalized) collected.push(normalized);
      }
      if (hasUnfinalized || rows.length < pageSize) break;
      if (lastLt === null) throw new Error('Inbound page has no continuation boundary');
      currentStartLt = lastLt + 1n;
      if (page === maxPages - 1) truncated = true;
    }
    return { transfers: collected, nextCursor: newestCursor, reachedCursor: true, truncated, hasUnfinalized,
      scanComplete: !truncated && !hasUnfinalized,
      canAdvanceCursor: Boolean(newestCursor) || (!truncated && !hasUnfinalized) };
  }

  /**
   * 基于持久化 (lt, hash) 游标向后分页补扫全部增量入账，彻底突破 30 笔窗口上限。
   * - 真实 TonCenter 优先走索引库 v3 /transactions（抗剪枝块 500 并自带 mc_block_seqno 主链终局）；
   * - 非 TonCenter 或自定义端点先走 v2 /getTransactions，遇 HTTP 5xx 自动降级到 v3 /transactions；
   * - 按 lt 升序（由旧到新）返回增量 transfers，保证消费顺序确定。
   */
  async fetchInboundTransfersSince(
    hotWalletAddress,
    { cursorLt = null, cursorHash = null, pageSize = 50, maxPages = 20, requireMasterchainFinality = false, startUtime = 0 } = {},
  ) {
    if (this.preferV3Inbound || startUtime > 0) {
      return this._fetchInboundTransfersSinceV3(hotWalletAddress, {
        cursorLt,
        cursorHash,
        pageSize,
        maxPages,
        requireMasterchainFinality: true,
        startUtime,
      });
    }

    const stopLt = cursorLt ? BigInt(cursorLt) : null;
    const seenHashes = new Set();
    const collected = [];
    const seenAll = [];
    let pageLt = null;
    let pageHash = null;
    let reachedCursor = stopLt === null;
    let truncated = false;

    try {
      for (let page = 0; page < maxPages; page += 1) {
        const params = { address: hotWalletAddress, limit: String(pageSize), archival: 'false' };
        if (pageLt && pageHash) {
          params.lt = pageLt;
          params.hash = pageHash;
        }
        const q = new URLSearchParams(params);
        const body = await this._request(`/getTransactions?${q.toString()}`, { method: 'GET' });
        const rows = body?.ok && Array.isArray(body.result) ? body.result : [];
        if (!rows.length) {
          reachedCursor = true;
          break;
        }

        let hitBoundary = false;
        for (const tx of rows) {
          const hash = tx?.transaction_id?.hash;
          const ltStr = tx?.transaction_id?.lt ? String(tx.transaction_id.lt) : null;
          if (!hash || !ltStr) continue;

          if (stopLt !== null && (BigInt(ltStr) < stopLt || (BigInt(ltStr) === stopLt && (!cursorHash || hash === cursorHash)))) {
            hitBoundary = true;
            reachedCursor = true;
            break;
          }
          if (seenHashes.has(hash)) continue;
          seenHashes.add(hash);

          const mcConfirmed = tx.finality === 'finalized'
            || Number(tx.mc_block_seqno || 0) > 0
            || (tx.finality === undefined && !requireMasterchainFinality);
          seenAll.push({ lt: ltStr, hash, finalized: mcConfirmed });

          const norm = this._normalizeInboundTx(tx, hotWalletAddress, { requireMasterchainFinality });
          if (norm) collected.push(norm);
        }

        if (hitBoundary || rows.length < pageSize) {
          reachedCursor = true;
          break;
        }
        const oldest = rows[rows.length - 1];
        const nextLt = oldest?.transaction_id?.lt ? String(oldest.transaction_id.lt) : null;
        const nextHash = oldest?.transaction_id?.hash || null;
        if (!nextLt || !nextHash || (nextLt === pageLt && nextHash === pageHash)) {
          break;
        }
        pageLt = nextLt;
        pageHash = nextHash;
        if (page === maxPages - 1) truncated = !reachedCursor;
      }
    } catch (e) {
      if (this.v3ApiBase && /HTTP 5\d\d/.test(String(e?.message || ''))) {
        return this._fetchInboundTransfersSinceV3(hotWalletAddress, {
          cursorLt,
          cursorHash,
          pageSize,
          maxPages,
          requireMasterchainFinality: true,
        });
      }
      throw e;
    }

    // 按逻辑时间 lt 升序返回（老交易先入账），并严格计算不越过任何未终局交易的安全游标
    collected.sort((a, b) => {
      const la = a.lt ? BigInt(a.lt) : 0n;
      const lb = b.lt ? BigInt(b.lt) : 0n;
      if (la < lb) return -1;
      if (la > lb) return 1;
      return (a.utime || 0) - (b.utime || 0);
    });
    seenAll.sort((a, b) => {
      const la = BigInt(a.lt);
      const lb = BigInt(b.lt);
      return la < lb ? -1 : (la > lb ? 1 : 0);
    });
    let safeCursor = null;
    if (reachedCursor && !truncated) {
      for (const item of seenAll) {
        if (!item.finalized) break; // 绝不越过未终局交易推进游标
        safeCursor = { lt: item.lt, hash: item.hash };
      }
    }

    return {
      transfers: collected,
      nextCursor: safeCursor,
      reachedCursor,
      truncated,
      // v2 倒序回溯只有在完整接上旧游标且未截断时才无空洞，允许推进游标
      canAdvanceCursor: Boolean(safeCursor && reachedCursor && !truncated),
    };
  }

  /** 将 0x<hex1..64> / <hex64> / base64(32B) 交易哈希统一规范为 64 位小写 hex，消除前导零截断与 hex/base64 错配。 */
  static normalizeTxHashHex(input) {
    const raw = String(input || '').trim();
    if (!raw) return null;
    if (/^0x[0-9a-fA-F]{1,64}$/.test(raw)) {
      return raw.slice(2).toLowerCase().padStart(64, '0');
    }
    if (/^[0-9a-fA-F]{64}$/.test(raw)) return raw.toLowerCase();
    try {
      const b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
      let bytes;
      if (typeof Buffer !== 'undefined') {
        bytes = Buffer.from(b64, 'base64');
      } else {
        const bin = atob(b64);
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      }
      if (bytes.length === 32) {
        return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      }
    } catch {}
    return raw.replace(/^0x/i, '').toLowerCase();
  }

  /** Prove the wallet emitted no possible payment to the specified recipients. */
  async verifyMarketNoPayment({ senderAddress, minUtime, expiresAt, jettonMasterAddress, paymentRecipients, paymentMemo, stakeIntentId, orderId }, progressDb = null) {
    const pending = { state: 'PENDING' };
    if (!senderAddress || !Number.isSafeInteger(minUtime) || minUtime <= 0
        || !Number.isSafeInteger(expiresAt) || expiresAt <= minUtime
        || expiresAt > Number.MAX_SAFE_INTEGER - 60) return pending;
    const account = addressKey(senderAddress);
    const state = await this._request(`/getAddressInformation?${new URLSearchParams({ address: senderAddress })}`);
    const head = state?.result?.last_transaction_id;
    const block = state?.result?.block_id;
    if (state?.ok !== true || !head || !block?.root_hash || String(block.shard || '') === '') return pending;

    const blockHash = TonCenterClient.normalizeTxHashHex(block.root_hash);
    if (!/^[a-f0-9]{64}$/.test(blockHash || '')) return pending;
    const blockParams = new URLSearchParams({ workchain: block.workchain, shard: block.shard, seqno: block.seqno });
    const header = await this._request(`/getBlockHeader?${blockParams}`);
    const coveredThrough = Number(header?.result?.gen_utime);
    if (header?.ok !== true
        || TonCenterClient.normalizeTxHashHex(header.result?.id?.root_hash) !== blockHash
        || !Number.isSafeInteger(coveredThrough) || coveredThrough <= expiresAt + 60) return pending;
    const recipients = Array.isArray(paymentRecipients) ? paymentRecipients.map(addressKey) : [];
    const scanId = 'no-payment-v1:' + JSON.stringify([this.testnet, account, orderId, stakeIntentId, paymentMemo,
      addressKey(jettonMasterAddress), [...recipients].sort(), minUtime, expiresAt]);
    const checkpoint = await openScanCheckpoint(progressDb, scanId, 'NO_PAYMENT_SCAN', account);
    const saved = checkpoint.value;
    const current = { lt: String(head.lt), hash: TonCenterClient.normalizeTxHashHex(head.hash) };
    if (current.lt === '0') return saved ? pending : { state: 'FINAL_NO_PAYMENT', coveredThrough };
    const validPoint = (p) => /^[1-9]\d*$/.test(p?.lt) && /^[a-f0-9]{64}$/.test(p.hash);
    if (!validPoint(current)) return pending;
    let anchor = saved?.anchor ?? current;
    let stop = saved?.stop;
    const next = saved?.next ?? current;
    if (!validPoint(anchor) || !validPoint(next) || (stop && !validPoint(stop))
        || BigInt(current.lt) < BigInt(anchor.lt) || (current.lt === anchor.lt && current.hash !== anchor.hash)) return pending;
    let { lt, hash } = next;
    const isRawAddress = (address) => /^0:[a-f0-9]{64}$/.test(address);
    let jettonWalletKey;
    const limit = 40;
    for (let page = 0; page < 10; page += 1) {
      if (!/^[1-9]\d*$/.test(lt) || !/^[a-f0-9]{64}$/.test(hash || '')) return pending;
      const params = new URLSearchParams({ account: senderAddress, end_lt: lt, limit: String(limit), sort: 'desc' });
      const body = await this._requestV3(`/transactions?${params}`);
      if (body?.error || !Array.isArray(body?.transactions) || !body.transactions.length || body.transactions.length > limit) return pending;
      let segmentComplete = false;
      for (const tx of body.transactions) {
        if (addressKey(tx.account) !== account || String(tx.lt) !== lt
            || TonCenterClient.normalizeTxHashHex(tx.hash) !== hash
            || !Number.isSafeInteger(tx.now) || !Number.isSafeInteger(tx.mc_block_seqno) || tx.mc_block_seqno <= 0
            || !Array.isArray(tx.out_msgs)) return pending;
        if (stop && BigInt(lt) <= BigInt(stop.lt)) {
          if (lt !== stop.lt || hash !== stop.hash) return pending;
          segmentComplete = true;
          break;
        }
        if (tx.now < minUtime - 60) {
          if (stop) return pending;
          segmentComplete = true;
          break;
        }
        const inWindow = tx.now <= expiresAt + 60;
        // An identifiable late payment belongs in reconciliation as well.
        if (tx.out_msgs.length && (inWindow || (jettonMasterAddress && recipients.length))) {
          if (!jettonMasterAddress || !recipients.length || !recipients.every(isRawAddress)) return pending;
          if (!jettonWalletKey) {
            const { jettonWallet } = await this.fetchUserJettonWallet(jettonMasterAddress, senderAddress);
            jettonWalletKey = addressKey(jettonWallet);
            if (!isRawAddress(jettonWalletKey)) return pending;
          }
          for (const message of tx.out_msgs) {
            const destination = addressKey(message?.destination);
            if (!isRawAddress(destination)) {
              if (inWindow) return pending;
              continue;
            }
            if (destination !== jettonWalletKey) continue;
            // Only a positively identified different order can be skipped.
            try {
              const roots = parseBoc(message.message_content?.body);
              const cell = roots[0];
              if (roots.length !== 1 || cell.exotic || cell.readBits(0, 32) !== 0x0f8a7ea5n) return pending;
              const coinsBytes = Number(cell.readBits(96, 4));
              const recipient = readStandardAddress(cell, 100 + coinsBytes * 8);
              if (!recipient) return pending;
              if (!recipients.includes(recipient.address)) continue;
              if (/^qsi_[a-f0-9]{12}$/.test(stakeIntentId || '')
                  && cell.readBits(32, 64) !== BigInt('0x' + stakeIntentId.slice(4))) continue;
              if (!paymentMemo) return pending;
              // Current checkout encodes a standard response address and a referenced text memo.
              const response = readStandardAddress(cell, recipient.nextOffset);
              if (!response || cell.readBits(response.nextOffset, 1) !== 0n) return pending;
              const gasOffset = response.nextOffset + 1;
              const payloadOffset = gasOffset + 4 + Number(cell.readBits(gasOffset, 4)) * 8;
              if (cell.bits !== payloadOffset + 1 || cell.readBits(payloadOffset, 1) !== 1n || cell.refs.length !== 1) return pending;
              const comment = cell.refs[0];
              if (comment.exotic || comment.refs.length || comment.bits < 32 || comment.bits % 8
                  || comment.readBits(0, 32) !== 0n) return pending;
              const memo = new TextDecoder('utf-8', { fatal: true }).decode(comment.data.subarray(4, comment.bits / 8));
              if (memo.trim() === paymentMemo || !/^(?:A9MKT:qcl_[a-f0-9]{12}:[a-f0-9]{8}|(?:fuse|cap):T[1-5]:\d+)$/.test(memo)) return pending;
            } catch {
              return pending;
            }
          }
        }
        const previousLt = String(tx.prev_trans_lt);
        if (previousLt === '0') {
          if (stop) return pending;
          segmentComplete = true;
          break;
        }
        if (!/^[1-9]\d*$/.test(previousLt) || BigInt(previousLt) >= BigInt(lt)) return pending;
        lt = previousLt;
        hash = TonCenterClient.normalizeTxHashHex(tx.prev_trans_hash);
      }
      if (segmentComplete) {
        if (anchor.lt === current.lt) {
          return await checkpoint.clear() ? { state: 'FINAL_NO_PAYMENT', coveredThrough } : pending;
        }
        // Cover new activity up to this run's head before reporting absence.
        stop = anchor;
        anchor = current;
        ({ lt, hash } = current);
      }
    }
    if (validPoint({ lt, hash })) await checkpoint.save({ anchor, stop, next: { lt, hash } });
    return pending;
  }

  /**
   * 链上 A9 Jetton Transfer 实单核验器（Batch 2 加固版）：
   * - 通过 v3 /jetton/transfers 分页扫描已确认（非 aborted / bounced / incomplete）的 A9 出账；
   * - 1-to-1 消费：同一条链上转账记录最多只能匹配 1 笔 expectedTransfers，杜绝一笔复用；
   * - 返回每笔命中的真实 txHash 与 partialMatch 标记（便于上层识别双笔直付中的单边到账并进入对账）；
   * - RPC 故障必须返回 rpcError，交由上层 fail-closed 返 503，绝不静默放行前端自报金额。
   */
  async verifyA9JettonTransfers({ senderAddress, jettonMasterAddress = null, expectedTransfers = [], minUtime = 0,
    limit = 50, maxPages = 3, scanCursor = null } = {}) {
    if (!senderAddress || !Array.isArray(expectedTransfers) || !expectedTransfers.length) {
      return { verified: false, pending: true, reason: 'INVALID_VERIFY_REQUEST', matchedCount: 0, matchedTransfers: [] };
    }
    const pageSize = Math.min(Math.max(1, Math.floor(Number(limit) || 50)), 100);
    const pagesToScan = Math.min(Math.max(1, Math.floor(Number(maxPages) || 3)), 5);
    const start = Math.max(0, Math.floor(Number(minUtime) || 0));
    const scope = JSON.stringify([addressKey(senderAddress), addressKey(jettonMasterAddress || ''), expectedTransfers, start]);
    const resume = scanCursor?.scope === scope && Number.isSafeInteger(scanCursor.offset) && scanCursor.offset >= 0
      ? scanCursor : null;
    let offset = resume?.offset || 0;
    const matched = new Map((resume?.matchedTransfers || []).map((x) => [x.index, x]));
    const used = new Set([...matched.values()].map((x) => TonCenterClient.normalizeTxHashHex(x.txHash)));
    let scanIncomplete = false;
    const seenPages = new Set();
    for (let page = 0; page < pagesToScan; page += 1) {
      const params = new URLSearchParams({ owner_address: senderAddress, direction: 'out', sort: 'asc',
        start_utime: String(start), limit: String(pageSize), offset: String(offset) });
      if (jettonMasterAddress) params.set('jetton_master', jettonMasterAddress);
      let body;
      try { body = await this._requestV3(`/jetton/transfers?${params}`, { method: 'GET' }); }
      catch (e) { return { verified: false, rpcError: true, reason: `V3_UNAVAILABLE: ${e?.message || e}` }; }
      const transfers = payoutPage(body, 'jetton_transfers', pageSize);
      if (!transfers) return { verified: false, rpcError: true, reason: 'V3_INVALID_TRANSFER_PAGE' };
      const fingerprint = JSON.stringify(transfers);
      if (transfers.length && seenPages.has(fingerprint)) return { verified: false, rpcError: true, reason: 'V3_REPEATED_PAGE' };
      seenPages.add(fingerprint);
      for (const tr of transfers) {
        if (['transaction_aborted', 'aborted', 'bounced', 'trace_incomplete']
          .some((key) => tr[key] != null && typeof tr[key] !== 'boolean'))
          return { verified: false, rpcError: true, reason: 'V3_INVALID_TRANSFER_RECORD' };
        if (tr.transaction_aborted === true || tr.aborted === true || tr.bounced === true || tr.trace_incomplete === true) continue;
        if (!tr.source || addressKey(tr.source) !== addressKey(senderAddress)) continue;
        const utime = Number(tr.transaction_now || tr.utime || 0);
        if (start > 0 && utime < start) continue;
        const txKey = TonCenterClient.normalizeTxHashHex(tr.transaction_hash);
        if (!/^[a-f0-9]{64}$/.test(txKey || '') || used.has(txKey)) continue;
        let amount;
        try { amount = BigInt(tr.amount); } catch { continue; }
        const comments = [tr.decoded_payload?.decoded?.comment, tr.decoded_payload?.comment,
          tr.forward_payload?.decoded?.comment, tr.forward_payload?.comment, tr.comment]
          .filter((x) => typeof x === 'string').map((x) => x.trim());
        for (let i = 0; i < expectedTransfers.length; i += 1) {
          if (matched.has(i)) continue;
          const item = expectedTransfers[i];
          if (addressKey(tr.destination || '') !== addressKey(item.destination || '')
              || amount < BigInt(item.minAmountRaw || 0) || !item.memo || !comments.includes(String(item.memo).trim())) continue;
          if (item.exactAmountRaw !== undefined && amount !== BigInt(item.exactAmountRaw)) continue;
          const hashes = item.txHashes || (item.txHash ? [item.txHash] : null);
          if (hashes && !hashes.map(TonCenterClient.normalizeTxHashHex).includes(txKey)) continue;
          matched.set(i, { index: i, txHash: txKey, destination: tr.destination,
            amountRaw: String(amount), utime });
          used.add(txKey);
          break;
        }
      }
      if (matched.size === expectedTransfers.length) break;
      offset += transfers.length;
      if (transfers.length < pageSize) break;
      if (page === pagesToScan - 1) scanIncomplete = true;
    }
    const matchedTransfers = expectedTransfers.map((_, i) => matched.get(i)).filter(Boolean);
    const result = { verified: matched.size === expectedTransfers.length, matchedCount: matched.size,
      matchedTransfers, txHashes: [...new Set(matchedTransfers.map((m) => m.txHash))] };
    if (result.verified) return { ...result, txHash: matched.get(0).txHash };
    if (scanIncomplete) return { ...result, scanIncomplete: true, reason: 'SCAN_INCOMPLETE',
      nextCursor: { scope, offset, matchedTransfers } };
    return { ...result, pending: true, partialMatch: matched.size > 0, reason: 'ONCHAIN_TRANSFER_NOT_FOUND' };
  }

  /**
   * 基于 TonCenter v3 下游真实链上执行结果的出账终局核验器（彻底消除外层 out_msgs 假确认）：
   * - kind === 'A9'：使用 start_utime + sort=asc 受限分页查询 v3 /jetton/transfers，避免高并发挤出窗口；
   *   先扫描全部结果匹配 CONFIRMED，再判定 FAILED；超过安全确认窗仍完全无链上记录时返回 NOT_FOUND。
   * - kind === 'REFUND'：使用 direction=in（带 source + destination）查询 v3 /messages，统一 hex/base64 哈希与 memo 比对，
   *   强制校验 in_msg_tx_hash 非空落地且非 bounced/aborted；超过安全确认窗无记录返回 NOT_FOUND。
   */
  async verifyOutboundPayout(
    hotWalletAddress,
    payout,
    {
      jettonMasterAddress = null,
      limit = 50,
      maxPages = 10,
      startUtime = null,
      nowSec = Math.floor(Date.now() / 1000),
      notFoundAfterSec = 300,
      preflight = false,
    } = {},
  ) {
    if (!hotWalletAddress || !payout) return { state: 'PENDING' };
    const kind = String(payout.kind || 'A9').toUpperCase();
    const targetRecipientKey = addressKey(payout.recipient);
    const targetAmount = BigInt(payout.amount || payout.jettonAmountRaw || payout.tonNano || 0);
    const targetQueryId = payout.queryId !== undefined && payout.queryId !== null ? String(payout.queryId) : null;
    const { queryIds: candidateQueryIds, attemptByQueryId } = await derivePayoutCandidateQueryIds(payout, MAX_PAYOUT_ATTEMPTS);
    const candidateSet = new Set(candidateQueryIds);
    const legacyPreflight = preflight && (payout.orderId || payout.inboundTxHash)
      && targetQueryId !== await derivePayoutQueryId({ ...payout, attempt: Math.max(1, Number(payout.attempts || 0)) });
    const rawCreated = Number(payout.createdAt ?? payout.created_at ?? 0);
    const rawUpdated = Number(payout.updatedAt ?? payout.updated_at ?? 0);
    const normSec = (v) => (v > 1e12 ? Math.floor(v / 1000) : Math.floor(v));
    const createdSec = normSec(rawCreated);
    const updatedSec = normSec(rawUpdated);
    // 正常重试（attempts > 1 且非 preflight）锚定最新发出的 updatedAt，避免被历史 500 笔窗口挤出；
    // preflight 从最早的 createdAt 扫描，确保灾备快照恢复时历史 attempt=1..MAX_PAYOUT_ATTEMPTS 全集在窗口内。
    const anchorSec = (Number(payout.attempts || 0) > 1 && updatedSec > 1_000_000_000)
      ? updatedSec
      : (createdSec > 1_000_000_000 ? createdSec : updatedSec);
    const scanOriginSec = (Boolean(preflight) && createdSec > 1_000_000_000 && updatedSec > 1_000_000_000)
      ? Math.min(createdSec, updatedSec)
      : anchorSec;
    const effectiveStartUtime = startUtime !== null
      ? Math.max(0, Math.floor(Number(startUtime)))
      : (scanOriginSec > 1_000_000_000
          ? Math.max(0, scanOriginSec - 300)
          : Math.max(0, Math.floor(Date.now() / 1000) - 86400));
    const canDeclareNotFound = anchorSec > 1_000_000_000 && (Number(nowSec) - anchorSec) >= Number(notFoundAfterSec || 300);
    const canAuthorizePreflight = Boolean(preflight) && Number(payout.attempts || 0) === 0;

    if (kind === 'A9') {
      if (!candidateSet.size) return { state: 'PENDING', scanIncomplete: true, scanComplete: false, reason: 'MISSING_QUERY_ID' };
      const pageSize = Math.min(Math.max(1, Math.floor(Number(limit) || 50)), 100);
      if (!Number.isInteger(Number(maxPages)) || Number(maxPages) < 1 || Number(maxPages) > 100) {
        return { state: 'PENDING', rpcError: true, scanIncomplete: true, scanComplete: false, reason: 'INVALID_PAGINATION' };
      }
      let pendingHit = null;
      let failedHit = null;
      let maxFailedAttempt = 0;
      let truncated = false;
      const seenPages = new Set();
      for (let page = 0; page < maxPages; page += 1) {
        const params = new URLSearchParams({
          owner_address: hotWalletAddress,
          direction: 'out',
          start_utime: String(effectiveStartUtime),
          sort: 'asc',
          limit: String(pageSize),
        });
        if (page > 0) params.set('offset', String(page * pageSize));
        if (jettonMasterAddress) params.set('jetton_master', jettonMasterAddress);
        let body;
        try {
          body = await this._requestV3(`/jetton/transfers?${params.toString()}`, { method: 'GET' });
        } catch (e) {
          return { state: 'PENDING', rpcError: true, scanIncomplete: true, scanComplete: false, reason: `V3_UNAVAILABLE: ${e?.message || e}` };
        }
        const transfers = payoutPage(body, 'jetton_transfers', pageSize);
        if (!transfers) return { state: 'PENDING', rpcError: true, scanIncomplete: true, scanComplete: false, reason: 'V3_INVALID_TRANSFER_PAGE' };
        const pageFingerprint = JSON.stringify(transfers);
        if (transfers.length && seenPages.has(pageFingerprint)) {
          return { state: 'PENDING', rpcError: true, scanIncomplete: true, scanComplete: false, reason: 'V3_REPEATED_PAGE' };
        }
        seenPages.add(pageFingerprint);
        for (const tr of transfers) {
          const qidStr = String(tr.query_id ?? '');
          if (!candidateSet.has(qidStr)) continue;
          if (!tr.destination || !/^\d+$/.test(String(tr.amount ?? ''))
              || ['transaction_aborted', 'aborted', 'bounced', 'trace_incomplete'].some((key) => tr[key] != null && typeof tr[key] !== 'boolean')) {
            return { state: 'PENDING', rpcError: true, scanIncomplete: true, scanComplete: false, reason: 'V3_INVALID_TRANSFER_RECORD' };
          }
          const destKey = addressKey(tr.destination || '');
          const amt = BigInt(tr.amount || 0);
          const aborted = Boolean(tr.transaction_aborted || tr.aborted || tr.bounced);
          const incomplete = Boolean(tr.trace_incomplete);
          const txHash = tr.transaction_hash || tr.trace_id || payout.txHash || null;
          if (!aborted && !incomplete && destKey === targetRecipientKey && amt === targetAmount) {
            return { state: 'CONFIRMED', txHash, matchedQueryId: qidStr, scanComplete: true };
          }
          if (incomplete) {
            pendingHit ||= { state: 'PENDING', txHash, scanComplete: false, reason: 'TRACE_INCOMPLETE' };
          } else if (aborted && destKey === targetRecipientKey && amt === targetAmount && txHash) {
            const failedAttemptNo = attemptByQueryId.get(qidStr) || 0;
            if (failedAttemptNo > maxFailedAttempt) maxFailedAttempt = failedAttemptNo;
            if (qidStr === targetQueryId || canAuthorizePreflight) {
              failedHit = { state: 'FAILED', txHash, reason: 'JETTON_TRANSFER_ABORTED' };
            }
          } else if (destKey !== targetRecipientKey || amt !== targetAmount) {
            // A query-id collision/mismatch is not proof that our transfer failed.
            pendingHit ||= { state: 'PENDING', scanComplete: false, reason: 'JETTON_TRANSFER_MISMATCH' };
          }
        }
        if (transfers.length < pageSize) break;
        if (page === maxPages - 1) truncated = true;
      }
      if (pendingHit) return pendingHit;
      if (truncated) return { state: 'PENDING', scanIncomplete: true, scanComplete: false, reason: 'V3_SCAN_TRUNCATED' };
      if (legacyPreflight) return { state: 'PENDING', reason: 'LEGACY_QUERY_ID_REQUIRES_RECONCILIATION' };
      if (failedHit) {
        return { ...failedHit, scanComplete: true, ...(maxFailedAttempt > 0 ? { maxFailedAttempt } : {}) };
      }
      if ((canDeclareNotFound || canAuthorizePreflight) && !truncated) {
        return { state: 'NOT_FOUND', scanComplete: true, reason: 'ONCHAIN_TRANSFER_NOT_FOUND' };
      }
      return { state: 'PENDING', scanComplete: true };
    }

    if (kind === 'REFUND') {
      const pageSize = Math.min(Math.max(1, Math.floor(Number(limit) || 50)), 100);
      const refundMaxPages = Math.min(Math.max(5, Math.floor(Number(maxPages) || 5)), 20);
      const expectedMemo = targetQueryId ? `refund:${targetQueryId}` : null;
      const candidateMemoToQid = new Map(candidateQueryIds.map((qid) => [`refund:${qid}`, qid]));
      const targetHashHex = TonCenterClient.normalizeTxHashHex(payout.txHash);
      let pendingHit = null;
      let failedHit = null;
      let maxFailedAttempt = 0;
      let truncated = false;
      const seenPages = new Set();

      for (let page = 0; page < refundMaxPages; page += 1) {
        const params = new URLSearchParams({
          source: hotWalletAddress,
          direction: 'in',
          start_utime: String(effectiveStartUtime),
          sort: 'desc',
          limit: String(pageSize),
        });
        if (page > 0) params.set('offset', String(page * pageSize));
        if (payout.recipient) params.set('destination', payout.recipient);
        let body;
        try {
          body = await this._requestV3(`/messages?${params.toString()}`, { method: 'GET' });
        } catch (e) {
          return { state: 'PENDING', rpcError: true, scanIncomplete: true, scanComplete: false, reason: `V3_UNAVAILABLE: ${e?.message || e}` };
        }
        const msgs = payoutPage(body, 'messages', pageSize);
        if (!msgs) return { state: 'PENDING', rpcError: true, scanIncomplete: true, scanComplete: false, reason: 'V3_INVALID_REFUND_PAGE' };
        const pageFingerprint = JSON.stringify(msgs);
        if (msgs.length && seenPages.has(pageFingerprint)) {
          return { state: 'PENDING', rpcError: true, scanIncomplete: true, scanComplete: false, reason: 'V3_REPEATED_PAGE' };
        }
        seenPages.add(pageFingerprint);

        for (const m of msgs) {
          const destKey = addressKey(m.destination || '');
          if (destKey !== targetRecipientKey) continue;
          const comment = String(m.message_content?.decoded?.comment ?? m.comment ?? '').trim();
          const txHash = m.in_msg_tx_hash || m.out_msg_tx_hash || m.tx_hash || m.hash || null;
          const candidateHashes = [m.in_msg_tx_hash, m.out_msg_tx_hash, m.tx_hash, m.hash]
            .map((h) => TonCenterClient.normalizeTxHashHex(h))
            .filter(Boolean);
          const matchedQid = candidateMemoToQid.get(comment) || null;
          const memoHit = Boolean(matchedQid);
          const hashHit = Boolean(targetHashHex && candidateHashes.includes(targetHashHex));
          if (!memoHit && !hashHit) continue;
          if (!/^\d+$/.test(String(m.value ?? ''))
              || ['bounced', 'aborted', 'trace_incomplete'].some((key) => m[key] != null && typeof m[key] !== 'boolean')) {
            return { state: 'PENDING', rpcError: true, scanIncomplete: true, scanComplete: false, reason: 'V3_INVALID_REFUND_RECORD' };
          }
          const val = BigInt(m.value);
          if (m.trace_incomplete === true) {
            if (!pendingHit) pendingHit = { state: 'PENDING', txHash: txHash || payout.txHash || null, scanComplete: false, reason: 'TRACE_INCOMPLETE' };
            continue;
          }
          if (m.bounced === true || m.aborted === true) {
            const failedAttemptNo = matchedQid ? (attemptByQueryId.get(matchedQid) || 0) : 0;
            if (failedAttemptNo > maxFailedAttempt) maxFailedAttempt = failedAttemptNo;
            if (comment === expectedMemo || hashHit || canAuthorizePreflight) {
              failedHit = { state: 'FAILED', txHash: m.in_msg_tx_hash, reason: 'REFUND_BOUNCED_OR_ABORTED' };
            }
            continue;
          }
          // direction=in 必须存在非空 in_msg_tx_hash 才证明已在目标账户真实落地执行
          if (!m.in_msg_tx_hash) {
            if (!pendingHit) pendingHit = { state: 'PENDING', txHash: txHash || payout.txHash || null, scanComplete: false, reason: 'IN_MSG_NOT_DELIVERED' };
            continue;
          }
          if (val >= targetAmount) {
            return { state: 'CONFIRMED', txHash: m.in_msg_tx_hash || txHash || payout.txHash || null, matchedQueryId: matchedQid, scanComplete: true };
          }
        }
        if (msgs.length < pageSize) break;
        if (page === refundMaxPages - 1) truncated = true;
      }
      if (pendingHit) return pendingHit;
      if (truncated) return { state: 'PENDING', scanIncomplete: true, scanComplete: false, reason: 'V3_SCAN_TRUNCATED' };
      if (legacyPreflight) return { state: 'PENDING', reason: 'LEGACY_QUERY_ID_REQUIRES_RECONCILIATION' };
      if (failedHit) {
        return { ...failedHit, scanComplete: true, ...(maxFailedAttempt > 0 ? { maxFailedAttempt } : {}) };
      }
      if ((canDeclareNotFound || canAuthorizePreflight) && !truncated) {
        return { state: 'NOT_FOUND', scanComplete: true, reason: 'ONCHAIN_REFUND_NOT_FOUND' };
      }
      return { state: 'PENDING', scanComplete: true };
    }

    return { state: 'PENDING' };
  }

  /**
   * 核验冲关卡批次存证链上交易真伪：
   * - 验证 chainTxHash 在 2/3 主网多签账户上真实存在、已主链终局（mc_block_seqno > 0）且未中止；
   * - 验证消息由多签地址发出，且文本备注严格匹配约定前缀与 payloadSha256（expectedComment）。
   */
  async verifySupplyAnchorTx({ chainTxHash, expectedSender, expectedComment }) {
    const hash = TonCenterClient.normalizeTxHashHex(chainTxHash);
    const senderKey = addressKey(expectedSender || '');
    const wantComment = String(expectedComment || '').trim();
    if (!/^[a-f0-9]{64}$/.test(hash || '') || !senderKey || !wantComment) {
      return { verified: false, reason: 'INVALID_ANCHOR_PARAMS' };
    }
    const decodeTextFromMsg = (msg) => {
      if (!msg || typeof msg !== 'object') return '';
      const direct = msg.message_content?.decoded?.comment ?? msg.decoded_body?.text ?? msg.comment;
      if (typeof direct === 'string' && direct.trim()) return direct.trim();
      const boc = msg.message_content?.body ?? msg.body;
      if (typeof boc === 'string' && boc.trim()) {
        try {
          const [root] = parseBoc(boc.trim());
          if (root && root.bits >= 32 && root.bits % 8 === 0 && root.readBits(0, 32) === 0n) {
            const chunks = [new TextDecoder().decode(root.data.subarray(4, root.bits / 8))];
            let cur = root.refs?.[0] || null;
            let depth = 0;
            while (cur && cur.bits % 8 === 0 && depth < 4) {
              chunks.push(new TextDecoder().decode(cur.data.subarray(0, cur.bits / 8)));
              cur = cur.refs?.[0] || null;
              depth += 1;
            }
            return chunks.join('').trim();
          }
        } catch {}
      }
      return '';
    };
    let body;
    try {
      const params = new URLSearchParams({ account: expectedSender, hash, limit: '2' });
      body = await this._requestV3(`/transactions?${params.toString()}`, { method: 'GET' });
    } catch (e) {
      return { verified: false, rpcError: true, reason: `V3_UNAVAILABLE: ${e?.message || e}` };
    }
    if (!body || typeof body !== 'object' || body.error || !Array.isArray(body.transactions)) {
      return { verified: false, rpcError: true, reason: 'V3_INVALID_TX_RESPONSE' };
    }
    const tx = body.transactions.find((row) => TonCenterClient.normalizeTxHashHex(row?.hash) === hash) || null;
    if (!tx) {
      return { verified: false, notFound: true, reason: 'ANCHOR_TX_NOT_FOUND' };
    }
    if (addressKey(tx.account || '') !== senderKey) {
      return { verified: false, mismatch: true, reason: 'ANCHOR_ACCOUNT_MISMATCH' };
    }
    if (tx.description?.aborted !== false || tx.description?.action?.success === false) {
      return { verified: false, mismatch: true, reason: 'ANCHOR_TX_ABORTED' };
    }
    if (!Number.isSafeInteger(tx.mc_block_seqno) || tx.mc_block_seqno <= 0) {
      return { verified: false, pending: true, reason: 'ANCHOR_TX_NOT_FINALIZED' };
    }
    const outMsgs = Array.isArray(tx.out_msgs) ? tx.out_msgs : [];
    const matchedOut = outMsgs.find((m) => (
      addressKey(m?.source || tx.account || '') === senderKey && decodeTextFromMsg(m) === wantComment
    ));
    if (matchedOut) {
      return { verified: true, txHash: hash, anchoredUtime: Number(tx.now || 0) || null };
    }
    if (tx.in_msg && tx.in_msg.bounced === false && addressKey(tx.in_msg.source || '') === senderKey
        && decodeTextFromMsg(tx.in_msg) === wantComment) {
      return { verified: true, txHash: hash, anchoredUtime: Number(tx.now || 0) || null };
    }
    return { verified: false, mismatch: true, reason: 'ANCHOR_COMMENT_OR_SENDER_MISMATCH' };
  }

  /** Read the balance and transaction position from the same indexed JettonWallet state. */
  async fetchHotWalletInventoryState(jettonMasterAddress, ownerAddress) {
    const params = new URLSearchParams({ owner_address: ownerAddress, jetton_address: jettonMasterAddress, limit: '2' });
    const body = await this._requestV3(`/jetton/wallets?${params}`);
    const rows = body?.jetton_wallets;
    const wallet = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    const jettonWallet = addressKey(wallet?.address);
    const walletLt = wallet?.last_transaction_lt;
    if (body?.error || !/^0:[0-9a-f]{64}$/.test(jettonWallet || '')
        || addressKey(wallet?.owner) !== addressKey(ownerAddress)
        || addressKey(wallet?.jetton) !== addressKey(jettonMasterAddress)
        || !/^(?:0|[1-9]\d*)$/.test(typeof wallet?.balance === 'string' ? wallet.balance : '')
        || !/^[1-9]\d{0,19}$/.test(typeof walletLt === 'string' ? walletLt : '')) {
      throw new Error('Invalid indexed JettonWallet inventory state');
    }

    // A lagging index must not resurrect inventory already debited on the account chain.
    const direct = await this._request(`/getAddressInformation?${new URLSearchParams({ address: jettonWallet })}`);
    if (!direct?.ok || direct.result?.state !== 'active'
        || direct.result?.last_transaction_id?.lt !== walletLt) {
      throw new Error('Indexed JettonWallet inventory is not at the current account head');
    }
    return { jettonWallet, walletLt, a9BalanceRaw: wallet.balance, balanceAvailable: true };
  }

  async verifyQuestCardStake(roundController, { intentId, walletAddress, roundId, amountRaw, createdAt }, jettonMasterAddress = null, progressDb = null) {
    if (!/^qsi_[a-f0-9]{12}$/.test(intentId) || !roundController || !walletAddress) return { verified: false };
    if (!jettonMasterAddress || typeof this.fetchUserJettonWallet !== 'function') return { verified: false, reason: 'JETTON_MASTER_REQUIRED' };
    const queryId = BigInt(`0x${intentId.slice(4)}`);
    const jettonWallet = await this.fetchUserJettonWallet(jettonMasterAddress, roundController);
    const controllerJettonWallet = addressKey(jettonWallet?.jettonWallet || '');
    if (!controllerJettonWallet) return { verified: false, reason: 'CONTROLLER_JETTON_WALLET_UNAVAILABLE' };

    const earliest = Math.max(0, createdAt - 60);
    const finalized = (tx) => tx.description?.aborted === false
      && tx.description?.compute_ph?.success === true && tx.description?.action?.success === true
      && tx.in_msg?.bounced === false && Number.isSafeInteger(tx.mc_block_seqno) && tx.mc_block_seqno > 0
      && Number.isSafeInteger(tx.now) && tx.now >= earliest;

    const ticket = await this.fetchUserTicket(roundController, walletAddress, roundId);
    const ticketKey = addressKey(ticket?.ticketAddress || '');
    if (!ticketKey || Number(ticket.roundId) !== Number(roundId)) return { verified: false };

    const scanId = 'stake-proof-v1:' + JSON.stringify([this.testnet, addressKey(roundController), addressKey(jettonMasterAddress),
      ticketKey, addressKey(walletAddress), roundId, intentId, amountRaw, earliest]);
    const checkpoint = await openScanCheckpoint(progressDb, scanId, 'STAKE_PROOF_SCAN', addressKey(walletAddress));
    let after = checkpoint.value;
    const limit = 50;
    for (let page = 0; page < 4; page += 1) {
      const params = new URLSearchParams({
        account: ticket.ticketAddress, start_utime: String(earliest), sort: 'asc',
        limit: String(limit), ...(after && { start_lt: after.lt }),
      });
      const body = await this._requestV3(`/transactions?${params}`);
      if (!Array.isArray(body?.transactions) || body.error || body.transactions.length > limit) {
        throw new Error('Stake ticket transaction index unavailable');
      }
      const rows = body.transactions;
      if (after && (String(rows[0]?.lt) !== after.lt || TonCenterClient.normalizeTxHashHex(rows[0]?.hash) !== after.hash)) {
        throw new Error('Stake ticket history discontinuity');
      }
      for (const tx of body.transactions) {
        if (addressKey(tx.account || '') !== ticketKey || addressKey(tx.in_msg?.source || '') !== addressKey(roundController)
          || !finalized(tx)) continue;
        let cell;
        try {
          [cell] = parseBoc(tx.in_msg.message_content?.body);
        } catch {
          continue;
        }
        if (cell?.exotic || cell?.bits !== 193 || cell.readBits(0, 32) !== 0x52540301n
          || cell.readBits(32, 64) !== queryId || cell.readBits(96, 32) !== BigInt(roundId)
          || cell.readBits(128, 64) !== BigInt(amountRaw)) continue;
        const messageHash = TonCenterClient.normalizeTxHashHex(tx.in_msg.hash);
        if (!/^[a-f0-9]{64}$/.test(messageHash || '')) throw new Error('Stake ticket message hash unavailable');
        const lookup = new URLSearchParams({ msg_hash: messageHash, direction: 'out', limit: '2' });
        const upstream = await this._requestV3(`/transactionsByMessage?${lookup}`);
        if (upstream?.error || !Array.isArray(upstream?.transactions) || upstream.transactions.length !== 1) {
          throw new Error('Stake controller transaction unavailable');
        }
        const [deposit] = upstream.transactions;
        if (addressKey(deposit.account) !== addressKey(roundController) || !finalized(deposit)
            || addressKey(deposit.in_msg.source) !== controllerJettonWallet
            || !Array.isArray(deposit.out_msgs) || !deposit.out_msgs.some((out) => addressKey(out?.destination) === ticketKey
              && TonCenterClient.normalizeTxHashHex(out.hash) === messageHash)) {
          throw new Error('Stake controller message linkage unavailable');
        }
        const notification = decodeTransferNotification(deposit.in_msg.message_content?.body);
        if (!notification) throw new Error('Stake controller payment payload unavailable');
        if (notification.queryId !== queryId || notification.amountRaw !== String(amountRaw)
            || addressKey(notification.transferInitiator) !== addressKey(walletAddress)) continue;
        const txHash = TonCenterClient.normalizeTxHashHex(tx.hash);
        if (/^[a-f0-9]{64}$/.test(txHash || '')) {
          await checkpoint.clear();
          return { verified: true, txHash };
        }
      }
      if (rows.length < limit) {
        await checkpoint.clear();
        return { verified: false };
      }
      const last = rows.at(-1);
      const lt = String(last.lt);
      const hash = TonCenterClient.normalizeTxHashHex(last.hash);
      if (!/^[1-9]\d*$/.test(lt) || !/^[a-f0-9]{64}$/.test(hash || '') || (after && BigInt(lt) <= BigInt(after.lt))) {
        throw new Error('Stake ticket transaction cursor unavailable');
      }
      after = { lt, hash };
      if (page === 3) {
        await checkpoint.save(after);
        throw Object.assign(new Error('Stake ticket scan incomplete'), { code: 'ONCHAIN_SCAN_INCOMPLETE' });
      }
    }
    return { verified: false };
  }

  /** Resolve a payout's exact, successful sender-side debit on this JettonWallet. */
  async fetchHotWalletPayoutDebitLt(jettonWallet, ownerAddress, txHash) {
    const hash = TonCenterClient.normalizeTxHashHex(txHash);
    if (!/^[a-f0-9]{64}$/.test(hash || '')) return null;
    const params = new URLSearchParams({ account: jettonWallet, hash, limit: '2' });
    const body = await this._requestV3(`/transactions?${params}`);
    const rows = body?.transactions;
    const tx = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (body?.error || TonCenterClient.normalizeTxHashHex(tx?.hash) !== hash
        || addressKey(tx?.account) !== addressKey(jettonWallet)
        || addressKey(tx?.in_msg?.source) !== addressKey(ownerAddress)
        || ![0x0f8a7ea5, '0x0f8a7ea5', '0xf8a7ea5'].includes(tx?.in_msg?.opcode)
        || tx?.in_msg?.bounced !== false || tx?.description?.aborted !== false
        || tx?.description?.action?.success !== true
        || !Array.isArray(tx.out_msgs)
        || !tx.out_msgs.some((msg) => [0x178d4519, '0x178d4519'].includes(msg?.opcode))
        || !Number.isSafeInteger(tx.mc_block_seqno) || tx.mc_block_seqno <= 0
        || !/^[1-9]\d{0,19}$/.test(typeof tx.lt === 'string' ? tx.lt : '')) return null;
    return tx.lt;
  }

  /**
   * 解析用户 JettonWallet 地址与 A9 链上余额（P0-G）。
   * 仅在 get_wallet_data 成功，或通过 /getAddressInformation 明确核实合约处于 uninitialized（未部署）时
   * 才返回具体余额（含真实 '0'）；任何 HTTP/网络/RPC 故障或 active 合约调用失败一律返回 a9BalanceRaw: null, balanceAvailable: false。
   */
  async fetchUserJettonWallet(jettonMasterAddress, ownerAddress) {
    const ownerBoc = encodeAddressSliceBoc(ownerAddress);
    const s = await this.runGetMethod(jettonMasterAddress, 'get_wallet_address', [['tvm.Slice', ownerBoc]]);
    if (!Array.isArray(s) || s.length < 1) {
      return { jettonWallet: null, a9BalanceRaw: null, balanceAvailable: false };
    }
    const jwAddr = decodeAddressFromStackItem(s[0], { testnet: this.testnet });
    if (!jwAddr) return { jettonWallet: null, a9BalanceRaw: null, balanceAvailable: false };
    try {
      const wd = await this.runGetMethod(jwAddr, 'get_wallet_data');
      // 严格校验结果栈非空且余额字段为合法非负数值项（缺失/空栈/类型错误绝不解释为 0）。
      if (!Array.isArray(wd) || wd.length < 1) {
        return { jettonWallet: jwAddr, a9BalanceRaw: null, balanceAvailable: false };
      }
      const balance = TonCenterClient.parseStrictNum(wd[0], { allowNegative: false });
      if (balance === null) {
        return { jettonWallet: jwAddr, a9BalanceRaw: null, balanceAvailable: false };
      }
      return {
        jettonWallet: jwAddr,
        a9BalanceRaw: balance.toString(),
        balanceAvailable: true,
      };
    } catch (err) {
      if (err?.isTvmError) {
        try {
          const info = await this.fetchWalletAccountState(jwAddr);
          if (info?.state === 'uninitialized') {
            return { jettonWallet: jwAddr, a9BalanceRaw: '0', balanceAvailable: true };
          }
        } catch {
          // 账户状态查询失败或缺少 state 字段时绝不能假定余额为 0
        }
      }
      return { jettonWallet: jwAddr, a9BalanceRaw: null, balanceAvailable: false };
    }
  }

  /** Resolve a user's StakeTicket address & on-chain state for a given roundId. */
  async fetchUserTicket(roundControllerAddress, ownerAddress, roundId) {
    const ownerBoc = encodeAddressSliceBoc(ownerAddress);
    const s = await this.runGetMethod(roundControllerAddress, 'get_ticket_address', [
      ['tvm.Slice', ownerBoc],
      ['num', String(roundId)],
    ]);
    if (!Array.isArray(s) || s.length < 1) throw new Error('get_ticket_address returned empty stack');
    const ticketAddr = decodeAddressFromStackItem(s[0], { testnet: this.testnet });
    if (!ticketAddr) throw new Error('get_ticket_address returned invalid address');
    try {
      const td = await this.runGetMethod(ticketAddr, 'get_ticket_data');
      if (!Array.isArray(td) || td.length < 9) {
        throw new Error('get_ticket_data returned incomplete stack');
      }
      const isV17Ticket = td.length >= 12;
      const parsedRoundId = TonCenterClient.parseStrictNum(td[2], { allowNegative: false });
      const amountRaw = TonCenterClient.parseStrictNum(td[3], { allowNegative: false });
      if (isV17Ticket) {
        const earlyAmountRaw = TonCenterClient.parseStrictNum(td[4], { allowNegative: false });
        const lateAmountRaw = TonCenterClient.parseStrictNum(td[5], { allowNegative: false });
        const principalDone = TonCenterClient.parseStrictNum(td[6], { allowNegative: true });
        const immediateClaimed = TonCenterClient.parseStrictNum(td[7], { allowNegative: true });
        const lockedClaimedRaw = TonCenterClient.parseStrictNum(td[8], { allowNegative: false });
        const exited = TonCenterClient.parseStrictNum(td[9], { allowNegative: true });
        const forfeited = TonCenterClient.parseStrictNum(td[10], { allowNegative: true });
        const pending = TonCenterClient.parseStrictNum(td[11], { allowNegative: true });
        if (
          parsedRoundId === null || amountRaw === null || earlyAmountRaw === null || lateAmountRaw === null ||
          principalDone === null || immediateClaimed === null || lockedClaimedRaw === null ||
          exited === null || forfeited === null || pending === null
        ) {
          throw new Error('get_ticket_data returned malformed field types');
        }
        return {
          ticketAddress: ticketAddr,
          roundId: Number(parsedRoundId),
          amountRaw: amountRaw.toString(),
          earlyAmountRaw: earlyAmountRaw.toString(),
          lateAmountRaw: lateAmountRaw.toString(),
          weightRaw: amountRaw.toString(),
          principalDone: principalDone !== 0n,
          immediateClaimed: immediateClaimed !== 0n,
          lockedClaimedRaw: lockedClaimedRaw.toString(),
          exited: exited !== 0n,
          forfeited: forfeited !== 0n,
          pending: pending !== 0n,
        };
      }
      const weightRaw = TonCenterClient.parseStrictNum(td[4], { allowNegative: false });
      const principalDone = TonCenterClient.parseStrictNum(td[5], { allowNegative: true });
      const immediateClaimed = TonCenterClient.parseStrictNum(td[6], { allowNegative: true });
      const lockedClaimedRaw = TonCenterClient.parseStrictNum(td[7], { allowNegative: false });
      const pending = TonCenterClient.parseStrictNum(td[8], { allowNegative: true });
      if (
        parsedRoundId === null || amountRaw === null || weightRaw === null ||
        principalDone === null || immediateClaimed === null || lockedClaimedRaw === null || pending === null
      ) {
        throw new Error('get_ticket_data returned malformed field types');
      }
      return {
        ticketAddress: ticketAddr,
        roundId: Number(parsedRoundId),
        amountRaw: amountRaw.toString(),
        earlyAmountRaw: '0',
        lateAmountRaw: amountRaw.toString(),
        weightRaw: weightRaw.toString(),
        principalDone: principalDone !== 0n,
        immediateClaimed: immediateClaimed !== 0n,
        lockedClaimedRaw: lockedClaimedRaw.toString(),
        exited: false,
        forfeited: false,
        pending: pending !== 0n,
      };
    } catch (err) {
      if (err?.isTvmError) {
        const info = await this.fetchWalletAccountState(ticketAddr);
        if (info?.state === 'uninitialized') return null; // 该轮凭证合约确实未部署
      }
      throw err;
    }
  }

  /**
   * 读取用户链上 JettonWallet、A9 余额与活跃 StakeTicket（P0-G）。
   * 链上未配置或请求失败时严格返回 null 与不可用标记，绝不将查询失败显示为余额 0。
   */
  async fetchUserPortfolio(ownerAddress, { jettonMasterAddress = null, roundControllerAddress = null, roundIds = [] } = {}) {
    let jettonWallet = null;
    let a9BalanceRaw = null;
    let balanceAvailable = false;
    if (jettonMasterAddress) {
      try {
        const jw = await this.fetchUserJettonWallet(jettonMasterAddress, ownerAddress);
        jettonWallet = jw.jettonWallet;
        a9BalanceRaw = jw.a9BalanceRaw;
        balanceAvailable = Boolean(jw.balanceAvailable);
      } catch {
        jettonWallet = null;
        a9BalanceRaw = null;
        balanceAvailable = false;
      }
    }
    const tickets = [];
    let ticketsAvailable = Boolean(roundControllerAddress);
    if (roundControllerAddress && Array.isArray(roundIds) && roundIds.length) {
      const results = new Array(roundIds.length).fill(null);
      const concurrency = Math.min(4, roundIds.length);
      let cursor = 0;
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (cursor < roundIds.length) {
            const idx = cursor;
            cursor += 1;
            const rId = roundIds[idx];
            try {
              const t = await this.fetchUserTicket(roundControllerAddress, ownerAddress, rId);
              if (t && BigInt(t.amountRaw) > 0n) results[idx] = t;
            } catch {
              ticketsAvailable = false;
            }
          }
        }),
      );
      for (const item of results) {
        if (item) tickets.push(item);
      }
    }
    const onchainAvailable = Boolean(
      (jettonMasterAddress || roundControllerAddress) &&
      (!jettonMasterAddress || balanceAvailable) &&
      (!roundControllerAddress || ticketsAvailable),
    );
    return {
      jettonWallet,
      a9BalanceRaw,
      balanceAvailable,
      tickets,
      ticketsAvailable,
      onchainAvailable,
    };
  }
}

// ---------------------------------------------------------------------------
// Zero-dependency TON Address <-> 1-Cell BOC helpers (for TonCenter runGetMethod)
// ---------------------------------------------------------------------------
function crc16Ccitt(bytes) {
  let crc = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i] << 8;
    for (let b = 0; b < 8; b += 1) {
      crc = (crc & 0x8000) ? (((crc << 1) ^ 0x1021) & 0xffff) : ((crc << 1) & 0xffff);
    }
  }
  return crc;
}

export function parseTonAddress(addr) {
  const s = String(addr || '').trim();
  if (/^-?\d+:[0-9a-fA-F]{64}$/.test(s)) {
    const [wcStr, hex] = s.split(':');
    return { wc: Number(wcStr), hash: Buffer.from(hex, 'hex') };
  }
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const raw = Buffer.from(b64, 'base64');
  if (raw.length !== 36) throw new Error(`Invalid TON address: ${addr}`);
  const expected = crc16Ccitt(raw.subarray(0, 34));
  const actual = (raw[34] << 8) | raw[35];
  if (expected !== actual) throw new Error(`Invalid TON address CRC: ${addr}`);
  const wc = raw[1] > 127 ? raw[1] - 256 : raw[1];
  return { wc, hash: raw.subarray(2, 34) };
}

export function formatFriendlyAddress(wc, hash, { bounceable = true, testnet = false } = {}) {
  const out = Buffer.alloc(36);
  out[0] = (bounceable ? 0x11 : 0x51) | (testnet ? 0x80 : 0x00);
  out[1] = wc & 0xff;
  hash.copy(out, 2, 0, 32);
  const crc = crc16Ccitt(out.subarray(0, 34));
  out[34] = (crc >> 8) & 0xff;
  out[35] = crc & 0xff;
  return out.toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
}

export function encodeAddressSliceBoc(addr) {
  const { wc, hash } = parseTonAddress(addr);
  const wcByte = wc & 0xff;
  const data = Buffer.alloc(34);
  data[0] = 0x80 | ((wcByte >>> 3) & 0x1f);
  data[1] = ((wcByte & 0x07) << 5) | (hash[0] >>> 3);
  for (let i = 0; i < 31; i += 1) {
    data[i + 2] = ((hash[i] & 0x07) << 5) | (hash[i + 1] >>> 3);
  }
  data[33] = ((hash[31] & 0x07) << 5) | 0x10;
  // Single-cell BOC: magic(4) + flags(1) + offBytes(1) + cells(1) + roots(1) + absent(1) + totSize(1) + rootIdx(1) + cell(2+34)
  const header = Buffer.from([0xb5, 0xee, 0x9c, 0x72, 0x01, 0x01, 0x01, 0x01, 0x00, 0x24, 0x00, 0x00, 0x43]);
  return Buffer.concat([header, data]).toString('base64');
}

export function decodeAddressFromCellBoc(b64, { testnet = false } = {}) {
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 15 || buf[0] !== 0xb5 || buf[1] !== 0xee || buf[2] !== 0x9c || buf[3] !== 0x72) {
    return null;
  }
  const flags = buf[4];
  const hasIdx = (flags & 0x80) !== 0;
  const sizeBytes = flags & 0x07;
  const offBytes = buf[5];
  let pos = 6;
  const readUint = (n) => {
    let v = 0;
    for (let i = 0; i < n; i += 1) v = (v << 8) | buf[pos + i];
    pos += n;
    return v;
  };
  const cells = readUint(sizeBytes);
  const roots = readUint(sizeBytes);
  readUint(sizeBytes); // absent
  readUint(offBytes);  // totCellsSize
  pos += roots * sizeBytes;
  if (hasIdx) pos += cells * offBytes;
  if (pos + 2 >= buf.length) return null;
  const d2 = buf[pos + 1];
  const dataLen = Math.ceil(d2 / 2);
  const data = buf.subarray(pos + 2, pos + 2 + dataLen);
  if (data.length < 34 || (data[0] >>> 5) !== 0b100) return null;
  const wcByte = ((data[0] & 0x1f) << 3) | (data[1] >>> 5);
  const wc = wcByte > 127 ? wcByte - 256 : wcByte;
  const hash = Buffer.alloc(32);
  for (let i = 0; i < 32; i += 1) {
    hash[i] = ((data[i + 1] & 0x1f) << 3) | (data[i + 2] >>> 5);
  }
  return formatFriendlyAddress(wc, hash, { bounceable: true, testnet });
}

function decodeAddressFromStackItem(item, opts = {}) {
  if (!Array.isArray(item)) return null;
  if ((item[0] === 'cell' || item[0] === 'slice') && item[1]?.bytes) {
    return decodeAddressFromCellBoc(item[1].bytes, opts);
  }
  return null;
}
