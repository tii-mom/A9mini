import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import {
  aggregateCandles,
  assertTargetInCorridor,
  loadParams,
  parseTonAddressForOps,
} from '../scripts/lib/v15-core.mjs';
import { parseBoc } from '../../worker/src/ton-cell.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const archive = join(root, 'output/candle-archive');
const run = promisify(execFile);
export const profiles = ['testnet', 'testnet-fast', 'mainnet'];
const actions = [
  'open-round',
  'cancel-empty',
  'emergency-abort',
  'top-up-pool',
  'propose-role',
  'execute-role',
  'cancel-role',
  'settle-round',
];
function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}
function addr(value, profile) {
  const p = typeof value === 'string' && parseTonAddressForOps(value);
  requireThat(
    p && p.workchain === 0 && !(profile === 'mainnet' && p.testOnly),
    '请输入所选网络的 Basechain 地址',
  );
  return value;
}
function units(value, digits) {
  requireThat(
    typeof value === 'string' && new RegExp('^[0-9]{1,38}(?:\\.[0-9]{1,' + digits + '})?$').test(value),
    '金额或价格格式错误',
  );
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(digits, '0')).toString();
}
function role(cell, offset) {
  requireThat(cell.readBits(offset, 11) === 1024n, '链上角色地址格式错误');
  return (
    '0:' +
    cell
      .readBits(offset + 11, 256)
      .toString(16)
      .padStart(64, '0')
  );
}
function profileParams(profile) {
  requireThat(profiles.includes(profile), '未知网络');
  return loadParams(profile).data;
}
export async function roundStatus(profile, controller, fetchImpl = fetch) {
  const p = profileParams(profile);
  addr(controller, profile);
  const key =
    process.env[p.network === 'mainnet' ? 'TONCENTER_MAINNET_API_KEY' : 'TONCENTER_TESTNET_API_KEY'] ||
    process.env.TONCENTER_API_KEY;
  async function rpc(path, body) {
    const url = 'https://' + (p.network === 'mainnet' ? '' : 'testnet.') + 'toncenter.com/api/v3/' + path;
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await fetchImpl(url, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers: { 'content-type': 'application/json', ...(key ? { 'X-API-Key': key } : {}) },
        body: body && JSON.stringify(body),
      });
      if (response.status === 429 && attempt < 2) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        continue;
      }
      requireThat(response.ok, 'TonCenter 读取失败 HTTP ' + response.status);
      return response.json();
    }
  }
  const account = (await rpc('accountStates?include_boc=true&address=' + encodeURIComponent(controller)))
    .accounts?.[0];
  const artifact = JSON.parse(await readFile(join(root, 'v17/build/RoundController.json'), 'utf8'));
  const codeHash = /^[a-f0-9]{64}$/i.test(account?.code_hash)
    ? account.code_hash.toLowerCase()
    : Buffer.from(account?.code_hash || '', 'base64').toString('hex');
  requireThat(
    account?.status === 'active' && codeHash === (await parseBoc(artifact.code_boc64)[0].hashHex()),
    '该地址没有匹配的 v17.1 主控代码',
  );
  const cfg = parseBoc(account.data_boc)[0].refs[0];
  requireThat(cfg.refs[0].readBits(267, 128).toString() === p.econ.p0UsdE8, '链上首轮基准价与配置不符');
  const timing = cfg.refs[1];
  requireThat(
    Number(timing.readBits(0, 32)) === p.timing.stakeDurationSeconds &&
      Number(timing.readBits(64, 32)) === p.timing.observationSeconds,
    '链上时序与所选网络配置不符',
  );
  async function getter(method, stack = []) {
    const result = await rpc('runGetMethod', { address: controller, method, stack });
    requireThat([0, 1].includes(result.exit_code) && Array.isArray(result.stack), '链上读取失败 ' + method);
    return result.stack;
  }
  function nums(stack, size) {
    requireThat(
      stack.length === size &&
        stack.every((e) => e.type === 'num' && /^(0x[0-9a-f]+|[0-9]+)$/i.test(e.value)),
      '链上状态数据不完整',
    );
    return stack.map((e) => BigInt(e.value).toString());
  }
  const s = nums(await getter('get_protocol_state'), 10);
  const r = nums(await getter('get_round', [{ type: 'num', value: s[0] }]), 16);
  const [pending] = await getter('get_pending_role_update');
  let pendingRoleUpdate = null;
  const emptyList = pending?.type === 'list' && Array.isArray(pending.value) && pending.value.length === 0;
  if (pending?.type !== 'null' && !emptyList) {
    requireThat(pending?.type === 'cell', '角色提案状态未知');
    const c = parseBoc(pending.value)[0];
    pendingRoleUpdate = {
      keeper: role(c, 0),
      roundOpener: role(c, 267),
      teamWallet: role(c, 534),
      executeAfter: Number(c.readBits(801, 64)),
    };
  }
  return {
    profile,
    controller,
    currentRoundId: Number(s[0]),
    poolRemainingRaw: s[2],
    carryRaw: s[3],
    teamPoolRemainingRaw: s[4],
    endAt: Number(s[7]),
    pendingRoleUpdate,
    keeper: role(cfg, 0),
    roundOpener: role(cfg, 267),
    p0: cfg.refs[0].readBits(267, 128).toString(),
    status: ['UNOPENED', 'ACTIVE', 'SUCCEEDED', 'FAILED', 'ABORTED'][Number(r[0])],
    target: r[1],
    twap: r[2],
    stakeCloseAt: Number(r[4]),
    totalStakeRaw: r[6],
  };
}
export async function listArchives(profile) {
  const { network } = profileParams(profile);
  try {
    return (await readdir(join(archive, network))).filter((f) => /^0x[0-9a-f]{64}\.json$/.test(f));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}
async function exportCli(args, env) {
  const safe = {};
  for (const k of [
    'PATH',
    'HOME',
    'TMPDIR',
    'TONCENTER_MAINNET_API_KEY',
    'TONCENTER_TESTNET_API_KEY',
    'TONCENTER_API_KEY',
    'A9_MARKET_POOL_ADDRESS',
    'A9_JETTON_MASTER_ADDRESS',
    'A9_MARKET_PROVIDER',
    'A9_MARKET_QUOTE_ASSET',
  ]) {
    if (process.env[k]) safe[k] = process.env[k];
  }
  try {
    const { stdout } = await run(process.execPath, [join(root, 'ops/scripts/round-ops.mjs'), ...args], {
      cwd: root,
      env: { ...safe, ...env },
      timeout: 70000,
      maxBuffer: 2 ** 20,
    });
    return JSON.parse(stdout);
  } catch {
    throw new Error('多签导出失败，请核对链上状态、行情证据与 Acton 网络配置');
  }
}
export async function buildProposal(input, { status = roundStatus, exporter = exportCli } = {}) {
  const { profile, controller, action } = input;
  const p = profileParams(profile);
  addr(controller, profile);
  requireThat(actions.includes(action), '未知操作');
  const s = await status(profile, controller);
  requireThat(input.roundId === s.currentRoundId, '轮号已变化，请刷新');
  const qid = input.queryId ?? randomBytes(8).readBigUInt64BE().toString();
  requireThat(typeof qid === 'string' && /^\d{1,20}$/.test(qid) && BigInt(qid) < 2n ** 64n, 'queryId 无效');
  const args = [
    '--protocol',
    'v17',
    '--export-multisig',
    '--profile',
    profile,
    '--action',
    action,
    '--query-id',
    qid,
  ];
  let evidence, candlePreview;
  const active = s.status === 'ACTIVE';
  if (action === 'open-round') {
    requireThat(
      !active &&
        !s.endAt &&
        BigInt(s.poolRemainingRaw) + BigInt(s.carryRaw) > 0n &&
        Number(input.nextRound) === s.currentRoundId + 1,
      '轮号或可用奖池不满足开轮条件',
    );
    const twap = input.base ? units(input.base, 8) : '0';
    const target = units(input.target, 8);
    const { base } = assertTargetInCorridor(s.currentRoundId + 1, twap, target, s.p0);
    args.push('--round', String(s.currentRoundId + 1), '--twap', twap, '--target', target);
    if (input.market) {
      const spot = BigInt(units(input.market, 8));
      requireThat(spot > 0n, '参考价须大于零');
      const diff = base > spot ? base - spot : spot - base;
      requireThat(diff * 100n <= spot * 5n || input.override === true, '基准价偏差超过 ±5%');
      args.push('--market-price-usd', input.market);
      if (input.override === true) args.push('--force-price-override');
    }
  } else if (action === 'cancel-empty' || action === 'emergency-abort') {
    requireThat(
      active && (action !== 'cancel-empty' || s.totalStakeRaw === '0'),
      '当前轮不满足撤轮或急停条件',
    );
  } else if (action === 'top-up-pool') {
    const reward = units(input.reward, 9),
      team = units(input.team, 9);
    requireThat(!s.endAt && BigInt(reward) + BigInt(team) > 0n, '注资金额或协议状态无效');
    args.push('--reward-add-raw', reward, '--team-add-raw', team, '--round-opener', s.roundOpener);
  } else if (action === 'propose-role') {
    requireThat(!s.pendingRoleUpdate, '已有待执行提案');
    args.push(
      '--keeper',
      addr(input.keeper, profile),
      '--round-opener',
      addr(input.opener, profile),
      '--team-wallet',
      addr(input.teamWallet, profile),
    );
  } else if (action === 'execute-role' || action === 'cancel-role') {
    requireThat(
      s.pendingRoleUpdate &&
        (action === 'cancel-role' || (!active && Date.now() / 1000 >= s.pendingRoleUpdate.executeAfter)),
      '角色提案未就绪',
    );
  } else {
    requireThat(
      active && Date.now() / 1000 >= s.stakeCloseAt + p.timing.observationSeconds,
      '观察窗尚未结束',
    );
    let data = input.evidence;
    if (input.archive) {
      requireThat(
        typeof input.archive === 'string' && /^0x[0-9a-f]{64}\.json$/.test(input.archive),
        '归档名称无效',
      );
      data = JSON.parse(
        await readFile(
          join(archive, p.network, input.archive + (p.network === 'mainnet' ? '.evidence' : '')),
          'utf8',
        ),
      );
    }
    const candles = Array.isArray(data) ? data : data?.candles;
    requireThat(Array.isArray(candles) && candles.length === 12, '需要 12 根 K 线');
    const agg = aggregateCandles(s.currentRoundId, s.target, candles, 12, {
      stakeCloseAt: s.stakeCloseAt,
      observationSeconds: p.timing.observationSeconds,
    });
    if (input.archive) requireThat(input.archive === agg.candleHashHex + '.json', '归档哈希与轮次不匹配');
    candlePreview = { qualified: agg.qualifiedCandles, hash: agg.candleHashHex };
    evidence = p.network === 'mainnet' || data?.version ? data : candles;
    args.push(
      '--round',
      String(s.currentRoundId),
      '--stake-close-at',
      String(s.stakeCloseAt),
      '--target',
      s.target,
    );
  }
  const dir = evidence && (await mkdtemp(join(tmpdir(), 'a9-round-')));
  try {
    if (dir) {
      const file = join(dir, 'evidence.json');
      await writeFile(file, JSON.stringify(evidence), { mode: 0o600 });
      args.push('--candles-file', file);
    }
    const proposal = await exporter(args, {
      A9_ROUND_CONTROLLER_ADDRESS: controller,
      A9_CANDLE_ARCHIVE_DIR: archive,
    });
    return {
      proposal,
      candlePreview,
      pendingRoleUpdate:
        action === 'execute-role' || action === 'cancel-role' ? s.pendingRoleUpdate : undefined,
      signers: action === 'settle-round' ? [s.keeper, s.roundOpener] : [s.roundOpener],
    };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
