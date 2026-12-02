import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTickerMessages,
  chooseQuestCardForPreset,
  chooseQuestCardsForStake,
  deriveQuestHomeAction,
  formatRoundBudgetPresentation,
  formatRawA9,
  getUsableQuestCards,
  shouldShowStarterChestGuide,
} from './quest/home-guidance.js';

const A9 = 1_000_000_000n;

test('automatic card choice prefers the largest affordable cards and respects the one-newbie-card limit', () => {
  const cards = [
    { cardId: 'free-t1', tier: 'T1', status: 'OWNED', sourceKind: 'NEWBIE_FREE', faceValueRaw: String(100n * A9), tradable: false },
    { cardId: 'bound-t2', tier: 'T2', status: 'OWNED', sourceKind: 'FUSION', faceValueRaw: String(1_000n * A9), tradable: false },
    { cardId: 't3', tier: 'T3', status: 'OWNED', sourceKind: 'CHEST', faceValueRaw: String(10_000n * A9), tradable: true },
    { cardId: 'locked-t4', tier: 'T4', status: 'LOCKED_IN_ROUND', sourceKind: 'CHEST', faceValueRaw: String(100_000n * A9), tradable: true },
  ];

  assert.deepEqual(chooseQuestCardsForStake(cards, { remainingSlots: 3, balanceRaw: String(1_100n * A9) }).map((card) => card.cardId), ['bound-t2', 'free-t1']);
  assert.deepEqual(chooseQuestCardsForStake(cards, { remainingSlots: 3, newbieUsedInRound: 1, balanceRaw: String(1_100n * A9) }).map((card) => card.cardId), ['bound-t2']);
  assert.equal(chooseQuestCardForPreset(cards, 1_000, { balanceRaw: String(1_100n * A9) })?.cardId, 'bound-t2');
  assert.equal(chooseQuestCardForPreset(cards, 10_000, { balanceRaw: String(1_100n * A9) }), null);
  assert.deepEqual(getUsableQuestCards({ cards }, { remainingSlots: 2 }).map((card) => card.cardId), ['free-t1', 'bound-t2', 't3']);
});

test('home action follows wallet, balance, card, funding, and claim state', () => {
  assert.equal(deriveQuestHomeAction({ stage: 'stake' }).kind, 'connect');
  assert.equal(deriveQuestHomeAction({ stage: 'stake', connected: true, balanceRaw: String(99n * A9), cardsReady: true, usableCardCount: 1 }).kind, 'starter_chest');
  assert.equal(deriveQuestHomeAction({ stage: 'stake', connected: true, balanceRaw: String(100n * A9), cardsReady: true, usableCardCount: 0 }).kind, 'starter_chest');
  assert.equal(deriveQuestHomeAction({ stage: 'stake', connected: true, balanceRaw: String(100n * A9), cardsReady: true, usableCardCount: 1, fundsEnabled: true }).kind, 'stake');
  assert.equal(deriveQuestHomeAction({ stage: 'stake', connected: true, balanceRaw: String(100n * A9), cardsReady: true, usableCardCount: 1, fundsEnabled: false }).kind, 'readonly');
  assert.equal(deriveQuestHomeAction({ stage: 'passed', claimable: true }).kind, 'claim');
  assert.equal(deriveQuestHomeAction({ stage: 'stake', connected: true }).kind, 'loading');
});

test('starter chest guide appears only for a connected wallet with known low A9 or no usable cards', () => {
  assert.equal(shouldShowStarterChestGuide({ connected: false, balanceRaw: '0', cardsKnown: true, usableCardCount: 0 }), false);
  assert.equal(shouldShowStarterChestGuide({ connected: true, balanceRaw: String(99n * A9), cardsKnown: true, usableCardCount: 1 }), true);
  assert.equal(shouldShowStarterChestGuide({ connected: true, balanceRaw: String(100n * A9), cardsKnown: true, usableCardCount: 0 }), true);
  assert.equal(shouldShowStarterChestGuide({ connected: true, balanceRaw: String(100n * A9), cardsKnown: true, usableCardCount: 1 }), false);
  assert.equal(shouldShowStarterChestGuide({ connected: true, balanceRaw: null, cardsKnown: false, usableCardCount: null }), false);
});

test('a previous round entry takes priority over buying cards or staking again', () => {
  for (const balanceRaw of ['0', '100000000000']) {
    assert.equal(deriveQuestHomeAction({ stage: 'stake', connected: true, participated: true,
      balanceRaw, cardsReady: true, usableCardCount: 0, fundsEnabled: true }).kind, 'participated');
  }
  assert.equal(deriveQuestHomeAction({ stage: 'passed', participated: true, claimable: true }).kind, 'claim');
});

test('round and chest ticker only formats supplied sandbox or verified data without shortening amounts', () => {
  assert.deepEqual(buildTickerMessages({ round: { source: 'api', currentRound: 2, qualifiedCandles: 8 } }), ['第 2 轮 · 当前 8/12 段达标']);
  assert.deepEqual(buildTickerMessages({ round: { source: 'cache', currentRound: 2, qualifiedCandles: 8 } }), []);
  const feed = buildTickerMessages({ feed: [{ chestId: 'c1', actor: 'EQ…1234', labelZh: '青铜宝箱', labelEn: 'Bronze Chest', totalA9Raw: String(700_000_000n * A9) }] });
  assert.equal(feed[0], 'EQ…1234 开出青铜宝箱 · 实到 700,000,000 A9');
  assert.equal(formatRawA9(String(700_000_000n * A9)), '700,000,000 A9');
  assert.ok([...feed, ...buildTickerMessages({ round: { source: 'demo', currentRound: 1, qualifiedCandles: null }, isDemo: true })].every((text) => !/\p{Extended_Pictographic}/u.test(text)));
});

test('home budget labels sandbox data and hides unverified live values', () => {
  assert.deepEqual(formatRoundBudgetPresentation({ rewardBudgetRaw: String(700_000_000n * A9), source: 'demo' }, { isDemo: true }), {
    label: '演示奖池预算',
    amount: '700,000,000 A9',
  });
  assert.deepEqual(formatRoundBudgetPresentation({ rewardBudgetRaw: String(700_000_000n * A9), source: 'api' }), {
    label: '本轮链上奖池预算',
    amount: '700,000,000 A9',
  });
  assert.equal(formatRoundBudgetPresentation({ rewardBudgetRaw: String(700_000_000n * A9), source: 'cache' }), null);
  assert.equal(formatRoundBudgetPresentation({ rewardBudgetRaw: String(700_000_000n * A9), source: 'api', detailStale: true }), null);
  assert.equal(formatRoundBudgetPresentation({ rewardBudgetRaw: null, source: 'api' }), null);
});
