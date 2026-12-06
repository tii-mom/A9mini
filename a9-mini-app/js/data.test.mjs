import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const storage=()=>({getItem:()=>null,setItem(){},removeItem(){}});
globalThis.localStorage=storage();globalThis.sessionStorage=storage();
globalThis.window={location:new URL('http://localhost/?mode=live&timeout=200'),__A9_CONFIG__:{network:'testnet'},matchMedia:()=>({matches:false})};
globalThis.document={documentElement:{dataset:{}},querySelector:()=>null,getElementById:()=>null,addEventListener(){}};
import { readFileSync } from 'node:fs';
const {ENDPOINTS,fetchMe,fetchUserPortfolio,fetchPromoBalance,setWalletSession,requestTonProofPayload,formatEstimatedA9,formatRoundA9,mapRoundView,pickFocusRound}=await import('./data.js');
const {fmtRawGramOrDash,fmtUsdOrDash}=await import('./quest/quest-ui.js');
const reply=()=>({status:200,json:async()=>({ok:true,data:{valid:true}})});

test('first-screen focus chooses the latest active round and handles an empty list', () => {
  const rounds = [{ roundId: 1, state: 'SUCCEEDED' }, { roundId: 2, state: 'STAKING_OPEN' }, { roundId: 3, state: 'OBSERVING' }];
  assert.equal(pickFocusRound(rounds), rounds[2]);
  assert.equal(pickFocusRound([]), null);
});

test('first-screen live reads use the configured API and the normal timeout and clock handling', async () => {
  const { loadPrimeLiveSnapshot, serverNowMs } = await import('./data.js');
  const { config, apiUrl } = await import('./config.js');
  const previousFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    const data = url === apiUrl(ENDPOINTS.rounds) ? [] : { network: 'testnet' };
    return { status: 200, json: async () => ({ ok: true, data, ts: Date.now() + 60000 }) };
  };
  try {
    const result = await loadPrimeLiveSnapshot();
    assert.deepEqual(result, { kind: 'live', config: { network: 'testnet' }, rounds: [] });
    assert.deepEqual(calls.map(call => call.url).sort(), [apiUrl(ENDPOINTS.config), apiUrl(ENDPOINTS.rounds)].sort());
    assert.ok(calls.every(call => call.options.credentials === 'include' && call.options.cache === 'no-store' && call.options.signal));
    assert.ok(config.timeoutMs > 0);
    assert.ok(serverNowMs() - Date.now() > 59000);
  } finally {
    globalThis.fetch = previousFetch;
    // Restore the clock for the remaining tests.
    globalThis.fetch = async () => ({ status: 200, json: async () => ({ ok: true, data: {}, ts: Date.now() }) });
    await loadPrimeLiveSnapshot();
    globalThis.fetch = previousFetch;
  }
});

test('first-screen live reads honor the trusted API base and reject an untrusted override', () => {
  const script = `
    globalThis.window = { location: new URL('https://app.example/?api=https://evil.example'),
      __A9_CONFIG__: { mode: 'live', apiBase: 'https://api.example' } };
    const calls = [];
    globalThis.fetch = async (url) => {
      calls.push(url);
      return { status: 200, json: async () => ({ ok: true, data: url.endsWith('/rounds') ? [] : {} }) };
    };
    const data = await import('./data.js');
    await data.loadPrimeLiveSnapshot();
    console.log(JSON.stringify(calls));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: new URL('.', import.meta.url), encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), ['https://api.example/api/config', 'https://api.example/api/rounds']);
});

test('a wallet session change during prime retries public data', () => {
  const script = `
    globalThis.window = { location: new URL('http://localhost/?mode=live'), __A9_CONFIG__: { network: 'testnet' },
      __A9_PRIME_SNAPSHOT__: Promise.reject(Object.assign(new Error('wallet changed'), { code: 'SESSION_CHANGED' })) };
    const calls = [];
    globalThis.fetch = async url => {
      calls.push(url);
      return { status: 200, json: async () => ({ ok: true, data: url.endsWith('/rounds') ? [] : {} }) };
    };
    const { loadSnapshot } = await import('./data.js');
    const result = await loadSnapshot();
    console.log(JSON.stringify({ rounds: result.rounds, stale: result.stale, calls }));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: new URL('.', import.meta.url), encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.deepEqual(result.rounds, []);
  assert.equal(result.stale, false);
  assert.deepEqual(result.calls.sort(), ['/api/config', '/api/rounds']);
});

