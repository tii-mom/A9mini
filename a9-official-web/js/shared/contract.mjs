// AUTO-GENERATED — do not edit by hand.
// Source: a9-mini-app/js/data.js (single source of truth for ENDPOINTS / PROTOCOL_SPECS)
// Source sha256: 79d2ccbc851edfeca82397caa4183f469d2ad7b43fcffcf9673edd39ab05228a
// Regenerate: node scripts/sync-shared.mjs

export const PROTOCOL_SPECS = Object.freeze({
  version: 'v17.3',
  referralPct: 6,
  stakeReferralPct: 8,
  chestBoostMinPct: 0,
  chestBoostMaxPct: 66.7,
  deliveryFeeGram: 0.06,
  refundGasGram: 0.03,
  stakeGasGram: 0.30,
  claimGasGram: 0.22,
  dualClaimGasGram: 0.34,
  minStakeA9: 100,
  maxRewardMultiplier: 5,
  lockHours: 24,
  first6hHours: 6,
  pushHours: 12,
  passRequired: 8,
  passTotal: 12,
  corridorMinPct: 30,
  corridorMaxPct: 100,
  immediateUnlockPct: 20,
  linearVestingDays: 14,
  dailyUnlockPct: 5.71,
  failEarlyStopLossPct: 5,
  failLateStopLossPct: 10,
  earlyExitBurnPct: 15,
  instantCashoutPct: 30,
  instantCashoutBurnPct: 70,
  promoCapA9: 550_000_000,
  totalSupplyA9: 10_000_000_000,
  rewardPoolA9: 7_000_000_000,
  abortTimeoutDays: 7,
});

