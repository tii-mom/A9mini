#!/usr/bin/env node
/**
 * A9 Protocol W2 — Standalone Production Signing & Payout Daemon (Shared D1 Ledger).
 *
 * Bridges Cloudflare Worker (cf-worker.mjs writing D1) with the on-chain signing environment:
 * - Connects to the SAME persistent D1 ledger via Cloudflare D1 HTTP API (production) or a
 *   persistent local SQLite file (isolated testnet / crash-recovery drills).
 * - Drives PresalePayoutRunner (fixed chest A9, GRAM refunds and card issuance).
 * - Uses cursor-paginated TonCenter v2/v3 inbound scanning and TonCenter v3 downstream transfer verification.
 * - Dry-run by default: real execution requires `--execute` + `OPS_EXECUTE=1` + `OPS_CONFIRM=YES`
 *   (and `OPS_CONFIRM_MAINNET=YES` for mainnet).
 * - Reports liveness heartbeats to `runner_heartbeats` and optionally serves a read-only `/health` endpoint.
 */
import http from 'node:http';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createD1HttpClient, createSqliteFileD1 } from './d1-http-client.mjs';
import { TonCenterClient } from './toncenter.mjs';
import { D1PromoBudgetLedger } from './promo-budget.mjs';
import { D1IdentityStore } from './auth.mjs';
import { D1SocialStore, D1PresaleStore } from './d1-growth-store.mjs';
import { D1ChestEngine } from './d1-chest-store.mjs';
import { D1QuestCardEngine } from './d1-quest-card-store.mjs';
import { TelegramBroadcaster, D1BroadcastLog } from './tg-broadcaster.mjs';
import { PresalePayoutRunner } from './presale-runner.mjs';
import { createActonPromoBroadcaster, createActonGramRefundBroadcaster } from './acton-broadcaster.mjs';
import { addressKey, parseTonAddress } from './ton-address.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * 校验守护进程启动配置（fail-closed）：
 * - 仅运行宝箱商城，防止过渡配置误用历史推广热钱包；
 * - 真实执行强制校验多道确认门禁。
 */