test('small prices and raw GRAM keep their full precision while absent values stay blank', () => {
  assert.equal(fmtUsdOrDash(null), '—');
  assert.equal(fmtUsdOrDash(0), '—');
  assert.equal(fmtUsdOrDash(0.00000001), '$0.00000001');
  assert.equal(fmtUsdOrDash(0.0042), '$0.004200');
  assert.equal(fmtRawGramOrDash(null), '—');
  assert.equal(fmtRawGramOrDash('0'), '0 GRAM');
  assert.equal(fmtRawGramOrDash('1000000000000000001'), '1,000,000,000.000000001 GRAM');
});

test('round baseline uses the opening TWAP separately from the current observed price', () => {
  const detail = {
    roundId: 3, state: 'OBSERVING', targetPriceUsdE8: '597400', priceUsdE8: '412000',
    live: { candleIndex: 0, twapPriceUsdE8: '485900' },
  };
  const snapshot = { detail, config: { protocolVersion: 'v17' } };
  assert.equal(mapRoundView(snapshot).roundBasePrice, 0.00412);
  assert.equal(mapRoundView(snapshot).livePrice, 0.004859);
  assert.equal(mapRoundView({ ...snapshot, config: {} }).roundBasePrice, null);
  assert.equal(mapRoundView({ ...snapshot, detail: { ...detail, targetLocked: false } }).roundBasePrice, null);
  assert.equal(mapRoundView({
    detail: { ...detail, roundId: 1, priceUsdE8: null },
    config: { protocolVersion: 'v17', p0UsdE8: '412000' },
  }).roundBasePrice, 0.00412);
});

test('A9 previews round to two decimals without losing raw precision or hiding small positive amounts', () => {
  const raw = '36250647332988';
  assert.equal(formatEstimatedA9(raw, { gain: true }), '+36,250.65 A9');
  assert.equal(formatRoundA9(raw), '36,250.647332988 A9');
  assert.equal(formatEstimatedA9(152_500_000_000n), '152.5 A9');
  assert.equal(formatEstimatedA9(152_000_000_000n), '152 A9');
  assert.equal(formatEstimatedA9(1n, { gain: true }), '<0.01 A9');
  assert.equal(formatEstimatedA9(0n, { gain: true }), '0 A9');
  assert.equal(formatEstimatedA9(null), '—');
  assert.equal(formatEstimatedA9(9_999_999_999_995_000_000n), '10,000,000,000 A9');
});

test('credentialed reads deduplicate by wallet session and writes never merge', async () => {
  const calls = [];
  const resolvers = [];
  globalThis.fetch = (url, options) => {
    calls.push({ url, options });
    return new Promise((resolve) => resolvers.push(resolve));
  };
  setWalletSession({ walletKey: 'wallet-a', network: '-3' });
  const first = fetchMe();
  const repeat = fetchMe();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.credentials, 'include');
  assert.equal(calls[0].options.headers.authorization, undefined);
  resolvers[0](reply());
  assert.deepEqual(await first, await repeat);

  const stale = fetchMe();
  setWalletSession({ walletKey: 'wallet-b', network: '-3' });
  const current = fetchMe();
  assert.equal(calls.length, 3);
  resolvers[1](reply());
  resolvers[2](reply());
  await assert.rejects(stale, { code: 'SESSION_CHANGED' });
  await current;
  let writes = 0;
  globalThis.fetch = async (_url, options) => {
    writes++;
    assert.equal(options.credentials, 'include');
    assert.equal(options.headers.authorization, undefined);
    return reply();
  };
  await Promise.all([requestTonProofPayload(), requestTonProofPayload()]);
  assert.equal(writes, 2);
  setWalletSession(null);
});

