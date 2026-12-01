#!/usr/bin/env node
/**
 * A9 v17.3 主网「零私钥 · 手机钱包扫码」5 步部署交易包生成器（零外部依赖）
 *
 * - 严格先校验 v17/ci/artifacts.sha256（4 份锁定合约产物）
 * - 使用仓库内置 worker/src/ton-cell.mjs 与 ton-address.mjs 构造与 Tolk v17.3 逐位一致的 StateInit & Payload BoC
 * - 生成后必须配合 ops/tolk/verify_mainnet_bundle_v17.tolk 在本地 TVM 沙盒完成 100% 端到端交叉验真
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { verifyV15Artifacts, loadParams, OPS_ROOT, V17_ROOT } from './lib/v15-core.mjs';
import { Cell, cellFromBits, parseBoc, serializeBoc } from '../../worker/src/ton-cell.mjs';
import { formatTonAddress, parseTonAddress } from '../../worker/src/ton-address.mjs';

const OUT_DIR = resolve(OPS_ROOT, 'deploy-console');
const OUT_FILE = resolve(OUT_DIR, 'bundle-mainnet-v17.json');

// 业主确认的主网角色地址（零私钥，仅公开地址）
const MAINNET_ROLES = Object.freeze({
  deployer: 'UQBqTR8EYSz-uNKIBODC-3z0vOFlqoBGzLJb38wJOvCuiwbX',
  treasury: 'UQCOoxmYvHU7OmvLOWGGSAS7RKalF-2lI_M1S6I1Dx0stW7e',
  keeper: 'EQDtbJ7mPyIeIJ1KxNiaMxRbm5ytYtGg6THOi_zgVcKX3vK5',
  roundOpener: 'EQDtbJ7mPyIeIJ1KxNiaMxRbm5ytYtGg6THOi_zgVcKX3vK5',
  teamWallet: 'UQCJGnTxROjaSiuY-gXDzeoIhZy8W1_x_74H3SxbggZM0Qyf',
  presaleHotWallet: 'UQA0lNLvLrVVnmpwj6gkxOmKQX-TzGS5QrJZOYjOi4DWrCHG',
  promoHotWallet: 'UQC4L819s6ENEWU51X1kAZ2lrFESvW670z_ziRa1sZyzQilQ',
});

const METADATA_URI = 'https://app.a9.lat/a9.json';

const STEP_AMOUNTS = Object.freeze({
  deployMasterNano: '200000000',     // 0.20 GRAM (deployer)
  mintTotalNano: '350000000',        // 0.35 GRAM (treasury, excess refunded)
  mintForwardNano: '150000000',      // 0.15 GRAM forward inside MintOnce
  mintMsgTotalNano: '200000000',     // 0.20 GRAM totalTonAmount inside MintOnce
  dropAdminNano: '60000000',         // 0.06 GRAM (treasury, excess refunded)
  deployRcNano: '700000000',         // 0.70 GRAM (deployer, 7x RC_MIN_BALANCE)
  fundRcNano: '400000000',           // 0.40 GRAM (treasury, 符合 deploy_v17 >= 0.40 GRAM 校验)
});

function uintBits(val, width) {
  const n = BigInt(val);
  if (n < 0n || n >= (1n << BigInt(width))) {
    throw new Error(`value ${n} overflows uint${width}`);
  }
  return n.toString(2).padStart(width, '0');
}

function bytesBits(bytes) {
  return Array.from(bytes, (b) => b.toString(2).padStart(8, '0')).join('');
}

function addrBits(addrStr) {
  if (addrStr == null) return '00';
  const p = parseTonAddress(addrStr);
  if (!p) throw new Error(`Invalid TON address: ${addrStr}`);
  const wcByte = p.workchain < 0 ? 255 : p.workchain;
  return '100' + uintBits(wcByte, 8) + bytesBits(p.hash);
}

function coinsBits(val) {
  const n = BigInt(val);
  if (n < 0n) throw new Error('coins cannot be negative');
  if (n === 0n) return '0000';
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  const byteLen = hex.length / 2;
  return uintBits(byteLen, 4) + BigInt('0x' + hex).toString(2).padStart(byteLen * 8, '0');
}

function buildStateInitCell({ code, data, splitDepth = null }) {
  if (splitDepth === null) {
    return cellFromBits('00110', [code, data]);
  }
  return cellFromBits('1' + uintBits(splitDepth, 5) + '0110', [code, data]);
}

function loadCodeCell(name) {
  const json = JSON.parse(readFileSync(resolve(V17_ROOT, 'build', `${name}.json`), 'utf8'));
  const roots = parseBoc(json.code_boc64);
  if (roots.length !== 1) throw new Error(`Invalid code BoC for ${name}`);
  return roots[0];
}

function buildPrefixed00Cell(utf8Str) {
  const buf = Buffer.from(utf8Str, 'utf8');
  const strCell = cellFromBits(bytesBits(buf));
  return cellFromBits(uintBits(0x00, 8), [strCell]);
}

function buildSingleEntryDict256Cell(keyBytes, valueCell) {
  // Hashmap 256 Cell: hml_long$10 + len:(## 9) = 256 + key(256 bits) + ref(valueCell)
  const labelBits = '10' + uintBits(256, 9) + bytesBits(keyBytes);
  return cellFromBits(labelBits, [valueCell]);
}

async function calcShardedJettonWalletAddress(ownerAddrStr, minterAddrStr, walletCodeCell) {
  const owner = parseTonAddress(ownerAddrStr);
  const data = cellFromBits(coinsBits(0n) + addrBits(ownerAddrStr) + addrBits(minterAddrStr));
  const initCell = buildStateInitCell({ splitDepth: 8, code: walletCodeCell, data });
  const hash = new Uint8Array(await initCell.hash());
  hash[0] = owner.hash[0];
  return formatTonAddress(0, hash, { bounceable: true, testOnly: false });
}

async function toStdBocB64(cell) {
  return serializeBoc(cell);
}

async function main() {
  const verified = verifyV15Artifacts(V17_ROOT);
  const { data: params } = loadParams('mainnet');
  if (params.version !== '17.3.0') {
    throw new Error(`Expected v17.3.0 mainnet profile, got ${params.version}`);
  }

  for (const [role, addr] of Object.entries(MAINNET_ROLES)) {
    const p = parseTonAddress(addr);
    if (!p || p.workchain !== 0) throw new Error(`${role} must be Basechain (workchain 0)`);
  }

  const masterCode = loadCodeCell('JettonMaster');
  const walletCode = loadCodeCell('JettonWallet');
  const controllerCode = loadCodeCell('RoundController');
  const ticketCode = loadCodeCell('StakeTicket');

  // 2. JettonMaster StateInit
  const uriKey = createHash('sha256').update('uri', 'utf8').digest();
  const dictRoot = buildSingleEntryDict256Cell(uriKey, buildPrefixed00Cell(METADATA_URI));
  const metadataCell = cellFromBits(uintBits(0x00, 8) + '1', [dictRoot]);
  const masterData = cellFromBits(
    coinsBits(0n) + addrBits(MAINNET_ROLES.treasury) + addrBits(null),
    [metadataCell],
  );
  const masterStateInitCell = buildStateInitCell({ code: masterCode, data: masterData });
  const masterHash = await masterStateInitCell.hash();
  const masterAddr = formatTonAddress(0, masterHash, { bounceable: true, testOnly: false });
  const masterAddrNonBounce = formatTonAddress(0, masterHash, { bounceable: false, testOnly: false });
  const masterAddrRaw = `0:${Buffer.from(masterHash).toString('hex')}`;

  // 3. RoundController v17.3 StateInit
  const econCell = cellFromBits(
    addrBits(MAINNET_ROLES.teamWallet) +
      uintBits(params.econ.p0UsdE8, 128) +
      uintBits(params.econ.minStakeRaw, 128),
  );

  const timingCell = cellFromBits(
    uintBits(params.timing.stakeDurationSeconds, 32) +
      uintBits(params.timing.earlyWindowSeconds, 32) +
      uintBits(params.timing.observationSeconds, 32) +
      uintBits(params.timing.candleCount, 8) +
      uintBits(params.timing.minQualifiedCandles, 8) +
      uintBits(params.timing.abortTimeoutSeconds, 32) +
      uintBits(params.timing.vestingSeconds, 32) +
      uintBits(params.timing.roleTimelockSeconds, 32),
  );

  const codesCell = cellFromBits('', [walletCode, ticketCode]);

  const configCell = cellFromBits(
    addrBits(MAINNET_ROLES.keeper) + addrBits(MAINNET_ROLES.roundOpener) + addrBits(masterAddr),
    [econCell, timingCell, codesCell],
  );

  // ProtocolAux: rewardFundedRaw(128) + teamFundedRaw(128) + treasury(267) + nextPayoutId(32)
  // + pendingRoleUpdate(null->0) + inFlightPayouts(empty->0) + failedPayouts(empty->0)
  const auxCell = cellFromBits(
    uintBits(0n, 128) +
      uintBits(0n, 128) +
      addrBits(MAINNET_ROLES.treasury) +
      uintBits(0n, 32) +
      '0' +
      '0' +
      '0',
  );

  const controllerData = cellFromBits(
    '0' + // rounds: empty map
      uintBits(0n, 32) + // currentRoundId
      uintBits(0n, 32) + // successCount
      uintBits(0n, 128) + // poolRemainingRaw (real top-up credits on-chain)
      uintBits(0n, 128) + // carryRaw
      uintBits(0n, 128) + // teamPoolRemainingRaw
      uintBits(0n, 128) + // teamCarryRaw
      uintBits(0n, 64) + // lastSuccessAt
      uintBits(0n, 64) + // endAt
      uintBits(0n, 128) + // pendingTeamReleaseRaw
      uintBits(0n, 128), // pendingBurnRaw
    [configCell, auxCell],
  );

  const controllerStateInitCell = buildStateInitCell({ code: controllerCode, data: controllerData });
  const controllerHash = await controllerStateInitCell.hash();
  const controllerAddr = formatTonAddress(0, controllerHash, { bounceable: true, testOnly: false });
  const controllerAddrNonBounce = formatTonAddress(0, controllerHash, { bounceable: false, testOnly: false });
  const controllerAddrRaw = `0:${Buffer.from(controllerHash).toString('hex')}`;

  // 4. Sharded JettonWallet addresses
  const treasuryJettonWalletAddr = await calcShardedJettonWalletAddress(MAINNET_ROLES.treasury, masterAddr, walletCode);
  const treasuryJettonWalletParsed = parseTonAddress(treasuryJettonWalletAddr);
  const treasuryJettonWalletRaw = `0:${Buffer.from(treasuryJettonWalletParsed.hash).toString('hex')}`;

  const rcJettonWalletAddr = await calcShardedJettonWalletAddress(controllerAddr, masterAddr, walletCode);
  const rcJettonWalletParsed = parseTonAddress(rcJettonWalletAddr);
  const rcJettonWalletRaw = `0:${Buffer.from(rcJettonWalletParsed.hash).toString('hex')}`;

  // 5. 5 step payloads
  const topUpTonsBody = cellFromBits(uintBits(0xd372158c, 32));

  const mintOnceBody = cellFromBits(
    uintBits(0x00000015, 32) +
      uintBits(1n, 64) +
      addrBits(MAINNET_ROLES.treasury) +
      coinsBits(STEP_AMOUNTS.mintForwardNano) +
      coinsBits(params.supply.totalSupplyRaw) +
      coinsBits(STEP_AMOUNTS.mintMsgTotalNano) +
      '0',
  );

  const dropAdminBody = cellFromBits(uintBits(0x7431f221, 32) + uintBits(2n, 64));

  const topUpPoolPayload = cellFromBits(
    uintBits(0x52540011, 32) +
      uintBits(params.supply.rewardPoolRaw, 128) +
      uintBits(params.supply.teamPoolRaw, 128),
  );

  const fundRcBody = cellFromBits(
    uintBits(0x0f8a7ea5, 32) +
      uintBits(3n, 64) +
      coinsBits(params.supply.rcFundingRaw) +
      addrBits(controllerAddr) +
      addrBits(MAINNET_ROLES.treasury) +
      '0' +
      coinsBits(150_000_000n) + // forwardTonAmount = 0.15 GRAM for TransferNotification
      '1', // forwardPayload in ref
    [topUpPoolPayload],
  );

  const bundle = {
    protocolVersion: '17.3.0',
    network: 'mainnet',
    chainId: '-239',
    metadataUri: METADATA_URI,
    artifactsSha256: verified,
    roles: MAINNET_ROLES,
    timing: params.timing,
    supply: params.supply,
    contracts: {
      jettonMaster: masterAddr,
      jettonMasterRaw: masterAddrRaw,
      roundController: controllerAddr,
      roundControllerRaw: controllerAddrRaw,
      treasuryJettonWallet: treasuryJettonWalletAddr,
      treasuryJettonWalletRaw: treasuryJettonWalletRaw,
      rcJettonWallet: rcJettonWalletAddr,
      rcJettonWalletRaw: rcJettonWalletRaw,
    },
    budgetPlan: {
      deployerRecommendedGram: '1.10',
      treasuryRecommendedGram: '0.90',
      totalRecommendedGram: '2.00',
      estimatedNetSpendGram: '~1.25',
    },
    steps: [
      {
        step: 1,
        id: 'deploy-jetton-master',
        title: '第 1 步 · 部署 A9 代币主合约 (JettonMaster)',
        signerRole: 'deployer',
        signerAddress: MAINNET_ROLES.deployer,
        amountGram: '0.20',
        message: {
          address: masterAddrNonBounce,
          amount: STEP_AMOUNTS.deployMasterNano,
          stateInit: await toStdBocB64(masterStateInitCell),
          payload: await toStdBocB64(topUpTonsBody),
        },
        description: '使用部署钱包 (UQBq...wbX) 部署标准 TEP-74 JettonMaster，初始管理员指向金库钱包，元数据指向 https://app.a9.lat/a9.json。',
      },
      {
        step: 2,
        id: 'mint-10b-once',
        title: '第 2 步 · 一次性铸造 10,000,000,000 A9 至金库',
        signerRole: 'treasury',
        signerAddress: MAINNET_ROLES.treasury,
        amountGram: '0.35',
        message: {
          address: masterAddr,
          amount: STEP_AMOUNTS.mintTotalNano,
          payload: await toStdBocB64(mintOnceBody),
        },
        description: '使用金库钱包 (UQCO...W7e) 调用 MintOnce 一次性铸造 10,000,000,000 A9 至金库钱包（Gas 余量自动退回）。',
      },
      {
        step: 3,
        id: 'drop-minter-admin',
        title: '第 3 步 · 验明实收 10,000,000,000 A9 后永久弃权 (DropMinterAdmin)',
        signerRole: 'treasury',
        signerAddress: MAINNET_ROLES.treasury,
        amountGram: '0.06',
        message: {
          address: masterAddr,
          amount: STEP_AMOUNTS.dropAdminNano,
          payload: await toStdBocB64(dropAdminBody),
        },
        description: '验明金库 JettonWallet 实收 10,000,000,000 A9 后，由金库钱包永久销毁铸币管理员权限（admin_address = addr_none）。',
      },
      {
        step: 4,
        id: 'deploy-round-controller',
        title: '第 4 步 · 部署主控合约 (RoundController v17.3)',
        signerRole: 'deployer',
        signerAddress: MAINNET_ROLES.deployer,
        amountGram: '0.70',
        message: {
          address: controllerAddrNonBounce,
          amount: STEP_AMOUNTS.deployRcNano,
          stateInit: await toStdBocB64(controllerStateInitCell),
          payload: await toStdBocB64(topUpTonsBody),
        },
        description: '使用部署钱包 (UQBq...wbX) 部署 v17.3 涨价解锁 RoundController（含出账恢复队列、团队池 10% 同步递减、锁仓期急停与两步角色交接）。',
      },
      {
        step: 5,
        id: 'fund-rc-82b',
        title: '第 5 步 · 向主控合约实收注资 8,200,000,000 A9（7,000,000,000 用户池 + 1,200,000,000 团队池）',
        signerRole: 'treasury',
        signerAddress: MAINNET_ROLES.treasury,
        amountGram: '0.40',
        message: {
          address: treasuryJettonWalletAddr,
          amount: STEP_AMOUNTS.fundRcNano,
          payload: await toStdBocB64(fundRcBody),
        },
        description: '使用金库钱包 (UQCO...W7e) 经 OP_TOP_UP_POOL 向 RoundController 实收记账注资 8,200,000,000 A9；剩余 1,800,000,000 A9 留在金库冷存。',
      },
    ],
  };

  mkdirSync(OUT_DIR, { recursive: true });
  const content = JSON.stringify(bundle, null, 2) + '\n';
  writeFileSync(OUT_FILE, content, 'utf8');
  const sha256 = createHash('sha256').update(content, 'utf8').digest('hex');
  console.log('Generated verified bundle draft:', OUT_FILE);
  console.log('  bundleSha256         =', sha256);
  console.log('  JettonMaster         =', bundle.contracts.jettonMaster);
  console.log('  RoundController      =', bundle.contracts.roundController);
  console.log('  TreasuryJettonWallet =', bundle.contracts.treasuryJettonWallet);
  console.log('  RcJettonWallet       =', bundle.contracts.rcJettonWallet);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