export const ENDPOINTS = Object.freeze({
  health: '/api/health',
  config: '/api/config',
  rounds: '/api/rounds',
  round: (id) => `/api/rounds/${id}`,
  promoClaim: (id) => `/api/promo/claim/${id}`,
  promoBalance: (addr) => `/api/promo/balance/${encodeURIComponent(addr)}`,
  predictionUser: (userId, roundId) => `/api/prediction/user/${encodeURIComponent(userId)}${roundId !== undefined && roundId !== null ? `?roundId=${encodeURIComponent(roundId)}` : ''}`,
  progressionMe: (roundId) => `/api/progression/me${roundId !== undefined && roundId !== null ? `?roundId=${encodeURIComponent(roundId)}` : ''}`,
  progressionClaim: '/api/progression/claim',
  userProfile: (wallet, { fromRound = null, toRound = null, fresh = false } = {}) => {
    const qs = new URLSearchParams();
    if (fromRound !== null && fromRound !== undefined) qs.set('fromRound', String(fromRound));
    if (toRound !== null && toRound !== undefined) qs.set('toRound', String(toRound));
    if (fresh) qs.set('fresh', '1');
    const q = qs.toString();
    return `/api/user/${encodeURIComponent(wallet)}${q ? `?${q}` : ''}`;
  },
  presaleIntent: '/api/presale/intent',
  presaleQuota: (addr) => `/api/presale/quota/${encodeURIComponent(addr)}`,
  presaleOrders: (addr) => `/api/presale/orders/${encodeURIComponent(addr)}`,
  presaleOrderCancel: (id) => `/api/presale/orders/${encodeURIComponent(id)}/cancel`,
  warmupCurrent: (roundId = null) => `/api/warmup/current${roundId ? `?roundId=${encodeURIComponent(roundId)}` : ''}`,
  warmupRewards: '/api/warmup/rewards',
  warmupRewardClaim: (id) => `/api/warmup/rewards/${encodeURIComponent(id)}/claim`,
  warmupRegister: '/api/warmup/register',
  warmupCancel: '/api/warmup/cancel',
  warmupLeaderboard: '/api/warmup/leaderboard',
  teamByWallet: wallet => `/api/team/${encodeURIComponent(wallet)}`,
  teamJoin: '/api/team/join',
  teamBindTg: '/api/team/bind-tg',
  teamVerifyTg: '/api/team/verify-tg',
  referralAttribution: '/api/referral/attribution',
  chestsMe: '/api/chests/me',
  chestsStarter: '/api/chests/starter',
  chestDetail: (id) => `/api/chests/${encodeURIComponent(id)}`,
  chestAssist: (id) => `/api/chests/${encodeURIComponent(id)}/assist`,
  chestOpen: (id) => `/api/chests/${encodeURIComponent(id)}/open`,
  chestsOpenAll: '/api/chests/open-all',
  chestsCritFeed: (limit = 12) => `/api/chests/crit-feed?limit=${encodeURIComponent(limit)}`,
  v17StakeReferralMe: (limit = 50) => `/api/v17/stake-referral/me?limit=${encodeURIComponent(limit)}`,
  v17AirdropDraws: ({ roundId = null, limit = 10 } = {}) => {
    const qs = new URLSearchParams();
    if (roundId !== null && roundId !== undefined) qs.set('roundId', String(roundId));
    if (limit !== null && limit !== undefined) qs.set('limit', String(limit));
    const q = qs.toString();
    return `/api/v17/airdrop/draws${q ? `?${q}` : ''}`;
  },
  me: '/api/me',
  meNotifications: '/api/me/notifications',
  meTelegram: '/api/me/telegram',
  tonProofPayload: '/api/auth/ton-proof/payload',
  tonProofVerify: '/api/auth/ton-proof/verify',
  authSession: '/api/auth/session',
  walletSigningReview: '/api/wallet/signing-review',
  logout: '/api/auth/logout',
  logoutAll: '/api/auth/logout-all',
  cardsClaimNewbie: '/api/cards/claim-newbie',
  vaultActivity: '/api/cards/activity',
  vaultChainActivity: '/api/cards/chain-activity',
  cardSupplyTransparency: '/api/cards/supply-transparency',
  cardsMine: '/api/cards/mine',
  cardsFuse: '/api/cards/fuse',
  cardsStakeIntent: '/api/cards/stake-intent',
  cardsStakeIntentPrepare: (id) => `/api/cards/stake-intent/${encodeURIComponent(id)}/signing-prepare`,
  cardsStakeIntentCancel: (id) => `/api/cards/stake-intent/${encodeURIComponent(id)}/cancel`,
  cardsStakeVerify: '/api/cards/stake-verify',
  marketListings: (tier = null, roundId = null, cursor = null) => {
    const qs = new URLSearchParams();
    if (tier) qs.set('tier', String(tier));
    if (roundId) qs.set('roundId', String(roundId));
    if (cursor) qs.set('cursor', String(cursor));
    const q = qs.toString();
    return `/api/market/listings${q ? `?${q}` : ''}`;
  },
  marketTrades: ({ tier, period, cursor, limit }) => {
    const qs = new URLSearchParams({ tier, period, limit: String(limit) });
    if (cursor) qs.set('cursor', cursor);
    return `/api/market/trades?${qs.toString()}`;
  },
  marketListingCancel: (id) => `/api/market/listings/${encodeURIComponent(id)}/cancel`,
  marketListingPrice: (id) => `/api/market/listings/${encodeURIComponent(id)}`,
  marketListingLock: (id) => `/api/market/listings/${encodeURIComponent(id)}/lock`,
  marketListingPaymentPrepare: (id) => `/api/market/listings/${encodeURIComponent(id)}/payment-prepare`,
  marketListingConfirm: (id) => `/api/market/listings/${encodeURIComponent(id)}/confirm`,
  marketUserOrders: '/api/market/orders/mine',
  marketOfficialCap: '/api/market/official-cap',
  cardPaymentIntents: '/api/cards/payment-intents',
  cardPaymentConfirm: (id) => `/api/cards/payment-intents/${encodeURIComponent(id)}/confirm`,
});
