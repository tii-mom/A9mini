#!/usr/bin/env node
// A9 Protocol v15 — Minimalist round operations CLI (default dry-run).
// Actions: open-round | settle-round | abort-round | retry-payouts
// --export-multisig emits unsigned JSON on stdout. Amount is in nanoGRAM, payloadBoc is base64.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import {
  loadParams,
  assertTargetInCorridor,
  aggregateCandles,
  resolveProtocolRoot,
  parseTonAddressForOps,
  withActonNetworkKeyEnv,
} from './lib/v15-core.mjs';
import {
  ORACLE_BUNDLE_VERSION,
  assertRealCaptureEvidence,
  verifySettlementInputBundle,
} from './lib/market-oracle.mjs';

function parseArgs(argv) {
  const out = {
    execute: false,
    offline: false,
    strict: false,
    exportMultisig: false,
    protocol: process.env.A9_PROTOCOL_VERSION || 'v17',
    profile: process.env.A9_PROFILE || process.env.A9_NETWORK || 'testnet',
    queryId: String(Date.now()),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--action') out.action = argv[++i];
    else if (a === '--profile' || a === '--network') out.profile = argv[++i];
    else if (a === '--protocol') out.protocol = argv[++i];
    else if (a === '--round') out.round = Number(argv[++i]);
    else if (a === '--twap') out.twap = argv[++i];
    else if (a === '--target') out.target = argv[++i];
    else if (a === '--candles-file') out.candlesFile = argv[++i];
    else if (a === '--trusted-market-config') out.trustedMarketConfig = argv[++i];
    else if (a === '--stake-close-at') out.stakeCloseAt = Number(argv[++i]);
    else if (a === '--qualified') out.qualified = Number(argv[++i]);
    else if (a === '--candle-hash') out.candleHash = argv[++i];
    else if (a === '--signer') out.signer = argv[++i];
    else if (a === '--query-id') out.queryId = argv[++i];
    else if (a === '--execute') out.execute = true;
    else if (a === '--export-multisig') out.exportMultisig = true;
    else if (a === '--offline') out.offline = true;
    else if (a === '--strict') out.strict = true;
    else if (a === '--dry-run') out.execute = false;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.action) {
  console.error('Usage: node scripts/round-ops.mjs --action <open-round|settle-round|abort-round|retry-payouts> [options]');
  process.exit(1);
}

if (args.exportMultisig) {
  if (args.offline || process.argv.includes('--execute') || args.signer !== undefined) {
    throw new Error('--export-multisig requires a read-only chain check; incompatible with --offline, --execute and --signer');
  }
  if (args.protocol !== 'v17' || !['open-round', 'settle-round'].includes(args.action)) {
    throw new Error('--export-multisig supports v17 open-round and settle-round');
  }
  if (!/^\d+$/.test(args.queryId) || BigInt(args.queryId) >= (1n << 64n)) throw new Error('expected uint64 --query-id');
}
const log = args.exportMultisig ? console.error : console.log;
const protocolRoot = resolveProtocolRoot(args.protocol);
const maxRoundId = 0xffffffff;
if (args.round !== undefined && (!Number.isInteger(args.round) || args.round < 1 || args.round > maxRoundId)) {
  throw new Error(`--round must be 1..${maxRoundId} for ${args.protocol}`);
}
const { data: p } = loadParams(args.profile);
const env = {
  ...withActonNetworkKeyEnv(p.network, process.env),
  A9_NETWORK: p.network,
  A9_OP_ACTION: args.action,
  A9_QUERY_ID: args.queryId,
  A9_EXPORT_MULTISIG: String(args.exportMultisig),
};

if (args.action === 'open-round') {
  if (!args.round) {
    throw new Error('--round <id> is required for open-round (refusing to default to round 1)');
  }
  const roundId = Number(args.round);
  const twap = args.twap ?? '0';
  const target = args.target;
  if (!target) throw new Error('--target <usd_e8> is required');
  const check = assertTargetInCorridor(roundId, twap, target, p.econ.p0UsdE8);
  log(`[round-ops] OpenRound #${roundId} corridor OK: base=${check.base}, target=${check.target} in [${check.minTarget}, ${check.maxTarget}]`);
  env.A9_EXPECTED_ROUND_ID = String(roundId);
  env.A9_TWAP_24H_USD_E8 = String(twap);
  env.A9_TARGET_PRICE_USD_E8 = String(target);
  env.A9_SIGNER_WALLET = args.signer || process.env.A9_OPENER_WALLET || 'opener';
} else if (args.action === 'settle-round') {
  if (!args.round) throw new Error('--round <id> is required');
  let qualified = args.qualified;
  let candleHashDec = null;
  if (args.candlesFile) {
    if (!args.target) throw new Error('--target <usd_e8> is required with --candles-file');
    if (p.network === 'mainnet' && (!Number.isInteger(args.stakeCloseAt) || args.stakeCloseAt <= 0)) {
      throw new Error('mainnet settle-round requires --stake-close-at <unix_sec> to verify 12h observation window alignment');
    }
    const parsedCandlesFile = JSON.parse(readFileSync(args.candlesFile, 'utf8'));
    let candles;
    if (p.network === 'mainnet') {
      // 主网严禁原始 candles 数组绕过：统一强制要求验证后的行情输入包及可信配置
      if (!parsedCandlesFile || Array.isArray(parsedCandlesFile) || parsedCandlesFile.version !== ORACLE_BUNDLE_VERSION) {
        throw new Error(
          `mainnet settle-round requires verified market settlement input bundle (${ORACLE_BUNDLE_VERSION}); raw candles array bypass is forbidden on mainnet`,
        );
      }
      let trustedBinding = null;
      if (args.trustedMarketConfig) {
        trustedBinding = JSON.parse(readFileSync(args.trustedMarketConfig, 'utf8'));
      } else if (process.env.A9_MARKET_POOL_ADDRESS || process.env.A9_JETTON_MASTER_ADDRESS) {
        trustedBinding = {
          network: p.network,
          provider: process.env.A9_MARKET_PROVIDER || parsedCandlesFile.binding?.provider || 'stonfi-archive',
          poolAddress: process.env.A9_MARKET_POOL_ADDRESS || '',
          a9JettonMaster: process.env.A9_JETTON_MASTER_ADDRESS || '',
          quoteAsset: process.env.A9_MARKET_QUOTE_ASSET || 'GRAM',
        };
      }
      if (!trustedBinding || !trustedBinding.poolAddress || !trustedBinding.a9JettonMaster) {
        throw new Error(
          'mainnet settle-round requires trusted market binding (--trusted-market-config or A9_MARKET_POOL_ADDRESS + A9_JETTON_MASTER_ADDRESS); refusing self-declared bundle binding',
        );
      }
      const verified = verifySettlementInputBundle(parsedCandlesFile, trustedBinding);
      assertRealCaptureEvidence(parsedCandlesFile.coverageSegments, verified.binding);
      if (verified.binding.network !== 'mainnet') {
        throw new Error(`settlement bundle network (${verified.binding.network}) does not match mainnet`);
      }
      if (Number(parsedCandlesFile.roundId) !== Number(args.round)) {
        throw new Error(`settlement bundle roundId (${parsedCandlesFile.roundId}) != --round (${args.round})`);
      }
      if (String(parsedCandlesFile.targetPriceUsdE8) !== String(args.target)) {
        throw new Error(`settlement bundle target (${parsedCandlesFile.targetPriceUsdE8}) != --target (${args.target})`);
      }
      if (args.stakeCloseAt !== undefined && Number(parsedCandlesFile.stakeCloseAt) !== Number(args.stakeCloseAt)) {
        throw new Error(`settlement bundle stakeCloseAt (${parsedCandlesFile.stakeCloseAt}) != --stake-close-at (${args.stakeCloseAt})`);
      }
      candles = parsedCandlesFile.candles;
      log(`[round-ops] Verified mainnet market settlement bundle against trusted config: provider=${verified.binding.provider}, pool=${verified.binding.poolAddress}, outputSha256=${verified.outputSha256}`);
    } else {
      // 测试网兼容路径单独隔离：支持验真后的行情输入包，也兼容历史测试网原始 candles 数组
      if (parsedCandlesFile && !Array.isArray(parsedCandlesFile) && parsedCandlesFile.version === ORACLE_BUNDLE_VERSION) {
        const verified = verifySettlementInputBundle(parsedCandlesFile);
        if (verified.binding.network !== p.network) {
          throw new Error(`settlement bundle network (${verified.binding.network}) does not match profile (${p.network})`);
        }
        candles = parsedCandlesFile.candles;
      } else {
        candles = parsedCandlesFile;
      }
    }
    const canEnforceObs = p.timing.observationSeconds % p.timing.candleCount === 0;
    const agg = aggregateCandles(args.round, args.target, candles, p.timing.candleCount, {
      ...(canEnforceObs ? { observationSeconds: p.timing.observationSeconds } : {}),
      ...(args.stakeCloseAt !== undefined ? { stakeCloseAt: args.stakeCloseAt } : {}),
    });
    qualified = agg.qualifiedCandles;
    candleHashDec = agg.candleHashDec;
    log(`[round-ops] Aggregated ${p.timing.candleCount} candles: qualified=${qualified}/${p.timing.candleCount}, window=[${agg.windowStart}..${agg.windowEnd}], hash=${agg.candleHashHex}`);
  } else {
    if (p.network === 'mainnet') {
      throw new Error('mainnet settle-round requires --candles-file <json> --target <usd_e8>; manual --qualified/--candle-hash bypass is forbidden on mainnet');
    }
    if (args.candleHash) {
      const h = BigInt(args.candleHash);
      if (h <= 0n || h >= (1n << 256n)) {
        throw new Error('--candle-hash must be a positive uint256');
      }
      candleHashDec = h.toString();
    }
  }
  if (qualified == null || !candleHashDec) {
    throw new Error('provide either --candles-file <json> --target <usd_e8> or --qualified <n> --candle-hash <0x...>');
  }
  if (!Number.isInteger(qualified) || qualified < 0 || qualified > p.timing.candleCount) {
    throw new Error(`--qualified must be an integer in 0..${p.timing.candleCount}, got ${qualified}`);
  }
  env.A9_ROUND_ID = String(args.round);
  env.A9_EXPECTED_ROUND_ID = String(args.round);
  if (args.target) env.A9_EXPECTED_TARGET_USD_E8 = String(args.target);
  if (Number.isInteger(args.stakeCloseAt) && args.stakeCloseAt > 0) {
    env.A9_EXPECTED_STAKE_CLOSE_AT = String(args.stakeCloseAt);
  }
  env.A9_QUALIFIED_CANDLES = String(qualified);
  env.A9_CANDLE_HASH = candleHashDec;
  env.A9_SIGNER_WALLET = args.signer || process.env.A9_KEEPER_WALLET || 'keeper';
} else if (args.action === 'abort-round' || args.action === 'retry-payouts') {
  env.A9_SIGNER_WALLET = args.signer || process.env.A9_KEEPER_WALLET || 'keeper';
} else {
  throw new Error(`unknown action: ${args.action}`);
}

const rcAddr = String(env.A9_ROUND_CONTROLLER_ADDRESS || '').trim();
if (rcAddr) {
  const parsedRc = parseTonAddressForOps(rcAddr);
  if (!parsedRc || parsedRc.workchain !== 0) {
    throw new Error(`Invalid A9_ROUND_CONTROLLER_ADDRESS: ${rcAddr}`);
  }
  if (p.network === 'mainnet' && parsedRc.testOnly === true) {
    throw new Error('A9_ROUND_CONTROLLER_ADDRESS cannot be a testnet address on mainnet');
  }
}

if (args.exportMultisig) {
  if (!rcAddr) throw new Error('A9_ROUND_CONTROLLER_ADDRESS is required for proposal export');
  env.OPS_EXECUTE = 'false';
  delete env.A9_SIGNER_WALLET;
  env.A9_OBS_SECONDS = String(p.timing.observationSeconds);
  // Forked emulation resolves the current contract state without a broadcasting backend.
  const result = spawnSync('acton', ['script', '--fork-net', p.network, '../ops/tolk/round_ops_v16.tolk'], {
    cwd: protocolRoot, env, timeout: 60000, encoding: 'utf8',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || 'Acton proposal check failed');
  const records = [...result.stdout.matchAll(/^A9_MULTISIG (\d+) ((?:[0-9a-f]{2})+)$/gmi)];
  if (records.length !== 1) throw new Error('Expected exactly one Acton proposal');
  const [, amount, hex] = records[0];
  const summary = { network: p.network, action: args.action, round: args.round, queryId: args.queryId };
  if (args.action === 'open-round') {
    summary.twap24hUsdE8 = env.A9_TWAP_24H_USD_E8;
    summary.targetPriceUsdE8 = env.A9_TARGET_PRICE_USD_E8;
  } else {
    summary.targetPriceUsdE8 = args.target;
    summary.stakeCloseAt = args.stakeCloseAt;
    summary.qualifiedCandles = Number(env.A9_QUALIFIED_CANDLES);
    summary.candleHash = env.A9_CANDLE_HASH;
  }
  console.log(JSON.stringify({
    message: { address: rcAddr, amount, bounce: true, payloadBoc: Buffer.from(hex, 'hex').toString('base64') },
    summary,
  }, null, 2));
  process.exit(0);
}

if (!args.execute) {
  if (!args.offline && rcAddr) {
    env.OPS_EXECUTE = 'false';
    const dryRes = spawnSync('acton', ['script', '--net', p.network, '../ops/tolk/round_ops_v16.tolk'], {
      cwd: protocolRoot,
      env,
      stdio: 'inherit',
    });
    if (dryRes.status !== 0) process.exit(dryRes.status ?? 1);
  } else if (args.strict && !rcAddr) {
    console.error('Refusing strict dry-run without A9_ROUND_CONTROLLER_ADDRESS');
    process.exit(1);
  } else {
    console.log('[round-ops] Offline DRY-RUN parameter check complete (set A9_ROUND_CONTROLLER_ADDRESS to run on-chain cross-checks).');
  }
  console.log('[round-ops] DRY-RUN complete. Re-run with --execute OPS_EXECUTE=1 OPS_CONFIRM=YES to broadcast.');
  process.exit(0);
}

if (!rcAddr) {
  console.error('Refusing --execute: A9_ROUND_CONTROLLER_ADDRESS is required');
  process.exit(1);
}
if (process.env.OPS_EXECUTE !== '1' || process.env.OPS_CONFIRM !== 'YES') {
  console.error('Refusing --execute: set OPS_EXECUTE=1 and OPS_CONFIRM=YES');
  process.exit(1);
}
if (p.network === 'mainnet' && process.env.OPS_CONFIRM_MAINNET !== 'YES') {
  console.error('Refusing mainnet --execute: set OPS_CONFIRM_MAINNET=YES');
  process.exit(1);
}

env.OPS_EXECUTE = 'true';
const res = spawnSync('acton', ['script', '--net', p.network, '../ops/tolk/round_ops_v16.tolk'], {
  cwd: protocolRoot,
  env,
  stdio: 'inherit',
});
process.exit(res.status ?? 1);
