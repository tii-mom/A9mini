/**
 * 演示模式专用数据（DEMO ONLY）
 *
 * 本文件的所有内容只在 config.isDemo === true 时使用：
 *  - fixture：符合 BAM shared/types.ts 契约的「明确标识测试数据」，用于接口不可用时验收页面状态；
 *  - 模拟钱包/余额/随机行情/随机哈希/本地凭证/模拟领取：全部集中在这里，真实模式不得调用。
 *
 * 严禁把本文件的任何数值写入真实模式的 localStorage / 路由 / 缓存。
 */

/** v17.0 12H 冲价演示样本（R3）：8 根已收盘（6 根达标），第 9 根（索引 8）进行中，严格落在 0..11 合法范围。 */
const FIXTURE_CANDLE_ROWS = [
  ['480704', true], ['475321', true], ['469892', true], ['438156', false],
  ['465345', true], ['444234', false], ['476806', true], ['480008', true]
];

export function demoFixture(scene) {
  const now = Date.now();
  const candleMs = 3600 * 1000;
  const observationStart = now - 8 * candleMs;
  const detail = {
    roundId: 3,
    state: 'OBSERVING',
    priceMultiplier: 1.45,
    targetPriceUsdE8: '464000',
    roundBasePriceUsdE8: '320000',
    targetLocked: true,
    rewardBudgetRaw: '700000000000000000',
    stakeOpenAt: observationStart - 24 * candleMs,
    stakeCloseAt: observationStart,
    earlyCloseAt: observationStart - 18 * candleMs,
    observationStart,
    observationEnd: observationStart + 12 * candleMs,
    candlesSeen: 8,
    qualifiedCandles: 6,
    totalAcceptedStakeRaw: '386200000000000000',
    totalWeightRaw: '386200000000000000',
    candleHash: null,
    stakerCount: 12,
    entryCount: 12,
    result: null,
    burnedRaw: null,
    teamReleasedRaw: null,
    corridorMinUsdE8: null,
    corridorMaxUsdE8: null,
    unlock: {
      immediateBps: 2000,
      lockedSlices: 4,
      unlockedSlices: 1,
      burnedSlices: 0,
      lockedTotalRaw: '12000000000000'
    },
    candles: FIXTURE_CANDLE_ROWS.map(([twap, qualified], i) => ({
      roundId: 3,
      candleIndex: i,
      periodStart: observationStart + i * candleMs,
      periodEnd: observationStart + (i + 1) * candleMs,
      twapPriceUsdE8: twap,
      qualified,
      coverageBps: 9900,
      validSourceCount: 5,
      dataDigest: `fixture-${i}`
    })),
    live: {
      candleIndex: 8,
      twapPriceUsdE8: '479544',
      progressBps: 4200,
      qualifiedTentative: true
    },
    priceUsdE8: '479544',
    priceValid: true,
    secondsRemaining: 4 * 3600,
    nextState: null,
    updatedAt: now
  };

  if (scene === 'early') {
    const open = now - 2 * candleMs;
    Object.assign(detail, { state: 'STAKING_OPEN', targetPriceUsdE8: '597400', roundBasePriceUsdE8: '412000',
      priceUsdE8: '485900', priceMultiplier: 1.45, stakeOpenAt: open, earlyCloseAt: open + 6 * candleMs,
      stakeCloseAt: open + 24 * candleMs, observationStart: open + 24 * candleMs, observationEnd: open + 36 * candleMs,
      inFirst6h: true, secondsRemaining: 22 * 3600, candlesSeen: 0, qualifiedCandles: 0, candles: [], live: null });
  }
  const protocolConfig = {
    token: { name: 'A9', symbol: 'A9', decimals: 9 },
    p0UsdE8: '116000',
    priceMultiplier: 2,
    openEnded: true,
    roundCount: null,
    poolState: { successCount: 2 },
    candleCount: 12,
    minQualifiedCandles: 8,
    candleSeconds: 3600,
    earlyWindowSeconds: 21600,
    observationSeconds: 43200,
    vestingSeconds: 1209600,
    roundRewardRaw: '700000000000000000',
    minStakeRaw: '100000000000',
    network: 'demo',
    dataSource: 'demo',
    tonUsdE8: '300000000',
    maxRewardCapMultiplier: 5,
    earlyBirdWeightsBps: { first: 10000, second: 10000, last: 10000 },
    corridorMinBps: 13000,
    corridorMaxBps: 20000,
    contracts: { stakingEnabled: false }
  };

  return {
    source: 'fixture',
    label: '测试数据',
    fetchedAt: now,
    config: protocolConfig,
    rounds: [
      { roundId: 1, state: 'SUCCEEDED', qualifiedCandles: 8 },
      { roundId: 2, state: 'SUCCEEDED', qualifiedCandles: 9 },
      detail,
    ],
    detail,
    stale: false
  };
}

/** 演示模式专用历史轮次战报夹具（仅 config.isDemo === true 使用，明确标注演示来源）。 */
export function demoRoundReport(roundId) {
  const id = Number(roundId);
  if (!Number.isInteger(id) || id < 1) return null;
  const now = Date.now();
  const candleMs = 3600 * 1000;
  const buildCandles = (rId, obsStart, rows) => rows.map(([twap, qualified, missing], i) => {
    if (missing) return null;
    return {
      roundId: rId,
      candleIndex: i,
      periodStart: obsStart + i * candleMs,
      periodEnd: obsStart + (i + 1) * candleMs,
      twapPriceUsdE8: twap,
      qualified,
      coverageBps: 9850,
      validSourceCount: 5,
      dataDigest: `demo-r${rId}-slot-${i + 1}`,
    };
  }).filter(Boolean);

  if (id === 2) {
    const obsStart = now - 54 * candleMs;
    const rows = [
      ['241200', true], ['246800', true], ['239500', true], ['224100', false],
      ['248900', true], ['252400', true], ['227800', false], ['254100', true],
      ['259300', true], ['244600', true], ['229400', false], ['256200', true],
    ];
    return {
      roundId: 2,
      state: 'SUCCEEDED',
      nextState: null,
      secondsRemaining: 0,
      targetLocked: true,
      targetPriceUsdE8: '232000',
      roundBasePriceUsdE8: '160000',
      priceUsdE8: '256200',
      priceValid: true,
      priceSampledAt: obsStart + 12 * candleMs,
      lastConfirmedCandleAt: obsStart + 12 * candleMs,
      stakeOpenAt: obsStart - 24 * candleMs,
      stakeCloseAt: obsStart,
      earlyCloseAt: obsStart - 18 * candleMs,
      observationStart: obsStart,
      observationEnd: obsStart + 12 * candleMs,
      settledAt: obsStart + 12 * candleMs + 420 * 1000,
      totalAcceptedStakeRaw: '295000000000000000',
      earlyStakeRaw: '180000000000000000',
      totalWeightRaw: '295000000000000000',
      rewardBudgetRaw: '700000000000000000',
      candlesSeen: 12,
      qualifiedCandles: 9,
      candles: buildCandles(2, obsStart, rows),
      candleHash: '0xdemo000000000000000000000000000000000000000000000000000000000002',
      settlementTxHash: null,
      oracleSource: 'demo-twap-fixture',
      entryCount: 19,
      stakerCount: 19,
      updatedAt: obsStart + 12 * candleMs + 420 * 1000,
    };
  }

  if (id === 1) {
    const obsStart = now - 96 * candleMs;
    const rows = [
      ['182100', true], ['185400', true], ['171200', false], ['188300', true],
      ['190500', true], ['172900', false], ['184200', true], ['173800', false],
      ['186900', true], ['191200', true], ['174100', false], ['189700', true],
    ];
    return {
      roundId: 1,
      state: 'SUCCEEDED',
      nextState: null,
      secondsRemaining: 0,
      targetLocked: true,
      targetPriceUsdE8: '180000',
      roundBasePriceUsdE8: '116000',
      priceUsdE8: '189700',
      priceValid: true,
      priceSampledAt: obsStart + 12 * candleMs,
      lastConfirmedCandleAt: obsStart + 12 * candleMs,
      stakeOpenAt: obsStart - 24 * candleMs,
      stakeCloseAt: obsStart,
      earlyCloseAt: obsStart - 18 * candleMs,
      observationStart: obsStart,
      observationEnd: obsStart + 12 * candleMs,
      settledAt: obsStart + 12 * candleMs + 360 * 1000,
      totalAcceptedStakeRaw: '198000000000000000',
      earlyStakeRaw: '122000000000000000',
      totalWeightRaw: '198000000000000000',
      rewardBudgetRaw: '700000000000000000',
      candlesSeen: 12,
      qualifiedCandles: 8,
      candles: buildCandles(1, obsStart, rows),
      candleHash: '0xdemo000000000000000000000000000000000000000000000000000000000001',
      settlementTxHash: null,
      oracleSource: 'demo-twap-fixture',
      entryCount: 11,
      stakerCount: 11,
      updatedAt: obsStart + 12 * candleMs + 360 * 1000,
    };
  }

  if (id === 3) {
    return demoFixture('early').detail;
  }

  return null;
}

/* ---------------- 以下为模拟资金行为，仅 DEMO 模式可调用 ---------------- */

export function demoTxHash(prefix = 'EQB') {
  return `${prefix}${Math.random().toString(16).slice(2, 10).toUpperCase()}...${Math.random().toString(16).slice(2, 6).toUpperCase()}`;
}

/** 仅在演示模式使用的模拟钱包交易回执（绝不触发真实钱包 SDK）。 */
export function demoWalletSendResult(action = 'demo_tx') {
  return {
    boc: `te6cckEBAQEA_DEMO_${Date.now().toString(16)}`,
    txHash: demoTxHash('EQD'),
    action,
    simulated: true
  };
}

const DEMO_A9_SCALE = 1_000_000_000n;
const DEMO_MIN_STAKE_RAW = 100n * DEMO_A9_SCALE;
const DEMO_VESTING_SECONDS = 14 * 86400;

/** 将演示金额（BigInt / 数字 / 十进制字符串）精确解析为 9 位最小单位 BigInt。 */
export function demoParseA9ToRaw(input) {
  if (typeof input === 'bigint') return input >= 0n ? input : null;
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) return null;
    const m = /^(\d+)\.(\d{9})$/.exec(input.toFixed(9));
    return m ? BigInt(m[1]) * DEMO_A9_SCALE + BigInt(m[2]) : null;
  }
  const s = String(input).trim();
  if (!s) return null;
  const parts = /^(\d+)(?:\.(\d{1,9}))?$/.exec(s);
  if (!parts) return null;
  return BigInt(parts[1]) * DEMO_A9_SCALE + BigInt((parts[2] || '').padEnd(9, '0'));
}

/** 读取演示账户 9 位最小单位可用余额，兼容仅改写 a9Available 数值的旧调用。 */
export function demoGetAvailableRaw(user) {
  if (!user) return 0n;
  if (typeof user.a9AvailableRaw === 'string' && /^\d+$/.test(user.a9AvailableRaw)) {
    const rawBi = BigInt(user.a9AvailableRaw);
    if (typeof user.a9Available === 'number' && Number.isFinite(user.a9Available)) {
      const expectedNum = Number(rawBi) / 1e9;
      if (Math.abs(user.a9Available - expectedNum) > 1e-6) {
        return demoParseA9ToRaw(user.a9Available) ?? 0n;
      }
    }
    return rawBi;
  }
  return demoParseA9ToRaw(user.a9Available) ?? 0n;
}

function setDemoAvailableRaw(user, nextRaw) {
  if (!user) return;
  const safe = nextRaw > 0n ? nextRaw : 0n;
  user.a9AvailableRaw = safe.toString();
  user.a9Available = Number(safe) / 1e9;
}

/** 读取演示凭证本金（9 位最小单位），兼容仅有 stakeTon 字段的旧模拟票据。 */
export function demoCertAmountRaw(cert) {
  if (!cert) return 0n;
  if (typeof cert.amountRaw === 'string' && /^\d+$/.test(cert.amountRaw)) return BigInt(cert.amountRaw);
  return demoParseA9ToRaw(cert.stakeTon) ?? 0n;
}

function demoRawOrZero(val) {
  return typeof val === 'string' && /^\d+$/.test(val) ? BigInt(val) : 0n;
}

/**
 * 从演示凭证的原始金额、解锁时间与已领记录构造标准金库票据视图，
 * 供金库主卡、票据列表与急提试算共用同一事实源。
 */
