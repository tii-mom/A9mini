// A9 Protocol — Quest Cards (冲关卡 5-Tier) & A9-Priced Secondary Market Tests (Memory + Migrated SQLite D1 0001..0019).
import assert from 'node:assert/strict';
import {
  QuestCardEngine,
  QUEST_CARD_TIERS,
  NEWBIE_FREE_CARD_COUNT,
  FUSION_INPUT_COUNT,
  MARKET_DEFAULT_FEE_BPS,
  MARKET_DISCOUNT_FEE_BPS,
  MARKET_LOCK_TTL_SEC,
  DEFAULT_TEAM_WALLET,
  A9_RAW,
} from '../src/quest-card-engine.mjs';
import { D1QuestCardEngine } from '../src/d1-quest-card-store.mjs';
import { PresaleHotWalletEngine } from '../src/presale-hotwallet.mjs';
import { PromoHotWalletEngine } from '../src/promo-hotwallet.mjs';
import { createApiRouter } from '../src/api.mjs';
import { MemoryIdentityStore } from '../src/auth.mjs';
import { tgHeaders, createSqliteD1, MIGRATIONS, TEST_BOT_TOKEN } from './helpers/test-env.mjs';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

const BOT_TOKEN = TEST_BOT_TOKEN;
const W_SELLER = '0:1111111111111111111111111111111111111111111111111111111111111111';
const W_BUYER1 = '0:2222222222222222222222222222222222222222222222222222222222222222';
const W_BUYER2 = '0:3333333333333333333333333333333333333333333333333333333333333333';
const HOT_WALLET = '0:7777777777777777777777777777777777777777777777777777777777777777';

const emptyStateStore = {
  getProtocolState: () => ({ currentRoundId: 5 }),
  listRounds: () => [],
  getRound: () => null,
  getTiming: () => ({}),
};

console.log('Running A9 Quest Cards & Secondary Market tests (Memory + SQLite D1)...');

