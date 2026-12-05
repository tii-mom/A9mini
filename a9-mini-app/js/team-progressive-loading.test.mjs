import test from 'node:test';
import assert from 'node:assert/strict';

const storage = () => ({ getItem: () => null, setItem() {}, removeItem() {} });
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
globalThis.window = {
  location: new URL('https://app.example.invalid/?mode=live#/team'),
  __A9_CONFIG__: { mode: 'live', network: 'testnet', apiBase: 'https://api.example.invalid', liveFundsEnabled: false },
  addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, scrollTo() {},
};
globalThis.document = {
  documentElement: { dataset: { theme: 'light' }, lang: 'zh-CN' },
  body: { dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} },
  addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  createElement: () => ({ style: {}, setAttribute() {}, remove() {}, querySelector: () => null }),
};

const { store } = await import('./store.js');
const { setWalletSession } = await import('./data.js');
const { renderTeamView } = await import('./quest/team-view.js');
const response = data => ({ status: 200, json: async () => ({ ok: true, data, ts: Date.now() }) });
const unavailable = () => ({ status: 503, json: async () => ({ ok: false, error: { code: 'UNAVAILABLE' } }) });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const root = () => ({ isConnected: true, innerHTML: '', querySelector: () => null, querySelectorAll: () => [] });
async function waitFor(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('expected team state did not appear');
}
function connect(wallet) {
  store.state.user.connected = true;
  store.state.user.address = wallet;
  store.state.user.walletChain = '-3';
  store.state.user.walletVerified = true;
  store.state.user.referralCode = '';
  setWalletSession({ walletKey: wallet, network: '-3' });
}

test('team identity appears before slow task and referral requests without fabricating task status', async () => {
  connect('team-wallet-a');
  const previousMall = store.state.round.chestMall;
  store.state.round.chestMall = { freeTiers: [{ tier: 'bronze', chestId: 'config-only', status: 'READY' }] };
  const slowChests = deferred();
  const slowRefs = deferred();
  globalThis.fetch = async url => {
    const path = String(url);
    if (path.includes('/api/team/')) return response({ teamId: 'TM-ALPHA', name: '真实战队', role: 'captain' });
    if (path.endsWith('/api/me')) return response({ walletKey: 'team-wallet-a', network: '-3', referralCode: 'ABC234' });
    if (path.includes('/api/chests/me')) return slowChests.promise;
    if (path.includes('/api/v17/stake-referral/me')) return slowRefs.promise;
    if (path.includes('/api/promo/balance/')) return response({ claimableRaw: '0' });
    return response({ items: [] });
  };
  const view = root();
  try {
    renderTeamView(view, () => {});
    await waitFor(() => view.innerHTML.includes('真实战队'));
    assert.match(view.innerHTML, /ABC234/);
    assert.match(view.innerHTML, /任务同步中/);
    assert.match(view.innerHTML, /待同步/);
    assert.doesNotMatch(view.innerHTML, /在 Telegram 小程序内查看任务/);
    assert.doesNotMatch(view.innerHTML, /data-q-open-free=/);
    slowChests.resolve(response({ freeChests: [{ tier: 'bronze', chestId: 'chest-a', status: 'READY', labelZh: '已确认宝箱' }] }));
    await waitFor(() => view.innerHTML.includes('已确认宝箱'));
    assert.match(view.innerHTML, /真实战队/);
  } finally {
    view.isConnected = false;
    slowChests.resolve(response({ freeChests: [] }));
    slowRefs.resolve(response({ count: 0 }));
    store.state.round.chestMall = previousMall;
    setWalletSession(null);
  }
});

test('known squad appears while a slow invite identity keeps sharing disabled', async () => {
  connect('team-wallet-d');
  const slowMe = deferred();
  globalThis.fetch = async url => {
    const path = String(url);
    if (path.includes('/api/team/')) return response({ teamId: 'TM-FAST', name: '战队已就绪', role: 'member' });
    if (path.endsWith('/api/me')) return slowMe.promise;
    if (path.includes('/api/chests/me')) return response({ freeChests: [] });
    return response({ items: [] });
  };
  const view = root();
  try {
    renderTeamView(view, () => {});
    await waitFor(() => view.innerHTML.includes('战队已就绪'));
    assert.match(view.innerHTML, /data-invite-state="loading"/);
    assert.doesNotMatch(view.innerHTML, /q-share-invite/);
    slowMe.resolve(response({ walletKey: 'team-wallet-d', network: '-3', referralCode: 'FAST12' }));
    await waitFor(() => view.innerHTML.includes('FAST12'));
    assert.doesNotMatch(view.innerHTML, /data-invite-state="loading"/);
  } finally {
    view.isConnected = false;
    slowMe.resolve(response(null));
    setWalletSession(null);
  }
});