export function demoBuildVaultTickets(state, nowSec = Math.floor(Date.now() / 1000)) {
  const u = state?.user;
  if (!u || u.profileMode === 'empty') return [];
  const certs = Array.isArray(state?.certificates) ? state.certificates : [];
  const settled = certs.filter((c) => c.status === 'settled' || c.status === 'passed' || c.status === 'failed');
  const curNowSec = Number.isFinite(Number(nowSec)) ? Math.floor(Number(nowSec)) : Math.floor(Date.now() / 1000);

  return settled.map((c, idx) => {
    const principalRaw = demoCertAmountRaw(c);
    const totalRewardRaw = typeof c.totalRewardRaw === 'string' && /^\d+$/.test(c.totalRewardRaw)
      ? BigInt(c.totalRewardRaw)
      : (demoParseA9ToRaw(c.estRewardA9) ?? 0n);
    const immediateRewardRaw = typeof c.immediateRewardRaw === 'string' && /^\d+$/.test(c.immediateRewardRaw)
      ? BigInt(c.immediateRewardRaw)
      : (totalRewardRaw * 2000n) / 10000n;
    const vestingPrincipalRaw = typeof c.vestingPrincipalRaw === 'string' && /^\d+$/.test(c.vestingPrincipalRaw)
      ? BigInt(c.vestingPrincipalRaw)
      : (totalRewardRaw > immediateRewardRaw ? totalRewardRaw - immediateRewardRaw : 0n);
    const vestingSeconds = Number.isSafeInteger(c.vestingSeconds) && c.vestingSeconds > 0
      ? c.vestingSeconds
      : DEMO_VESTING_SECONDS;
    const elapsedOffset = Number.isSafeInteger(c.vestingElapsedSec) && c.vestingElapsedSec >= 0 ? c.vestingElapsedSec : 0;
    const dynamicVesting = Number.isSafeInteger(c.vestingStartAt) && c.vestingStartAt > 0;
    const vestingStartAt = dynamicVesting
      ? c.vestingStartAt
      : (curNowSec - elapsedOffset);
    const principalDone = c.principalDone !== false;
    const immediateClaimed = Boolean(c.immediateClaimed);
    const lockedClaimedRaw = demoRawOrZero(c.lockedClaimedRaw);
    const forfeited = Boolean(c.forfeited);

    const claimablePrincipalRaw = principalDone ? 0n : principalRaw;
    let vestedNow = 0n;
    let lockedRemainingRaw = 0n;
    let claimableRewardRaw = 0n;
    let instantCashoutBonusRaw = 0n;
    let instantCashoutBurnRaw = 0n;
    let instantCashoutTotalRaw = 0n;

    if (!forfeited) {
      const elapsed = Math.max(0, Math.min(vestingSeconds, curNowSec - vestingStartAt));
      vestedNow = vestingPrincipalRaw > 0n
        ? (vestingPrincipalRaw * BigInt(elapsed)) / BigInt(vestingSeconds)
        : 0n;
      lockedRemainingRaw = vestingPrincipalRaw > vestedNow ? (vestingPrincipalRaw - vestedNow) : 0n;
      const claimableLinearRaw = vestedNow > lockedClaimedRaw ? (vestedNow - lockedClaimedRaw) : 0n;
      const unclaimedImmediateRaw = immediateClaimed ? 0n : immediateRewardRaw;
      claimableRewardRaw = unclaimedImmediateRaw + claimableLinearRaw;
      instantCashoutBonusRaw = (lockedRemainingRaw * 3000n) / 10000n;
      instantCashoutBurnRaw = lockedRemainingRaw - instantCashoutBonusRaw;
      instantCashoutTotalRaw = claimablePrincipalRaw + claimableRewardRaw + instantCashoutBonusRaw;
    }

    const claimableTotalRaw = claimablePrincipalRaw + claimableRewardRaw;
    const unlockedPctBps = vestingPrincipalRaw > 0n
      ? Number(((vestingPrincipalRaw - lockedRemainingRaw) * 10000n) / vestingPrincipalRaw)
      : 0;

    return {
      ticketAddress: c.id || `demo-ticket-${idx + 1}`,
      roundId: c.round ?? (idx + 1),
      roundState: c.status === 'failed' ? 'FAILED_PERMANENT' : 'SUCCEEDED',
      amountRaw: principalRaw.toString(),
      totalRewardRaw: totalRewardRaw.toString(),
      immediateRewardRaw: immediateRewardRaw.toString(),
      vestingPrincipalRaw: vestingPrincipalRaw.toString(),
      vestingStartAt: vestingPrincipalRaw > 0n ? vestingStartAt : null,
      vestingSeconds,
      dynamicVesting,
      principalDone,
      immediateClaimed,
      lockedClaimedRaw: lockedClaimedRaw.toString(),
      forfeited,
      cashoutPaidRaw: typeof c.cashoutPaidRaw === 'string' && /^\d+$/.test(c.cashoutPaidRaw) ? c.cashoutPaidRaw : null,
      cashoutBurnedRaw: typeof c.cashoutBurnedRaw === 'string' && /^\d+$/.test(c.cashoutBurnedRaw) ? c.cashoutBurnedRaw : null,
      claimablePrincipalRaw: claimablePrincipalRaw.toString(),
      claimableRewardRaw: claimableRewardRaw.toString(),
      claimableTotalRaw: claimableTotalRaw.toString(),
      lockedRemainingRaw: lockedRemainingRaw.toString(),
      instantCashoutBonusRaw: instantCashoutBonusRaw.toString(),
      instantCashoutTotalRaw: instantCashoutTotalRaw.toString(),
      instantCashoutBurnRaw: instantCashoutBurnRaw.toString(),
      canClaim: !forfeited && claimableTotalRaw > 0n,
      canInstantCashout: !forfeited && lockedRemainingRaw > 0n,
      canEarlyExit: false,
      unlockedPctBps,
    };
  });
}

function syncDemoVaultSummary(state, nowSec = Math.floor(Date.now() / 1000)) {
  const tickets = demoBuildVaultTickets(state, nowSec);
  let claimable = 0n;
  let locked = 0n;
  for (const t of tickets) {
    claimable += demoRawOrZero(t.claimableTotalRaw);
    locked += demoRawOrZero(t.lockedRemainingRaw);
  }
  state.user.a9Claimable = Number(claimable) / 1e9;
  state.user.a9Locked = Number(locked) / 1e9;
}

export function demoFundsStake(state, amount, opts = {}) {
  if ((state.certificates || []).some((cert) => Number(cert.round) === Number(state.round.currentRound))) {
    throw new Error('每轮只能锁仓冲关一次，提前解押后也不可再次参与');
  }
  const amtRaw = (opts?.amountRaw !== undefined && opts?.amountRaw !== null && /^\d+$/.test(String(opts.amountRaw)))
    ? BigInt(String(opts.amountRaw))
    : demoParseA9ToRaw(amount);
  const availRaw = demoGetAvailableRaw(state.user);
  if (amtRaw === null || amtRaw < DEMO_MIN_STAKE_RAW || amtRaw > availRaw) return null;
  const amt = Number(amtRaw) / 1e9;
  const certId = `A9-STAKE-R0${state.round.currentRound}-${Math.floor(100000 + Math.random() * 899999)}`;
  const isFirst6h = typeof opts?.inFirst6h === 'boolean' ? opts.inFirst6h : Boolean(state.round.inFirst6h);
  const cert = {
    id: certId,
    demoEntryConfirmed: true,
    round: state.round.currentRound,
    stakeTon: amt,
    amountRaw: amtRaw.toString(),
    isFirst6h,
    multiplier: 1,
    weight: amt,
    estRewardA9: Math.round(amt * 3.5),
    status: 'observation',
    autoRenew: state.user.autoRenew,
    txHash: demoTxHash(),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19) + ' (UTC+8)'
  };
  if (opts.cardIds) demoConsumeStakeCards(opts.cardIds, state.round.currentRound, state, amtRaw);
  setDemoAvailableRaw(state.user, availRaw - amtRaw);
  state.user.profileMode = 'active';
  state.round.myStakeTon = (Number(state.round.myStakeTon) || 0) + amt;
  state.round.myWeight = (Number(state.round.myWeight) || 0) + amt;
  state.round.totalStakedTon = (Number(state.round.totalStakedTon) || 0) + amt;
  state.certificates.unshift(cert);
  return cert;
}

export function demoFundsClaim(state, ticketAddress = null, nowSec = Math.floor(Date.now() / 1000)) {
  const tickets = demoBuildVaultTickets(state, nowSec);
  const target = ticketAddress
    ? tickets.find((t) => t.ticketAddress === ticketAddress && t.canClaim)
    : tickets.find((t) => t.canClaim);
  if (!target) {
    const claimable = state.user.a9Claimable;
    if (!(claimable > 0)) return 0;
    const addRaw = demoParseA9ToRaw(claimable) ?? 0n;
    setDemoAvailableRaw(state.user, demoGetAvailableRaw(state.user) + addRaw);
    state.user.a9Claimable = 0;
    return claimable;
  }
  const cert = (state.certificates || []).find((c) => c.id === target.ticketAddress);
  const claimTotalRaw = demoRawOrZero(target.claimableTotalRaw);
  if (claimTotalRaw <= 0n) return 0;
  if (cert) {
    cert.principalDone = true;
    cert.immediateClaimed = true;
    const vestedNow = demoRawOrZero(target.vestingPrincipalRaw) - demoRawOrZero(target.lockedRemainingRaw);
    cert.lockedClaimedRaw = vestedNow.toString();
  }
  setDemoAvailableRaw(state.user, demoGetAvailableRaw(state.user) + claimTotalRaw);
  syncDemoVaultSummary(state, nowSec);
  const claimable = Number(claimTotalRaw) / 1e9;
  state.ledger.unshift({
    id: `LD-${Date.now().toString().slice(-4)}`,
    type: '演示提取 (TGE 20%)',
    source: `第 ${target.roundId} 轮演示结算`,
    amount: `+${claimable.toLocaleString('en-US')} A9`,
    status: '演示上链',
    time: '刚刚'
  });
  return claimable;
}

export function demoInstantClaim(state, ticketAddress = null, nowSec = Math.floor(Date.now() / 1000)) {
  const tickets = demoBuildVaultTickets(state, nowSec);
  const target = ticketAddress
    ? tickets.find((t) => t.ticketAddress === ticketAddress && t.canInstantCashout)
    : tickets.find((t) => t.canInstantCashout);
  if (!target) {
    if (ticketAddress) return null;
    const lockedRaw = demoParseA9ToRaw(state.user?.a9Locked) ?? 0n;
    if (lockedRaw <= 0n) return null;
    const claimableRaw = demoParseA9ToRaw(state.user?.a9Claimable) ?? 0n;
    const bonusRaw = (lockedRaw * 3000n) / 10000n;
    const payoutRaw = claimableRaw + bonusRaw;
    setDemoAvailableRaw(state.user, demoGetAvailableRaw(state.user) + payoutRaw);
    state.user.a9Claimable = 0;
    state.user.a9Locked = 0;
    const payout = Number(payoutRaw) / 1e9;
    state.ledger.unshift({ id: demoTxHash(), type: '演示急提', amount: `+${payout} A9`,
      source: '金库', status: '演示完成', time: '刚刚', cat: 'user' });
    return payout;
  }
  const payoutRaw = demoRawOrZero(target.instantCashoutTotalRaw);
  const burnRaw = demoRawOrZero(target.instantCashoutBurnRaw);
  if (payoutRaw <= 0n) return null;
  const cert = (state.certificates || []).find((c) => c.id === target.ticketAddress);
  if (cert) {
    const prevImmRaw = cert.immediateClaimed ? demoRawOrZero(target.immediateRewardRaw) : 0n;
    const prevLinRaw = demoRawOrZero(cert.lockedClaimedRaw);
    const totalPaidRaw = prevImmRaw + prevLinRaw + payoutRaw - demoRawOrZero(target.claimablePrincipalRaw);
    cert.principalDone = true;
    cert.immediateClaimed = true;
    cert.lockedClaimedRaw = target.vestingPrincipalRaw;
    cert.forfeited = true;
    cert.cashoutPaidRaw = totalPaidRaw.toString();
    cert.cashoutBurnedRaw = burnRaw.toString();
  }
  setDemoAvailableRaw(state.user, demoGetAvailableRaw(state.user) + payoutRaw);
  syncDemoVaultSummary(state, nowSec);
  const payout = Number(payoutRaw) / 1e9;
  state.ledger.unshift({ id: demoTxHash(), type: '演示急提', amount: `+${payout} A9`,
    source: '金库', status: '演示完成', time: '刚刚', cat: 'user' });
  return payout;
}

export function demoEarlyExit(state, roundId) {
  const active = state.certificates.filter(c => c.round === roundId && c.status === 'observation');
  const totalRaw = active.reduce((sum, c) => sum + demoCertAmountRaw(c), 0n);
  if (totalRaw <= 0n) return null;
  const refundRaw = (totalRaw * 8500n) / 10000n;
  active.forEach(c => { c.status = 'exited'; });
  setDemoAvailableRaw(state.user, demoGetAvailableRaw(state.user) + refundRaw);
  const amount = Number(totalRaw) / 1e9;
  const refund = Number(refundRaw) / 1e9;
  state.round.myStakeTon = Math.max(0, (Number(state.round.myStakeTon) || 0) - amount);
  state.round.myWeight = Math.max(0, (Number(state.round.myWeight) || 0) - amount);
  state.round.totalStakedTon = Math.max(0, (Number(state.round.totalStakedTon) || 0) - amount);
  state.ledger.unshift({ id: demoTxHash(), type: '演示提前解押', amount: `+${refund} A9`,
    source: `第 ${roundId} 关`, status: '演示完成', time: '刚刚', cat: 'user' });
  return refund;
}

export function demoFundsBuy(state, tonAmount) {
  const amt = Number(tonAmount);
  const availQuota = state.market.unlockedQuotaTon - state.market.usedQuotaTon;
  if (amt < state.market.minOrderTon || amt > state.market.maxOrderTon) return { error: `单笔金额须在 ${state.market.minOrderTon} - ${state.market.maxOrderTon} GRAM 之间` };
  if (amt > availQuota) return { error: `超出当前可用额度 (${availQuota} GRAM)` };
  if (amt > state.user.tonBalance) return { error: 'GRAM 余额不足' };
  const receivedA9 = Math.round(amt * state.market.rateA9PerTon);
  state.user.tonBalance = Number((state.user.tonBalance - amt).toFixed(2));
  setDemoAvailableRaw(state.user, demoGetAvailableRaw(state.user) + BigInt(receivedA9) * DEMO_A9_SCALE);
  state.market.usedQuotaTon += amt;
  const orderId = `IM-${Date.now().toString().slice(-4)}`;
  state.market.records.unshift({
    id: orderId,
    ton: amt,
    a9: receivedA9,
    statusCode: 'COMPLETED',
    status: '演示成交',
    statusEn: 'Demo Filled',
    hash: demoTxHash('EQD'),
    time: '刚刚'
  });
  return { receivedA9, orderId };
}

