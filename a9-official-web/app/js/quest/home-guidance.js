const A9_SCALE = 1_000_000_000n;
const MIN_STAKE_RAW = 100n * A9_SCALE;

function L(zh, en) {
  const lang = typeof document !== 'undefined' ? document.documentElement?.lang : 'zh-CN';
  return /^zh(?:-|$)/i.test(String(lang || '')) ? zh : en;
}

export function getUsableQuestCards(mine, { remainingSlots = 3, newbieUsedInRound = 0 } = {}) {
  const cap = Math.max(0, Math.min(3, Number(remainingSlots) || 0));
  if (cap === 0) return [];
  const cards = Array.isArray(mine?.cards) ? mine.cards : [];
  return cards.filter((card) => {
    if (String(card?.status || '').toUpperCase() !== 'OWNED') return false;
    if (String(card?.sourceKind || '').toUpperCase() === 'NEWBIE_FREE' && newbieUsedInRound > 0) return false;
    return /^\d+$/.test(String(card?.faceValueRaw ?? '')) && BigInt(card.faceValueRaw) > 0n;
  });
}

export function chooseQuestCardsForStake(cards, { remainingSlots = 3, newbieUsedInRound = 0, balanceRaw = null } = {}) {
  const cap = Math.max(0, Math.min(3, Number(remainingSlots) || 0));
  let balance = null;
  try {
    if (balanceRaw !== null && balanceRaw !== undefined && /^\d+$/.test(String(balanceRaw))) balance = BigInt(balanceRaw);
  } catch (_) {}
  const sorted = (Array.isArray(cards) ? cards : [])
    .filter((card) => String(card?.status || '').toUpperCase() === 'OWNED' && /^\d+$/.test(String(card?.faceValueRaw ?? '')))
    .sort((a, b) => {
      const av = BigInt(a.faceValueRaw);
      const bv = BigInt(b.faceValueRaw);
      return av === bv ? String(a.cardId || '').localeCompare(String(b.cardId || '')) : av > bv ? -1 : 1;
    });
  const selected = [];
  let total = 0n;
  let newbieSelected = Math.max(0, Number(newbieUsedInRound) || 0);
  for (const card of sorted) {
    if (selected.length >= cap) break;
    const isNewbie = String(card.sourceKind || '').toUpperCase() === 'NEWBIE_FREE';
    if (isNewbie && newbieSelected > 0) continue;
    const amount = BigInt(card.faceValueRaw);
    if (balance !== null && total + amount > balance) continue;
    selected.push(card);
    total += amount;
    if (isNewbie) newbieSelected += 1;
  }
  return selected;
}

export function chooseQuestCardForPreset(cards, amountA9, { newbieUsedInRound = 0, balanceRaw = null } = {}) {
  const target = BigInt(amountA9) * A9_SCALE;
  if (balanceRaw !== null && balanceRaw !== undefined && /^\d+$/.test(String(balanceRaw)) && target > BigInt(balanceRaw)) return null;
  return (Array.isArray(cards) ? cards : []).find((card) => {
    if (String(card?.status || '').toUpperCase() !== 'OWNED' || String(card?.faceValueRaw || '') !== target.toString()) return false;
    return String(card?.sourceKind || '').toUpperCase() !== 'NEWBIE_FREE' || newbieUsedInRound === 0;
  }) || null;
}

export function shouldShowStarterChestGuide({ connected = false, balanceRaw = null, cardsKnown = false, usableCardCount = null } = {}) {
  if (!connected) return false;
  const hasKnownLowBalance = /^\d+$/.test(String(balanceRaw ?? '')) && BigInt(balanceRaw) < MIN_STAKE_RAW;
  const hasKnownNoCards = cardsKnown && Number.isSafeInteger(usableCardCount) && usableCardCount === 0;
  return hasKnownLowBalance || hasKnownNoCards;
}

