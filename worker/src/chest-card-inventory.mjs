import { CHEST_QUEST_CARD_DROPS, QuestCardError, TIER_ORDER } from './quest-card-engine.mjs';

// Reserve every possible bonus as well as guaranteed cards before payment.
// The actual drop remains determined by the order's existing settlement rules.
export function maximumChestCardRequirements(skuId) {
  const spec = CHEST_QUEST_CARD_DROPS[String(skuId || '').trim()];
  if (!spec) throw new QuestCardError('UNKNOWN_SKU', 'unknown chest SKU', 400);
  const counts = Object.fromEntries(TIER_ORDER.map(tier => [tier, 0]));
  for (const item of [...spec.guaranteed, ...spec.bonusDrops]) {
    if (!Object.hasOwn(counts, item.tier) || !Number.isSafeInteger(item.count) || item.count < 1) {
      throw new QuestCardError('INVALID_CHEST_INVENTORY', 'invalid chest card inventory', 503);
    }
    counts[item.tier] += item.count;
  }
  return counts;
}