export const DEMO_SOCIAL_FEEDS = [
  'UQ...8892 刚参与 500 GRAM · 2.0x',
  'EQ...3312 刚领取 128,400 A9',
  'UQ...77ea 加入 A9 冒险战队',
  'EQ...9F21 兑换 200,200 A9'
];

/** 仅在 config.isDemo === true 时用于初始化可体验的演示持仓、凭证与收益记录（绝不落盘、绝不进入真实模式） */
export const DEMO_SQUADS = [
  { id: 'TM-0001', zh: 'A9 冒险战队', en: 'A9 Quest Squad', level: 4, memberCount: 412, capacity: 500, lockedA9: 580000 },
  { id: 'TM-8829', zh: '星航冲锋战队', en: 'Star Voyagers', level: 3, memberCount: 84, capacity: 100 },
  { id: 'TM-3042', zh: '金箔典藏战队', en: 'Gold Foil Collectors', level: 3, memberCount: 66, capacity: 100 },
];

export function applyDemoInitialState(state) {
  state.round.currentRound = 3;
  setDemoRoundStage(state.round, 'participation');
  state.round.priceHistory = Array.from({length: 10}, (_, i) =>
    Number((0.00479544 - (9 - i) * 0.000004 + Math.sin(i) * 0.000009).toFixed(8)));
  state.round.quickStakeTon = 100;
  state.round.tonUsd = 3.00;
  state.round.poolA9 = 700000000;
  state.round.teamPoolA9 = 120000000;
  state.market.rateA9PerTon = 2002;
  state.market.minOrderTon = 5;
  state.market.maxOrderTon = 200;
  state.market.hardCapTon = 1000;
  state.market.unlockedQuotaTon = 750;
  state.market.usedQuotaTon = 150;
  state.user.connected = true;
  state.user.tgBound = true;
  state.user.address = 'UQ_9921_A9_TERMINAL_489f';
  state.user.shortAddress = 'UQ...489f';
  state.user.referralCode = 'A9DEMO';
  state.user.tonBalance = 1250.5;
  setDemoAvailableRaw(state.user, 48200n * DEMO_A9_SCALE);
  state.user.promoClaimableA9 = 96500;
  state.user.a9Claimable = 3000;
  state.user.a9Locked = 12000;
  state.user.a9TotalEarned = 176600;
  state.user.warmupInvites = 18;

  state.certificates = [
    {
      id: 'A9-STAKE-R02-641205',
      round: 2,
      stakeTon: 3000,
      amountRaw: '3000000000000',
      multiplier: 1,
      weight: 3000,
      estRewardA9: 15000,
      totalRewardRaw: '15000000000000',
      immediateRewardRaw: '3000000000000',
      vestingPrincipalRaw: '12000000000000',
      vestingStartAt: null,
      vestingElapsedSec: 0,
      vestingSeconds: DEMO_VESTING_SECONDS,
      principalDone: true,
      immediateClaimed: false,
      lockedClaimedRaw: '0',
      forfeited: false,
      cashoutPaidRaw: null,
      cashoutBurnedRaw: null,
      status: 'settled',
      autoRenew: false,
      txHash: 'EQD3F8B19A...4C02',
      timestamp: '2026-11-16 14:22:18 (UTC+8)'
    }
  ];

  state.ledger = [
    {
      id: 'LD-9021',
      type: '第 2 轮达标首笔释放 (20%)',
      source: '第 2 轮结算',
      amount: '+3,000 A9',
      status: '待领取',
      time: '昨日 20:00',
      cat: 'user'
    },
    {
      id: 'LD-8814',
      type: '历史推广账目（只读）',
      source: '好友 UQ...8892 参与',
      amount: '+18,400 A9',
      status: '已到账',
      time: '11-18 16:40',
      cat: 'promo'
    }
  ];

  state.team = {
    role: 'captain',
    id: 'TM-0001',
    name: 'A9 冒险战队',
    level: 4,
    boostPct: 15,
    membersActive: DEMO_SQUADS[0].memberCount,
    membersTotal: DEMO_SQUADS[0].capacity,
    directInvites: 18,
    teamStakedTon: DEMO_SQUADS[0].lockedA9,
    teamStakedTarget: 700000,
    captainHistoryA9: 184200,
    tgGroupBound: true,
    tgGroupHandle: '@A9_Star_Squad',
    tgGroupMembers: 468,
    recruitMinTon: 50,
    topMembers: [
      { rank: '#01', addr: 'UQ...9F21', ton: 52000 },
      { rank: '#02', addr: 'EQ...4A18', ton: 38000 },
      { rank: '#03', addr: 'UQ...B702', ton: 25000 }
    ]
  };

  state.risk = {
    status: 'NOMINAL',
    latencyMs: 142,
    oracleDeviationPct: 0.12,
    blockHeight: 48291042,
    activeRpc: 'Toncenter Mainnet L1'
  };

  const nowSec = Math.floor(Date.now() / 1000);
  state.round.stakeOpenAt = nowSec - 7200;
  state.round.stakeCloseAt = nowSec + 24 * 3600 - 7200;
  state.round.earlyWindowSeconds = 21600;
  state.round.earlyBirdSec = 4 * 3600;
  state.round.unlock = {
    immediateBps: 2000,
    lockedSlices: 4,
    unlockedSlices: 1,
    burnedSlices: 0,
    lockedTotalRaw: '12000000000000'
  };
  if (state.prediction) {
    state.prediction.pendingActivationRaw = '12500000000000';
    state.prediction.pendingExpiresAt = Date.now() + 26 * 3600 * 1000;
    state.prediction.passPct = 61;
    state.prediction.burnPct = 39;
    state.prediction.total = 3000;
  }
}

/* ---------------- 演示模式：12H 预言擂台内存状态（DEMO ONLY） ---------------- */

const demoPredRounds = new Map();
const demoPredUsers = new Map();

function ensureDemoPredRound(roundId) {
  const key = Number(roundId) || 3;
  if (!demoPredRounds.has(key)) {
    demoPredRounds.set(key, {
      roundId: key,
      passCount: 1842,
      burnCount: 1158,
      settled: false,
      winningSide: null
    });
  }
  return demoPredRounds.get(key);
}

function ensureDemoPredUser(userId) {
  const key = String(userId || 'demo_user_01');
  if (!demoPredUsers.has(key)) {
    demoPredUsers.set(key, {
      userId: key,
      pendingActivationRaw: '12500000000000',
      activatedRaw: '0',
      streak: 3,
      winRate: 78,
      inviteBoostCount: 2,
      pendingExpiresAt: Date.now() + 26 * 3600 * 1000,
      betsByRound: {}
    });
  }
  return demoPredUsers.get(key);
}

export function resetDemoPrediction() {
  demoPredRounds.clear();
  demoPredUsers.clear();
  demoProgUsers.clear();
}

/* ---------------- 演示模式：每日集章成长循环内存状态（DEMO ONLY） ---------------- */

const demoProgUsers = new Map();
const DEMO_DAILY_KEYS = ['daily_checkin', 'daily_prediction', 'daily_observe', 'daily_share'];
const DEMO_TASK_EXP = {
  daily_checkin: 30,
  daily_prediction: 50,
  daily_observe: 30,
  daily_share: 40,
  daily_full_bonus: 80,
  ach_first_stamp: 50,
  ach_streak_3: 120,
  ach_pred_pioneer: 100,
  ach_stamp_10: 200
};

function ensureDemoProgUser(userId) {
  const key = String(userId || 'demo_user_01');
  if (!demoProgUsers.has(key)) {
    demoProgUsers.set(key, {
      userId: key,
      exp: 160,
      checkinStreak: 2,
      lastCheckinDay: new Date(Date.now() - 86400 * 1000).toISOString().slice(0, 10),
      totalStamps: 5,
      todayClaims: new Set(['daily_observe']),
      achievementsClaimed: new Set(['ach_first_stamp'])
    });
  }
  return demoProgUsers.get(key);
}

export function demoProgressionUser(userId, roundId = 3) {
  const u = ensureDemoProgUser(userId);
  const pred = demoPredictionUser(userId, roundId);
  const hasPred = Boolean(pred?.currentBet);
  const expPerLevel = 200;
  const level = Math.floor(u.exp / expPerLevel) + 1;
  const currentLevelExp = u.exp % expPerLevel;
  const dailyDoneCount = DEMO_DAILY_KEYS.filter(k => u.todayClaims.has(k)).length;
  const allDailyStampsDone = dailyDoneCount === DEMO_DAILY_KEYS.length;
  const unlockable = [];
  if (u.totalStamps >= 1 && !u.achievementsClaimed.has('ach_first_stamp')) unlockable.push('ach_first_stamp');
  if (u.checkinStreak >= 3 && !u.achievementsClaimed.has('ach_streak_3')) unlockable.push('ach_streak_3');
  if ((hasPred || u.todayClaims.has('daily_prediction')) && !u.achievementsClaimed.has('ach_pred_pioneer')) unlockable.push('ach_pred_pioneer');
  if (u.totalStamps >= 10 && !u.achievementsClaimed.has('ach_stamp_10')) unlockable.push('ach_stamp_10');

  return {
    userId: u.userId,
    assetNature: 'NON_FINANCIAL_GAME_PROGRESSION',
    tradable: false,
    convertibleToA9: false,
    todayUtc: new Date().toISOString().slice(0, 10),
    exp: u.exp,
    level,
    expPerLevel,
    currentLevelExp,
    nextLevelExp: expPerLevel,
    progressPct: Math.min(100, Math.round((currentLevelExp / expPerLevel) * 100)),
    checkinStreak: u.checkinStreak,
    lastCheckinDay: u.lastCheckinDay,
    totalStamps: u.totalStamps,
    dailyDoneCount,
    dailyTotalCount: DEMO_DAILY_KEYS.length,
    allDailyStampsDone,
    dailyFullBonusClaimed: u.todayClaims.has('daily_full_bonus'),
    todayClaims: Array.from(u.todayClaims),
    achievementsClaimed: Array.from(u.achievementsClaimed),
    unlockableAchievements: unlockable
  };
}

export function demoProgressionClaim({ userId, taskKey, roundId = 3 }) {
  const u = ensureDemoProgUser(userId);
  const tKey = String(taskKey || '').trim();
  const expDelta = DEMO_TASK_EXP[tKey];
  if (!expDelta) throw new Error(`未知打卡印章任务: ${tKey}`);
  const isAch = tKey.startsWith('ach_');
  if (isAch && u.achievementsClaimed.has(tKey)) {
    throw new Error('该成就印章已领取，不可重复领取');
  }
  if (!isAch && u.todayClaims.has(tKey)) {
    throw new Error('今日该印章已盖章，不可重复领取');
  }
  const pred = demoPredictionUser(userId, roundId);
  const hasPred = Boolean(pred?.currentBet);
  if (tKey === 'daily_prediction' && !hasPred) {
    throw new Error('请先参与本轮 0 GRAM 12H 预言擂台后再盖章');
  }
  if (tKey === 'daily_full_bonus') {
    const allDone = DEMO_DAILY_KEYS.every(k => u.todayClaims.has(k));
    if (!allDone) throw new Error('集齐今日全部 4 枚日常印章后方可领取满章加赠');
  }
  if (tKey === 'ach_streak_3' && u.checkinStreak < 3) {
    throw new Error('连续打卡满 3 天后解锁');
  }
  if (tKey === 'ach_pred_pioneer' && !hasPred && !u.todayClaims.has('daily_prediction')) {
    throw new Error('需完成至少 1 次 12H 预言擂台后解锁');
  }

  if (isAch) {
    u.achievementsClaimed.add(tKey);
  } else {
    u.todayClaims.add(tKey);
    if (DEMO_DAILY_KEYS.includes(tKey)) u.totalStamps += 1;
    if (tKey === 'daily_checkin') {
      const todayStr = new Date().toISOString().slice(0, 10);
      if (u.lastCheckinDay !== todayStr) {
        u.checkinStreak += 1;
        u.lastCheckinDay = todayStr;
      }
    }
  }
  u.exp += expDelta;
  return {
    claimedTask: tKey,
    expAwarded: expDelta,
    progression: demoProgressionUser(userId, roundId)
  };
}

export function demoPredictionRound(roundId, stage = 'observation') {
  const r = ensureDemoPredRound(roundId);
  const isPassed = stage === 'settlement_success' || stage === 'passed';
  const isFailed = stage === 'settlement_burn' || stage === 'failed';
  const settled = isPassed || isFailed;
  const winningSide = isPassed ? 'PASS' : isFailed ? 'BURN' : r.winningSide;
  const total = r.passCount + r.burnCount;
  const passPct = total > 0 ? Math.round((r.passCount / total) * 100) : 50;
  const burnPct = total > 0 ? 100 - passPct : 50;
  return {
    roundId: r.roundId,
    passCount: r.passCount,
    burnCount: r.burnCount,
    total,
    passPct,
    burnPct,
    settled,
    winningSide
  };
}