test('configured chest tiers cannot create an actionable chest without wallet inventory', async () => {
  connect('team-wallet-config-only');
  const previousMall = store.state.round.chestMall;
  store.state.round.chestMall = { freeTiers: [{ tier: 'bronze', chestId: 'config-only', status: 'READY', canOpen: true }] };
  globalThis.fetch = async url => {
    const path = String(url);
    if (path.includes('/api/team/')) return response({ role: 'none' });
    if (path.endsWith('/api/me')) return response({ walletKey: 'team-wallet-config-only', network: '-3', referralCode: 'CFG123' });
    if (path.includes('/api/chests/me')) return response({ freeChests: [] });
    return response({ items: [] });
  };
  const view = root();
  try {
    renderTeamView(view, () => {});
    await waitFor(() => view.innerHTML.includes('CFG123') && !view.innerHTML.includes('任务同步中'));
    assert.match(view.innerHTML, /待同步/);
    assert.doesNotMatch(view.innerHTML, /data-q-open-free=/);
  } finally {
    view.isConnected = false;
    store.state.round.chestMall = previousMall;
    setWalletSession(null);
  }
});

test('task data appears while identity is pending, and late results cannot cross a session change', async () => {
  connect('team-wallet-b');
  const slowTeam = deferred();
  globalThis.fetch = async url => {
    const path = String(url);
    if (path.includes('/api/team/')) return slowTeam.promise;
    if (path.endsWith('/api/me')) return response({ walletKey: 'team-wallet-b', network: '-3', referralCode: 'XYZ789' });
    if (path.includes('/api/chests/me')) return response({ freeChests: [{ chestId: 'chest-b', status: 'READY', labelZh: '独立任务宝箱' }] });
    return response({ items: [] });
  };
  const view = root();
  try {
    renderTeamView(view, () => {});
    await waitFor(() => view.innerHTML.includes('独立任务宝箱'));
    assert.match(view.innerHTML, /战队同步中/);
    assert.match(view.innerHTML, /data-invite-state="loading"/);
    assert.doesNotMatch(view.innerHTML, /XYZ789/);
    const before = view.innerHTML;
    store.state.user.walletVerified = false;
    setWalletSession(null);
    slowTeam.resolve(response({ teamId: 'TM-OLD', name: '旧钱包战队', role: 'captain' }));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(view.innerHTML, before);
    assert.equal(store.state.user.referralCode, '');
  } finally {
    view.isConnected = false;
    slowTeam.resolve(response(null));
    setWalletSession(null);
  }
});

test('task failure is isolated and a mismatched identity cannot provide an invite code', async () => {
  connect('team-wallet-c');
  globalThis.fetch = async url => {
    const path = String(url);
    if (path.includes('/api/team/')) return response({ teamId: 'TM-BETA', name: '战队已读取', role: 'member' });
    if (path.endsWith('/api/me')) return response({ walletKey: 'other-wallet', network: '-3', referralCode: 'BAD123' });
    if (path.includes('/api/chests/me')) return unavailable();
    return response({ items: [] });
  };
  const view = root();
  try {
    renderTeamView(view, () => {});
    await waitFor(() => view.innerHTML.includes('任务宝箱读取失败'));
    await waitFor(() => view.innerHTML.includes('战队已读取'));
    assert.match(view.innerHTML, /data-invite-state="retry"/);
    assert.match(view.innerHTML, /q-team-chests-retry/);
    assert.doesNotMatch(view.innerHTML, /BAD123|data-q-open-free=/);
  } finally {
    view.isConnected = false;
    setWalletSession(null);
  }
});

test('an unmatched wallet session never reads another wallet private team data', async () => {
  connect('team-wallet-old');
  store.state.user.address = 'team-wallet-new';
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    return response({ items: [] });
  };
  const view = root();
  try {
    renderTeamView(view, () => {});
    await waitFor(() => calls.some(url => url.includes('/api/v17/airdrop/draws')));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(!calls.some(url => /\/api\/(?:team\/|chests\/me|promo\/balance\/|v17\/stake-referral\/me|me(?:\?|$))/.test(url)));
    assert.match(view.innerHTML, /data-invite-state="verify"/);
    assert.doesNotMatch(view.innerHTML, /data-q-open-free=/);
  } finally {
    view.isConnected = false;
    setWalletSession(null);
  }
});