export function validateDaemonConfig(env = {}, { executeFlag = false } = {}) {
  const network = String(env.A9_NETWORK || 'testnet').trim().toLowerCase();
  if (network !== 'testnet' && network !== 'mainnet') {
    throw new Error(`Invalid A9_NETWORK: ${network}`);
  }
  const hasD1Http = Boolean(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_D1_DATABASE_ID && env.CLOUDFLARE_API_TOKEN);
  const hasSqlite = Boolean(env.A9_SQLITE_PATH);
  if (!hasD1Http && !hasSqlite) {
    throw new Error('Persistent ledger required: set CLOUDFLARE_ACCOUNT_ID/CLOUDFLARE_D1_DATABASE_ID/CLOUDFLARE_API_TOKEN or A9_SQLITE_PATH');
  }
  if (!env.TONCENTER_API_BASE) {
    throw new Error('TONCENTER_API_BASE is required');
  }
  if (network === 'mainnet' && /testnet\.toncenter\.com/i.test(String(env.TONCENTER_API_BASE))) {
    throw new Error('Mainnet daemon cannot use testnet.toncenter.com as TONCENTER_API_BASE');
  }

  const assertDaemonAddr = (label, raw) => {
    const parsed = parseTonAddress(raw);
    if (!parsed || parsed.workchain !== 0) {
      throw new Error(`Invalid Basechain TON address for ${label}: ${raw}`);
    }
    if (network === 'mainnet' && parsed.testOnly === true) {
      throw new Error(`${label} cannot use a testnet-only address on mainnet: ${raw}`);
    }
  };

  const promoAddr = String(env.A9_PROMO_HOT_WALLET_ADDRESS || '').trim() || null;
  const presaleAddr = String(env.A9_PRESALE_HOT_WALLET_ADDRESS || '').trim() || null;
  if (!presaleAddr) throw new Error('A9_PRESALE_HOT_WALLET_ADDRESS is required');
  assertDaemonAddr('A9_PRESALE_HOT_WALLET_ADDRESS', presaleAddr);
  if (promoAddr && presaleAddr && addressKey(promoAddr) === addressKey(presaleAddr)) {
    throw new Error('Hot wallet isolation violated: A9_PRESALE_HOT_WALLET_ADDRESS must be distinct from A9_PROMO_HOT_WALLET_ADDRESS');
  }
  const jettonMasterTrim = String(env.A9_JETTON_MASTER_ADDRESS || '').trim();
  if (jettonMasterTrim) assertDaemonAddr('A9_JETTON_MASTER_ADDRESS', jettonMasterTrim);

  const promoWalletName = String(env.A9_PROMO_HOT_WALLET_NAME || '').trim();
  const presaleWalletName = String(env.A9_PRESALE_HOT_WALLET_NAME || '').trim();

  const executeLive = Boolean(executeFlag) && env.OPS_EXECUTE === '1';
  const scanStartUtime = Number(env.A9_PRESALE_SCAN_START_UTIME ?? 0);
  if (!Number.isSafeInteger(scanStartUtime) || scanStartUtime < 0) {
    throw new Error('A9_PRESALE_SCAN_START_UTIME must be a non-negative epoch second');
  }
  if (executeLive) {
    if (env.OPS_CONFIRM !== 'YES') {
      throw new Error('Refusing live payout daemon without OPS_CONFIRM=YES');
    }
    if (network === 'mainnet' && env.OPS_CONFIRM_MAINNET !== 'YES') {
      throw new Error('Refusing MAINNET payout daemon without OPS_CONFIRM_MAINNET=YES');
    }
    if (!String(env.A9_JETTON_MASTER_ADDRESS || '').trim()) {
      throw new Error('A9_JETTON_MASTER_ADDRESS is required in live execute mode');
    }
    if (presaleAddr && !presaleWalletName) {
      throw new Error('A9_PRESALE_HOT_WALLET_NAME is required when presale hot wallet is enabled in execute mode');
    }
    if (promoWalletName && presaleWalletName && promoWalletName === presaleWalletName) {
      throw new Error('Hot wallet isolation violated: A9_PRESALE_HOT_WALLET_NAME must be distinct from A9_PROMO_HOT_WALLET_NAME');
    }
  }

  return {
    network,
    executeLive,
    scanStartUtime,
    presaleAddr,
    presaleWalletName,
    jettonMasterAddress: String(env.A9_JETTON_MASTER_ADDRESS || '').trim() || null,
    protocolVersion: (() => {
      const raw = String(env.A9_PROTOCOL_VERSION ?? '').trim().toLowerCase();
      if (!raw || raw === 'v17') return 'v17';
      throw new Error(`Unsupported A9_PROTOCOL_VERSION: "${env.A9_PROTOCOL_VERSION}" (expected "v17")`);
    })(),
    runnerId: String(env.A9_RUNNER_ID || `daemon-${network}-${process.pid}`),
    intervalMs: Math.max(2000, Number(env.A9_DAEMON_INTERVAL_MS || 10000)),
    healthPort: Number(env.A9_DAEMON_HEALTH_PORT || 0),
  };
}

export async function recordRunnerHeartbeat(db, { runnerId, role = 'payout_daemon', network, nowSec, meta = {} }) {
  try {
    await db
      .prepare(
        `INSERT INTO runner_heartbeats (runner_id, role, network, last_seen_at, meta_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(runner_id) DO UPDATE SET
           role = excluded.role,
           network = excluded.network,
           last_seen_at = excluded.last_seen_at,
           meta_json = excluded.meta_json`,
      )
      .bind(runnerId, role, network, nowSec, JSON.stringify(meta))
      .run();
  } catch (e) {
    if (!/no such table/i.test(String(e?.message || e))) throw e;
  }
}

/** 库存回执补扫的持久化 keyset 游标：daemon 重启后从上次位置继续，绝不因新单插入而永久饥饿。 */
export async function getInventoryCursor(db, scope) {
  try {
    const row = await db.prepare('SELECT last_created_at,last_payout_id FROM hot_wallet_inventory_cursors WHERE scope = ?')
      .bind(String(scope)).first();
    return { createdAt: Number(row?.last_created_at || 0), payoutId: String(row?.last_payout_id || '') };
  } catch (e) {
    // 缺必需表（迁移 0042）必须 fail-closed：吞掉会退回全表从头扫描并误报库存充足。
    if (/no such table/i.test(String(e?.message || e))) {
      throw new Error('HOT_WALLET_INVENTORY_SCHEMA_MISSING: hot_wallet_inventory_cursors is required');
    }
    throw e;
  }
}