export function demoPredictionUser(userId, roundId) {
  const u = ensureDemoPredUser(userId);
  const rKey = Number(roundId) || 3;
  return {
    userId: u.userId,
    pendingActivationRaw: u.pendingActivationRaw,
    activatedRaw: u.activatedRaw,
    streak: u.streak,
    winRate: u.winRate,
    inviteBoostCount: u.inviteBoostCount,
    pendingExpiresAt: u.pendingActivationRaw !== '0' ? u.pendingExpiresAt : null,
    currentBet: u.betsByRound[rKey] || null
  };
}

export function demoPredictionBet({ roundId, userId, side, guessSlots, referrerId }) {
  const r = ensureDemoPredRound(roundId);
  const u = ensureDemoPredUser(userId);
  const rKey = r.roundId;
  if (u.betsByRound[rKey]) {
    throw new Error('本轮已完成预言下注，每轮限参与 1 次');
  }
  const cleanSide = side === 'BURN' ? 'BURN' : 'PASS';
  const cleanSlots = (guessSlots === null || guessSlots === undefined || guessSlots === '')
    ? null
    : Math.max(0, Math.min(12, Math.floor(Number(guessSlots))));
  if (cleanSide === 'PASS') r.passCount += 1;
  else r.burnCount += 1;

  const bet = {
    roundId: rKey,
    userId: u.userId,
    side: cleanSide,
    guessSlots: Number.isFinite(cleanSlots) ? cleanSlots : null,
    referrerId: referrerId || null,
    createdAt: Date.now()
  };
  u.betsByRound[rKey] = bet;
  return {
    bet,
    round: demoPredictionRound(rKey),
    user: demoPredictionUser(u.userId, rKey)
  };
}

export const ROUND_META = {
  R3: { zh: '第 3 轮 · 12H 冲价中', en: 'Round #3 · 12H Push', target: '$0.0046', est: '$0.0048', bars: '6/8', pct: 75 },
  R2: { zh: '第 2 轮 · 已清算', en: 'Round #2 · Paid', target: '$0.0023', est: '$0.0026', bars: '10/8', pct: 100 },
  R1: { zh: '第 1 轮 · 创世轮', en: 'Round #1 · Genesis', target: '$0.0012', est: '$0.0014', bars: '11/8', pct: 100 }
};

export const DEMO_RANKS = {
  personal: [
    { rank: '01', name: 'UQ...9F21', ton: '52,000 GRAM', a9: '13,104,000 A9' },
    { rank: '02', name: 'EQ...4A18', ton: '38,000 GRAM', a9: '9,576,000 A9' },
    { rank: '03', name: 'UQ...B702', ton: '25,000 GRAM', a9: '6,300,000 A9' },
    { rank: '04', name: 'EQ...81E3', ton: '18,500 GRAM', a9: '4,662,000 A9' },
    { rank: '08', name: 'UQ...489f (Me)', ton: '5,000 GRAM', a9: '1,260,000 A9', me: true }
  ],
  team: [
    { rank: '01', name: 'A9 冒险战队', ton: '580,000 GRAM', a9: '120,000,000 A9', me: true },
    { rank: '02', name: '星航冲锋战队', ton: '462,000 GRAM', a9: '94,200,000 A9' },
    { rank: '03', name: '金箔典藏战队', ton: '295,000 GRAM', a9: '61,500,000 A9' }
  ],
  invite: [
    { rank: '01', name: 'UQ...9F21', ton: '42 Invites', a9: '320,000 A9' },
    { rank: '02', name: 'EQ...4A18', ton: '36 Invites', a9: '284,000 A9' },
    { rank: '03', name: 'UQ...489f (Me)', ton: '18 Invites', a9: '96,500 A9', me: true }
  ]
};


export const personalRanks = [
    { r: '01', addr: 'UQ...9F21', invites: 42, reward: '400,000 A9' },
    { r: '02', addr: 'EQ...4A18', invites: 36, reward: '400,000 A9' },
    { r: '03', addr: 'UQ...B702', invites: 29, reward: '400,000 A9' },
    { r: '08', addr: 'UQ...489f (我)', invites: 18, reward: '400,000 A9', me: true },
    { r: '50', addr: 'EQ...19d4', invites: 6, reward: '64,000 A9', cutoff: true }
  ];
export const teamRanks = [
    { r: '01', addr: 'A9 冒险战队', invites: 186, reward: 'Lv.4 · +15%', me: true },
    { r: '02', addr: '星航冲锋战队', invites: 142, reward: 'Lv.4 · +15%' },
    { r: '03', addr: '金箔典藏战队', invites: 94, reward: 'Lv.3 · +10%' }
  ];

export function tickDemoPrice(r) {
  const base = r.twap24h || 0.0045;
  const delta = (Math.random() - 0.48) * 0.00002;
  const nextPrice = Math.max(0.004, Number((base + delta).toFixed(6)));
  r.livePrice = nextPrice;
  if (!Array.isArray(r.priceHistory) || r.priceHistory.length === 0) r.priceHistory = [base];
  r.priceHistory.push(nextPrice);
  if (r.priceHistory.length > 10) r.priceHistory.shift();
  return nextPrice;
}

/* ---------------- 演示模式：宝箱商城与免费裂变宝箱（DEMO ONLY） ---------------- */

export const DEMO_PAID_CHEST_CRIT_TIERS = [
  { key: 'standard', labelZh: '常规随机', labelEn: 'Standard Range', weight: 75, minRatio: 0.0,  maxRatio: 0.15, isCrit: false },
  { key: 'bonus',    labelZh: '高额加赠', labelEn: 'High Bonus',     weight: 20, minRatio: 0.15, maxRatio: 0.45, isCrit: false },
  { key: 'jackpot',  labelZh: '手气爆棚', labelEn: 'Top Roll',       weight: 5,  minRatio: 0.45, maxRatio: 1.0,  isCrit: true }
];

// Mirror the Worker drop table in the isolated Demo module. The parity test checks all six SKUs.
const DEMO_PAID_CHEST_DROPS = {
  chest_bronze: { guaranteed: [{ tier: 'T2', count: 1 }, { tier: 'T1', count: 2 }], bonusDrops: [{ tier: 'T2', count: 1, baseProbBps: 500 }] },
  chest_silver: { guaranteed: [{ tier: 'T2', count: 6 }], bonusDrops: [{ tier: 'T3', count: 1, baseProbBps: 1200 }] },
  chest_gold: {
    guaranteed: [{ tier: 'T3', count: 1 }, { tier: 'T2', count: 4 }],
    bonusDrops: [{ tier: 'T3', count: 1, baseProbBps: 1500 }, { tier: 'T4', count: 1, baseProbBps: 100 }],
  },
  chest_platinum: { guaranteed: [{ tier: 'T3', count: 3 }], bonusDrops: [{ tier: 'T4', count: 1, baseProbBps: 800 }] },
  chest_diamond: { guaranteed: [{ tier: 'T4', count: 1 }, { tier: 'T3', count: 5 }], bonusDrops: [{ tier: 'T5', count: 1, baseProbBps: 500 }] },
  chest_legendary: { guaranteed: [{ tier: 'T4', count: 5 }], bonusDrops: [{ tier: 'T5', count: 1, baseProbBps: 3500 }] },
};

export const DEMO_CHEST_SKUS = [
  { skuId: 'chest_bronze',    tier: 'bronze',    zh: '青铜宝箱', en: 'Bronze Chest',    priceGram: '0.99',  deliveryFeeGram: '0.06', totalPayGram: '1.05',   baseA9: 1500,    maxA9: 1500,    maxBoostPct: 0, maxBoostA9: 0, requiredAssists: 0 },
  { skuId: 'chest_silver',    tier: 'silver',    zh: '白银宝箱', en: 'Silver Chest',    priceGram: '4.99',  deliveryFeeGram: '0.06', totalPayGram: '5.05',   baseA9: 8000,    maxA9: 8000,    maxBoostPct: 0, maxBoostA9: 0, requiredAssists: 0 },
  { skuId: 'chest_gold',      tier: 'gold',      zh: '黄金宝箱', en: 'Gold Chest',      priceGram: '9.99',  deliveryFeeGram: '0.06', totalPayGram: '10.05',  baseA9: 17500,   maxA9: 17500,   maxBoostPct: 0, maxBoostA9: 0, requiredAssists: 0 },
  { skuId: 'chest_platinum',  tier: 'platinum',  zh: '白金宝箱', en: 'Platinum Chest',  priceGram: '19.99', deliveryFeeGram: '0.06', totalPayGram: '20.05',  baseA9: 37000,   maxA9: 37000,   maxBoostPct: 0, maxBoostA9: 0, requiredAssists: 0 },
  { skuId: 'chest_diamond',   tier: 'diamond',   zh: '钻石宝箱', en: 'Diamond Chest',   priceGram: '99.99', deliveryFeeGram: '0.06', totalPayGram: '100.05', baseA9: 195000,  maxA9: 195000,  maxBoostPct: 0, maxBoostA9: 0, requiredAssists: 0 },
  { skuId: 'chest_legendary', tier: 'legendary', zh: '传说宝箱', en: 'Legendary Chest', priceGram: '500',   deliveryFeeGram: '0.06', totalPayGram: '500.06', baseA9: 1025000, maxA9: 1025000, maxBoostPct: 0, maxBoostA9: 0, requiredAssists: 0 }
].map((sku) => {
  const { guaranteed, bonusDrops } = DEMO_PAID_CHEST_DROPS[sku.skuId];
  const guarantee = guaranteed.map(({ tier, count }) => `${count}×${tier}`).join(' + ');
  const rareDrops = (extra) => bonusDrops.map(({ tier, baseProbBps }) =>
    `${baseProbBps / 100}% ${bonusDrops.length > 1 ? '' : extra + ' '}${tier}`).join(' · ');
  return {
    ...sku,
    guaranteedCardsZh: guarantee,
    guaranteedCardsEn: guarantee,
    rareDropZh: rareDrops('额外'),
    rareDropEn: rareDrops('extra'),
  };
});

const demoChestStore = {
  initialized: false,
  orderSeq: 0,
  freeChests: [],
  shopChests: [],
  instantOrders: []
};

function computeDemoChestHoldings(s) {
  const counts = { bronze: 0, silver: 0, gold: 0, platinum: 0, diamond: 0, legendary: 0 };
  const seenOrders = new Set();
  for (const c of s.freeChests || []) {
    if (c.status === 'OPENED' && Object.prototype.hasOwnProperty.call(counts, c.tier)) counts[c.tier] += 1;
  }
  for (const c of s.shopChests || []) {
    if (c.status === 'CANCELLED') continue;
    if (c.orderId) seenOrders.add(c.orderId);
    if (Object.prototype.hasOwnProperty.call(counts, c.tier)) counts[c.tier] += 1;
  }
  for (const o of s.instantOrders || []) {
    if (o.orderId && seenOrders.has(o.orderId)) continue;
    if (Object.prototype.hasOwnProperty.call(counts, o.tier)) {
      if (o.orderId) seenOrders.add(o.orderId);
      counts[o.tier] += 1;
    }
  }
  const tiers = ['bronze', 'silver', 'gold', 'platinum', 'diamond', 'legendary'];
  const distinctTypes = tiers.filter((k) => counts[k] > 0).length;
  const total = tiers.reduce((sum, k) => sum + counts[k], 0);
  return { ...counts, distinctTypes, total };
}

const DEMO_FREE_CHEST_REWARD = {
  bronze: [{ tier: 'T1', count: 2, tradable: false }],
  silver: [{ tier: 'T1', count: 5, tradable: false }],
  gold: [{ tier: 'T2', count: 2, tradable: true }],
  platinum: [{ tier: 'T2', count: 8, tradable: true }],
  diamond: [{ tier: 'T3', count: 2, tradable: true }],
};

function ensureDemoChests() {
  if (demoChestStore.initialized) return demoChestStore;
  const nowSec = Math.floor(Date.now() / 1000);
  demoChestStore.freeChests = [
    { chestId: 'ch_demo_b1', source: 'FREE_TIER', tier: 'bronze',   slotIndex: 1, labelZh: '青铜新手箱',   labelEn: 'Bronze Starter Chest',    baseA9Raw: '200000000000',     boostA9Raw: '0', maxBoostA9Raw: '0', requiredAssists: 0,   currentAssists: 0, minVolumeNano: '0',             minTgMembers: 0,   status: 'READY',  createdAt: nowSec - 600 },
    { chestId: 'ch_demo_s1', source: 'FREE_TIER', tier: 'silver',   slotIndex: 1, labelZh: '白银双人箱',   labelEn: 'Silver Co-Op Chest',      baseA9Raw: '1000000000000',    boostA9Raw: '0', maxBoostA9Raw: '0', requiredAssists: 2,   currentAssists: 0, minVolumeNano: '0',             minTgMembers: 0,   status: 'LOCKED', createdAt: nowSec - 599 },
    { chestId: 'ch_demo_g1', source: 'FREE_TIER', tier: 'gold',     slotIndex: 1, labelZh: '黄金小队长箱', labelEn: 'Gold Squad Chest',        baseA9Raw: '8000000000000',    boostA9Raw: '0', maxBoostA9Raw: '0', requiredAssists: 10,  currentAssists: 0, minVolumeNano: '30000000000',   minTgMembers: 0,   status: 'LOCKED', createdAt: nowSec - 598 },
    { chestId: 'ch_demo_p1', source: 'FREE_TIER', tier: 'platinum', slotIndex: 1, labelZh: '白金社区长箱', labelEn: 'Platinum Community Chest', baseA9Raw: '40000000000000',   boostA9Raw: '0', maxBoostA9Raw: '0', requiredAssists: 60,  currentAssists: 0, minVolumeNano: '300000000000',  minTgMembers: 50,  status: 'LOCKED', createdAt: nowSec - 597 },
    { chestId: 'ch_demo_d1', source: 'FREE_TIER', tier: 'diamond',  slotIndex: 1, labelZh: '钻石大群主箱', labelEn: 'Diamond Captain Chest',   baseA9Raw: '200000000000000',  boostA9Raw: '0', maxBoostA9Raw: '0', requiredAssists: 300, currentAssists: 0, minVolumeNano: '2000000000000', minTgMembers: 200, status: 'LOCKED', createdAt: nowSec - 596 }
  ].map((chest) => ({ ...chest, rewardCards: DEMO_FREE_CHEST_REWARD[chest.tier] }));
  demoChestStore.shopChests = [
    {
      chestId: 'ch_demo_shop1',
      source: 'SHOP_BOOST',
      tier: 'gold',
      slotIndex: 1,
      labelZh: '黄金宝箱',
      labelEn: 'Gold Chest',
      orderId: 'IM-DEMO-1',
      baseA9Raw: '17500000000000',
      boostA9Raw: '0',
      maxBoostA9Raw: '7500000000000',
      requiredAssists: 0,
      currentAssists: 0,
      status: 'READY',
      expiresAt: null,
      createdAt: nowSec - 6 * 3600
    }
  ];
  demoChestStore.initialized = true;
  return demoChestStore;
}

