import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';

// Register the tier-stepper control used by the real picker in the small DOM harness.
export async function attachStakeCard(makeEl, store, tier, amountA9) {
  const card = {
    cardId: 'fixture-' + tier,
    tier,
    status: 'OWNED',
    tradable: true,
    sourceKind: 'CHEST',
    fusable: true,
    faceValueRaw: String(BigInt(amountA9) * 1_000_000_000n),
  };
  store.state.round.protocolConfig.questCards = { stakeEnabled: true };
  const walletKey = store.state.user.address || '0:' + '11'.repeat(32);
  const { setWalletSession } = await import('../js/data.js');
  setWalletSession({ walletKey, walletAddress: walletKey, network: '-3' });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => String(url).includes('/api/cards/mine')
    ? Promise.resolve(Response.json({ ok: true, data: { cards: [card] }, ts: Date.now() }))
    : String(url).endsWith('/api/me')
      ? Promise.resolve(Response.json({ ok: true, data: { walletKey, walletAddress: walletKey, network: '-3' } }))
      : previousFetch(url, options);
  const groupKey = `${tier}|TRADABLE|OWNED`;
  const minusBtn = makeEl('', { dataset: { qcStepMinus: groupKey } });
  const plusBtn = makeEl('', { dataset: { qcStepPlus: groupKey } });
  const host = makeEl('qc-stake-slots-host', {
    querySelectorAll: (selector) => ({ '[data-qc-step-plus]': [plusBtn], '[data-qc-step-minus]': [minusBtn] })[selector] || [],
  });
  return async () => {
    await nextTurn();
    if (host.innerHTML.includes('qc-stepper-row is-selected')) minusBtn.onclick();
    assert.match(host.innerHTML, /可选 1 张/);
    plusBtn.onclick();
    assert.match(host.innerHTML, /class="qc-stepper-row is-selected"/);
    // 选卡完成后进入第二步核对账单；真实浏览器由「下一步」按钮触发，同一入口。
    const nextBtn = document.getElementById('q-stake-next');
    if (nextBtn && typeof nextBtn.onclick === 'function') nextBtn.onclick();
  };
}