export async function saveInventoryCursor(db, scope, { createdAt, payoutId }) {
  const at = Number(createdAt) || 0;
  const id = String(payoutId || '');
  await db.prepare(`INSERT INTO hot_wallet_inventory_cursors(scope,last_created_at,last_payout_id,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(scope) DO UPDATE SET last_created_at=excluded.last_created_at,
      last_payout_id=excluded.last_payout_id,updated_at=excluded.updated_at`)
    .bind(String(scope), at, id, Math.floor(Date.now() / 1000)).run();
}

export const INVENTORY_SCAN_BATCH = 8;

export function createPayoutDaemon({
  db,
  env = process.env,
  executeFlag = false,
  tonCenter = null,
  presaleA9Broadcaster = null,
  presaleRefundBroadcaster = null,
  payoutVerifier = null,
  logger = console,
} = {}) {
  const cfg = validateDaemonConfig(env, { executeFlag });
  const ledger = db || (env.A9_SQLITE_PATH
    ? createSqliteFileD1(env.A9_SQLITE_PATH)
    : createD1HttpClient({
        accountId: env.CLOUDFLARE_ACCOUNT_ID,
        databaseId: env.CLOUDFLARE_D1_DATABASE_ID,
        apiToken: env.CLOUDFLARE_API_TOKEN,
      }));

  const tc = tonCenter || new TonCenterClient({
    apiBase: env.TONCENTER_API_BASE,
    v3ApiBase: env.TONCENTER_V3_API_BASE || null,
    apiKey: env.TONCENTER_API_KEY || '',
    testnet: cfg.network === 'testnet',
  });

  const budgetLedger = new D1PromoBudgetLedger({ db: ledger });
  const identityStore = new D1IdentityStore({ db: ledger, strictAtomicRebind: true });
  const socialStore = new D1SocialStore({ db: ledger });
  const questCardEngine = new D1QuestCardEngine({
    db: ledger,
    teamWalletAddress: env.A9_TEAM_WALLET_ADDRESS || undefined,
  });
  const chestEngine = new D1ChestEngine({ db: ledger, budgetLedger, questCardEngine });
  const broadcaster = new TelegramBroadcaster({
    enabled: env.A9_BROADCAST_ENABLED === '1',
    botToken: env.A9_BOT_TOKEN || '',
    botHandle: env.A9_TG_BOT_HANDLE || 'A9_TonBot',
    publicOrigin: env.A9_PUBLIC_ORIGIN || '',
    apiOrigin: env.A9_API_ORIGIN || env.A9_PUBLIC_ORIGIN || '',
    officialChannelId: env.A9_OFFICIAL_CHANNEL_ID || '',
    whaleMinGram: env.A9_BROADCAST_WHALE_MIN_GRAM || '50',
    socialStore,
    identityStore,
    dedupLog: new D1BroadcastLog({ db: ledger }),
  });

  const presaleEngine = new D1PresaleStore({
    db: ledger,
    hotWalletAddress: cfg.presaleAddr,
    rateA9PerTon: BigInt(env.A9_PRESALE_RATE_A9_PER_TON || '2002'),
    minOrderTon: BigInt(env.A9_PRESALE_MIN_ORDER_TON || '5'),
    maxOrderTon: BigInt(env.A9_PRESALE_MAX_ORDER_TON || '500'),
    open: env.A9_PRESALE_OPEN === '1',
    deliveryFeeNano: env.A9_PRESALE_DELIVERY_FEE_NANO || undefined,
    refundFeeNano: env.A9_PRESALE_REFUND_FEE_NANO || undefined,
    userFaultFeeNano: env.A9_PRESALE_USER_FAULT_FEE_NANO || null,
    socialStore,
    identityStore,
    chestEngine,
    questCardEngine,
    budgetLedger,
    broadcaster,
    requireRunnerLease: true,
  });

  const projectRoot = resolve(__dirname, '../../v17');
  const resolvedPresaleA9Bc = presaleA9Broadcaster || (cfg.executeLive && cfg.presaleAddr
    ? createActonPromoBroadcaster({
        network: cfg.network,
        hotWalletName: cfg.presaleWalletName,
        expectedHotWalletAddress: cfg.presaleAddr,
        jettonMasterAddress: cfg.jettonMasterAddress,
        transferGasNano: env.A9_PROMO_TRANSFER_GAS_NANO || '50000000',
        projectRoot,
        baseEnv: env,
      })
    : null);

  const resolvedRefundBc = presaleRefundBroadcaster || (cfg.executeLive && cfg.presaleAddr
    ? createActonGramRefundBroadcaster({
        network: cfg.network,
        hotWalletName: cfg.presaleWalletName,
        expectedHotWalletAddress: cfg.presaleAddr,
        projectRoot,
        baseEnv: env,
      })
    : null);

  const presaleRunner = new PresalePayoutRunner({
    engine: presaleEngine,
    tonCenter: tc,
    a9Broadcaster: resolvedPresaleA9Bc,
    tonRefundBroadcaster: resolvedRefundBc,
    payoutVerifier: payoutVerifier || ((p, opts) => tc.verifyOutboundPayout(cfg.presaleAddr, p, { ...opts, jettonMasterAddress: cfg.jettonMasterAddress })),
    execute: cfg.executeLive && Boolean(resolvedPresaleA9Bc),
    startUtime: cfg.scanStartUtime,
    logger,
  });

  const state = {
    startedAt: Math.floor(Date.now() / 1000),
    lastTickAt: 0,
    ticks: 0,
    lastSummary: null,
    lastError: null,
  };

  // 精确聚合解析：SQL 必须用 CAST(... AS TEXT) 返回整数字符串。
  // 若驱动先转成 Number（>2^53 末位丢失）或返回不可解析值，一律 fail-closed，
  // 绝不把准备金默认为 0 而放行新单。
  const parseExactAggregate = (raw, label) => {
    if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw)) {
      throw new Error(`HOT_WALLET_INVENTORY_UNPRECISE_AGGREGATE: ${label}`);
    }
    return BigInt(raw);
  };

  async function probeHotWalletInventory(nowSec) {
    const shouldProbe = (cfg.executeLive || env.A9_CHECK_HOT_WALLET_INVENTORY === '1')
      && Boolean(cfg.jettonMasterAddress)
      && typeof tc?.fetchAccountBalanceNano === 'function'
      && (typeof tc?.fetchHotWalletInventoryState === 'function' || typeof tc?.fetchUserJettonWallet === 'function');
    if (!shouldProbe) return null;

    const minGramNano = BigInt(env.A9_HOT_WALLET_MIN_GRAM_NANO || '100000000'); // 0.10 GRAM gas floor
    const minPresaleA9Raw = BigInt(env.A9_PRESALE_MIN_A9_RAW || '2500000000000'); // 2,500 A9 (1 Bronze max payout)

    const readInventoryState = async (owner, previous) => {
      if (typeof tc.fetchHotWalletInventoryState !== 'function') {
        // 仅支持旧版余额接口时退回查询近期未确认或已确认出账（避免无边界扫描）
        const jw = await tc.fetchUserJettonWallet(cfg.jettonMasterAddress, owner);
        if (!jw?.balanceAvailable || jw.a9BalanceRaw === null) throw new Error('Hot wallet A9 balance unavailable');
        // 旧版接口无 debit 表：全部已确认 A9 出账都算未覆盖，用精确 SQL SUM 聚合，不逐行回传。
        let uncoveredLegacy = 0n;
        try {
          const agg = await ledger.prepare(
            "SELECT COALESCE(CAST(SUM(CAST(amount AS INTEGER)) AS TEXT), '0') AS uncovered_raw FROM presale_payouts WHERE kind = 'A9' AND status = 'CONFIRMED'",
          ).first();
          uncoveredLegacy = parseExactAggregate(agg?.uncovered_raw, 'legacy uncovered A9');
        } catch (dbErr) {
          if (/no such table/i.test(String(dbErr?.message || dbErr))) {
            throw new Error('HOT_WALLET_INVENTORY_SCHEMA_MISSING: presale_payouts is required');
          }
          throw dbErr;
        }
        return { a9Raw: BigInt(jw.a9BalanceRaw), uncovered: uncoveredLegacy };
      }

      const jw = await tc.fetchHotWalletInventoryState(cfg.jettonMasterAddress, owner);
      const { jettonWallet, walletLt } = jw;
      if (previous?.network === cfg.network && addressKey(previous.jettonMaster) === addressKey(cfg.jettonMasterAddress)
          && addressKey(previous.walletAddress) === addressKey(owner)
          && addressKey(previous.jettonWallet) === addressKey(jettonWallet) && previous.walletLt
          && (BigInt(walletLt) < BigInt(previous.walletLt)
              || (walletLt === previous.walletLt && previous.a9Raw !== jw.a9BalanceRaw))) {
        throw new Error('JettonWallet inventory state regressed or changed at the same logical time');
      }

      const scope = [cfg.network, addressKey(cfg.jettonMasterAddress), addressKey(jettonWallet)];
      const head = BigInt(walletLt);
      const headStr = head.toString();
      // 持久化 keyset 游标：每轮只对 8 笔缺失回执发起链上查询；游标跨 daemon 重启保留，
      // 新单插入不会把旧记录永久挤出窗口（彻底移除 ORDER BY updated_at DESC LIMIT 200）。
      const cursorScope = `${cfg.network}:${addressKey(cfg.jettonMasterAddress)}:${addressKey(jettonWallet)}`;
      let cursor = await getInventoryCursor(ledger, cursorScope);
      let batch = [];
      try {
        batch = (await ledger.prepare(
          `SELECT p.payout_id, p.amount, p.tx_hash, p.created_at
             FROM presale_payouts p
             LEFT JOIN hot_wallet_payout_debits d
               ON d.network = ? AND d.jetton_master = ? AND d.jetton_wallet = ? AND d.tx_hash = p.tx_hash
            WHERE p.kind = 'A9' AND p.status = 'CONFIRMED'
              AND (p.tx_hash IS NULL OR p.tx_hash = '' OR d.debit_lt IS NULL)
              AND (p.created_at > ? OR (p.created_at = ? AND p.payout_id > ?))
            ORDER BY p.created_at ASC, p.payout_id ASC LIMIT ?`,
        ).bind(...scope, cursor.createdAt, cursor.createdAt, cursor.payoutId, INVENTORY_SCAN_BATCH).all())?.results || [];
      } catch (dbErr) {
        // 缺 presale_payouts / hot_wallet_payout_debits 等关键表时 fail-closed，绝不吞错放行。
        if (/no such table/i.test(String(dbErr?.message || dbErr))) {
          throw new Error('HOT_WALLET_INVENTORY_SCHEMA_MISSING: payout/debit tables are required');
        }
        throw dbErr;
      }
      for (const row of batch) {
        const hash = row.tx_hash;
        if (hash) {
          let debitLt;
          try {
            debitLt = await tc.fetchHotWalletPayoutDebitLt(jettonWallet, owner, hash);
          } catch (e) {
            // 链上回执查询失败：fail-closed，保留游标、不推进、不返回 ok=true 的库存快照。
            throw new Error(`HOT_WALLET_RECEIPT_QUERY_FAILED: ${e?.message || String(e)}`);
          }
          if (/^[1-9]\d{0,19}$/.test(typeof debitLt === 'string' ? debitLt : '')) {
            await ledger.prepare(
              `INSERT OR IGNORE INTO hot_wallet_payout_debits
               (network, jetton_master, jetton_wallet, tx_hash, debit_lt) VALUES (?, ?, ?, ?, ?)`,
            ).bind(...scope, hash, debitLt).run();
          }
        }
        cursor = { createdAt: Number(row.created_at) || 0, payoutId: String(row.payout_id || '') };
        await saveInventoryCursor(ledger, cursorScope, cursor);
      }
      if (!batch.length && (cursor.createdAt || cursor.payoutId)) {
        // 一个完整周期已扫完且无新增缺失回执：回到起点继续守候，避免尾部记录永久饥饿。
        await saveInventoryCursor(ledger, cursorScope, { createdAt: 0, payoutId: '' });
      }

      // 未覆盖出账准备金：用精确 SQL 聚合（SUM）在 DB 内计算，绝不把全部 CONFIRMED 行拉回进程。
      // 覆盖判定与原逻辑一致：debit_lt 存在且 <= 当前链上 head 才算已反映在余额里。
      // 未反映在链上余额的扣账（含 tx_hash 缺失、回执未查到、debit_lt > head）全部计入准备金。
      // head 以字符串比较需要数值语义：CAST 为整数后比较；amount 用 SUM 聚合避免逐行回传。
      let uncovered = 0n;
      try {
        const agg = await ledger.prepare(
          `SELECT COALESCE(CAST(SUM(CAST(p.amount AS INTEGER)) AS TEXT), '0') AS uncovered_raw
             FROM presale_payouts p
             LEFT JOIN hot_wallet_payout_debits d
               ON d.network = ? AND d.jetton_master = ? AND d.jetton_wallet = ? AND d.tx_hash = p.tx_hash
            WHERE p.kind = 'A9' AND p.status = 'CONFIRMED'
              AND (d.debit_lt IS NULL OR CAST(d.debit_lt AS INTEGER) > ?)`,
        ).bind(...scope, headStr).first();
        uncovered = parseExactAggregate(agg?.uncovered_raw, 'uncovered A9 reserve');
      } catch (dbErr) {
        if (/no such table/i.test(String(dbErr?.message || dbErr))) {
          throw new Error('HOT_WALLET_INVENTORY_SCHEMA_MISSING: payout/debit tables are required');
        }
        throw dbErr;
      }
      return { a9Raw: BigInt(jw.a9BalanceRaw), jettonWallet, walletLt, uncovered };
    };

    const prevRow = await ledger.prepare('SELECT meta_json FROM runner_heartbeats WHERE runner_id = ? LIMIT 1')
      .bind(cfg.runnerId).first();
    const prevInv = prevRow?.meta_json ? JSON.parse(prevRow.meta_json)?.inventory : null;
    const stableState = (previous) => previous?.walletLt ? {
      network: previous.network,
      jettonMaster: previous.jettonMaster,
      walletAddress: previous.walletAddress,
      jettonWallet: previous.jettonWallet,
      walletLt: previous.walletLt,
      a9Raw: previous.a9Raw,
    } : {};

    const inventory = {};

    if (cfg.presaleAddr) {
      try {
        let reservedA9 = 0n;
        let reservedGram = 0n;
        try {
          const pRows = (await ledger.prepare("SELECT payout_id, kind, amount, status, tx_hash, updated_at FROM presale_payouts WHERE status IN ('PENDING', 'BROADCASTING', 'RETRY', 'SENT', 'NEEDS_REVIEW')").all())?.results || [];
          for (const r of pRows) {
            const amt = /^\d+$/.test(String(r.amount || '')) ? BigInt(r.amount) : 0n;
            if (r.kind === 'A9') reservedA9 += amt;
            else if (r.kind === 'REFUND') reservedGram += amt;
          }
          const oRows = (await ledger.prepare("SELECT o.order_id, o.a9_amount_raw, o.bonus_a9_raw, o.bonus_rolled, o.status, o.expires_at, r.reserved_bonus_raw, r.settled_bonus_raw, r.bonus_status FROM presale_orders o LEFT JOIN presale_order_reservations r ON r.order_id = o.order_id WHERE o.status IN ('PENDING_PAYMENT', 'PAYMENT_CONFIRMED')").all())?.results || [];
          for (const o of oRows) {
            if (o.status === 'PENDING_PAYMENT' && Number(o.expires_at || 0) > 0 && Number(o.expires_at) < nowSec) continue;
            const base = /^\d+$/.test(String(o.a9_amount_raw || '')) ? BigInt(o.a9_amount_raw) : 0n;
            if (o.bonus_status === 'SETTLED') {
              reservedA9 += base + BigInt(String(o.settled_bonus_raw || '0'));
            } else if (o.bonus_status === 'RESERVED') {
              reservedA9 += base + BigInt(String(o.reserved_bonus_raw || '0'));
            } else if (Number(o.bonus_rolled || 0) === 1) {
              reservedA9 += base + BigInt(String(o.bonus_a9_raw || '0'));
            } else {
              reservedA9 += (base * 16667n + 9999n) / 10000n;
            }
          }
        } catch (dbErr) {
          // 准备金计算依赖 presale_payouts / presale_orders / presale_order_reservations。
          // 缺表时 fail-closed，绝不把准备金当 0 放行新单。
          if (/no such table/i.test(String(dbErr?.message || dbErr))) {
            throw new Error('HOT_WALLET_INVENTORY_SCHEMA_MISSING: presale ledger tables are required');
          }
          throw dbErr;
        }
        const gramNano = await tc.fetchAccountBalanceNano(cfg.presaleAddr);
        const { a9Raw, jettonWallet, walletLt, uncovered } = await readInventoryState(cfg.presaleAddr, prevInv?.presale);
        reservedA9 += uncovered;
        const gramAvailableNano = gramNano > reservedGram ? gramNano - reservedGram : 0n;
        const a9AvailableRaw = a9Raw > reservedA9 ? a9Raw - reservedA9 : 0n;
        const ok = gramAvailableNano >= minGramNano && a9AvailableRaw >= minPresaleA9Raw;
        inventory.presale = {
          ok,
          network: cfg.network,
          jettonMaster: cfg.jettonMasterAddress,
          walletAddress: cfg.presaleAddr,
          fetchedAt: nowSec,
          ...(walletLt ? { jettonWallet, walletLt } : {}),
          gramNano: gramNano.toString(),
          gramAvailableNano: gramAvailableNano.toString(),
          a9Raw: a9Raw.toString(),
          a9AvailableRaw: a9AvailableRaw.toString(),
          reservedA9Raw: reservedA9.toString(),
          reservedGramNano: reservedGram.toString(),
          reason: ok ? null : (gramAvailableNano < minGramNano ? 'LOW_GRAM_GAS' : 'LOW_A9_INVENTORY'),
        };
      } catch (e) {
        inventory.presale = { ...stableState(prevInv?.presale), ok: false, fetchedAt: nowSec, reason: e?.message || 'INVENTORY_PROBE_FAILED' };
      }
    }

    return inventory;
  }

  async function runOnce(nowSec = Math.floor(Date.now() / 1000)) {
    const out = { nowSec, executeLive: cfg.executeLive, presale: null, inventory: null, queue: null, errors: [] };
    try {
      out.presale = await presaleRunner.tick(nowSec);
    } catch (e) {
      const msg = e?.message || String(e);
      out.errors.push(`presale: ${msg}`);
      logger.error('[payout-daemon] presale tick error:', msg);
    }
    const presaleErrors = out.presale?.errors?.length || (out.presale ? 0 : 1);
    const skipped = out.presale?.skipped === true;
    if (!skipped) {
      out.inventory = await probeHotWalletInventory(nowSec);
      if (out.inventory?.presale && out.inventory.presale.ok === false) {
        out.errors.push(`presale_inventory: ${out.inventory.presale.reason}`);
      }
      if (typeof presaleEngine?.repo?.getQueueMetrics === 'function') {
        try {
          out.queue = await presaleEngine.repo.getQueueMetrics(nowSec);
        } catch (qErr) {
          out.errors.push(`queue_metrics: ${qErr?.message || String(qErr)}`);
        }
      }
    }
    const totalErrors = out.errors.length + presaleErrors;
    state.lastTickAt = nowSec;
    state.ticks += 1;
    state.lastSummary = out;
    state.queue = out.queue;
    state.lastError = out.errors.length
      ? out.errors.join(' | ')
      : (totalErrors > 0 ? `runner errors (presale=${presaleErrors})` : null);

    // P1-2 防伪造健康心跳：若商城 runner 处于 skipped（上轮卡死重入），绝不刷新心跳时间戳
    if (!skipped) {
      await recordRunnerHeartbeat(ledger, {
        runnerId: cfg.runnerId,
        role: 'payout_daemon',
        network: cfg.network,
        nowSec,
        meta: {
          status: totalErrors === 0 ? 'ok' : 'degraded',
          executeLive: cfg.executeLive,
          presaleErrors,
          lastError: state.lastError,
          ...(out.queue ? { queue: out.queue } : {}),
          ...(out.inventory ? { inventory: out.inventory } : {}),
        },
      });
    }
    return out;
  }

  return {
    config: cfg,
    ledger,
    presaleEngine,
    presaleRunner,
    state,
    runOnce,
  };
}