export function demoChestsMe() {
  const s = ensureDemoChests();
  return {
    catalog: DEMO_CHEST_SKUS,
    critTiers: DEMO_PAID_CHEST_CRIT_TIERS,
    freeChests: s.freeChests.map((c) => ({ ...c })),
    shopChests: s.shopChests.map((c) => ({ ...c })),
    chestHoldings: computeDemoChestHoldings(s)
  };
}

export function demoClaimStarterChests() {
  const s = ensureDemoChests();
  return { created: false, chests: s.freeChests.map((c) => ({ ...c })) };
}

export function demoBuyChest(state, skuId) {
  const pack = DEMO_CHEST_SKUS.find((p) => p.skuId === skuId);
  if (!pack) return { error: '未知宝箱档位' };
  const totalPay = Number(pack.totalPayGram);
  if (state.user.tonBalance < totalPay) return { error: 'GRAM 余额不足（需含 0.06 GRAM 配送费）' };

  const chestStore = ensureDemoChests();
  const orderId = `CM-${++chestStore.orderSeq}`;
  const { guaranteed, bonusDrops } = DEMO_PAID_CHEST_DROPS[skuId];
  const roundId = Number(state.round?.currentRound) || 3;
  const caps = getDemoChestBonusCaps(roundId);
  const boost = state.round?.inFirst6h ? 1.5 : 1;
  const extras = bonusDrops.filter(({ tier, count, baseProbBps }) => {
    if (Math.floor(Math.random() * 10000) >= Math.floor(baseProbBps * boost)) return false;
    const cap = caps[tier];
    if (!cap) return true;
    if (cap.remaining < count) return false;
    cap.mintedCount += count;
    cap.remaining -= count;
    return true;
  });
  const rewards = [...guaranteed, ...extras].map((card) => ({ ...card, tradable: true }));
  const issuedCards = issueDemoChestCards(orderId, 'CHEST', rewards);
  const baseRaw = BigInt(pack.baseA9) * DEMO_A9_SCALE;
  state.user.tonBalance = Number((state.user.tonBalance - totalPay).toFixed(2));
  setDemoAvailableRaw(state.user, demoGetAvailableRaw(state.user) + baseRaw);

  state.market.records.unshift({
    id: orderId,
    skuId,
    ton: totalPay,
    a9: pack.baseA9,
    baseA9: pack.baseA9,
    bonusA9: 0,
    totalA9: pack.baseA9,
    cardDeliveryStatus: 'DONE',
    statusCode: 'COMPLETED',
    status: '演示固定 A9 已到账',
    statusEn: 'Demo Fixed A9 Credited',
    hash: demoTxHash('EQC'),
    time: '刚刚',
  });
  chestStore.instantOrders.unshift({ orderId, tier: pack.tier, baseA9Raw: baseRaw.toString(), bonusA9Raw: '0' });
  return {
    orderId,
    pack,
    openMode: 'INSTANT',
    baseA9: pack.baseA9,
    bonusA9: 0,
    totalA9: pack.baseA9,
    receivedA9: pack.baseA9,
    issuedCards,
  };
}

export function demoGetChest(chestId) {
  const s = ensureDemoChests();
  const found = [...s.freeChests, ...s.shopChests].find((c) => c.chestId === chestId);
  if (found) return { ...found };
  return {
    chestId: String(chestId || 'ch_demo_silver'),
    source: 'FREE_TIER',
    tier: 'silver',
    slotIndex: 1,
    labelZh: '好友的白银助力箱',
    labelEn: "Friend's Silver Co-Op Chest",
    baseA9Raw: '1000000000000',
    boostA9Raw: '0',
    maxBoostA9Raw: '0',
    requiredAssists: 2,
    currentAssists: 1,
    status: 'ACTIVE'
  };
}

export function demoAssistChest(chestId) {
  const s = ensureDemoChests();
  const found = [...s.freeChests, ...s.shopChests].find((c) => c.chestId === chestId);
  if (!found) {
    return {
      chest: { ...demoGetChest(chestId), currentAssists: 2, status: 'READY' },
      boostDeltaRaw: '0',
      helperGrantedStarter: true,
      helperBronzeChest: s.freeChests[0]
    };
  }
  if (found.status === 'OPENED') throw new Error('该宝箱已开启');
  if (found.currentAssists >= found.requiredAssists) throw new Error('该宝箱助力人数已满');
  found.currentAssists += 1;
  let delta = 0n;
  if (found.source === 'SHOP_BOOST') {
    const base = BigInt(found.baseA9Raw);
    const maxB = BigInt(found.maxBoostA9Raw);
    const initB = base / 100n;
    const prev = BigInt(found.boostA9Raw);
    const next = found.currentAssists >= found.requiredAssists
      ? maxB
      : initB + ((maxB - initB) * BigInt(found.currentAssists)) / BigInt(found.requiredAssists);
    delta = next > prev ? next - prev : 0n;
    found.boostA9Raw = next.toString();
  }
  if (found.currentAssists >= found.requiredAssists) found.status = 'READY';
  return {
    chest: { ...found },
    boostDeltaRaw: delta.toString(),
    helperGrantedStarter: true,
    helperBronzeChest: s.freeChests[0]
  };
}

export function demoOpenChest(state, chestId) {
  const s = ensureDemoChests();
  const idx = s.freeChests.findIndex((c) => c.chestId === chestId);
  if (idx >= 0) {
    const c = s.freeChests[idx];
    if (c.status === 'LOCKED') throw new Error('请先开启上一个宝箱后再激活当前宝箱');
    if (c.status === 'OPENED') throw new Error('该宝箱已开启');
    if (c.currentAssists < c.requiredAssists) throw new Error(`还需 ${c.requiredAssists - c.currentAssists} 位好友助力`);
    c.status = 'OPENED';
    c.openedAt = Math.floor(Date.now() / 1000);
    const issuedCards = issueDemoChestCards(c.chestId, 'FREE_CHEST', c.rewardCards);
    let nextUnlocked = null;
    if (idx + 1 < s.freeChests.length && s.freeChests[idx + 1].status === 'LOCKED') {
      s.freeChests[idx + 1].status = s.freeChests[idx + 1].requiredAssists <= 0 ? 'READY' : 'ACTIVE';
      nextUnlocked = { ...s.freeChests[idx + 1] };
    }
    return { chest: { ...c }, issuedCards, rewardA9Raw: '0', destination: 'QUEST_CARDS', nextUnlocked };
  }
  const sc = s.shopChests.find((c) => c.chestId === chestId);
  if (!sc) throw new Error('未找到宝箱');
  if (sc.status === 'OPENED') throw new Error('该宝箱已开箱');
  const rolled = rollDemoPaidChestBonusRaw(sc.maxBoostA9Raw);
  sc.boostA9Raw = rolled.bonusRaw.toString();
  sc.status = 'OPENED';
  const boostA9 = Number(rolled.bonusRaw) / 1e9;
  setDemoAvailableRaw(state.user, demoGetAvailableRaw(state.user) + rolled.bonusRaw);
  if (rolled.isCrit) {
    demoCritFeedItems.unshift({
      chestId: sc.chestId,
      actor: state?.user?.shortAddress || 'UQ...489f',
      tier: sc.tier,
      labelZh: sc.labelZh,
      labelEn: sc.labelEn,
      boostA9Raw: sc.boostA9Raw,
      maxBoostA9Raw: sc.maxBoostA9Raw,
      critTier: rolled.critTier,
      ratioBps: (rolled.critTier === 'jackpot' || rolled.critTier === 'legendary') ? 8200 : 4800,
      openedAt: Math.floor(Date.now() / 1000)
    });
    if (demoCritFeedItems.length > 15) demoCritFeedItems.length = 15;
  }
  return {
    chest: { ...sc },
    rewardA9Raw: sc.boostA9Raw,
    destination: 'PROMO_BALANCE',
    nextUnlocked: null,
    critTier: rolled.critTier,
    isCrit: rolled.isCrit,
    budgetCapped: false
  };
}

const demoCritFeedItems = [
  { chestId: 'ch_demo_crit_1', actor: 'UQ9F...8821', tier: 'legendary', labelZh: '传说宝箱', labelEn: 'Legendary Chest', boostA9Raw: '225500000000000', maxBoostA9Raw: '275000000000000', totalA9Raw: '1250500000000000', critTier: 'jackpot', ratioBps: 8200, openedAt: Math.floor(Date.now() / 1000) - 95 },
  { chestId: 'ch_demo_crit_2', actor: 'EQ3A...410C', tier: 'diamond',   labelZh: '钻石宝箱', labelEn: 'Diamond Chest',   boostA9Raw: '44000000000000',  maxBoostA9Raw: '55000000000000',  totalA9Raw: '239000000000000',  critTier: 'jackpot', ratioBps: 8000, openedAt: Math.floor(Date.now() / 1000) - 260 },
  { chestId: 'ch_demo_crit_3', actor: 'TG·**7392',   tier: 'platinum',  labelZh: '白金宝箱', labelEn: 'Platinum Chest',  boostA9Raw: '9100000000000',   maxBoostA9Raw: '13000000000000',  totalA9Raw: '46100000000000',   critTier: 'jackpot', ratioBps: 7000, openedAt: Math.floor(Date.now() / 1000) - 510 },
  { chestId: 'ch_demo_crit_4', actor: 'UQ7B...19E4', tier: 'gold',      labelZh: '黄金宝箱', labelEn: 'Gold Chest',      boostA9Raw: '5850000000000',   maxBoostA9Raw: '7500000000000',   totalA9Raw: '23350000000000',   critTier: 'jackpot', ratioBps: 7800, openedAt: Math.floor(Date.now() / 1000) - 880 }
];

export function demoChestCritFeed(limit = 12) {
  const n = Math.max(1, Math.min(30, Math.floor(Number(limit) || 12)));
  return { items: demoCritFeedItems.slice(0, n).map((it) => ({ ...it })) };
}

export function demoOpenAllChests(state, tier = null) {
  const s = ensureDemoChests();
  const filterTier = tier ? String(tier).trim().toLowerCase() : null;
  const targets = s.shopChests
    .filter((c) => c.status !== 'OPENED')
    .filter((c) => (!filterTier ? true : String(c.tier || '').toLowerCase() === filterTier));
  let totalRewardRaw = 0n;
  let totalBaseRaw = 0n;
  let critCount = 0;
  let legendaryCount = 0;
  const results = [];
  for (const c of targets) {
    const res = demoOpenChest(state, c.chestId);
    totalRewardRaw += BigInt(res.rewardA9Raw || '0');
    totalBaseRaw += BigInt(res.chest?.baseA9Raw || '0');
    if (res.isCrit) critCount += 1;
    if (res.critTier === 'jackpot' || res.critTier === 'legendary') legendaryCount += 1;
    results.push(res);
  }
  return {
    openedCount: results.length,
    tier: filterTier,
    totalBaseA9Raw: totalBaseRaw.toString(),
    totalRewardA9Raw: totalRewardRaw.toString(),
    critCount,
    legendaryCount,
    budgetCappedCount: 0,
    results
  };
}

/* ---------------- 演示模式：每轮预热预约与预热宝箱（DEMO ONLY） ---------------- */

const demoWarmupState = {
  roundId: 4,
  totalRegistered: 168,
  walletBoundCount: 112,
  activeWalletCount: 96,
  remindEnabledCount: 154,
  targetUsers: 300,
  plannedOpenAt: Math.floor(Date.now() / 1000) + 14 * 3600,
  reservation: null,
  chest: null
};

