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
    const promoIntentCalls = fetchCalls.filter((c) => c.url.includes('/api/promo/claim'));
    console.log(JSON.stringify({ code, sendTxCalls: sdkCalls.sendTransaction, promoIntentCalls: promoIntentCalls.length }));
  `);
  assert.equal(out.code, 'PROMO_A9_RETIRED');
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
  assert.equal(out.guideHasLegacy11to1, true);
  assert.equal(out.guideRemovedPromoFeeRow, true);
  for (const p of out.matched) {
    assert.notEqual(p, '/404', `legacy route must not resolve to /404, got ${out.matched.join(', ')}`);
  }
});