test('embedded wallet proof uses an in-memory bearer for private reads and logout', async () => {
  const { submitTonProof, logoutWalletSession } = await import('./data.js');
  const calls = [];
  const token = 'a'.repeat(64);
  window.self = {};
  window.top = {};
  globalThis.fetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url: String(url), headers: options.headers, body });
    let data = {};
    if (String(url).endsWith(ENDPOINTS.tonProofPayload)) data = { payload: 'challenge' };
    if (String(url).endsWith(ENDPOINTS.tonProofVerify)) data = { walletKey: 'wallet-a', network: '-3', bearerToken: token };
    if (String(url).endsWith(ENDPOINTS.me)) data = { walletKey: 'wallet-a', network: '-3' };
    return { status: 200, json: async () => ({ ok: true, data }) };
  };
  try {
    await requestTonProofPayload();
    const attempt = calls[0].body.attempt;
    assert.match(attempt, /^[a-f0-9]{64}$/);
    assert.equal(calls[0].body.transport, 'bearer');
    const session = await submitTonProof({ address: 'wallet-a', network: '-3', proof: { payload: 'challenge' } });
    assert.equal(calls[1].body.attempt, attempt);
    assert.equal(session.bearerToken, undefined);
    setWalletSession(session);
    await fetchMe();
    assert.equal(calls[2].headers.authorization, `Bearer ${token}`);
    await logoutWalletSession();
    assert.equal(calls[3].headers.authorization, `Bearer ${token}`);
    assert.equal(calls[3].body.transport, 'bearer');
    await fetchMe();
    assert.equal(calls[4].headers.authorization, undefined);
  } finally {
    setWalletSession(null);
    delete window.self;
    delete window.top;
  }
});

test('a disconnected embedded wallet cannot restore a late proof response', async () => {
  const { submitTonProof } = await import('./data.js');
  window.self = {};
  window.top = {};
  let completeProof;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith(ENDPOINTS.tonProofPayload)) return reply();
    return new Promise((resolve) => { completeProof = resolve; });
  };
  try {
    await requestTonProofPayload();
    const pending = submitTonProof({ address: 'wallet-a', network: '-3', proof: { payload: 'challenge' } });
    setWalletSession(null);
    completeProof({ status: 200, json: async () => ({ ok: true, data: { bearerToken: 'a'.repeat(64) } }) });
    await assert.rejects(pending, { code: 'AUTH_REQUIRED' });
  } finally {
    setWalletSession(null);
    delete window.self;
    delete window.top;
  }
});

test('timeout and server rejection release the real in-flight entry', async () => {
 let calls=0;
 globalThis.fetch=(_url,{signal})=>{calls++;return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}))};
 await assert.rejects(fetchMe(),e=>e.code==='NETWORK'&&e.status===408);
 globalThis.fetch=async()=>{calls++;return {status:503,json:async()=>({ok:false,error:{code:'UNAVAILABLE',message:'retry'}})}};
 await assert.rejects(fetchMe(),{code:'UNAVAILABLE'});
 globalThis.fetch=async()=>{calls++;return reply()};
 await fetchMe();assert.equal(calls,3);
});

