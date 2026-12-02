// A9 Protocol v17.3 — 预热预约 (/api/warmup/*)、战队 (/api/team/*)、预测、集章与 v17 返佣空投路由模块。
import { createTelegramBotGroupVerifier, parseStartAppParam } from '../social-store.mjs';
import { computeWarmupChestCards } from '../quest-card-engine.mjs';
import { addressKey, normalizeTonAddress } from '../ton-address.mjs';
import { authCookie, REFERRAL_COOKIE } from '../wallet-sessions.mjs';

export async function handleSocialPredictionRoutes(ctx) {
  const {
    method, pathname, query, body, origin, nowSec, browserOrigin,
    env, stateStore, socialStore, predictionEngine, progressionEngine,
    chestEngine, questCardEngine, budgetLedger, v17RewardEngine,
    identityStore, walletSessions,
    walletStateResolver, telegramGroupVerifier, auth, walletAccount,
    resolveReferrer, resolveUpcomingWarmupRoundId, buildWarmupInviteLink,
    ok, err, pilotAllows, pilotDenied, safeDecodeParam, sanitizeTeamView,
  } = ctx;
  if (
    !pathname.startsWith('/api/warmup/') &&
    !pathname.startsWith('/api/team/') &&
    !pathname.startsWith('/api/referral/') &&
    !pathname.startsWith('/api/prediction/') &&
    !pathname.startsWith('/api/progression/') &&
    !pathname.startsWith('/api/v17/')
  ) {
    return null;
  }

  if (method === 'GET' && pathname === '/api/warmup/current') {
    if (!socialStore) return err('SOCIAL_DISABLED', 'social store not configured', 503);
    const ps = stateStore?.getProtocolState?.() || null;
    const currentOnchainRoundId = Number(ps?.currentRoundId || 0);
    const requestedRoundId = query.roundId ? Number(query.roundId) : resolveUpcomingWarmupRoundId();
    if (!Number.isInteger(requestedRoundId) || requestedRoundId < 1) {
      return err('BAD_REQUEST', 'roundId must be a positive integer', 400);
    }
    const config = typeof socialStore.getWarmupRoundConfig === 'function'
      ? await socialStore.getWarmupRoundConfig(requestedRoundId)
      : { roundId: requestedRoundId, status: 'OPEN', plannedOpenAt: null, targetUsers: 500 };
    const stats = typeof socialStore.getWarmupRoundStats === 'function'
      ? await socialStore.getWarmupRoundStats(requestedRoundId)
      : { roundId: requestedRoundId, totalRegistered: 0, walletBoundCount: 0, activeWalletCount: 0, remindEnabledCount: 0 };

    let myReservation = null;
    let myWarmupChest = null;
    let inviteDeepLink = null;
    try {
      const id = await auth.wallet();
      if (typeof socialStore.getWarmupReservation === 'function') {
        myReservation = await socialStore.getWarmupReservation(requestedRoundId, id.accountId);
      }
      if (chestEngine && typeof chestEngine.getWarmupRoundChest === 'function') {
        myWarmupChest = await chestEngine.getWarmupRoundChest(id.accountId, requestedRoundId);
      }
      inviteDeepLink = await buildWarmupInviteLink(requestedRoundId, id);
    } catch (_) {
      // 匿名浏览仍可查看公开预约人数与目标进度
    }
    const minInvites = Number(config.chestMinInvites);
    const maxInvites = Number(config.chestMaxInvites);
    const questCardTiers = Number.isInteger(minInvites) && Number.isInteger(maxInvites)
      && minInvites > 0 && maxInvites >= minInvites && maxInvites <= 20
      ? Array.from({ length: maxInvites - minInvites + 1 }, (_, index) => {
          const invites = minInvites + index;
          return { invites, cards: computeWarmupChestCards(invites, config) };
        })
      : [];
    return ok({
      roundId: requestedRoundId,
      currentOnchainRoundId,
      open: config.status === 'OPEN',
      config: questCardEngine ? { ...config, questCardTiers } : config,
      stats,
      myReservation,
      myWarmupChest,
      inviteDeepLink,
    });
  }

  if (method === 'POST' && pathname === '/api/warmup/register') {
    if (!socialStore) return err('SOCIAL_DISABLED', 'social store not configured', 503);
    const id = await auth.wallet();
    if (!pilotAllows(env, id.accountId)) return pilotDenied();
    const targetRoundId = body?.roundId ? Number(body.roundId) : resolveUpcomingWarmupRoundId();
    if (!Number.isInteger(targetRoundId) || targetRoundId < 1) {
      return err('BAD_REQUEST', 'roundId must be a positive integer', 400);
    }
    const binding = id;
    const boundWallet = binding?.walletAddress || null;
    let walletActive = false;
    if (boundWallet && walletStateResolver) {
      try {
        const ws = await walletStateResolver(boundWallet);
        walletActive = ws?.state === 'active';
      } catch (_) {
        walletActive = false;
      }
    }
    const result = await socialStore.reserveWarmup(
      {
        roundId: targetRoundId,
        tgUserId: id.accountId,
        walletAddress: boundWallet,
        walletActive,
        referrerId: await resolveReferrer(body?.referrerId, id.network),
        intentTier: body?.intentTier,
        remindEnabled: body?.remindEnabled,
      },
      nowSec,
    );
    const roundCfg = typeof socialStore.getWarmupRoundConfig === 'function'
      ? await socialStore.getWarmupRoundConfig(targetRoundId)
      : {};
    const chestCfg = {
      baseA9Raw: roundCfg.chestBaseA9Raw,
      stepA9Raw: roundCfg.chestStepA9Raw,
      minInvites: roundCfg.chestMinInvites,
      maxInvites: roundCfg.chestMaxInvites,
    };
    let warmupChest = null;
    let starterGranted = false;
    if (chestEngine) {
      if (typeof chestEngine.ensureWarmupRoundChest === 'function') {
        const wc = await chestEngine.ensureWarmupRoundChest(
          {
            userId: id.accountId,
            roundId: targetRoundId,
            walletAddress: boundWallet,
            validInvites: result.reservation.validInvites,
            config: chestCfg,
          },
          nowSec,
        );
        warmupChest = wc?.chest || null;
      }
      if (typeof chestEngine.claimStarterBronzeChests === 'function') {
        const st = await chestEngine.claimStarterBronzeChests(
          { userId: id.accountId, walletAddress: boundWallet },
          nowSec,
        );
        starterGranted = Boolean(st?.created);
      }
      if (result.referrerUpdated && typeof chestEngine.syncWarmupChestProgress === 'function') {
        await chestEngine.syncWarmupChestProgress(
          {
            userId: result.referrerUpdated.tgUserId,
            roundId: targetRoundId,
            validInvites: result.referrerUpdated.validInvites,
            config: chestCfg,
          },
          nowSec,
        );
      }
    }
    const stats = typeof socialStore.getWarmupRoundStats === 'function'
      ? await socialStore.getWarmupRoundStats(targetRoundId)
      : null;
    return ok({
      roundId: targetRoundId,
      reservation: result.reservation,
      stats,
      warmupChest,
      starterGranted,
      inviteDeepLink: await buildWarmupInviteLink(targetRoundId, id),
    });
  }

  if (method === 'POST' && pathname === '/api/warmup/cancel') {
    if (!socialStore) return err('SOCIAL_DISABLED', 'social store not configured', 503);
    const id = await auth.wallet();
    if (!pilotAllows(env, id.accountId)) return pilotDenied();
    const targetRoundId = body?.roundId ? Number(body.roundId) : resolveUpcomingWarmupRoundId();
    const resCancel = await socialStore.cancelWarmupReservation({ roundId: targetRoundId, tgUserId: id.accountId }, nowSec);
    if (resCancel?.referrerUpdated && chestEngine && typeof chestEngine.syncWarmupChestProgress === 'function') {
      const cfg = typeof socialStore.getWarmupRoundConfig === 'function'
        ? await socialStore.getWarmupRoundConfig(targetRoundId)
        : {};
      await chestEngine.syncWarmupChestProgress(
        {
          userId: resCancel.referrerUpdated.tgUserId,
          roundId: targetRoundId,
          validInvites: resCancel.referrerUpdated.validInvites,
          config: {
            baseA9Raw: cfg.chestBaseA9Raw,
            stepA9Raw: cfg.chestStepA9Raw,
            minInvites: cfg.chestMinInvites,
            maxInvites: cfg.chestMaxInvites,
          },
        },
        nowSec,
      );
    }
    const stats = typeof socialStore.getWarmupRoundStats === 'function'
      ? await socialStore.getWarmupRoundStats(targetRoundId)
      : null;
    return ok({ roundId: targetRoundId, reservation: resCancel, stats });
  }

  if (method === 'GET' && pathname === '/api/warmup/leaderboard') {
    if (!socialStore) return err('SOCIAL_DISABLED', 'social store not configured', 503);
    const roundId = Number(query.roundId || resolveUpcomingWarmupRoundId());
    // 步骤 2 口径对齐：移除旧版 WARMUP_TIERS（单轮 800 万 A9）兜底回退，仅返回 v2 预约邀请榜
    if (typeof socialStore.getWarmupLeaderboardV2 === 'function') {
      return ok(await socialStore.getWarmupLeaderboardV2(roundId, 50));
    }
    return ok([]);
  }

  if (method === 'POST' && pathname === '/api/team/bind-tg') {
    if (!socialStore) return err('SOCIAL_DISABLED', 'social store not configured', 503);
    const { identity, walletAddress } = await walletAccount(body?.captainWallet || null);
    if (!pilotAllows(env, identity.accountId)) return pilotDenied();
    // 仅提交群名时始终进入 verifying 待核验状态，必须经 /api/team/verify-tg 核验机器人入群与管理员权限后才转为 bound
    return ok(await socialStore.createOrBindTeamGroup({
      teamId: body?.teamId, name: body?.name, captainWallet: walletAddress, tgGroupHandle: body?.tgGroupHandle, tgChatId: body?.tgChatId ?? null,
    }, nowSec));
  }

  if (method === 'POST' && pathname === '/api/team/verify-tg') {
    if (!socialStore) return err('SOCIAL_DISABLED', 'social store not configured', 503);
    const { identity, binding, walletAddress } = await walletAccount(body?.captainWallet || null);
    if (!pilotAllows(env, identity.accountId)) return pilotDenied();
    const verifier = telegramGroupVerifier || createTelegramBotGroupVerifier(env.A9_BOT_TOKEN);
    const telegramId = await identityStore.getTelegramUserIdByWallet(walletAddress);
    if (!telegramId) return err('TELEGRAM_NOT_LINKED', '请先在提醒设置中关联并验证 Telegram 身份', 409);
    const team = await socialStore.verifyTeamGroupBinding(
      {
        teamId: body?.teamId,
        captainWallet: walletAddress,
        telegramUserId: telegramId,
        telegramVerifier: verifier,
      },
      nowSec,
    );
    const view = sanitizeTeamView(team, binding.walletKey);
    if (chestEngine) {
      if (env.A9_CHEST_OPEN_ENABLED === '1' && !pilotAllows(env, identity.accountId)) {
        view.captainBonus = { granted: false, reason: 'PILOT_ACCESS_DENIED', amountRaw: '0' };
      } else if (env.A9_CHEST_OPEN_ENABLED === '1') {
        view.captainBonus = await chestEngine.grantCaptainFoundingBonus(
          {
            teamId: team.teamId,
            tgChatId: team.tgChatId || null,
            captainUserId: identity.accountId,
            captainWallet: walletAddress,
            tgMemberCount: team.tgMemberCount,
            teamMemberCount: Number(team.memberCount || 0),
            predictionEngine,
            budgetLedger,
            questCardEngine,
          },
          nowSec,
        );
      } else {
        view.captainBonus = { granted: false, reason: 'CHEST_OPEN_DISABLED', amountRaw: '0' };
      }
      if (typeof chestEngine.getCaptainFoundingBonusStatus === 'function') {
        try {
          const st = await chestEngine.getCaptainFoundingBonusStatus({
            teamId: team.teamId,
            captainWallet: team.captainWallet,
          });
          view.captainVaultPaid = Boolean(st.paid);
          view.foundingBonusPaid = Boolean(st.paid);
          view.captainVaultPaidAt = st.createdAt || null;
        } catch (_) {}
      }
    }
    return ok(view);
  }

  if (method === 'POST' && pathname === '/api/referral/attribution') {
    if (!browserOrigin) return err('ORIGIN_FORBIDDEN', 'request origin is not allowed', 403);
    if (!socialStore) return err('SOCIAL_DISABLED', 'social store not configured', 503);
    const wallet = await auth.wallet();
    const rawStartApp = body?.startapp ?? body?.startParam ?? null;
    const parsed = rawStartApp ? parseStartAppParam(rawStartApp) : null;
    if (rawStartApp && !parsed) return err('BAD_STARTAPP', 'invalid startapp deep-link parameter', 400);
    const ref = String(body?.ref ?? parsed?.referrerId ?? body?.referrerId ?? '').trim();
    const referrer = await resolveReferrer(ref, wallet.network);
    if (!referrer && ref) return err('BAD_REFERRAL', 'unknown referral code', 400);
    const bound = referrer ? await socialStore.bindReferral(wallet.walletKey, referrer, nowSec) : null;
    const referrerId = await socialStore.getReferrer(wallet.walletKey);
    const referrerWallet = normalizeTonAddress(referrerId);
    const code = referrerWallet ? await walletSessions.referralCode({ walletKey: referrerWallet, walletAddress: referrerWallet }, wallet.network, nowSec) : null;
    return { ...ok({ walletKey: wallet.walletKey, parsed, bound, referrerId }), cookies: code ? [authCookie(REFERRAL_COOKIE, code, 30 * 86400)] : [] };
  }

  if (method === 'POST' && pathname === '/api/team/join') {
    if (!socialStore) return err('SOCIAL_DISABLED', 'social store not configured', 503);
    const { identity, binding, walletAddress } = await walletAccount(body?.walletAddress || null);
    if (!pilotAllows(env, identity.accountId)) return pilotDenied();
    const team = await socialStore.joinTeam({ teamId: body?.teamId, walletAddress, referrerId: await resolveReferrer(body?.referrerId, identity.network), aliases: [identity.accountId] }, nowSec);
    return ok(sanitizeTeamView(team, binding.walletKey));
  }

  // 战队查询访问边界（P0-H）：必须为已验签且绑定该钱包的本人，严禁向匿名或跨用户泄露内部 tgChatId、私人关联与后台绑定状态。
  const teamMatch = method === 'GET' && pathname.match(/^\/api\/team\/(.+)$/);
  if (teamMatch) {
    if (!socialStore) return err('SOCIAL_DISABLED', 'social store not configured', 503);
    const requestedWallet = safeDecodeParam(teamMatch[1], 'wallet');
    const { binding, walletAddress } = await walletAccount(requestedWallet);
    const team = await socialStore.getTeamByWallet(walletAddress);
    let captainBonusStatus = null;
    if (
      team &&
      addressKey(team.captainWallet) === binding.walletKey &&
      chestEngine &&
      typeof chestEngine.getCaptainFoundingBonusStatus === 'function'
    ) {
      try {
        captainBonusStatus = await chestEngine.getCaptainFoundingBonusStatus({
          teamId: team.teamId,
          captainWallet: team.captainWallet,
        });
      } catch (_) {
        captainBonusStatus = null;
      }
    }
    return ok(sanitizeTeamView(team, binding.walletKey, captainBonusStatus));
  }

  // 24H PASS/BURN prediction (M-3: requires bound active TON wallet; userId = verified Telegram user id).
  if (method === 'POST' && pathname === '/api/prediction/bet') {
    if (!predictionEngine) return err('PREDICTION_DISABLED', 'prediction engine not configured', 503);
    const { identity: id, walletAddress } = await walletAccount(body?.walletAddress || null);
    if (!pilotAllows(env, id.accountId)) return pilotDenied();
    if (body?.userId && String(body.userId) !== id.accountId) return err('FORBIDDEN', 'userId does not match the signed-in Telegram user', 403);
    if (walletStateResolver) {
      let ws = null;
      try {
        ws = await walletStateResolver(walletAddress);
      } catch (e) {
        return err('WALLET_STATE_UNAVAILABLE', `无法核验钱包链上状态：${e?.message || 'RPC error'}`, 503);
      }
      if (ws?.state !== 'active') {
        return err('WALLET_NOT_ACTIVE', '预测竞猜需要已激活（active）的 TON 链上钱包', 400);
      }
    }

    // 严格依据服务端链上轮次与锁仓截止时间判断预测窗口（防止 12H 冲价明牌后下注）
    const requestedRoundId = Number(body?.roundId);
    const ps = stateStore?.getProtocolState?.() || null;
    if (ps && ps.dataAvailable === false) {
      return err('CHAIN_STATE_UNAVAILABLE', 'on-chain round state unavailable for prediction betting', 503);
    }
    const chainRound = Number.isInteger(requestedRoundId) && requestedRoundId > 0
      ? stateStore?.getRound?.(requestedRoundId)
      : null;
    if (ps?.dataAvailable === true || chainRound) {
      const currentRoundId = Number(ps?.currentRoundId || 0);
      if (!Number.isInteger(requestedRoundId) || requestedRoundId <= 0 || (currentRoundId > 0 && requestedRoundId !== currentRoundId)) {
        return err('ROUND_NOT_OPEN', 'prediction betting is only open for the active on-chain round', 400);
      }
      if (!chainRound || !chainRound.round || Number(chainRound.round.status) !== 1) {
        return err('ROUND_NOT_OPEN', 'target round is not open for prediction betting', 400);
      }
      const stakeOpenAt = Number(chainRound.round.stakeOpenAt || 0);
      const stakeCloseAt = Number(chainRound.round.stakeCloseAt || 0);
      if (stakeOpenAt > 0 && nowSec < stakeOpenAt) {
        return err('ROUND_NOT_OPEN', 'prediction betting has not opened yet', 400);
      }
      if (stakeCloseAt <= 0 || nowSec >= stakeCloseAt) {
        return err('BETTING_CLOSED', 'prediction betting closed when staking ended', 400);
      }
    }

    const ref = await resolveReferrer(body?.referrerId, id.network);
    if (socialStore && ref) await socialStore.bindReferral(id.accountId, ref, nowSec);
    return ok(await predictionEngine.placeBet({
      roundId: body?.roundId, userId: id.accountId, side: body?.side, guessSlots: body?.guessSlots ?? null, referrerId: ref,
    }, nowSec));
  }

  const predStatsMatch = method === 'GET' && pathname.match(/^\/api\/prediction\/round\/(\d+)$/);
  if (predStatsMatch) {
    if (!predictionEngine) return err('PREDICTION_DISABLED', 'prediction engine not configured', 503);
    return ok(await predictionEngine.getRoundStats(Number(predStatsMatch[1])));
  }

  const predUserMatch = method === 'GET' && pathname.match(/^\/api\/prediction\/user\/(.+)$/);
  if (predUserMatch) {
    if (!predictionEngine) return err('PREDICTION_DISABLED', 'prediction engine not configured', 503);
    const id = await auth.wallet();
    const requested = safeDecodeParam(predUserMatch[1], 'userId');
    if (requested !== 'me' && requested !== id.accountId) return err('FORBIDDEN', 'cannot read another user\'s prediction record', 403);
    const roundId = query.roundId ? Number(query.roundId) : stateStore.getProtocolState().currentRoundId;
    return ok(await predictionEngine.getUserSummary(id.accountId, roundId));
  }

  if (method === 'POST' && pathname === '/api/prediction/activate') {
    const { identity } = await walletAccount(body?.walletAddress || null);
    if (body?.userId && String(body.userId) !== identity.accountId) return err('FORBIDDEN', 'userId does not match the signed-in Telegram user', 403);
    return err('PROMO_A9_RETIRED', '推广奖励已升级为冲关卡，发放后可在金库查看', 410);
  }

  // ---------------------------------------------------------------------
  // Unified Chest Mall & Viral Social Assist Endpoints
  // ---------------------------------------------------------------------

  // Phase 3: Handbook Stamp & Non-Financial Progression (strictly tied to verified Telegram user)
  const progUserMatch = method === 'GET' && pathname.match(/^\/api\/progression\/(?:user\/)?(.+)$/);
  if (progUserMatch) {
    if (!progressionEngine) return err('PROGRESSION_DISABLED', 'progression engine not configured', 503);
    const id = await auth.wallet();
    const requested = safeDecodeParam(progUserMatch[1], 'userId');
    if (requested !== 'me' && requested !== id.accountId) {
      return err('FORBIDDEN', 'cannot read another user\'s progression record', 403);
    }
    const roundId = query.roundId ? Number(query.roundId) : (stateStore.getProtocolState().currentRoundId || 1);
    let hasPredictionBet = false;
    if (predictionEngine && roundId) {
      const predSummary = await predictionEngine.getUserSummary(id.accountId, roundId);
      hasPredictionBet = Boolean(predSummary?.currentBet);
    }
    return ok(await progressionEngine.getUserSummary(id.accountId, nowSec, { hasPredictionBet }));
  }

  if (method === 'POST' && pathname === '/api/progression/claim') {
    if (!progressionEngine) return err('PROGRESSION_DISABLED', 'progression engine not configured', 503);
    const id = await auth.wallet();
    if (!pilotAllows(env, id.accountId)) return pilotDenied();
    if (body?.userId && String(body.userId) !== id.accountId) {
      return err('FORBIDDEN', 'userId does not match the signed-in Telegram user', 403);
    }
    const roundId = body?.roundId ? Number(body.roundId) : (stateStore.getProtocolState().currentRoundId || 1);
    let hasPredictionBet = false;
    if (predictionEngine && roundId) {
      const predSummary = await predictionEngine.getUserSummary(id.accountId, roundId);
      hasPredictionBet = Boolean(predSummary?.currentBet);
    }
    return ok(
      await progressionEngine.claimTask(
        {
          userId: id.accountId,
          taskKey: body?.taskKey,
          hasPredictionBet,
        },
        nowSec,
      ),
    );
  }

  // ---------------------------------------------------------------------
  // v17.0: 8% Pass-Round Stake Referral Credits & Per-Round Equal Airdrop Draws
  // ---------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/v17/stake-referral/me') {
    if (!v17RewardEngine) return err('V17_REWARD_DISABLED', 'v17 reward engine not configured', 503);
    const id = await auth.wallet();
    const binding = id;
    if (!binding?.walletAddress) {
      return ok({
        bound: false,
        walletAddress: null,
        totalCommissionRaw: '0',
        creditedRaw: '0',
        pendingRaw: '0',
        count: 0,
        items: [],
      });
    }
    const limit = query.limit ? Number(query.limit) : 50;
    const data = await v17RewardEngine.getUserStakeReferrals(binding.walletAddress, { limit });
    return ok({ bound: true, ...data });
  }

  if (method === 'GET' && pathname === '/api/v17/airdrop/draws') {
    if (!v17RewardEngine) return err('V17_REWARD_DISABLED', 'v17 reward engine not configured', 503);
    const roundId = query.roundId !== undefined && query.roundId !== '' ? Number(query.roundId) : null;
    if (roundId !== null && (!Number.isInteger(roundId) || roundId < 1)) {
      return err('BAD_REQUEST', 'roundId must be a positive integer', 400);
    }
    const limit = query.limit ? Number(query.limit) : 20;
    return ok(await v17RewardEngine.listAirdropDraws({ roundId, limit, budgetLedger }));
  }

  return null;
}