export function demoWarmupCurrent() {
  return {
    roundId: demoWarmupState.roundId,
    currentOnchainRoundId: 3,
    open: true,
    config: {
      roundId: demoWarmupState.roundId,
      status: 'OPEN',
      plannedOpenAt: demoWarmupState.plannedOpenAt,
      targetUsers: demoWarmupState.targetUsers,
      chestBaseA9Raw: '300000000000',
      chestStepA9Raw: '200000000000',
      chestMinInvites: 2,
      chestMaxInvites: 5,
      questCardTiers: [2, 3, 4, 5].map((invites) => ({ invites, cards: [{ tier: 'T1', count: invites, tradable: false }] }))
    },
    stats: {
      roundId: demoWarmupState.roundId,
      totalRegistered: demoWarmupState.totalRegistered,
      walletBoundCount: demoWarmupState.walletBoundCount,
      activeWalletCount: demoWarmupState.activeWalletCount,
      remindEnabledCount: demoWarmupState.remindEnabledCount
    },
    myReservation: demoWarmupState.reservation ? { ...demoWarmupState.reservation } : null,
    myWarmupChest: demoWarmupState.chest ? { ...demoWarmupState.chest } : null,
    inviteDeepLink: `${window.location.origin}${window.location.pathname}?startapp=warmup_${demoWarmupState.roundId}_demo01`
  };
}

export function demoWarmupRegister({ intentTier = undefined, remindEnabled = undefined } = {}) {
  const isNew = !demoWarmupState.reservation || demoWarmupState.reservation.status !== 'ACTIVE';
  if (isNew) {
    demoWarmupState.totalRegistered += 1;
    demoWarmupState.walletBoundCount += 1;
    demoWarmupState.activeWalletCount += 1;
    demoWarmupState.remindEnabledCount += 1;
  }
  const prev = demoWarmupState.reservation || {
    roundId: demoWarmupState.roundId,
    tgUserId: 'demo01',
    walletAddress: 'UQ...489f',
    walletActive: true,
    intentTier: '5000',
    remindEnabled: true,
    rawInvites: 3,
    validInvites: 2,
    status: 'ACTIVE'
  };
  demoWarmupState.reservation = {
    ...prev,
    status: 'ACTIVE',
    intentTier: intentTier !== undefined ? intentTier : prev.intentTier,
    remindEnabled: remindEnabled !== undefined ? Boolean(remindEnabled) : prev.remindEnabled
  };
  if (!demoWarmupState.chest) {
    demoWarmupState.chest = {
      chestId: `ch_demo_wu_${demoWarmupState.roundId}`,
      source: 'WARMUP_ROUND',
      tier: 'warmup',
      slotIndex: demoWarmupState.roundId,
      labelZh: `第 ${demoWarmupState.roundId} 轮头矿预热宝箱`,
      labelEn: `R${demoWarmupState.roundId} First 6H Warm-up Chest`,
      baseA9Raw: '300000000000',
      boostA9Raw: '0',
      maxBoostA9Raw: '600000000000',
      requiredAssists: 2,
      currentAssists: 2,
      status: 'READY'
    };
  }
  return {
    roundId: demoWarmupState.roundId,
    reservation: { ...demoWarmupState.reservation },
    stats: demoWarmupCurrent().stats,
    warmupChest: { ...demoWarmupState.chest },
    starterGranted: false,
    inviteDeepLink: demoWarmupCurrent().inviteDeepLink
  };
}

export function demoWarmupCancel() {
  if (demoWarmupState.reservation && demoWarmupState.reservation.status === 'ACTIVE') {
    demoWarmupState.reservation.status = 'CANCELLED';
    demoWarmupState.totalRegistered = Math.max(0, demoWarmupState.totalRegistered - 1);
  }
  return {
    roundId: demoWarmupState.roundId,
    reservation: demoWarmupState.reservation ? { ...demoWarmupState.reservation } : null,
    stats: demoWarmupCurrent().stats
  };
}

export function demoOpenWarmupChest(state, chestId) {
  if (!demoWarmupState.chest || demoWarmupState.chest.chestId !== chestId) {
    return demoOpenChest(state, chestId);
  }
  if (demoWarmupState.chest.status === 'OPENED') throw new Error('该预热宝箱已开启');
  if (demoWarmupState.chest.currentAssists < demoWarmupState.chest.requiredAssists) {
    throw new Error(`还需 ${demoWarmupState.chest.requiredAssists - demoWarmupState.chest.currentAssists} 位已绑活跃钱包的预热好友`);
  }
  demoWarmupState.chest.status = 'OPENED';
  const count = Math.min(5, demoWarmupState.chest.currentAssists);
  const issuedCards = issueDemoChestCards(demoWarmupState.chest.chestId, 'WARMUP_CHEST', [{ tier: 'T1', count, tradable: false }]);
  return { chest: { ...demoWarmupState.chest }, issuedCards, rewardA9Raw: '0', destination: 'QUEST_CARDS', nextUnlocked: null };
}

/* ---------------- 演示模式：v17 好友通关 8% 返佣与每轮等权空投（DEMO ONLY） ---------------- */

export function demoStakeReferralsMe(limit = 50) {
  const nowSec = Math.floor(Date.now() / 1000);
  const items = [
    {
      creditId: 'stake_ref:2:demo_ref_1',
      roundId: 2,
      referrerWallet: 'UQ...489f',
      refereeWallet: 'UQ9F...8821',
      refereeRewardRaw: '125000000000000',
      commissionRaw: '0',
      rewardMode: 'QUEST_CARDS',
      cards: [{ tier: 'T3', count: 1 }, { tier: 'T2', count: 2 }, { tier: 'T1', count: 5 }],
      status: 'CREDITED',
      createdAt: nowSec - 86400
    },
    {
      creditId: 'stake_ref:2:demo_ref_2',
      roundId: 2,
      referrerWallet: 'UQ...489f',
      refereeWallet: 'EQ3A...410C',
      refereeRewardRaw: '60000000000000',
      commissionRaw: '0',
      rewardMode: 'QUEST_CARDS',
      cards: [{ tier: 'T2', count: 6 }],
      status: 'CREDITED',
      createdAt: nowSec - 90000
    }
  ];
  const lim = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
  return {
    bound: true,
    walletAddress: 'UQ...489f',
    totalCommissionRaw: '0',
    creditedRaw: '0',
    pendingRaw: '0',
    count: items.length,
    items: items.slice(0, lim)
  };
}

export function demoRoundAirdropDraws(limit = 10) {
  const nowSec = Math.floor(Date.now() / 1000);
  const items = [
    {
      roundId: 2,
      seedHash: '0x7a9e4c1b8f20d6e5a391c8b4f02d17e9a54c3b81f26d90e4a1c7b38f5d20e6a1',
      winnerWallet: 'UQ7B...19E4',
      prizeRaw: '0',
      rewardMode: 'QUEST_CARDS',
      cards: [{ tier: 'T2', count: 1 }],
      status: 'CREDITED',
      createdAt: nowSec - 86400
    },
    {
      roundId: 1,
      seedHash: '0x3f81d4c9a27e60b5f19c83d2a4e70b61c9f25a84e3d71b90c6a42f85e1b93d72',
      winnerWallet: 'EQ5C...72A9',
      prizeRaw: '0',
      rewardMode: 'QUEST_CARDS',
      cards: [{ tier: 'T2', count: 1 }],
      status: 'CREDITED',
      createdAt: nowSec - 259200
    }
  ];
  const lim = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));
  return {
    items: items.slice(0, lim),
    bucketCapRaw: '50000000000000000',
    bucketRemainingRaw: '49800000000000000'
  };
}

/** Keep the demo stage, its clocks and confirmed slots in sync. */
export function setDemoRoundStage(round, stage) {
  const now = Date.now();
  const { detail } = demoFixture(stage === 'participation' ? 'early' : undefined);
  const inPush = stage === 'observation';
  const locking = stage === 'participation';
  const settled = stage === 'settlement_success' || stage === 'settlement_burn';
  const confirmed = inPush ? 8 : settled ? 12 : 0;
  const candles = Array.from({ length: 12 }, (_, index) => {
    const candle = detail.candles[index];
    const closed = index < confirmed;
    const active = inPush && index === confirmed;
    return {
      index: index + 1,
      confirmed: closed,
      status: closed ? 'closed' : active ? 'active' : 'pending',
      bull: closed ? (candle ? candle.qualified : stage === 'settlement_success') : null,
      p: candle && closed ? Number(candle.twapPriceUsdE8) / 1e8 : active || closed ? Number(detail.priceUsdE8) / 1e8 : null,
    };
  });
  const qualified = candles.filter(candle => candle.confirmed && candle.bull).length;
  const rawState = {
    warmup: 'UNOPENED', participation: 'STAKING_OPEN', observation: 'OBSERVING',
    settlement_success: 'SUCCEEDED', settlement_burn: 'FAILED_PERMANENT', halted: 'TECHNICAL_ABORTED',
  }[stage];
  Object.assign(round, {
    stage, rawState, candles, candlesSeen: confirmed, candlesConfirmed: confirmed,
    targetPrice: Number(detail.targetPriceUsdE8) / 1e8,
    roundBasePrice: Number(detail.roundBasePriceUsdE8) / 1e8,
    twap24h: Number(detail.priceUsdE8) / 1e8,
    livePrice: Number(detail.priceUsdE8) / 1e8,
    qualifiedCandles: qualified, needMore: Math.max(0, 8 - qualified),
    nextState: null, inFirst6h: locking, earlyBirdSec: locking ? 4 * 3600 : 0,
    activeCandleEndAt: inPush ? now + 3600 * 1000 : null,
    activeCandleSec: inPush ? 3600 : null,
    countdownSec: locking ? 22 * 3600 : inPush ? detail.secondsRemaining : stage === 'warmup' ? 4 * 3600 : null,
  });
  if (locking) {
    // The visual reference series belongs exclusively to the demo and spans elapsed lock time.
    round.demoRacePrices = Array.from({ length: 57 }, (_, index) => {
      const fraction = index / 56;
      const noise = (Math.sin(index * 0.69) * 0.000044 + Math.sin(index * 2.29) * 0.000035) * Math.sin(Math.PI * fraction);
      return round.roundBasePrice + (round.livePrice - round.roundBasePrice) * fraction + noise;
    });
    round.stakeOpenAt = Math.floor(now / 1000) - 7200;
    round.stakeCloseAt = round.stakeOpenAt + 24 * 3600;
    round.earlyCloseAt = round.stakeOpenAt + 6 * 3600;
  } else if (inPush) {
    Object.assign(round, {
      stakeOpenAt: detail.stakeOpenAt, stakeCloseAt: detail.stakeCloseAt, earlyCloseAt: detail.earlyCloseAt,
      observationStartAt: Math.floor(detail.observationStart / 1000),
      observationEndAt: Math.floor(detail.observationEnd / 1000),
      observationStart: detail.observationStart, observationEnd: detail.observationEnd,
      priceMultiplier: detail.priceMultiplier,
    });
  }
}

/* ---------------- 演示模式：5 档冲关卡、阶梯合成台与二级冲关卡交易（DEMO ONLY） ---------------- */

const DEMO_QC_TIERS = {
  T1: { tier: 'T1', rank: 1, zh: 'T1 白卡', en: 'T1 White Quest Card', faceValueRaw: '100000000000', fusableTo: 'T2', fusionInputCount: 10, fusionFeeA9Raw: '5000000000', officialCapPriceRaw: null },
  T2: { tier: 'T2', rank: 2, zh: 'T2 红卡', en: 'T2 Red Quest Card', faceValueRaw: '1000000000000', fusableTo: 'T3', fusionInputCount: 10, fusionFeeA9Raw: '20000000000', officialCapPriceRaw: null },
  T3: { tier: 'T3', rank: 3, zh: 'T3 石墨黑卡', en: 'T3 Graphite Quest Card', faceValueRaw: '10000000000000', fusableTo: 'T4', fusionInputCount: 10, fusionFeeA9Raw: '200000000000', officialCapPriceRaw: null },
  T4: { tier: 'T4', rank: 4, zh: 'T4 熔金卡', en: 'T4 Molten Gold Quest Card', faceValueRaw: '100000000000000', fusableTo: 'T5', fusionInputCount: 10, fusionFeeA9Raw: '1000000000000', officialCapPriceRaw: '2500000000000' },
  T5: { tier: 'T5', rank: 5, zh: 'T5 幻彩透明卡', en: 'T5 Phantom Clear Quest Card', faceValueRaw: '1000000000000000', fusableTo: null, fusionInputCount: null, fusionFeeA9Raw: null, officialCapPriceRaw: '25000000000000' },
};

const demoQuestCardsStore = {
  initialized: false,
  newbieClaimed: false,
  cards: [],
  listings: [],
  recentTrades: [],
  bonusCapsByRound: new Map([[3, {
    T4: { roundId: 3, tier: 'T4', maxSupply: 80, mintedCount: 54, remaining: 26 },
    T5: { roundId: 3, tier: 'T5', maxSupply: 8, mintedCount: 5, remaining: 3 },
  }]]),
  seq: 100,
};

function makeDemoQuestCard(id, tier, tradable, sourceKind, now, serialNo = null) {
  const sp = DEMO_QC_TIERS[tier];
  return {
    cardId: id,
    serialNo,
    ownerUserId: 'demo_user_01',
    ownerWalletKey: 'UQ...489f',
    tier,
    labelZh: sp.zh,
    labelEn: sp.en,
    faceValueRaw: sp.faceValueRaw,
    tradable,
    fusable: Boolean(tradable && sp.fusableTo),
    sourceKind,
    status: 'OWNED',
    lockedRoundId: null,
    createdAt: now,
    updatedAt: now,
  };
}

