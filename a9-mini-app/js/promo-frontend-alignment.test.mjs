import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const JS_DIR = dirname(fileURLToPath(import.meta.url));
const JS_URL = pathToFileURL(JS_DIR).href.replace(/\/+$/, '');

function runAlignScenario(opts, scriptBody) {
  const fullLang = opts.lang === 'en' ? 'en-US' : 'zh-CN';
  const mode = opts.mode || 'live';
  const runner = `
    const storageMap = new Map([['a9_ui_prefs_v1', JSON.stringify({ settings: { language: ${JSON.stringify(fullLang)} } })]]);
    const sdkCalls = { sendTransaction: 0 };
    const fetchCalls = [];
    const appended = [];
    const makeEl = () => ({
      id: '',
      className: '',
      dataset: {},
      style: { setProperty() {} },
      disabled: false,
      isConnected: true,
      _html: '',
      get innerHTML() { return this._html; },
      set innerHTML(v) { this._html = String(v); },
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      setAttribute() {},
      getAttribute() { return null; },
      removeAttribute() {},
      addEventListener() {},
      removeEventListener() {},
      focus() {},
      remove() {},
      appendChild() {},
      querySelector(sel) { return sel === '#btn-wallet-pill' ? makeEl() : null; },
      querySelectorAll() { return []; },
    });
    class FakeTonConnectUI {
      constructor() { this.connected = true; this.wallet = { account: { address: '0:' + '11'.repeat(32), chain: '-3' } }; }
      setConnectRequestParameters() {}
      onStatusChange(cb) { cb({ account: { address: '0:' + '11'.repeat(32), chain: '-3' } }); }
      async sendTransaction() { sdkCalls.sendTransaction += 1; return { boc: 'SHOULD_NOT_SEND' }; }
    }
    globalThis.localStorage = {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
    };
    globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    Object.defineProperty(globalThis, 'navigator', { value: { language: ${JSON.stringify(fullLang)} }, configurable: true });
    globalThis.window = {
      __A9_CONFIG__: ${JSON.stringify(opts.injectedConfig || { mode, network: 'testnet', apiBase: 'https://api.example.invalid', liveFundsEnabled: true, allowedLiveActions: ['presale', 'promo'] })},
      TON_CONNECT_UI: { TonConnectUI: FakeTonConnectUI },
      Telegram: { WebApp: { initData: 'user=%7B%22id%22%3A123%7D', initDataUnsafe: { user: { id: 123 } } } },
      location: { href: 'https://app.example.invalid/?mode=' + ${JSON.stringify(mode)}, origin: 'https://app.example.invalid', search: '?mode=' + ${JSON.stringify(mode)}, hash: '#/rewards' },
      matchMedia: () => ({ matches: true }),
      scrollTo() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
    };
    globalThis.requestAnimationFrame = () => 0;
    globalThis.setInterval = () => 0;
    globalThis.document = {
      documentElement: { dataset: { theme: 'light' }, lang: ${JSON.stringify(fullLang)} },
      body: {
        dataset: {},
        classList: { add() {}, remove() {}, toggle() {} },
        appendChild(el) { appended.push(el); },
      },
      activeElement: null,
      addEventListener() {},
      removeEventListener() {},
      createElement: () => makeEl(),
      getElementById: (id) => (id === 'sim-drawer' ? null : makeEl()),
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    globalThis.fetch = async (url, init = {}) => {
      fetchCalls.push({ url: String(url), method: init.method || 'GET' });
      return { ok: true, status: 200, async json() { return { ok: true, data: {} }; } };
    };
    const JS_URL = ${JSON.stringify(JS_URL)};
    const makeRoot = () => makeEl();
    ${scriptBody}
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', runner], { encoding: 'utf8' });
  return JSON.parse(out.trim().split('\n').at(-1));
}

test('Assertion 1: 退役的推广入口绝不建单，签名层 sendV15PromoFee 绝不唤起钱包签名', () => {
  const out = runAlignScenario({ mode: 'live', lang: 'zh' }, `
    const { store } = await import(JS_URL + '/store.js');
    const { tonConnect } = await import(JS_URL + '/tonconnect.js');
    const { requestPromoClaimIntent, activatePredictionReward } = await import(JS_URL + '/data.js');
    store.update((s) => {
      s.round.protocolConfig = { network: 'testnet' };
      s.user.connected = true;
      s.user.address = '0:' + '11'.repeat(32);
      s.user.walletChain = '-3';
      s.user.walletVerified = true;
      s.user.walletVerificationState = 'fresh_proof';
    });
    tonConnect.init();
    let code = null;
    try {
      await tonConnect.sendV15PromoFee({
        claimId: 'claim_legacy_01',
        payTo: '0:' + '55'.repeat(32),
        feeRequiredNano: '60000000',
        memo: 'claim:claim_legacy_01',
      });
    } catch (e) {
      code = e?.code || null;
    }
    const legacyCalls = await Promise.allSettled([
      requestPromoClaimIntent(store.state.user.address),
      activatePredictionReward('123', store.state.user.address),
    ]);
    const writes = fetchCalls.filter((c) => c.method === 'POST' && (c.url.includes('/api/promo/') || c.url.includes('/api/prediction/')));
    console.log(JSON.stringify({ code, legacyCodes: legacyCalls.map((c) => c.reason?.code), sendTxCalls: sdkCalls.sendTransaction, promoIntentCalls: writes.length }));
  `);
  assert.equal(out.code, 'PROMO_A9_RETIRED');
  assert.deepEqual(out.legacyCodes, ['PROMO_A9_RETIRED', 'PROMO_A9_RETIRED']);
  assert.equal(out.sendTxCalls, 0);
  assert.equal(out.promoIntentCalls, 0);
});

test('Assertion 2: 历史推广余额接口失败时，金库、奖励页、个人页与广场页的轮次链上可领仍独立正常展示', () => {
  const out = runAlignScenario({ mode: 'live', lang: 'zh' }, `
    const wallet = '0:' + '11'.repeat(32);
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/promo/balance')) {
        return { ok: false, status: 503, async json() { return { ok: false, error: { code: 'PROMO_HOT_WALLET_RETIRED', message: 'promo retired' } }; } };
      }
      if (u.includes('/api/user/')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ok: true,
              data: {
                walletAddress: wallet,
                balanceAvailable: true,
                a9BalanceRaw: '2500000000000',
                ticketsAvailable: true,
                claimableRaw: '1250000000000',
                lockedRaw: '500000000000',
                tickets: [{
                  ticketAddress: 'EQ_TICKET_ROUND_7',
                  roundId: 7,
                  roundState: 'SUCCEEDED',
                  amountRaw: '1000000000000',
                  claimablePrincipalRaw: '1000000000000',
                  claimableRewardRaw: '250000000000',
                  claimableTotalRaw: '1250000000000',
                  lockedRemainingRaw: '500000000000',
                  canClaim: true,
                  canInstantCashout: true,
                  pending: false,
                }],
              },
            };
          },
        };
      }
      return { ok: true, status: 200, async json() { return { ok: true, data: {} }; } };
    };

    const { store } = await import(JS_URL + '/store.js');
    store.update((s) => {
      s.user.connected = true;
      s.user.address = wallet;
      s.round.currentRound = 7;
      s.round.rawState = 'SUCCEEDED';
    });

    const { renderMyRewardsPage } = await import(JS_URL + '/pages/rewards.js');
    const { renderProfileHome } = await import(JS_URL + '/pages/profile.js');
    const { renderCity } = await import(JS_URL + '/pages/plaza.js');

    const rewardsRoot = makeRoot();
    renderMyRewardsPage(rewardsRoot);
    const profileRoot = makeRoot();
    renderProfileHome(profileRoot, () => {});
    const plazaRoot = makeRoot();
    const plazaClaimEl = { textContent: '', classList: { toggle() {} } };
    const plazaLockedEl = { textContent: '' };
    plazaRoot.querySelector = (sel) => {
      if (sel === '#plaza-status-claimable') return plazaClaimEl;
      if (sel === '#plaza-status-locked') return plazaLockedEl;
      return null;
    };
    renderCity(plazaRoot, () => {});

    await new Promise((r) => setTimeout(r, 60));
    console.log(JSON.stringify({
      rewardsHasClaimable: rewardsRoot.innerHTML.includes('1,250 A9'),
      rewardsClaimBtnEnabled: /data-claim-record="EQ_TICKET_ROUND_7"[^>]*>/.test(rewardsRoot.innerHTML) && !/data-claim-record="EQ_TICKET_ROUND_7"[^>]*disabled/.test(rewardsRoot.innerHTML),
      profileHasRoundClaimable: profileRoot.innerHTML.includes('id="profile-round-claimable">1,250 A9'),
      profileHasNoError: !profileRoot.innerHTML.includes('部分资产数据读取失败'),
      plazaClaimText: plazaClaimEl.textContent,
    }));
  `);
  assert.equal(out.rewardsHasClaimable, true);
  assert.equal(out.rewardsClaimBtnEnabled, true);
  assert.equal(out.profileHasRoundClaimable, true);
  assert.equal(out.profileHasNoError, true);
  assert.equal(out.plazaClaimText, '1,250 A9');
});

test('Assertion 3: 中英文分享文案与开箱回执均展示实际卡档和张数（如 2×T1）', () => {
  for (const lang of ['zh', 'en']) {
    const out = runAlignScenario({ mode: 'live', lang }, `
      const { buildShareAngles } = await import(JS_URL + '/share.js');
      const { showFreeChestReward } = await import(JS_URL + '/quest/chest-view.js');

      const receipt = {
        chest: { chestId: 'ch_starter_1', tier: 'bronze', status: 'OPENED' },
        destination: 'QUEST_CARDS',
        issuedCards: [{ tier: 'T1', count: 2, tradable: false }],
      };
      const angles = buildShareAngles('chest', 'ch_starter_1', {
        label: ${JSON.stringify(lang === 'zh' ? '青铜新手箱' : 'Starter Bronze Chest')},
        source: 'STARTER_FREE',
        receipt,
      });
      showFreeChestReward(receipt);
      const theaterHtml = appended[appended.length - 1]?.innerHTML || '';
      console.log(JSON.stringify({
        giftText: angles.find((a) => a.key === 'gift')?.text || '',
        dataText: angles.find((a) => a.key === 'data')?.text || '',
        theaterHtml,
      }));
    `);
    assert.ok(out.giftText.includes('2×T1'), `[${lang}] share gift text must include 2×T1, got: ${out.giftText}`);
    assert.ok(out.dataText.includes('2×T1'), `[${lang}] share data text must include 2×T1, got: ${out.dataText}`);
    assert.ok(!out.dataText.includes('200 A9'), `[${lang}] share data text must not mention legacy 200 A9`);
    assert.ok(out.theaterHtml.includes('2×T1'), `[${lang}] chest opening receipt theater must include 2×T1`);
  }
});

test('Shared fusion recipes & legacy routes compatibility (#/claim, #/rewards, #/warmup, #/risk/audit, #/team/invite, #/market)', () => {
  const out = runAlignScenario({ mode: 'live', lang: 'zh' }, `
    const { store } = await import(JS_URL + '/store.js');
    const { resolveQuestCardFusionRecipes } = await import(JS_URL + '/quest/quest-cards-ui.js');
    const { renderUserGuide } = await import(JS_URL + '/pages/user-guide.js');
    const { matchRoute } = await import(JS_URL + '/router.js');

    store.update((s) => {
      s.round.protocolConfig = {
        questCards: {
          fusionRecipes: {
            T1: { fromTier: 'T1', toTier: 'T2', inputCount: 10, feeA9Raw: '5000000000' },
            T2: { fromTier: 'T2', toTier: 'T3', inputCount: 15, feeA9Raw: '20000000000' },
            T3: { fromTier: 'T3', toTier: 'T4', inputCount: 20, feeA9Raw: '200000000000' },
            T4: { fromTier: 'T4', toTier: 'T5', inputCount: 25, feeA9Raw: '1000000000000' },
          },
        },
      };
    });

    const recipes = resolveQuestCardFusionRecipes();
    const guideRoot = makeRoot();
    renderUserGuide(guideRoot);

    const legacyRoutes = ['#/claim', '#/rewards', '#/warmup', '#/risk/audit', '#/team/invite', '#/market', '#/internal/market', '#/market?tab=fuse'];
    const matched = legacyRoutes.map((h) => matchRoute(h).route.path);

    console.log(JSON.stringify({
      recipeCounts: recipes.map((r) => r.inputCount),
      recipeFees: recipes.map((r) => r.feeA9Text),
      guideHasFusion: guideRoot.innerHTML.includes('id="guide-quest-card-fusion"'),
      guideHasBoundT2Rule: guideRoot.innerHTML.includes('1,000 A9') && guideRoot.innerHTML.includes('不占免费槽'),
      guideHasLegacy11to1: guideRoot.innerHTML.includes('11 合 1'),
      guideRemovedPromoFeeRow: !guideRoot.innerHTML.includes('<dt>推广领币</dt>'),
      matched,
    }));
  `);
  assert.deepEqual(out.recipeCounts, [10, 15, 20, 25]);
  assert.deepEqual(out.recipeFees, ['5', '20', '200', '1,000']);
  assert.equal(out.guideHasFusion, true);
  assert.equal(out.guideHasBoundT2Rule, true);
  assert.equal(out.guideHasLegacy11to1, false);
  assert.equal(out.guideRemovedPromoFeeRow, true);
  for (const p of out.matched) {
    assert.notEqual(p, '/404', `legacy route must not resolve to /404, got ${out.matched.join(', ')}`);
  }
});

test('airdrop views use the issued card data and preserve exact legacy amounts', () => {
  const out = runAlignScenario({ mode: 'live', lang: 'zh' }, `
    const items = [
      { roundId: 4, prizeRaw: '0', status: 'CREDITED', rewardMode: 'QUEST_CARDS', cards: [{ tier: 'T3', count: 2 }] },
      { roundId: 3, prizeRaw: '0', status: 'PENDING_BIND', rewardMode: 'QUEST_CARDS', cards: [{ tier: 'T1', count: 2 }] },
      { roundId: 2, prizeRaw: '1234500000', status: 'CREDITED' },
      { roundId: 1, status: 'UNKNOWN' },
    ];
    globalThis.fetch = async (url) => ({
      ok: true, status: 200, async json() {
        return { ok: true, data: String(url).includes('/api/v17/airdrop/draws') ? { items } : {} };
      },
    });
    const { renderTeamView } = await import(JS_URL + '/quest/team-view.js');
    const { renderAirdropDrawsCard } = await import(JS_URL + '/pages/round_stages.js');
    const root = makeRoot();
    renderTeamView(root, () => {});
    await new Promise((r) => setTimeout(r, 40));
    console.log(JSON.stringify([root.innerHTML, renderAirdropDrawsCard({ items })]));
  `);
  for (const html of out) {
    assert.match(html, /2×T3/);
    assert.match(html, /2×T1 · 绑定钱包后可认领/);
    assert.match(html, /1\.2345 A9/);
  }
});

test('invalid live fusion recipes stop new fusion while earlier payments can still be verified', () => {
  const out = runAlignScenario({ mode: 'live', lang: 'zh' }, `
    const { store } = await import(JS_URL + '/store.js');
    const { renderUserGuide } = await import(JS_URL + '/pages/user-guide.js');
    const { resolveQuestCardFusionRecipes, mountQuestCardFusionPanel } = await import(JS_URL + '/quest/quest-cards-ui.js');
    const { setWalletSession } = await import(JS_URL + '/data.js');
    setWalletSession({ walletKey: '0:' + '11'.repeat(32), network: 'testnet' });
    const configs = [
      null, { toTier: 'T6', inputCount: 10, feeA9Raw: '5000000000' },
      { toTier: 'T2', inputCount: 1, feeA9Raw: '5000000000' },
      { toTier: 'T2', inputCount: 10, feeA9Raw: '0' },
    ];
    const protocolConfig = (t1) => ({ questCards: { fuseEnabled: true, fusionRecipes: {
      T1: t1,
      T2: { toTier: 'T3', requiredCount: 15, feeA9Raw: '20000000000' },
      T3: { toTier: 'T4', requiredCount: 20, feeA9Raw: '200000000000' },
      T4: { toTier: 'T5', requiredCount: 25, feeA9Raw: '1000000000000' },
    } } });
    store.update((s) => { s.round.protocolConfig = protocolConfig(configs[1]); });
    globalThis.fetch = async (url) => ({
      ok: true, status: 200, async json() {
        return { ok: true, data: String(url).includes('/api/cards/payment-intents')
          ? { items: [{ intentId: 'earlier-fusion', tier: 'T1', amountRaw: '10000000000' }] } : { cards: [] } };
      },
    });
    const guide = makeRoot();
    const forge = makeRoot();
    renderUserGuide(guide);
    mountQuestCardFusionPanel(forge);
    await new Promise((r) => setTimeout(r, 40));
    console.log(JSON.stringify({
      counts: configs.map((c) => resolveQuestCardFusionRecipes(protocolConfig(c)).length),
      validServer: resolveQuestCardFusionRecipes(protocolConfig({ toTier: 'T2', requiredCount: 12, feeA9Raw: '6250000000' }))[0],
      guide: guide.innerHTML,
      forge: forge.innerHTML,
    }));
  `);
  assert.deepEqual(out.counts, [0, 0, 0, 0]);
  assert.equal(out.validServer.inputCount, 12);
  assert.equal(out.validServer.feeA9Text, '6.25');
  assert.match(out.guide, /合成配方暂不可用/);
  assert.match(out.forge, /合成配方暂不可用/);
  assert.doesNotMatch(out.forge, /data-qc-fuse=/);
  assert.match(out.forge, /data-qc-paid-reverify="earlier-fusion"/);
});

for (const scenario of ['matching', 'unrelated', 'unconfirmed']) {
  test(`P0-1: fusion paid reverify runtime callback handles ${scenario} pending transaction`, () => {
    const out = runAlignScenario({ mode: 'live', lang: 'zh', injectedConfig: {
      mode: 'live', network: 'testnet', apiBase: 'https://api.example.invalid', liveFundsEnabled: false,
    } }, `
      const { store } = await import(JS_URL + '/store.js');
      const { pendingTxManager } = await import(JS_URL + '/tx-ux.js');
      const { mountQuestCardFusionPanel } = await import(JS_URL + '/quest/quest-cards-ui.js');
      const { setWalletSession } = await import(JS_URL + '/data.js');
      setWalletSession({ walletKey: '0:' + '11'.repeat(32), network: 'testnet' });
      store.update((s) => {
        s.user.connected = true;
        s.user.address = '0:' + '11'.repeat(32);
        s.user.walletVerified = true;
        s.user.walletVerificationState = 'fresh_proof';
      });
      const scenario = ${JSON.stringify(scenario)};
      const toasts = [];
      const originalGetById = document.getElementById;
      document.getElementById = (id) => id === 'toast-container'
        ? { appendChild: (el) => toasts.push({ html: el.innerHTML, type: el.className }) }
        : originalGetById(id);
      globalThis.fetch = async (url, init = {}) => {
        const path = new URL(String(url)).pathname;
        fetchCalls.push({ path, method: init.method || 'GET' });
        const confirming = path === '/api/cards/payment-intents/earlier-fusion/confirm';
        if (confirming && scenario === 'unconfirmed') {
          return { ok: false, status: 409, async json() {
            return { ok: false, error: { code: 'ONCHAIN_TX_PENDING', message: 'payment still pending' } };
          }};
        }
        return { ok: true, status: 200, async json() { return { ok: true, data:
          confirming ? { status: 'CONFIRMED' }
          : path === '/api/cards/payment-intents' ? { items: [{ intentId: 'earlier-fusion', tier: 'T1', amountRaw: '5000000000' }] }
          : { cards: [] }
        }; }};
      };
      pendingTxManager.start({ kind: 'fusion', refId: scenario === 'unrelated' ? 'another-order' : 'earlier-fusion' });
      const forge = makeRoot();
      const button = { dataset: { qcPaidReverify: 'earlier-fusion' } };
      forge.querySelectorAll = (sel) => sel === '[data-qc-paid-reverify]' && forge.innerHTML.includes('data-qc-paid-reverify="earlier-fusion"') ? [button] : [];
      mountQuestCardFusionPanel(forge);
      for (let i = 0; i < 20 && typeof button.onclick !== 'function'; i += 1) await new Promise(setImmediate);
      if (typeof button.onclick !== 'function') throw new Error('paid reverify callback was not mounted');
      await button.onclick();
      console.log(JSON.stringify({ active: pendingTxManager.getActive()?.refId || null, toasts, calls: fetchCalls, signatures: sdkCalls.sendTransaction }));
    `);
    assert.deepEqual(out.calls.filter((c) => c.method === 'POST'), [{
      path: '/api/cards/payment-intents/earlier-fusion/confirm', method: 'POST',
    }]);
    assert.ok(out.calls.filter((c) => c.path === '/api/cards/mine').length >= 2, 'callback refreshes inventory');
    assert.equal(out.signatures, 0);
    assert.equal(out.active, scenario === 'matching' ? null : scenario === 'unrelated' ? 'another-order' : 'earlier-fusion');
    if (scenario === 'unconfirmed') {
      assert.ok(out.toasts.some((toast) => toast.type === 'toast error' && /payment still pending/.test(toast.html)));
    } else {
      assert.ok(out.toasts.some((toast) => toast.type === 'toast success' && /原单已核验完成/.test(toast.html)));
      assert.ok(!out.toasts.some((toast) => toast.type === 'toast error'), 'no swallowed ReferenceError');
    }
  });
}

test('Vault looks up an authenticated legacy claim by ID without creating an order or signing', () => {
  const out = runAlignScenario({ mode: 'live', lang: 'zh' }, `
    const claimId = 'abcdef123456';
    globalThis.fetch = async (url, init = {}) => {
      const path = new URL(String(url)).pathname;
      fetchCalls.push({ path, method: init.method || 'GET' });
      return { ok: true, status: 200, async json() {
        return { ok: true, data: path === '/api/promo/claim/' + claimId
          ? { claimId, status: 'FEE_CONFIRMED', amountRaw: '2812500000' } : {} };
      }};
    };
    const { store } = await import(JS_URL + '/store.js');
    const { renderVaultView } = await import(JS_URL + '/quest/vault-view.js');
    const { matchRoute } = await import(JS_URL + '/router.js');
    store.update((s) => { s.user.connected = true; s.user.address = '0:' + '11'.repeat(32); });
    const { query } = matchRoute('#/claim?claimId=ABCDEF123456');
    const root = makeRoot();
    renderVaultView(root, () => {}, null, query);
    await new Promise((r) => setTimeout(r, 40));
    console.log(JSON.stringify({
      html: root.innerHTML,
      calls: fetchCalls.filter((c) => c.path.startsWith('/api/promo/') && !c.path.startsWith('/api/promo/balance/')),
      signatures: sdkCalls.sendTransaction,
    }));
  `);
  assert.match(out.html, /手续费已确认 · 待人工核查 · 2\.8125 A9/);
  assert.deepEqual(out.calls, [{ path: '/api/promo/claim/abcdef123456', method: 'GET' }]);
  assert.equal(out.signatures, 0);
});


test('invite details show card rewards and keep the historical promo balance read-only', () => {
  const out = runAlignScenario({ mode: 'live', lang: 'zh' }, `
    const { store } = await import(JS_URL + '/store.js');
    const { renderInviteShare } = await import(JS_URL + '/pages/team.js');
    const wallet = '0:' + '11'.repeat(32);
    store.update((s) => { s.user.connected = true; s.user.address = wallet; });
    globalThis.fetch = async (url, init = {}) => {
      fetchCalls.push({ url: String(url), method: init.method || 'GET' });
      const isPromo = String(url).includes('/api/promo/balance/');
      return { ok: true, status: 200, async json() {
        return { ok: true, data: isPromo ? { claimableRaw: '2812500000', totalClaimedRaw: '1000000000' } : {} };
      }};
    };
    const root = makeRoot();
    const originalQuery = root.querySelector.bind(root);
    root.querySelector = (sel) => ['#btn-dl-poster', '#btn-copy-pitch', '#btn-tg-share'].includes(sel) ? makeRoot() : originalQuery(sel);
    renderInviteShare(root);
    await new Promise((r) => setTimeout(r, 60));
    console.log(JSON.stringify({ html: root.innerHTML, promoReads: fetchCalls.filter((c) => c.url.includes('/api/promo/')) }));
  `);
  assert.match(out.html, /推广返佣发放冲关卡/);
  assert.match(out.html, /href="#\/rewards">去金库查看冲关卡/);
  assert.match(out.html, /历史推广余额（只读）/);
  assert.match(out.html, /2\.8125 A9/);
  assert.doesNotMatch(out.html, /推广可领余额|去金库领取/);
  assert.equal(out.promoReads.length, 1);
  assert.equal(out.promoReads[0].method, 'GET');
});

test('live mall with an unavailable catalog does not promise old A9 bonuses', () => {
  const out = runAlignScenario({ mode: 'live', lang: 'zh' }, `
    const { store } = await import(JS_URL + '/store.js');
    const { renderChestView } = await import(JS_URL + '/quest/chest-view.js');
    store.update((s) => { s.round.chestMall = { skus: [], openEnabled: true }; });
    const root = makeRoot();
    renderChestView(root, () => {});
    await new Promise((r) => setTimeout(r, 40));
    console.log(JSON.stringify(root.innerHTML));
  `);
  assert.match(out, /宝箱暂时无法加载/);
  assert.match(out, /id="q-chest-retry"/);
  assert.doesNotMatch(out, /随机加赠|data-pick-sku=/);
});

test('Demo purchases match the six Worker SKUs and mint cards without changing historical rewards', async () => {
  const { CHEST_MALL_CATALOG } = await import('../../worker/src/chest-engine.mjs');
  const { CHEST_QUEST_CARD_DROPS } = await import('../../worker/src/quest-card-engine.mjs');
  const out = runAlignScenario({ mode: 'demo', lang: 'zh' }, `
    const { store } = await import(JS_URL + '/store.js');
    const { DEMO_CHEST_SKUS, demoBuyChest, demoGetAvailableRaw, demoQuestCardsMine, demoQuestCardMarket } = await import(JS_URL + '/demo-data.js');
    await store.ensureDemoReady();
    const state = store.state;
    state.user.tonBalance = 5000;
    const promoBefore = state.user.promoClaimableA9;
    const pendingBefore = state.prediction.pendingActivationRaw;
    Math.random = () => 0.9999;
    const buys = DEMO_CHEST_SKUS.map((sku) => {
      const before = demoGetAvailableRaw(state.user);
      const receipt = demoBuyChest(state, sku.skuId);
      const cards = demoQuestCardsMine().cards.filter((c) => c.sourceRef === receipt.orderId);
      return {
        skuId: sku.skuId, sku, orderId: receipt.orderId, cards,
        walletDelta: (demoGetAvailableRaw(state.user) - before).toString(),
        receiptCards: receipt.issuedCards,
      };
    });
    state.round.currentRound = 3;
    Math.random = () => 0;
    const legend = Array.from({ length: 4 }, () => demoBuyChest(state, 'chest_legendary'));
    console.log(JSON.stringify({
      buys,
      promoUnchanged: promoBefore === state.user.promoClaimableA9 && pendingBefore === state.prediction.pendingActivationRaw,
      legend: legend.map((r) => r.issuedCards.map((c) => c.tier)),
      t5Remaining: demoQuestCardMarket().supplyCaps.T5.remaining,
    }));
  `);
  assert.equal(out.buys.length, 6);
  assert.equal(new Set(out.buys.map((buy) => buy.orderId)).size, 6);
  for (const buy of out.buys) {
    const spec = CHEST_MALL_CATALOG[buy.skuId];
    assert.equal(buy.sku.totalPayGram, spec.totalPayGram);
    assert.equal(buy.sku.guaranteedCardsZh, spec.guaranteedCardsZh);
    assert.equal(buy.walletDelta, spec.baseA9Raw);
    const expected = CHEST_QUEST_CARD_DROPS[buy.skuId].guaranteed.flatMap(({ tier, count }) => Array(count).fill(tier));
    assert.deepEqual(buy.cards.map((card) => card.tier), expected);
    assert.deepEqual(buy.cards.map((card) => card.cardId), buy.receiptCards.map((card) => card.cardId));
    assert(buy.cards.every((card) => card.tradable && (card.tier !== 'T4' || Number.isInteger(card.serialNo))));
  }
  assert.equal(out.promoUnchanged, true);
  assert.deepEqual(out.legend.map((cards) => cards.filter((tier) => tier === 'T5').length), [1, 1, 1, 0]);
  assert(out.legend.every((cards) => cards.filter((tier) => tier === 'T4').length === 5));
  assert.equal(out.t5Remaining, 0);
});