/**
 * 评估出账守护进程就绪度：区分进程存活（liveness）与正常履约能力（readiness）。
 * 未跑过首轮、最近 tick 报错、心跳陈旧、重入卡死或库存探测异常均返回 ready=false（HTTP 503）。
 */
export function evaluateDaemonReadiness(state, cfg = {}, nowSec = Math.floor(Date.now() / 1000)) {
  const reasons = [];
  const intervalSec = Math.max(5, Math.ceil(Number(cfg.intervalMs || 15000) / 1000));
  const maxStaleSec = Math.max(intervalSec * 3, 180);
  if (!state || Number(state.ticks || 0) <= 0 || !state.lastTickAt) {
    reasons.push('NO_TICK_COMPLETED');
  } else if (nowSec - Number(state.lastTickAt) > maxStaleSec) {
    reasons.push('TICK_STALE');
  }
  if (state?.lastError) reasons.push('LAST_TICK_ERROR');
  if (state?.lastSummary?.presale?.skipped === true) reasons.push('TICK_SKIPPED_OR_STUCK');
  if (state?.lastSummary?.inventory?.presale?.ok === false) reasons.push('INVENTORY_PROBE_FAILED');
  return {
    alive: true,
    ready: reasons.length === 0,
    reasons,
    tickAgeSec: state?.lastTickAt ? Math.max(0, nowSec - Number(state.lastTickAt)) : null,
    maxStaleSec,
  };
}