function ensureDemoQuestCards() {
  if (demoQuestCardsStore.initialized) return demoQuestCardsStore;
  const now = Math.floor(Date.now() / 1000);
  const cards = [];
  for (let i = 1; i <= 12; i += 1) cards.push(makeDemoQuestCard(`qc_demo_t1_${i}`, 'T1', true, 'CHEST', now - 300));
  for (let i = 1; i <= 3; i += 1) cards.push(makeDemoQuestCard(`qc_demo_t2_${i}`, 'T2', true, 'CHEST', now - 300));
  cards.push(makeDemoQuestCard('qc_demo_t3_1', 'T3', true, 'CHEST', now - 300));
  demoQuestCardsStore.cards = cards;

  demoQuestCardsStore.listings = [
    { listingId: 'qcl_demo_1', cardId: 'qc_ext_1', sellerUserId: '8801', sellerWalletAddress: 'UQ9F...8821', tier: 'T2', labelZh: 'T2 红卡', labelEn: 'T2 Red Quest Card', faceValueRaw: '1000000000000', askA9Raw: '45000000000', feeBps: 400, status: 'OPEN', createdAt: now - 420 },
    { listingId: 'qcl_demo_2', cardId: 'qc_ext_2', sellerUserId: '8802', sellerWalletAddress: 'EQ3A...410C', tier: 'T3', labelZh: 'T3 石墨黑卡', labelEn: 'T3 Graphite Quest Card', faceValueRaw: '10000000000000', askA9Raw: '380000000000', feeBps: 400, status: 'OPEN', createdAt: now - 310 },
    { listingId: 'qcl_demo_3', cardId: 'qc_ext_3', sellerUserId: '8803', sellerWalletAddress: 'UQ7B...19E4', tier: 'T4', labelZh: 'T4 熔金卡', labelEn: 'T4 Molten Gold Quest Card', serialNo: 19, faceValueRaw: '100000000000000', askA9Raw: '1980000000000', feeBps: 400, status: 'OPEN', createdAt: now - 190 },
    { listingId: 'qcl_demo_4', cardId: 'qc_ext_4', sellerUserId: '8804', sellerWalletAddress: 'EQ5C...72A9', tier: 'T5', labelZh: 'T5 幻彩透明卡', labelEn: 'T5 Phantom Clear Quest Card', serialNo: 3, faceValueRaw: '1000000000000000', askA9Raw: '18500000000000', feeBps: 400, status: 'OPEN', createdAt: now - 85 },
  ];
  demoQuestCardsStore.recentTrades = [
    { listingId: 'qcl_done_t1_1', tier: 'T1', askA9Raw: '6000000000', filledAt: now - 3600 },
    { listingId: 'qcl_done_t1_2', tier: 'T1', askA9Raw: '5000000000', filledAt: now - 172800 },
    { listingId: 'qcl_done_t2_1', tier: 'T2', askA9Raw: '42000000000', filledAt: now - 2400 },
    { listingId: 'qcl_done_t2_2', tier: 'T2', askA9Raw: '39000000000', filledAt: now - 259200 },
    { listingId: 'qcl_done_t3_1', tier: 'T3', askA9Raw: '360000000000', filledAt: now - 1800 },
    { listingId: 'qcl_done_t3_2', tier: 'T3', askA9Raw: '340000000000', filledAt: now - 345600 },
    { listingId: 'qcl_done_1', tier: 'T4', askA9Raw: '1850000000000', filledAt: now - 120 },
    { listingId: 'qcl_done_t4_2', tier: 'T4', askA9Raw: '1800000000000', filledAt: now - 432000 },
    { listingId: 'qcl_done_2', tier: 'T5', askA9Raw: '19200000000000', filledAt: now - 480 },
    { listingId: 'qcl_done_t5_2', tier: 'T5', askA9Raw: '18800000000000', filledAt: now - 518400 },
  ];
  demoQuestCardsStore.initialized = true;
  return demoQuestCardsStore;
}

function getDemoChestBonusCaps(roundId) {
  const { bonusCapsByRound } = demoQuestCardsStore;
  if (!bonusCapsByRound.has(roundId)) {
    bonusCapsByRound.set(roundId, {
      T4: { roundId, tier: 'T4', maxSupply: 80, mintedCount: 0, remaining: 80 },
      T5: { roundId, tier: 'T5', maxSupply: 8, mintedCount: 0, remaining: 8 },
    });
  }
  return bonusCapsByRound.get(roundId);
}

function issueDemoChestCards(sourceRef, sourceKind, rewards) {
  const store = ensureDemoQuestCards();
  const createdAt = Math.floor(Date.now() / 1000);
  const cards = rewards.flatMap(({ tier, count, tradable }) => {
    const spec = DEMO_QC_TIERS[tier];
    return Array.from({ length: count }, () => ({
      cardId: `qc_demo_${++store.seq}`,
      serialNo: tier === 'T4' || tier === 'T5' ? store.seq : null,
      tier,
      faceValueRaw: spec.faceValueRaw,
      labelZh: spec.zh,
      labelEn: spec.en,
      ownerUserId: 'demo_user_01',
      ownerWalletKey: 'UQ...489f',
      tradable,
      fusable: Boolean(tradable && spec.fusableTo),
      sourceKind,
      sourceRef,
      status: 'OWNED',
      createdAt,
      updatedAt: createdAt,
    }));
  });
  store.cards.push(...cards);
  return cards;
}

export function demoQuestCardsMine() {
  const s = ensureDemoQuestCards();
  const visible = s.cards.filter((c) => c.status !== 'FUSED_BURNED');
  const summaryByTier = {};
  for (const t of ['T1', 'T2', 'T3', 'T4', 'T5']) {
    const owned = visible.filter((c) => c.tier === t && c.status === 'OWNED');
    summaryByTier[t] = {
      owned: owned.length,
      tradableOwned: owned.filter((c) => c.tradable).length,
      fusableOwned: owned.filter((c) => c.fusable).length,
      listed: visible.filter((c) => c.tier === t && c.status === 'LISTED').length,
    };
  }
  return {
    cards: visible.map((c) => ({ ...c })),
    summaryByTier,
    newbieClaimed: s.newbieClaimed,
    discountVouchers: [],
    pendingStakeIntents: [],
  };
}

export function demoClaimNewbieQuestCards() {
  const s = ensureDemoQuestCards();
  if (s.newbieClaimed) {
    const existing = s.cards.filter((c) => c.sourceKind === 'NEWBIE_FREE');
    return { claimed: false, alreadyClaimed: true, count: existing.length, cards: existing.map((c) => ({ ...c })) };
  }
  const now = Math.floor(Date.now() / 1000);
  const created = [];
  for (let i = 1; i <= 20; i += 1) {
    const card = {
      cardId: `qc_demo_nb_${i}`,
      serialNo: null,
      ownerUserId: 'demo_user_01',
      ownerWalletKey: 'UQ...489f',
      tier: 'T1',
      labelZh: 'T1 白卡',
      labelEn: 'T1 White Quest Card',
      faceValueRaw: '100000000000',
      tradable: false,
      fusable: true,
      sourceKind: 'NEWBIE_FREE',
      status: 'OWNED',
      lockedRoundId: null,
      createdAt: now,
      updatedAt: now,
    };
    s.cards.unshift(card);
    created.push(card);
  }
  s.newbieClaimed = true;
  return { claimed: true, alreadyClaimed: false, count: created.length, cards: created.map((c) => ({ ...c })) };
}

export function demoFuseQuestCards(state, cardIds) {
  const s = ensureDemoQuestCards();
  const ids = [...new Set(Array.isArray(cardIds) ? cardIds : [])];
  if (!ids.length) throw new Error('请选择同级冲关卡参与阶梯合成');
  const targets = ids.map((id) => s.cards.find((c) => c.cardId === id)).filter(Boolean);
  if (targets.length !== ids.length) throw new Error('部分冲关卡不存在');
  const baseTier = targets[0].tier;
  const spec = DEMO_QC_TIERS[baseTier];
  if (!spec?.fusableTo || !spec.fusionInputCount) throw new Error(`${baseTier} 已达最高档位，不可向上合成`);
  const requiredCount = spec.fusionInputCount;
  if (targets.length !== requiredCount) throw new Error(`${baseTier} → ${spec.fusableTo} 阶梯合成需要正好 ${requiredCount} 张同级冲关卡`);
  const allTradable = targets.every((c) => Boolean(c.tradable));
  const allBound = targets.every((c) => !c.tradable);
  if (!allTradable && !allBound) throw new Error('严禁混用可交易卡与绑定卡进行合成');
  for (const c of targets) {
    if (c.tier !== baseTier || c.status !== 'OWNED' || !c.fusable) {
      throw new Error('仅支持同级、可用且允许合成的冲关卡');
    }
    if (allBound && (baseTier !== 'T1' || c.sourceKind !== 'NEWBIE_FREE')) {
      throw new Error('绑定卡仅支持新人免费白卡（NEWBIE_FREE）合成绑定 T2');
    }
  }
  const availableRaw = demoGetAvailableRaw(state.user);
  const feeRaw = BigInt(spec.fusionFeeA9Raw);
  if (availableRaw < feeRaw) {
    throw new Error(state.settings?.language === 'en-US' ? 'Insufficient A9 for the fusion fee' : 'A9 余额不足以支付合成费');
  }
  const now = Math.floor(Date.now() / 1000);
  setDemoAvailableRaw(state.user, availableRaw - feeRaw);
  for (const c of targets) c.status = 'FUSED_BURNED';
  const outSpec = DEMO_QC_TIERS[spec.fusableTo];
  s.seq += 1;
  const outTradable = allTradable;
  const outCard = {
    cardId: `qc_demo_fused_${s.seq}`,
    serialNo: (outSpec.tier === 'T4' || outSpec.tier === 'T5') ? s.seq : null,
    ownerUserId: 'demo_user_01',
    ownerWalletKey: 'UQ...489f',
    tier: outSpec.tier,
    labelZh: outSpec.zh,
    labelEn: outSpec.en,
    faceValueRaw: outSpec.faceValueRaw,
    tradable: outTradable,
    fusable: outTradable ? Boolean(outSpec.fusableTo) : false,
    sourceKind: 'FUSION',
    status: 'OWNED',
    lockedRoundId: null,
    createdAt: now,
    updatedAt: now,
  };
  s.cards.unshift(outCard);
  return { outputCard: { ...outCard }, burnedCount: requiredCount, fusionFeeA9Raw: spec.fusionFeeA9Raw };
}

export function demoQuestCardMarket(tier = null, roundId = 3) {
  const s = ensureDemoQuestCards();
  const openAll = s.listings.filter((l) => l.status === 'OPEN');
  const items = openAll
    .filter((l) => (!tier ? true : l.tier === tier))
    .sort((a, b) => (BigInt(a.askA9Raw) < BigInt(b.askA9Raw) ? -1 : 1));
  const floorByTier = {};
  for (const t of ['T1', 'T2', 'T3', 'T4', 'T5']) {
    const same = openAll.filter((l) => l.tier === t);
    let floor = null;
    for (const x of same) {
      const p = BigInt(x.askA9Raw);
      if (floor === null || p < floor) floor = p;
    }
    floorByTier[t] = {
      openCount: same.length,
      floorA9Raw: floor !== null ? floor.toString() : null,
      lowStockPulse: (t === 'T4' || t === 'T5') && same.length > 0 && same.length < 5,
      officialCapPriceRaw: DEMO_QC_TIERS[t].officialCapPriceRaw,
    };
  }
  return {
    items: items.map((l) => ({ ...l })),
    floorByTier,
    recentTrades: s.recentTrades.map((r) => ({ ...r })),
    supplyCaps: { ...getDemoChestBonusCaps(roundId) },
    teamWalletAddress: 'UQCJGnTxROjaSiuY-gXDzeoIhZy8W1_x_74H3SxbggZM0Qyf',
  };
}

export function demoQuestCardTradeHistory({ tier, period = '7d', cursor = null, limit = 50 } = {}) {
  if (!DEMO_QC_TIERS[tier] || !['today', '7d'].includes(period)
      || !Number.isInteger(Number(limit)) || Number(limit) < 1 || Number(limit) > 100) throw new Error('Invalid trade history query');
  let position = null;
  if (cursor) {
    try { position = JSON.parse(atob(cursor)); } catch { throw new Error('Invalid trade history cursor'); }
    if (position.tier !== tier || position.period !== period || !Number.isSafeInteger(position.rangeEnd)
        || !Number.isSafeInteger(position.filledAt) || typeof position.listingId !== 'string') throw new Error('Invalid trade history cursor');
  }
  const rangeEnd = position?.rangeEnd ?? Math.floor(Date.now() / 1000);
  const rangeStart = period === 'today' ? Math.floor(rangeEnd / 86400) * 86400 : Math.max(0, rangeEnd - 7 * 86400);
  const records = ensureDemoQuestCards().recentTrades
    .filter((trade) => trade.tier === tier && trade.filledAt >= rangeStart && trade.filledAt <= rangeEnd
      && (!position || trade.filledAt < position.filledAt || (trade.filledAt === position.filledAt && trade.listingId < position.listingId)))
    .sort((a, b) => b.filledAt - a.filledAt || (a.listingId < b.listingId ? 1 : a.listingId > b.listingId ? -1 : 0));
  const items = records.slice(0, Number(limit)).map((trade) => ({ ...trade }));
  const hasMore = records.length > Number(limit);
  const last = items[items.length - 1];
  const nextCursor = hasMore ? btoa(JSON.stringify({ tier, period, rangeEnd, filledAt: last.filledAt, listingId: last.listingId })) : null;
  return { tier, period, rangeStart, rangeEnd, items, hasMore, nextCursor };
}