test('fetchUserPortfolio and fetchPromoBalance use 8s in-memory short cache, never touch storage, and fresh:true invalidates + forwards fresh=1', async () => {
  const origLocalSet = globalThis.localStorage.setItem;
  const origSessionSet = globalThis.sessionStorage.setItem;
  globalThis.localStorage.setItem = () => { throw new Error('localStorage write forbidden'); };
  globalThis.sessionStorage.setItem = () => { throw new Error('sessionStorage write forbidden'); };
  try {
    const wallet = 'EQ_CACHE_TEST_WALLET_001';
    setWalletSession({ walletKey: 'wallet-a', network: '-3' });
    const calls = [];
    let pfSeq = 0;
    let prSeq = 0;
    globalThis.fetch = async (url, options = {}) => {
      calls.push({ url: String(url), options });
      if (String(url).includes('/api/user/')) {
        pfSeq += 1;
        return { status: 200, json: async () => ({ ok: true, data: { a9BalanceRaw: String(pfSeq * 1000) } }) };
      }
      if (String(url).includes('/api/promo/balance/')) {
        prSeq += 1;
        return { status: 200, json: async () => ({ ok: true, data: { claimableRaw: String(prSeq * 500) } }) };
      }
      return reply();
    };

    const pf1 = await fetchUserPortfolio(wallet);
    const pf2 = await fetchUserPortfolio(wallet);
    assert.equal(pf1.a9BalanceRaw, '1000');
    assert.equal(pf2.a9BalanceRaw, '1000');
    assert.equal(pfSeq, 1);

    const pr1 = await fetchPromoBalance(wallet);
    const pr2 = await fetchPromoBalance(wallet);
    assert.equal(pr1.claimableRaw, '500');
    assert.equal(pr2.claimableRaw, '500');
    assert.equal(prSeq, 1);

    const pfFresh = await fetchUserPortfolio(wallet, { fresh: true });
    assert.equal(pfFresh.a9BalanceRaw, '2000');
    assert.equal(pfSeq, 2);
    assert.ok(calls[calls.length - 1].url.includes('fresh=1'));
    assert.equal(calls[calls.length - 1].options.cache, 'no-store');

    const pfAfterFresh = await fetchUserPortfolio(wallet);
    assert.equal(pfAfterFresh.a9BalanceRaw, '3000');
    assert.equal(pfSeq, 3);

    const prFresh = await fetchPromoBalance(wallet, { fresh: true });
    assert.equal(prFresh.claimableRaw, '1000');
    assert.equal(prSeq, 2);
    assert.equal(calls[calls.length - 1].options.cache, 'no-store');

    const prAfterFresh = await fetchPromoBalance(wallet);
    assert.equal(prAfterFresh.claimableRaw, '1500');
    assert.equal(prSeq, 3);

    setWalletSession({ walletKey: 'wallet-b', network: '-3' });
    const pfOther = await fetchUserPortfolio(wallet);
    assert.equal(pfOther.a9BalanceRaw, '4000');
    assert.equal(pfSeq, 4);
  } finally {
    setWalletSession(null);
    globalThis.localStorage.setItem = origLocalSet;
    globalThis.sessionStorage.setItem = origSessionSet;
  }
});

test('ENDPOINTS.userProfile builds fresh=1 query and vault-view retries/confirmations enforce fresh:true', () => {
  assert.equal(ENDPOINTS.userProfile('EQ_W'), '/api/user/EQ_W');
  assert.equal(
    ENDPOINTS.userProfile('EQ_W', { fromRound: 1, toRound: 3, fresh: true }),
    '/api/user/EQ_W?fromRound=1&toRound=3&fresh=1',
  );
  const vaultSrc = readFileSync(new URL('./quest/vault-view.js', import.meta.url), 'utf8');
  assert.ok(vaultSrc.includes('const loadAll = async ({ fresh = false } = {}) =>'));
  assert.ok(vaultSrc.includes('fetchUserPortfolio(addr, { fresh })'));
  assert.ok(vaultSrc.includes('fetchPromoBalance(addr, { fresh })'));
  assert.ok(vaultSrc.includes('if (retryBtn) retryBtn.onclick = () => loadAll({ fresh: true });'));
  assert.ok(vaultSrc.includes('if (promoRetryBtn) promoRetryBtn.onclick = () => loadAll({ fresh: true });'));
  assert.ok(vaultSrc.includes('onConfirmed: () => { if (root.isConnected) void loadAll({ fresh: true }); }'));
});


test('session changes notify the shell and reject an old private response', async () => {
  const events = [];
  window.dispatchEvent = event => events.push(event.type);
  setWalletSession({ walletKey: 'wallet-A', network: '-3' });
  let resolveResponse;
  globalThis.fetch = () => new Promise(resolve => { resolveResponse = resolve; });
  const oldRead = fetchUserPortfolio('wallet-A', { fresh: true });
  setWalletSession(null);
  resolveResponse({ status: 200, json: async () => ({ ok: true, data: { a9BalanceRaw: '100' } }) });
  await assert.rejects(oldRead, { code: 'SESSION_CHANGED' });
  assert.deepEqual(events, ['a9:wallet-session-changed', 'a9:wallet-session-changed']);
  delete window.dispatchEvent;
});