for (const backend of ['memory', 'd1']) {
  const makeEngine = () => {
    if (backend === 'd1') {
      const db = createSqliteD1(MIGRATIONS);
      return { engine: new D1QuestCardEngine({ db }), db };
    }
    return { engine: new QuestCardEngine(), db: null };
  };

  await test(`[${backend}] Newbie 20 free T1 cards: idempotent per TG user, non-tradable, non-fusable, max 1 free slot per round`, async () => {
    const { engine } = makeEngine();
    const r1 = await engine.claimNewbieCards({ userId: '1001', walletAddress: W_SELLER }, 1000);
    assert.equal(r1.claimed, true);
    assert.equal(r1.count, NEWBIE_FREE_CARD_COUNT);
    assert.equal(r1.cards.every((c) => c.tier === 'T1' && !c.tradable && !c.fusable && c.sourceKind === 'NEWBIE_FREE'), true);

    // Second claim is idempotent
    const r2 = await engine.claimNewbieCards({ userId: '1001', walletAddress: W_SELLER }, 1005);
    assert.equal(r2.claimed, false);
    assert.equal(r2.alreadyClaimed, true);
    assert.equal(r2.count, 20);

    // Cannot list newbie card
    await assert.rejects(
      () => engine.createListing({ userId: '1001', walletAddress: W_SELLER, cardId: r1.cards[0].cardId, askA9Raw: String(10n * A9_RAW) }, 1010),
      { code: 'CARD_NOT_TRADABLE' },
    );

    // Cannot fuse newbie cards
    await assert.rejects(
      () => engine.fuseCards({ userId: '1001', walletAddress: W_SELLER, cardIds: r1.cards.slice(0, 11).map((c) => c.cardId) }, 1011),
      { code: 'CARD_NOT_FUSABLE' },
    );

    // Max 1 newbie free card per round (2 newbie cards rejected)
    await assert.rejects(
      () => engine.createStakeIntent({ userId: '1001', walletAddress: W_SELLER, roundId: 5, cardIds: [r1.cards[0].cardId, r1.cards[1].cardId] }, 1012),
      { code: 'NEWBIE_SLOT_LIMIT' },
    );

    // 1 newbie card succeeds
    const intent = await engine.createStakeIntent({ userId: '1001', walletAddress: W_SELLER, roundId: 5, cardIds: [r1.cards[0].cardId] }, 1013);
    assert.equal(intent.totalFaceRaw, QUEST_CARD_TIERS.T1.faceValueRaw);
    assert.equal(intent.cardCount, 1);
  });

  await test(`[${backend}] 11-to-1 fusion: T1->T2 & T2->T3 succeed; T3->T4 and T4->T5 strictly forbidden`, async () => {
    const { engine } = makeEngine();
    const t1Ids = [];
    for (let i = 0; i < FUSION_INPUT_COUNT; i += 1) {
      const c = await engine.mintCard({ userId: '2001', walletAddress: W_SELLER, tier: 'T1', tradable: true, sourceKind: 'CHEST' }, 2000 + i);
      t1Ids.push(c.cardId);
    }
    const fusedT2 = await engine.fuseCards({ userId: '2001', walletAddress: W_SELLER, cardIds: t1Ids, fusionFeeTxHash: 'tx_fee_1' }, 2020);
    assert.equal(fusedT2.outputCard.tier, 'T2');
    assert.equal(fusedT2.outputCard.tradable, true);
    assert.equal(fusedT2.outputCard.fusable, true);
    assert.equal(fusedT2.burnedCount, 11);
    assert.equal(fusedT2.teamWalletAddress, DEFAULT_TEAM_WALLET);

    // Fuse 11x T2 -> 1x T3 (MAX FUSION)
    const t2Ids = [fusedT2.outputCard.cardId];
    for (let i = 0; i < 10; i += 1) {
      const c = await engine.mintCard({ userId: '2001', walletAddress: W_SELLER, tier: 'T2', tradable: true, sourceKind: 'CHEST' }, 2030 + i);
      t2Ids.push(c.cardId);
    }
    const fusedT3 = await engine.fuseCards({ userId: '2001', walletAddress: W_SELLER, cardIds: t2Ids, fusionFeeTxHash: 'tx_fee_2' }, 2050);
    assert.equal(fusedT3.outputCard.tier, 'T3');
    assert.equal(fusedT3.outputCard.fusable, false); // T3 is MAX FUSION

    // Attempting 11x T3 -> T4 MUST fail with FUSION_TIER_FORBIDDEN
    const t3Ids = [fusedT3.outputCard.cardId];
    for (let i = 0; i < 10; i += 1) {
      const c = await engine.mintCard({ userId: '2001', walletAddress: W_SELLER, tier: 'T3', tradable: true, sourceKind: 'CHEST' }, 2060 + i);
      t3Ids.push(c.cardId);
    }
    await assert.rejects(
      () => engine.fuseCards({ userId: '2001', walletAddress: W_SELLER, cardIds: t3Ids }, 2080),
      { code: 'FUSION_TIER_FORBIDDEN' },
    );
  });

  await test(`[${backend}] Chest drops, round T4/T5 supply cap, unique serials, 3-slot full-fill discount voucher & card_verified`, async () => {
    const { engine } = makeEngine();
    await engine.setRoundSupplyCap({ roundId: 5, tier: 'T5', maxSupply: 1 }, 3000);

    // Legendary chest with deterministic roll 0.1 (< 35% base) mints 5x T4 + 1x T5 (#1)
    const drop1 = await engine.mintChestCards(
      { userId: '3001', walletAddress: W_SELLER, skuId: 'chest_legendary', orderId: 'ord_leg_1', roundId: 5, inFirst6h: false, randomFn: () => 0.1 },
      3001,
    );
    assert.equal(drop1.minted, true);
    assert.equal(drop1.cards.filter((c) => c.tier === 'T4').length, 5);
    const t5List1 = drop1.cards.filter((c) => c.tier === 'T5');
    assert.equal(t5List1.length, 1);
    assert.equal(t5List1[0].serialNo, 1);

    // Second legendary chest in same round hits T5 cap (maxSupply=1) -> 0 T5 dropped
    const drop2 = await engine.mintChestCards(
      { userId: '3001', walletAddress: W_SELLER, skuId: 'chest_legendary', orderId: 'ord_leg_2', roundId: 5, inFirst6h: true, randomFn: () => 0.01 },
      3002,
    );
    assert.equal(drop2.cards.filter((c) => c.tier === 'T5').length, 0);
    const capStatus = await engine.getRoundSupplyStatus(5);
    assert.equal(capStatus.T5.remaining, 0);

    // Insert 3 T4 cards into round 5 -> 300,000 A9 total, verify stake -> grants round 6 half-price fee voucher (200 bps)
    const threeT4 = drop1.cards.filter((c) => c.tier === 'T4').slice(0, 3).map((c) => c.cardId);
    const intent = await engine.createStakeIntent({ userId: '3001', walletAddress: W_SELLER, roundId: 5, cardIds: threeT4 }, 3010);
    assert.equal(intent.totalFaceRaw, String(300_000n * A9_RAW));

    // 4th card in same round rejected by 3-slot limit
    const fourthT4 = drop1.cards.filter((c) => c.tier === 'T4')[3].cardId;
    await assert.rejects(
      () => engine.createStakeIntent({ userId: '3001', walletAddress: W_SELLER, roundId: 5, cardIds: [fourthT4] }, 3011),
      { code: 'SLOT_LIMIT_EXCEEDED' },
    );

    const verified = await engine.verifyStakeIntent(
      { intentId: intent.intentId, userId: '3001', stakeTxHash: 'tx_stake_3t4', onchainStakeRaw: String(300_000n * A9_RAW) },
      3020,
    );
    assert.equal(verified.cardVerified, true);
    assert.equal(verified.eligibleForHighTierDrops, true);
    assert.ok(verified.grantedDiscountVoucher);
    assert.equal(verified.grantedDiscountVoucher.validRoundId, 6);
    assert.equal(verified.grantedDiscountVoucher.feeBps, MARKET_DISCOUNT_FEE_BPS);

    const check = await engine.isWalletCardVerifiedForRound(W_SELLER, 5);
    assert.equal(check.verified, true);
    assert.equal(check.highestTier, 'T4');
  });

  await test(`[${backend}] Secondary market: 3-min atomic lock, anti-race, cancel blocked during lock, dual-msg 96%/4% split & official cap valve`, async () => {
    const { engine } = makeEngine();
    const card = await engine.mintCard({ userId: '4001', walletAddress: W_SELLER, tier: 'T3', tradable: true, sourceKind: 'CHEST' }, 4000);
    const ask = String(1_000n * A9_RAW);
    const listing = await engine.createListing({ userId: '4001', walletAddress: W_SELLER, cardId: card.cardId, askA9Raw: ask }, 4005);
    assert.equal(listing.status, 'OPEN');
    assert.equal(listing.feeBps, MARKET_DEFAULT_FEE_BPS);

    // Self-trade forbidden
    await assert.rejects(
      () => engine.lockListingForBuy({ listingId: listing.listingId, buyerUserId: '4001', buyerWalletAddress: W_SELLER }, 4006),
      { code: 'SELF_TRADE_FORBIDDEN' },
    );

    // Concurrent lock race: exactly 1 buyer wins
    const race = await Promise.allSettled([
      engine.lockListingForBuy({ listingId: listing.listingId, buyerUserId: '4002', buyerWalletAddress: W_BUYER1 }, 4010),
      engine.lockListingForBuy({ listingId: listing.listingId, buyerUserId: '4003', buyerWalletAddress: W_BUYER2 }, 4010),
    ]);
    assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(race.filter((r) => r.status === 'rejected').length, 1);

    const winner = race.find((r) => r.status === 'fulfilled').value;
    assert.equal(winner.frontendCountdownSec, 120);
    assert.equal(winner.backendLockSec, MARKET_LOCK_TTL_SEC);
    assert.equal(winner.dualTransferPlan.sellerTransfer.a9AmountRaw, String(960n * A9_RAW));
    assert.equal(winner.dualTransferPlan.teamFeeTransfer.a9AmountRaw, String(40n * A9_RAW));
    assert.equal(winner.dualTransferPlan.teamFeeTransfer.to, DEFAULT_TEAM_WALLET);

    // Seller cannot cancel while LOCKED
    await assert.rejects(
      () => engine.cancelListing({ userId: '4001', listingId: listing.listingId }, 4020),
      { code: 'LISTING_LOCKED' },
    );

    // Confirm trade -> card transfers to buyer
    const filled = await engine.confirmListingTrade(
      {
        listingId: listing.listingId,
        buyerUserId: winner.listing.buyerUserId,
        txHash: 'tx_mkt_dual_1',
        sellerPaidA9Raw: winner.dualTransferPlan.sellerTransfer.a9AmountRaw,
        teamFeePaidA9Raw: winner.dualTransferPlan.teamFeeTransfer.a9AmountRaw,
        memo: winner.dualTransferPlan.memo,
      },
      4050,
    );
    assert.equal(filled.listing.status, 'FILLED');
    assert.equal(filled.card.ownerUserId, winner.listing.buyerUserId);
    assert.equal(filled.card.status, 'OWNED');

    // Official cap fallback for T4 -> non-tradable bound card
    const capBuy = await engine.buyOfficialCapCard(
      { userId: '4003', walletAddress: W_BUYER2, tier: 'T4', txHash: 'tx_cap_t4', paidA9Raw: QUEST_CARD_TIERS.T4.officialCapPriceRaw },
      4060,
    );
    assert.equal(capBuy.card.tier, 'T4');
    assert.equal(capBuy.card.tradable, false);
    assert.equal(capBuy.card.fusable, false);
    assert.equal(capBuy.card.sourceKind, 'OFFICIAL_CAP');
  });

  await test(`[${backend}] Listing reprice: seller-only OPEN reprice recomputes split; LOCKED reprice/cancel rejected by LISTING_LOCKED; mine orders expose seller/buyer role`, async () => {
    const { engine } = makeEngine();
    const card = await engine.mintCard({ userId: '5001', walletAddress: W_SELLER, tier: 'T3', tradable: true, sourceKind: 'CHEST' }, 7000);
    const listing = await engine.createListing({ userId: '5001', walletAddress: W_SELLER, cardId: card.cardId, askA9Raw: String(100n * A9_RAW) }, 7001);

    const repriced = await engine.updateListingPrice({ userId: '5001', listingId: listing.listingId, askA9Raw: String(250n * A9_RAW) }, 7002);
    assert.equal(repriced.askA9Raw, String(250n * A9_RAW));
    assert.equal(repriced.sellerNetA9Raw, String(240n * A9_RAW));
    assert.equal(repriced.teamFeeA9Raw, String(10n * A9_RAW));
    await assert.rejects(
      () => engine.updateListingPrice({ userId: '9999', listingId: listing.listingId, askA9Raw: String(1n * A9_RAW) }, 7003),
      { code: 'FORBIDDEN' },
    );
    await assert.rejects(
      () => engine.updateListingPrice({ userId: '5001', listingId: listing.listingId, askA9Raw: '0' }, 7003),
      { code: 'BAD_AMOUNT' },
    );

    const lock = await engine.lockListingForBuy({ listingId: listing.listingId, buyerUserId: '5002', buyerWalletAddress: W_BUYER1 }, 7010);
    await assert.rejects(
      () => engine.updateListingPrice({ userId: '5001', listingId: listing.listingId, askA9Raw: String(300n * A9_RAW) }, 7011),
      { code: 'LISTING_LOCKED' },
    );
    await assert.rejects(
      () => engine.cancelListing({ userId: '5001', listingId: listing.listingId }, 7011),
      { code: 'LISTING_LOCKED' },
    );

    const sellerOrders = await engine.listUserMarketOrders({ userId: '5001' }, 7012);
    assert.equal(sellerOrders.items.length, 1);
    assert.equal(sellerOrders.items[0].role, 'seller');
    assert.equal(sellerOrders.items[0].listingId, listing.listingId);
    const buyerOrders = await engine.listUserMarketOrders({ userId: '5002', status: 'LOCKED' }, 7012);
    assert.equal(buyerOrders.items.length, 1);
    assert.equal(buyerOrders.items[0].role, 'buyer');
    assert.equal(buyerOrders.items[0].buyerUserId, lock.listing.buyerUserId);
    assert.equal((await engine.listUserMarketOrders({ userId: '5002', status: 'FILLED' }, 7012)).items.length, 0);
  });
}