export function demoQuestCardSupplyTransparency() {
  const limits = [
    ['T1_NEWBIE_BOUND', 'T1', false, 1000000, 120],
    ['T1_TRADABLE', 'T1', true, 400000, 90],
    ['T2_TRADABLE', 'T2', true, 80000, 18],
    ['T3_TRADABLE', 'T3', true, 18000, 4],
    ['T4_TRADABLE', 'T4', true, 1800, 1],
    ['T5_TRADABLE', 'T5', true, 200, 0],
  ];
  const pools = limits.map(([poolKey, tier, tradable, maxSupply, mintedCount]) => ({
    poolKey, tier, tradable, maxSupply, mintedCount, remainingCount: maxSupply - mintedCount,
    fusionMintedCount: 0, burnedByFusionCount: 0, consumedInRoundCount: 0,
    activeCirculatingCount: mintedCount,
  }));
  const total = key => pools.reduce((sum, pool) => sum + pool[key], 0);
  const tradablePools = pools.filter((p) => p.tradable);
  const sumTradable = (key) => tradablePools.reduce((sum, pool) => sum + pool[key], 0);
  return {
    migrationRequired: false,
    batch: {
      batchId: 'batch_1', startRound: 1, endRound: 10,
      tradableOriginalNominalCapA9: '680000000',
      nextBatchRule: { consumptionThresholdBpsExclusive: 8000, beforeRound: 11, noticeHours: 48, multisigThreshold: 2, multisigOwners: 3 },
    },
    pools,
    otherBound: { originalMintedCount: 0, fusionMintedCount: 0, burnedByFusionCount: 0, consumedInRoundCount: 0, activeCirculatingCount: 0, byTier: { T1: 0, T2: 0, T3: 0, T4: 0, T5: 0 } },
    conservation: {
      tradableOriginalNominalCapA9: '680000000',
      tradableOriginalMintedNominalA9: '167000',
      tradableMaxSupplyCards: sumTradable('maxSupply'),
      tradableOriginalMintedCards: sumTradable('mintedCount'),
      tradableRemainingCards: sumTradable('remainingCount'),
      tradableFusionMintedCards: 0,
      tradableBurnedByFusionCards: 0,
      tradableConsumedInRoundCards: 0,
      tradableActiveCirculatingCards: sumTradable('activeCirculatingCount'),
      tradableConsumptionRateBps: 2,
      newbieBoundMaxSupplyCards: 1000000,
      newbieBoundMintedCards: 120,
      newbieBoundRemainingCards: 999880,
      newbieBoundBurnedByFusionCards: 0,
      newbieBoundConsumedInRoundCards: 0,
      newbieBoundActiveCirculatingCards: 120,
      otherBoundOriginalMintedCards: 0,
      otherBoundFusionMintedCards: 0,
      otherBoundBurnedByFusionCards: 0,
      otherBoundConsumedInRoundCards: 0,
      otherBoundActiveCirculatingCards: 0,
      unboundLegacyActiveCards: 0,
      totalOriginalMintedCards: total('mintedCount'), totalFusionMintedCards: 0,
      totalBurnedByFusionCards: 0, totalConsumedInRoundCards: 0,
      batchActiveCirculatingCards: total('activeCirculatingCount'),
      activeCirculatingCards: total('activeCirculatingCount'), batchConsumptionRateBps: 1,
    },
    roundSupplyCaps: { T4: { remaining: 79, maxSupply: 80 }, T5: { remaining: 8, maxSupply: 8 } },
    liveSnapshotDigest: 'a'.repeat(64), currentMerkleRoot: 'b'.repeat(64), anchors: [],
  };
}

export function demoListQuestCard(cardId, askA9Raw) {
  const s = ensureDemoQuestCards();
  const card = s.cards.find((c) => c.cardId === cardId);
  if (!card || card.status !== 'OWNED' || !card.tradable) throw new Error('该冲关卡不可挂售');
  const now = Math.floor(Date.now() / 1000);
  card.status = 'LISTED';
  s.seq += 1;
  const listing = {
    listingId: `qcl_demo_${s.seq}`,
    cardId: card.cardId,
    sellerUserId: 'demo_user_01',
    sellerWalletAddress: 'UQ...489f',
    tier: card.tier,
    labelZh: card.labelZh,
    labelEn: card.labelEn,
    faceValueRaw: card.faceValueRaw,
    askA9Raw: String(askA9Raw),
    feeBps: 400,
    status: 'OPEN',
    createdAt: now,
  };
  s.listings.unshift(listing);
  return { ...listing };
}

export function demoCancelQuestCardListing(listingId) {
  const s = ensureDemoQuestCards();
  const l = s.listings.find((x) => x.listingId === listingId);
  if (!l || l.status !== 'OPEN') throw new Error('挂单不存在或不可撤销');
  l.status = 'CANCELLED';
  const card = s.cards.find((c) => c.cardId === l.cardId);
  if (card && card.status === 'LISTED') card.status = 'OWNED';
  return { ...l };
}

export function demoUpdateQuestCardListingPrice(listingId, askA9Raw) {
  const s = ensureDemoQuestCards();
  const l = s.listings.find((x) => x.listingId === listingId);
  if (!l) throw new Error('挂单不存在');
  if (l.status === 'LOCKED') throw new Error('锁单期间禁止改价');
  if (l.status !== 'OPEN') throw new Error('挂单不存在或当前状态不可改价');
  const ask = BigInt(askA9Raw || 0);
  if (ask <= 0n) throw new Error('挂单价格无效');
  l.askA9Raw = ask.toString();
  l.updatedAt = Math.floor(Date.now() / 1000);
  return { ...l };
}

export function demoMarketUserOrders({ role = 'all', status = null, limit = 50 } = {}) {
  const s = ensureDemoQuestCards();
  const all = [];
  for (const l of s.listings) {
    const sell = l.sellerUserId === 'demo_user_01';
    const buy = l.buyerUserId === 'demo_user_01';
    if (!sell && !buy) continue;
    const card = s.cards.find((c) => c.cardId === l.cardId);
    const statusText = l.status === 'FILLED'
      ? 'FILLED'
      : l.status === 'CANCELLED'
        ? 'CANCELLED'
        : l.status === 'LOCKED'
          ? 'PENDING_PAYMENT'
          : 'OPEN';
    if (status && statusText !== String(status).toUpperCase()) continue;
    const row = {
      orderId: `${l.listingId}_${sell ? 'sell' : 'buy'}`,
      role: buy && !sell ? 'buy' : 'sell',
      listingId: l.listingId,
      cardId: l.cardId,
      serialNo: l.serialNo || card?.serialNo || null,
      tier: l.tier,
      labelZh: l.labelZh,
      labelEn: l.labelEn,
      askA9Raw: l.askA9Raw,
      status: statusText,
      createdAt: l.createdAt,
      updatedAt: l.updatedAt || l.createdAt,
      expiresAt: l.status === 'LOCKED' ? l.lockUntil || null : null,
    };
    if (role === 'buy' && row.role !== 'buy') continue;
    if (role === 'sell' && row.role !== 'sell') continue;
    all.push(row);
  }
  all.sort((a, b) => b.updatedAt - a.updatedAt);
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  return { items: all.slice(0, safeLimit), total: all.length };
}

export function demoVaultActivity({ category = 'all', cursor = null } = {}) {
  const chests = demoChestsMe();
  const orders = demoMarketUserOrders({ limit: 100 });
  const chestRows = [...(chests.freeChests || []), ...(chests.shopChests || [])]
    .filter(chest => chest.openedAt)
    .map(chest => ({ id: `chest:${chest.chestId}`, time: chest.openedAt, category: 'chest', type: 'open', detail: { tier: chest.tier } }));
  const marketRows = (orders.items || []).map(order => ({
    id: `market:${order.orderId}`, time: order.createdAt, category: 'cards', type: 'market',
    detail: { tier: order.tier, status: order.status, role: order.role === 'buy' ? 'buyer' : 'seller', amountRaw: order.askA9Raw },
  }));
  const now = Math.floor(Date.now() / 1000);
  const otherRows = [
    { id: 'demo:assist', time: now - 180, category: 'other', type: 'assist', detail: { chestId: 'demo_warmup_chest' } },
    { id: 'demo:warmup', time: now - 120, category: 'other', type: 'warmup_reservation', detail: { roundId: 2, status: 'ACTIVE', rawInvites: 1, validInvites: 1, walletActive: 1 } },
    { id: 'demo:invite', time: now - 90, category: 'other', type: 'warmup_invite', detail: { roundId: 2, status: 'ACTIVE', walletActive: 1 } },
    { id: 'demo:reward', time: now - 60, category: 'other', type: 'warmup_reward', detail: { roundId: 2, status: 'PENDING', tier: 'T2' } },
  ];
  const items = [...chestRows, ...marketRows, ...otherRows].filter(item => category === 'all' || item.category === category)
    .sort((a, b) => b.time - a.time || b.id.localeCompare(a.id));
  const start = cursor ? Math.max(0, items.findIndex(item => item.id === cursor) + 1) : 0;
  const page = items.slice(start, start + 20);
  return { items: page, nextCursor: start + 20 < items.length ? page.at(-1).id : null };
}

export function demoBuyQuestCardListing(listingId, state = null) {
  const s = ensureDemoQuestCards();
  const l = s.listings.find((x) => x.listingId === listingId && x.status === 'OPEN');
  if (!l) throw new Error('该挂单已被抢走或已下架');
  if (l.sellerUserId === 'demo_user_01') throw new Error('严禁自买自卖');
  const ask = BigInt(l.askA9Raw);
  if (state?.user) {
    const avail = demoGetAvailableRaw(state.user);
    if (avail < ask) throw new Error('可用 A9 余额不足');
    setDemoAvailableRaw(state.user, avail - ask);
  }
  const now = Math.floor(Date.now() / 1000);
  l.status = 'FILLED';
  l.buyerUserId = 'demo_user_01';
  l.buyerWalletAddress = 'UQ...489f';
  l.updatedAt = now;
  s.seq += 1;
  const bought = {
    cardId: `qc_demo_bought_${s.seq}`,
    serialNo: l.serialNo || null,
    ownerUserId: 'demo_user_01',
    ownerWalletKey: 'UQ...489f',
    tier: l.tier,
    labelZh: l.labelZh,
    labelEn: l.labelEn,
    faceValueRaw: l.faceValueRaw,
    tradable: true,
    fusable: Boolean(DEMO_QC_TIERS[l.tier]?.fusableTo),
    sourceKind: 'MARKET',
    status: 'OWNED',
    lockedRoundId: null,
    createdAt: now,
    updatedAt: now,
  };
  s.cards.unshift(bought);
  s.recentTrades.unshift({ listingId: l.listingId, tier: l.tier, askA9Raw: l.askA9Raw, filledAt: now });
  return { listing: { ...l }, card: { ...bought } };
}

/** 演示模式：核销本轮选入的 1–3 张冲关卡，同步标记 lockedRoundId 与 CONSUMED 状态并记入账本 */
export function demoConsumeStakeCards(cardIds = [], roundId = 3, state = null, expectedAmountRaw = null) {
  const s = ensureDemoQuestCards();
  const ids = [...new Set((Array.isArray(cardIds) ? cardIds : []).map((x) => String(x || '').trim()).filter(Boolean))];
  const rId = Number(roundId) || 3;
  const usedInRound = s.cards.filter((c) => Number(c.lockedRoundId) === rId && (c.status === 'CONSUMED' || c.status === 'LOCKED_IN_ROUND'));
  if (usedInRound.length) throw new Error('每轮只能锁仓冲关一次，提前解押后也不可再次参与');
  if (usedInRound.length + ids.length > 3) {
    throw new Error(`本轮已使用 ${usedInRound.length}/3 个卡槽，剩余 ${Math.max(0, 3 - usedInRound.length)} 个卡槽`);
  }
  const usedNewbie = usedInRound.filter((c) => c.sourceKind === 'NEWBIE_FREE').length;
  const targets = ids.map((id) => s.cards.find((c) => c.cardId === id && c.status === 'OWNED')).filter(Boolean);
  if (targets.length !== ids.length) throw new Error('所选冲关卡状态已变更，请重新选卡');
  const addNewbie = targets.filter((c) => c.sourceKind === 'NEWBIE_FREE').length;
  if (usedNewbie + addNewbie > 1) {
    throw new Error('每轮最多使用 1 张新人卡，其余卡槽请使用可交易冲关卡');
  }
  const now = Math.floor(Date.now() / 1000);
  const totalFaceRaw = targets.reduce((sum, card) => sum + BigInt(card.faceValueRaw), 0n);
  if (!targets.length || (expectedAmountRaw !== null && totalFaceRaw !== expectedAmountRaw)) {
    throw new Error('锁仓额度与所选卡片不符，请重新选卡');
  }
  for (const c of targets) {
    c.status = 'CONSUMED';
    c.lockedRoundId = rId;
    c.updatedAt = now;
  }
  if (state?.ledger) {
    const wholeA9 = Number(totalFaceRaw / 1_000_000_000n).toLocaleString('en-US');
    state.ledger.unshift({
      id: `QC-${Date.now().toString().slice(-4)}`,
      type: `第 ${rId} 关冲关卡参赛（${targets.length} 张）`,
      source: targets.map((c) => c.tier).join(' + '),
      amount: `${wholeA9} A9`,
      status: '演示已核销',
      time: '刚刚',
      cat: 'user',
    });
  }
  return {
    roundId: rId,
    consumedIds: ids,
    totalFaceRaw: totalFaceRaw.toString(),
    usedSlots: usedInRound.length + ids.length,
    remainingSlots: Math.max(0, 3 - (usedInRound.length + ids.length)),
  };
}
