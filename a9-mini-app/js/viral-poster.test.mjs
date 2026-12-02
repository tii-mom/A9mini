import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
globalThis.window = globalThis.window || {
  location: { search: '?mode=demo', origin: 'http://localhost', hostname: 'localhost' },
  __A9_CONFIG__: {},
};
globalThis.document = globalThis.document || {
  documentElement: { lang: 'zh-CN' },
  body: {},
  addEventListener() {},
  removeEventListener() {},
  getElementById() { return null; },
  querySelectorAll() { return []; },
};

const {
  buildViralPosterUrl,
  renderViralPoster,
  VIRAL_POSTER_SCENES,
  VIRAL_POSTER_SIZE,
} = await import('./poster.js');
const { renderWalletGuideSteps } = await import('./quest/onboarding.js');
const { resolveWebShareOrigin } = await import('./share.js');

const appRoot = fileURLToPath(new URL('.', import.meta.url));

function createCanvasRecorder() {
  const texts = [];
  let filledRects = 0;
  const canvas = { width: 0, height: 0 };
  const ctx = new Proxy({
    measureText: (value) => ({ width: Array.from(String(value)).length * 14 }),
    fillText: (value) => texts.push(String(value)),
    fillRect: () => { filledRects += 1; },
  }, {
    get(target, key) {
      if (key in target) return target[key];
      return () => {};
    },
    set(target, key, value) {
      target[key] = value;
      return true;
    },
  });
  canvas.getContext = () => ctx;
  return { canvas, texts, fillRectCount: () => filledRects };
}

test('four poster scenes render full-size Canvas art with a locally drawn QR code and no Emoji', () => {
  assert.deepEqual(VIRAL_POSTER_SCENES, ['chest', 'round', 'assist', 'squad']);
  assert.deepEqual(VIRAL_POSTER_SIZE, { width: 1080, height: 1920 });
  const cases = [
    ['chest', { totalA9Raw: String(700_000_000n * 1_000_000_000n), cardReward: '2 张 T2', tierLabel: '青铜箱' }, '700,000,000 A9'],
    ['round', { roundId: 27, rewardA9Raw: String(12_345n * 1_000_000_000n), qualifiedSegments: 9 }, '12,345 A9'],
    ['assist', { chestId: 'chest-123', remainingFriends: 2, progressPct: 50 }, '帮我拆宝箱'],
    ['squad', { teamId: 'TM-0001', teamName: `红白战队${String.fromCodePoint(0x1f600)}`, memberCount: 42 }, '红白战队'],
  ];

  for (const [type, context, expectedText] of cases) {
    const recorder = createCanvasRecorder();
    const result = renderViralPoster(recorder.canvas, type, { ...context, ref: 'AB12CD' });
    assert.equal(result.type, type);
    assert.equal(recorder.canvas.width, 1080);
    assert.equal(recorder.canvas.height, 1920);
    assert.ok(recorder.fillRectCount() > 100, `${type} poster should draw QR modules on Canvas`);
    const text = recorder.texts.join(' ');
    assert.ok(text.includes(expectedText), `${type} poster should contain its scene content`);
    assert.doesNotMatch(text, /\p{Extended_Pictographic}/u);
    assert.match(text, /演示数据/);
    if (type === 'assist') assert.match(text, /好友助力进度 50%/);
    if (type === 'squad') assert.match(text, /战队成员 42/);
    assert.equal(new URL(result.url).searchParams.get('ref'), 'AB12CD');
    assert.equal(new URL(result.url).searchParams.get('from'), type);
    const feed = renderViralPoster(recorder.canvas, type, { ...context, ref: 'AB12CD' }, { story: false });
    assert.deepEqual([feed.width, feed.height, feed.url], [1080, 1350, result.url]);
  }
});

test('poster landing URLs require real scene identifiers and preserve ref/from/chest query values', () => {
  assert.equal(
    buildViralPosterUrl('assist', { ref: 'ab12cd', chestId: 'chest-123' }),
    'http://localhost/?ref=AB12CD&from=assist&chest=chest-123',
  );
  assert.equal(buildViralPosterUrl('round', { ref: 'AB12CD' }), '');
  assert.equal(buildViralPosterUrl('squad', { ref: 'AB12CD' }), '');
  assert.equal(buildViralPosterUrl('chest', { ref: 'AB12CD-long' }), '');
  const src = readFileSync(new URL('./poster.js', import.meta.url), 'utf8');
  assert.match(src, /from '\.\/vendor\/qrcode\.js'/);
  assert.doesNotMatch(src, /api\.qrserver|chart\.googleapis\.com|goqr\.me/i);
});

test('testnet shares stay on the current HTTPS candidate and never point at production', () => {
  assert.equal(resolveWebShareOrigin('testnet', 'https://candidate.example.test/?mode=live'), 'https://candidate.example.test');
  assert.equal(resolveWebShareOrigin('testnet', 'https://app.a9.lat/'), '');
  assert.equal(resolveWebShareOrigin('testnet', 'http://candidate.example.test/'), '');
  assert.equal(resolveWebShareOrigin('mainnet', 'https://candidate.example.test/'), 'https://app.a9.lat');
});

test('wallet guide and Vault controls use the approved beginner steps and explicit cashout comparison', () => {
  const guide = renderWalletGuideSteps();
  for (const phrase of ['OKX Web3 钱包', 'Bitget Wallet', 'TokenPocket', '离线保存', '永远不会索要助记词', '1.5 GRAM', '0.99 GRAM', 'TON 网络', '默认浏览器', '免费签名']) {
    assert.ok(guide.includes(phrase), `wallet guide should include ${phrase}`);
  }
  assert.doesNotMatch(guide, /法币|C2C|\p{Extended_Pictographic}/u);
  const vault = readFileSync(new URL('./quest/vault-view.js', import.meta.url), 'utf8');
  assert.match(vault, /q-vault-cashout-compare/);
  assert.match(vault, /现在急提实拿/);
  assert.match(vault, /等满 14 天多拿/);
  assert.match(vault, /选择要领取的轮次/);
  assert.match(vault, /领取第 /);
});