await test('API Router integration: /api/config exposes questCards, /api/cards/* & /api/market/* work end-to-end with TG auth', async () => {
  const db = createSqliteD1(MIGRATIONS);
  const qce = new D1QuestCardEngine({ db });
  const identityStore = new MemoryIdentityStore();
  await identityStore.bindVerifiedWallet('7001', W_SELLER, 5000);
  await identityStore.bindVerifiedWallet('7002', W_BUYER1, 5000);

  const router = createApiRouter({
    env: { A9_BOT_TOKEN: BOT_TOKEN },
    stateStore: emptyStateStore,
    questCardEngine: qce,
    identityStore,
  });

  const cfg = await router({ method: 'GET', pathname: '/api/config', nowSec: 5001 });
  assert.equal(cfg.status, 200);
  assert.equal(cfg.body.data.questCards.enabled, true);
  assert.equal(cfg.body.data.questCards.fusionInputCount, 11);
  assert.equal(cfg.body.data.questCards.maxSlotsPerRound, 3);

  const hdrSeller = await tgHeaders(7001, { nowSec: 5005 });
  const hdrBuyer = await tgHeaders(7002, { nowSec: 5005 });

  const newbieRes = await router({ method: 'POST', pathname: '/api/cards/claim-newbie', headers: hdrSeller, body: {}, nowSec: 5005 });
  assert.equal(newbieRes.status, 200);
  assert.equal(newbieRes.body.data.count, 20);

  const mineRes = await router({ method: 'GET', pathname: '/api/cards/mine', headers: hdrSeller, nowSec: 5006 });
  assert.equal(mineRes.status, 200);
  assert.equal(mineRes.body.data.summaryByTier.T1.owned, 20);
  assert.equal(mineRes.body.data.newbieClaimed, true);

  // Mint 1 tradable T2 for seller -> list -> buyer locks & confirms via API
  const card = await qce.mintCard({ userId: '7001', walletAddress: W_SELLER, tier: 'T2', tradable: true, sourceKind: 'CHEST' }, 5007);
  const listRes = await router({
    method: 'POST',
    pathname: '/api/market/listings',
    headers: hdrSeller,
    body: { cardId: card.cardId, askA9Raw: String(100n * A9_RAW) },
    nowSec: 5008,
  });
  assert.equal(listRes.status, 200);
  const listingId = listRes.body.data.listingId;

  const repriceRes = await router({
    method: 'PATCH',
    pathname: `/api/market/listings/${listingId}`,
    headers: hdrSeller,
    body: { askA9Raw: String(120n * A9_RAW) },
    nowSec: 5009,
  });
  assert.equal(repriceRes.status, 200);
  assert.equal(repriceRes.body.data.askA9Raw, String(120n * A9_RAW));
  assert.equal(repriceRes.body.data.sellerNetA9Raw, '115200000000');
  assert.equal(repriceRes.body.data.teamFeeA9Raw, '4800000000');

  const pubList = await router({ method: 'GET', pathname: '/api/market/listings', query: { tier: 'T2' }, nowSec: 5009 });
  assert.equal(pubList.status, 200);
  assert.equal(pubList.body.data.items.length, 1);

  const lockRes = await router({ method: 'POST', pathname: `/api/market/listings/${listingId}/lock`, headers: hdrBuyer, body: {}, nowSec: 5010 });
  assert.equal(lockRes.status, 200);
  const plan = lockRes.body.data.dualTransferPlan;

  const lockedReprice = await router({
    method: 'PATCH',
    pathname: `/api/market/listings/${listingId}`,
    headers: hdrSeller,
    body: { askA9Raw: String(200n * A9_RAW) },
    nowSec: 5011,
  });
  assert.equal(lockedReprice.status, 409);
  assert.equal(lockedReprice.body.error.code, 'LISTING_LOCKED');

  const confirmRes = await router({
    method: 'POST',
    pathname: `/api/market/listings/${listingId}/confirm`,
    headers: hdrBuyer,
    body: {
      txHash: 'tx_api_dual_1',
      sellerPaidA9Raw: plan.sellerTransfer.a9AmountRaw,
      teamFeePaidA9Raw: plan.teamFeeTransfer.a9AmountRaw,
      memo: plan.memo,
    },
    nowSec: 5015,
  });
  assert.equal(confirmRes.status, 200);
  assert.equal(confirmRes.body.data.listing.status, 'FILLED');
  assert.equal(confirmRes.body.data.card.ownerUserId, '7002');

  const sellerOrders = await router({ method: 'GET', pathname: '/api/market/orders/mine', headers: hdrSeller, query: {}, nowSec: 5016 });
  assert.equal(sellerOrders.status, 200);
  assert.equal(sellerOrders.body.data.items.length, 1);
  assert.equal(sellerOrders.body.data.items[0].role, 'seller');
  assert.equal(sellerOrders.body.data.items[0].status, 'FILLED');
  const buyerOrders = await router({ method: 'GET', pathname: '/api/market/orders/mine', headers: hdrBuyer, query: { status: 'FILLED' }, nowSec: 5016 });
  assert.equal(buyerOrders.status, 200);
  assert.equal(buyerOrders.body.data.items.length, 1);
  assert.equal(buyerOrders.body.data.items[0].role, 'buyer');
});