test('fresh reads invalidate older and overlapping cached reads without reviving stale data', async () => {
  for (const [name, read, field] of [
    ['portfolio', fetchUserPortfolio, 'a9BalanceRaw'],
    ['promo', fetchPromoBalance, 'claimableRaw'],
  ]) {
    setWalletSession({ walletKey: `race-${name}`, network: '-3' });
    const pending = [];
    globalThis.fetch = () => new Promise(resolve => pending.push(resolve));
    const result = value => ({ status: 200, json: async () => ({ ok: true, data: { [field]: value } }) });
    const old = read(`wallet-${name}`);
    const fresh = read(`wallet-${name}`, { fresh: true });
    const overlap = read(`wallet-${name}`);
    assert.equal(pending.length, 3, `${name}: refresh must not reuse the old in-flight request`);
    pending[2](result('overlap'));
    assert.equal((await overlap)[field], 'overlap');
    pending[1](result('fresh'));
    assert.equal((await fresh)[field], 'fresh');
    pending[0](result('old'));
    assert.equal((await old)[field], 'old');
    const next = read(`wallet-${name}`);
    assert.equal(pending.length, 4, `${name}: neither stale request may populate the cache`);
    pending[3](result('current'));
    assert.equal((await next)[field], 'current');
    assert.equal((await read(`wallet-${name}`))[field], 'current');
    assert.equal(pending.length, 4);
  }
  setWalletSession(null);
});

test('a rejected superseded request cannot remove a newer in-flight request', async () => {
  setWalletSession({ walletKey: 'race-rejection', network: '-3' });
  const pending = [];
  globalThis.fetch = () => new Promise(resolve => pending.push(resolve));
  const result = value => ({ status: 200, json: async () => ({ ok: true, data: { a9BalanceRaw: value } }) });
  const old = fetchUserPortfolio('wallet-rejection');
  const fresh = fetchUserPortfolio('wallet-rejection', { fresh: true });
  pending[1](result('fresh'));
  await fresh;
  const current = fetchUserPortfolio('wallet-rejection');
  pending[0]({ status: 503, json: async () => ({ ok: false, error: { code: 'UNAVAILABLE' } }) });
  await assert.rejects(old, { code: 'UNAVAILABLE' });
  const same = fetchUserPortfolio('wallet-rejection');
  assert.equal(pending.length, 3);
  pending[2](result('current'));
  assert.equal((await current).a9BalanceRaw, 'current');
  assert.equal((await same).a9BalanceRaw, 'current');
  setWalletSession(null);
});

test('failed fresh read clears overlapping cached portfolio ranges', async () => {
  setWalletSession({ walletKey: 'race-fresh-failure', network: '-3' });
  const pending = [];
  globalThis.fetch = () => new Promise(resolve => pending.push(resolve));
  const result = value => ({ status: 200, json: async () => ({ ok: true, data: { a9BalanceRaw: value } }) });
  const fresh = fetchUserPortfolio('wallet-ranges', { fresh: true });
  const overlap = fetchUserPortfolio('wallet-ranges', { fromRound: 1, toRound: 2 });
  pending[1](result('old-range'));
  await overlap;
  pending[0]({ status: 503, json: async () => ({ ok: false, error: { code: 'UNAVAILABLE' } }) });
  await assert.rejects(fresh, { code: 'UNAVAILABLE' });
  const retry = fetchUserPortfolio('wallet-ranges', { fromRound: 1, toRound: 2 });
  assert.equal(pending.length, 3, 'failed refresh must not leave overlapping stale data cached');
  pending[2](result('current-range'));
  assert.equal((await retry).a9BalanceRaw, 'current-range');
  setWalletSession(null);
});