// CLI entrypoint
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = new Set(process.argv.slice(2));
  const executeFlag = args.has('--execute');
  const once = args.has('--once');
  const daemon = createPayoutDaemon({ env: process.env, executeFlag });

  let healthServer = null;
  if (daemon.config.healthPort > 0) {
    healthServer = http.createServer((req, res) => {
      if (req.url === '/livez') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          ok: true,
          alive: true,
          runnerId: daemon.config.runnerId,
          network: daemon.config.network,
          executeLive: daemon.config.executeLive,
        }));
        return;
      }
      if (req.url === '/readyz' || req.url === '/health') {
        const readiness = evaluateDaemonReadiness(daemon.state, daemon.config);
        res.writeHead(readiness.ready ? 200 : 503, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          ok: readiness.ready,
          alive: readiness.alive,
          ready: readiness.ready,
          reasons: readiness.reasons,
          tickAgeSec: readiness.tickAgeSec,
          runnerId: daemon.config.runnerId,
          network: daemon.config.network,
          executeLive: daemon.config.executeLive,
          ...daemon.state,
        }));
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    healthServer.listen(daemon.config.healthPort, '127.0.0.1', () => {
      console.log(`[payout-daemon] health endpoint listening on http://127.0.0.1:${daemon.config.healthPort}/health`);
    });
  }

  console.log(`[payout-daemon] started runnerId=${daemon.config.runnerId} network=${daemon.config.network} mode=${daemon.config.executeLive ? 'LIVE-EXECUTE' : 'DRY-RUN'}`);
  if (once) {
    const res = await daemon.runOnce();
    console.log(JSON.stringify(res, null, 2));
    if (healthServer) healthServer.close();
    if (typeof daemon.ledger?.close === 'function') daemon.ledger.close();
  } else {
    const loop = async () => {
      let delay = daemon.config.intervalMs;
      const started = performance.now();
      try {
        const result = await daemon.runOnce();
        if (result.presale?.paid > 0 && !result.presale.errors?.length && !result.errors.length) {
          // Check the newly broadcast transfer on the next scheduled tick.
          delay = Math.max(2000, delay - (performance.now() - started));
        }
      } catch (e) {
        console.error('[payout-daemon] tick error:', e?.message || e);
      } finally {
        setTimeout(loop, delay);
      }
    };
    await loop();
  }
}