await test('PresaleHotWalletEngine: paid chest COMPLETED auto-mints Quest Cards exactly once per orderId', async () => {
  let mintCalls = 0;
  let mintArgs = null;
  const qceMock = {
    mintChestCards: async (args) => {
      mintCalls += 1;
      mintArgs = args;
      return { minted: true, cards: [] };
    },
  };
  const presale = new PresaleHotWalletEngine({
    hotWalletAddress: HOT_WALLET,
    open: true,
    questCardEngine: qceMock,
    getCurrentRoundMeta: () => ({ roundId: 5, inFirst6h: true }),
  });
  const ord = await presale.createOrderIntent(W_BUYER1, null, 8000, { skuId: 'chest_bronze', openMode: 'INSTANT', tgUserId: '8001' });
  await presale.ingestInbound(
    { txHash: 'tx_qc_in_1', finality: 'finalized', to: HOT_WALLET, from: W_BUYER1, valueNano: ord.payTonNano, memo: ord.memo },
    8010,
  );
  await presale.queueConfirmedPayouts(8015);
  const payoutOpts = {
    a9Broadcaster: async () => ({ txHash: 'tx_qc_out_1' }),
    verifier: async () => ({ state: 'CONFIRMED', txHash: 'tx_qc_out_1' }),
  };
  await presale.processPayouts(8020, payoutOpts);
  assert.equal((await presale.getOrder(ord.orderId)).status, 'COMPLETED');
  assert.equal(mintCalls, 1);
  assert.equal(mintArgs.skuId, 'chest_bronze');
  assert.equal(mintArgs.orderId, ord.orderId);
  assert.equal(mintArgs.userId, '8001');
  assert.equal(mintArgs.roundId, 5);
  assert.equal(mintArgs.inFirst6h, true);

  await presale.processPayouts(8021, payoutOpts);
  assert.equal(mintCalls, 1);
  // Direct replay of the same confirmed payout must not duplicate the mint either.
  await presale._markConfirmed(
    { kind: 'A9', payoutId: `a9:${ord.orderId}`, orderId: ord.orderId, inboundTxHash: ord.inboundTxHash },
    'tx_qc_out_1',
    8022,
  );
  assert.equal(mintCalls, 1);
});

