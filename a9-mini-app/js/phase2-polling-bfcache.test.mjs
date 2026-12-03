import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Phase2 frontend pollMs clamps low URL values and ignores URL override under lockMode', async () => {
  const prevWin = globalThis.window;
  globalThis.window = {
    location: { search: '?poll=1&timeout=1', hostname: 'a9-v17-testnet-candidate.pages.dev', origin: 'https://a9-v17-testnet-candidate.pages.dev' },
    __A9_CONFIG__: { mode: 'live', lockMode: true, network: 'testnet', apiBase: 'https://a9-v17-testnet-candidate.pages.dev', liveFundsEnabled: false },
  };
  try {
    const mod = await import(`./config.js?phase2=${Date.now()}`);
    assert.equal(mod.MIN_POLL_MS, 5000);
    assert.equal(mod.config.liveFundsEnabled, false);
    assert.equal(mod.config.pollMs, 15000, 'lockMode must ignore ?poll=1 URL downgrade');
    assert.equal(mod.resolvePollMs({ paramPoll: '1', lockMode: false }), mod.MIN_POLL_MS);
    assert.equal(mod.resolvePollMs({ paramPoll: '50', lockMode: false }), mod.MIN_POLL_MS);
    assert.equal(mod.resolvePollMs({ paramPoll: '9999999', lockMode: false }), mod.MAX_POLL_MS);
    assert.equal(mod.resolvePollMs({ paramPoll: '6000', lockMode: false }), 6000);
    assert.equal(mod.resolvePollMs({ paramPoll: '1', injectedPollMs: 15000, lockMode: true }), mod.DEFAULT_POLL_MS);
    assert.equal(mod.resolvePollMs({ paramPoll: '6000', injectedPollMs: 20000, lockMode: true }), 20000);
    assert.equal(mod.resolvePollMs({ paramPoll: '1', injectedPollMs: 100, lockMode: true }), mod.MIN_POLL_MS);
    assert.equal(mod.resolveTimeoutMs({ paramTimeout: '45' }), 45);
    assert.equal(mod.resolveTimeoutMs({ paramTimeout: null, injectedTimeoutMs: 12000 }), 12000);
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

test('Phase2 frontend app.js implements jittered exponential backoff and singleton pageshow bfcache restoration', () => {
  const appSrc = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
  assert.match(appSrc, /export function computeNextPollDelayMs/);
  assert.match(appSrc, /addEventListener\?\.\('pagehide',\s*clearAllLoops\)/);
  assert.match(appSrc, /addEventListener\?\.\('pageshow',\s*restoreLoopsOnPageShow\)/);
  assert.match(appSrc, /if \(_loopTimers\.display == null\) startDisplayLoop\(\)/);
  assert.match(appSrc, /if \(_loopTimers\.poll == null\) scheduleNextPoll\(\)/);
  assert.match(appSrc, /if \(ev\?\.persisted && !document\.hidden\) runManagedSync\(\)/);

  const fnMatch = appSrc.match(/export function (computeNextPollDelayMs[\s\S]*?\n\})/);
  assert.ok(fnMatch, 'computeNextPollDelayMs function body must exist');
  const computeNextPollDelayMs = new Function(`return function ${fnMatch[1]}`)();

  assert.equal(computeNextPollDelayMs(15000, 0, () => 0), 12750);
  assert.equal(computeNextPollDelayMs(15000, 0, () => 1), 17250);
  assert.equal(computeNextPollDelayMs(15000, 1, () => 0.5), 30000);
  assert.equal(computeNextPollDelayMs(15000, 2, () => 0.5), 60000);
  assert.equal(computeNextPollDelayMs(15000, 5, () => 0.5), 120000);
  assert.equal(computeNextPollDelayMs(1, 0, () => 0), 5000);
});
