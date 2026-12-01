import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const storage = () => ({ getItem: () => null, setItem() {}, removeItem() {} });
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
globalThis.window = {
  location: new URL('https://candidate.example.test/'),
  __A9_CONFIG__: { mode: 'live', network: 'testnet', liveFundsEnabled: true },
  matchMedia: () => ({ matches: false }),
};
globalThis.document = {
  documentElement: { dataset: {} },
  querySelector: () => null,
  getElementById: () => null,
  addEventListener() {},
};

const { requestChestPurchaseIntent } = await import('./data.js');
const { downloadPosterPng } = await import('./poster.js');

test('chest order retries reuse an in-memory key after network failure and create a new key after success', async () => {
  const keys = [];
  globalThis.fetch = async (_url, options) => {
    keys.push(options.headers['x-idempotency-key']);
    if (keys.length === 1) throw new Error('connection lost');
    return { status: 200, json: async () => ({ ok: true, data: { orderId: 'order' } }) };
  };
  const args = { walletAddress: '0:' + 'a'.repeat(64), skuId: 'BRONZE' };
  await assert.rejects(requestChestPurchaseIntent(args), { code: 'NETWORK' });
  await requestChestPurchaseIntent(args);
  await requestChestPurchaseIntent(args);
  assert.match(keys[0], /^[0-9a-f]{32}$/);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[1], keys[2]);
});

test('poster file share avoids downloading on cancellation and falls back when sharing is unavailable', async () => {
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousCreate = document.createElement;
  const canvas = { toDataURL: () => 'data:image/png;base64,aGVsbG8=' };
  let downloads = 0;
  document.createElement = () => ({ click() { downloads += 1; } });
  try {
    let files;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
      canShare: (data) => { files = data.files; return true; },
      share: async () => { throw Object.assign(new Error('cancel'), { name: 'AbortError' }); },
    } });
    await downloadPosterPng(canvas, 'poster.png');
    assert.equal(files[0].name, 'poster.png');
    assert.equal(files[0].type, 'image/png');
    assert.equal(downloads, 0);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    await downloadPosterPng(canvas, 'poster.png');
    assert.equal(downloads, 1);
  } finally {
    document.createElement = previousCreate;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
  }
});

test('the local wallet catalog includes the three recommended wallets and is used by the connector', () => {
  const catalog = JSON.parse(readFileSync(new URL('../assets/tonconnect-wallets-v2.json', import.meta.url), 'utf8'));
  for (const app of ['okxWallet', 'okxTonWallet', 'bitgetTonWallet', 'bitgetWalletLite', 'BitgetWeb3', 'tokenpocket']) {
    const wallet = catalog.find((entry) => entry.app_name === app);
    assert.match(wallet?.image || '', /^\/assets\/wallet-icons\/[^/]+\.png$/);
    assert.ok(readFileSync(new URL(`..${wallet.image}`, import.meta.url)).length > 100);
  }
  const source = readFileSync(new URL('./tonconnect.js', import.meta.url), 'utf8');
  assert.match(source, /new globalSDK\.TonConnect\(\{ manifestUrl, storage: bridgeStorage, walletsListSource \}\)/);
  assert.match(source, /\/assets\/tonconnect-wallets-v2\.json/);
});
