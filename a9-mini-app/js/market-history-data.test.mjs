import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = {
  __A9_CONFIG__: { mode: 'live', network: 'testnet', apiBase: 'https://api.example.invalid' },
  location: { origin: 'https://app.example.invalid', search: '?mode=live', href: 'https://app.example.invalid/?mode=live' },
  addEventListener() {},
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };

const { fetchQuestCardTradeHistory } = await import('./data.js');
const end = 1_800_000_000;
const fill = (listingId, filledAt) => ({ listingId, tier: 'T2', askA9Raw: '123456789012345678901', filledAt });
const valid = () => ({
  tier: 'T2', period: '7d', rangeStart: end - 7 * 86400, rangeEnd: end,
  items: [fill('b', end - 10), fill('a', end - 10)], hasMore: true, nextCursor: 'next',
});

test('trade history rejects incomplete, duplicated or inconsistent pages', async () => {
  let response = valid();
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, data: response, ts: Date.now() }), {
    status: 200, headers: { 'content-type': 'application/json' },
  });
  const load = (cursor = null) => fetchQuestCardTradeHistory({ tier: 'T2', period: '7d', limit: 2, cursor });
  assert.equal((await load()).items[0].askA9Raw, '123456789012345678901');

  const invalid = [
    { ...valid(), rangeStart: end - 1 },
    { ...valid(), items: [fill('a', end - 10), fill('b', end - 10)] },
    { ...valid(), items: [fill('a', end - 10), fill('a', end - 11)] },
    { ...valid(), items: [] },
    { ...valid(), nextCursor: 'previous' },
    { ...valid(), items: [fill('a', 0)] },
  ];
  for (const page of invalid) {
    response = page;
    await assert.rejects(load('previous'), { code: 'INVALID_TRADE_HISTORY' });
  }
});