export function deriveQuestHomeAction({
  stage = 'unknown',
  connected = false,
  claimable = false,
  balanceRaw = null,
  cardsReady = false,
  usableCardCount = null,
  fundsEnabled = false,
  participated = false,
} = {}) {
  if (claimable) return { kind: 'claim', label: L('一键领取已解锁收益', 'Claim unlocked rewards') };
  if (participated) return { kind: 'participated', label: L('本轮已参与 · 每轮限一次', 'Already entered · Once per round') };
  if (stage !== 'stake') return { kind: 'stage' };
  if (!connected) return { kind: 'connect', label: L('一键连接钱包开始', 'Connect wallet to start') };
  if (!cardsReady || balanceRaw === null || usableCardCount === null) {
    return { kind: 'loading', label: L('正在核对钱包与冲关卡', 'Checking wallet and Quest Cards') };
  }
  let balance;
  try {
    if (!/^\d+$/.test(String(balanceRaw))) return { kind: 'loading', label: L('余额待核验', 'Balance pending verification') };
    balance = BigInt(balanceRaw);
  } catch (_) {
    return { kind: 'loading', label: L('余额待核验', 'Balance pending verification') };
  }
  if (balance < MIN_STAKE_RAW || usableCardCount < 1) {
    return { kind: 'starter_chest', label: L('0.99 GRAM 领新人体验箱（含 A9 + 冲关卡）', 'Get a starter chest for 0.99 GRAM (A9 + Quest Cards)') };
  }
  return fundsEnabled
    ? { kind: 'stake', label: L('一键插卡锁仓冲关', 'Select cards and lock A9') }
    : { kind: 'readonly', label: L('一键插卡锁仓冲关', 'Select cards and lock A9'), note: L('当前只读 · 查看账单', 'Read-only · Preview bill') };
}

export function formatRawA9(raw) {
  if (!/^\d+$/.test(String(raw ?? ''))) return null;
  const amount = BigInt(raw);
  const whole = amount / A9_SCALE;
  const fraction = (amount % A9_SCALE).toString().padStart(9, '0').replace(/0+$/, '');
  return `${whole.toLocaleString('en-US')}${fraction ? `.${fraction}` : ''} A9`;
}

export function formatRoundBudgetPresentation(round, { isDemo = false } = {}) {
  const raw = String(round?.rewardBudgetRaw ?? '');
  if (!/^\d+$/.test(raw)) return null;
  if (!isDemo && (round?.source !== 'api' || round?.stale === true || round?.detailStale === true)) return null;
  return {
    label: L(isDemo ? '演示奖池预算' : '本轮链上奖池预算', isDemo ? 'Demo pool budget' : 'On-chain round pool budget'),
    amount: formatRawA9(raw),
  };
}

export function buildTickerMessages({ feed = [], round = {}, isDemo = false } = {}) {
  const messages = [];
  const hasTrustedRound = isDemo || (round?.source === 'api' && round?.stale !== true && round?.detailStale !== true);
  if (hasTrustedRound && Number.isSafeInteger(Number(round.currentRound)) && Number(round.currentRound) > 0) {
    const qualified = Number.isSafeInteger(round.qualifiedCandles) && round.qualifiedCandles >= 0
      ? `${round.qualifiedCandles}/12`
      : null;
    if (qualified) messages.push(L(`第 ${round.currentRound} 轮 · 当前 ${qualified} 段达标`, `Round ${round.currentRound} · ${qualified} periods met`));
  }
  for (const item of Array.isArray(feed) ? feed : []) {
    const amount = formatRawA9(item?.totalA9Raw);
    const label = L(item?.labelZh || '', item?.labelEn || '');
    if (!amount || !label || !item?.chestId) continue;
    const actor = String(item.actor || '').trim();
    messages.push(actor
      ? L(`${actor} 开出${label} · 实到 ${amount}`, `${actor} opened ${label} · received ${amount}`)
      : L(`开出${label} · 实到 ${amount}`, `Opened ${label} · received ${amount}`));
  }
  return messages;
}