await test('card_verified opt-in gate: unverified referee is marked card_verified=0 and gets no off-chain referral A9; verified referee credits normally', async () => {
  let cardVerified = false;
  const qceMock = {
    isWalletCardVerifiedForRound: async () => ({ verified: cardVerified }),
  };
  const promo = new PromoHotWalletEngine({ hotWalletAddress: HOT_WALLET });
  const presale = new PresaleHotWalletEngine({
    hotWalletAddress: HOT_WALLET,
    open: true,
    promoEngine: promo,
    questCardEngine: qceMock,
    enforceCardVerified: true,
    getCurrentRoundMeta: () => ({ roundId: 5, inFirst6h: false }),
  });
  const completePaidOrder = async (orderIdx, tgUserId) => {
    const ord = await presale.createOrderIntent(W_BUYER1, null, 9000 + orderIdx, {
      skuId: 'chest_bronze', openMode: 'INSTANT', tgUserId, referrerId: W_BUYER2,
    });
    await presale.ingestInbound(
      {
        txHash: `tx_gate_in_${orderIdx}`,
        finality: 'finalized',
        to: HOT_WALLET,
        from: W_BUYER1,
        valueNano: ord.payTonNano,
        memo: ord.memo,
      },
      9010 + orderIdx,
    );
    await presale.queueConfirmedPayouts(9015 + orderIdx);
    await presale.processPayouts(9020 + orderIdx, {
      a9Broadcaster: async () => ({ txHash: `tx_gate_out_${orderIdx}` }),
      verifier: async () => ({ state: 'CONFIRMED', txHash: `tx_gate_out_${orderIdx}` }),
    });
    return ord;
  };

  const skippedOrder = await completePaidOrder(1, '9001');
  const skipped = await presale.processReferralCredits(9050);
  assert.equal(skipped.cardUnverified, 1);
  assert.equal(skipped.credited, 0);
  assert.equal((await presale.getReferralCredit(skippedOrder.orderId)).status, 'SKIPPED_CARD_UNVERIFIED');
  assert.equal((await promo.getBalance(W_BUYER2)).claimableRaw, '0');

  cardVerified = true;
  const creditedOrder = await completePaidOrder(2, '9002');
  const credited = await presale.processReferralCredits(9060);
  assert.equal(credited.credited, 1);
  assert.equal((await presale.getReferralCredit(creditedOrder.orderId)).status, 'CREDITED');
  assert.equal((await promo.getBalance(W_BUYER2)).claimableRaw, String(90n * A9_RAW));
});

console.log(`All ${passed} A9 Quest Cards & Secondary Market tests passed.`);
