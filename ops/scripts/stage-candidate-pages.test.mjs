// 候选 Pages 落盘体检回归：manifest 必须指向候选域名，生产 manifest 会被拦截。
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageCandidatePages, verifyCandidatePagesDist } from './stage-candidate-pages.mjs';

const ORIGIN = 'https://a9-v17-testnet-candidate.pages.dev';

test('staged candidate dist uses candidate manifest, runtime config and proxy, without tests or bot', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'a9-stage-')), 'dist');
  const res = stageCandidatePages({ outDir: out, liveActions: ['presale', 'stake'], supportUrl: 'https://t.me/A9_TestnetBot' });
  const manifest = JSON.parse(readFileSync(join(out, 'tonconnect-manifest.json'), 'utf8'));
  assert.equal(manifest.url, ORIGIN);
  assert.equal(res.runtimeConfig.liveFundsEnabled, true);
  assert.deepEqual([...res.runtimeConfig.allowedLiveActions], ['presale', 'stake']);
  assert.equal(res.runtimeConfig.supportUrl, 'https://t.me/A9_TestnetBot');
  assert.ok(existsSync(join(out, 'functions/api/[[path]].js')));
  assert.equal(existsSync(join(out, 'bot')), false);
  assert.deepEqual(verifyCandidatePagesDist(out), []);
});

test('verification rejects a dist that still carries the production manifest', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'a9-stage-')), 'dist');
  stageCandidatePages({ outDir: out });
  writeFileSync(join(out, 'tonconnect-manifest.json'), JSON.stringify({
    url: 'https://app.a9.lat', iconUrl: 'https://app.a9.lat/a.png', termsOfUseUrl: 'https://app.a9.lat/t', privacyPolicyUrl: 'https://app.a9.lat/p',
  }));
  const errors = verifyCandidatePagesDist(out);
  assert.ok(errors.some((e) => e.startsWith('MANIFEST_URL_MISMATCH')));
});

test('staging rejects non-Telegram support links and unsupported live actions', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'a9-stage-')), 'dist');
  assert.throws(() => stageCandidatePages({ outDir: out, supportUrl: 'https://evil.example/x' }), /supportUrl/);
  assert.throws(() => stageCandidatePages({ outDir: out, liveActions: ['withdraw_all'] }), /unsupported action/);
});
