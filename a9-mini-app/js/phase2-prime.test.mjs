#!/usr/bin/env node
/** Stage 2 guards for the production first-screen slice, CSP fix and CLS fix. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const JS = dirname(fileURLToPath(import.meta.url));
const APP = join(JS, '..');
const read = p => readFileSync(join(APP, p), 'utf8');

test('phase2: prime shell uses real data contract and has no storage or inline handlers', () => {
  const prime = read('js/prime.js');
  assert.match(prime, /__A9_PRIME_SNAPSHOT__/);
  assert.match(prime, /demo-data\.js/);
  assert.match(prime, /loadPrimeLiveSnapshot/);
  assert.ok(!/localStorage\s*\.|sessionStorage\s*\./.test(prime), 'prime must not write storage');
  assert.ok(!/onclick\s*=/.test(prime), 'prime must not create inline handlers');
  assert.ok(!/tonconnect|sendTransaction|signTransaction/i.test(prime), 'prime must not load wallet SDK or sign');
});

test('Boxheads metadata uses the current price-push terminology', () => {
  const manifest = JSON.parse(read('assets/boxheads/manifest.json'));
  assert.doesNotMatch(manifest.series.activity.descZh, /竞猜/);
  assert.doesNotMatch(manifest.series.activity.descEn, /predictions/i);
});

test('phase2: data layer consumes one prime snapshot instead of refetching config/rounds', () => {
  const data = read('js/data.js');
  assert.match(data, /takePrimeSnapshot/);
  assert.match(data, /__A9_PRIME_SNAPSHOT__/);
});

test('phase2: app hands one queued CTA to the real control after hydration', () => {
  const app = read('js/app.js');
  assert.match(app, /__A9_PRIME_CTA__/);
  assert.match(app, /#q-open-stake, #q-stage-connect/);
});

test('phase2: index loads prime before app and promotes full CSS without blocking first paint', () => {
  const html = read('index.html');
  const primeTag = html.indexOf('<script src="./js/prime.js"');
  const appTag = html.indexOf('<script type="module" src="./js/app.js"');
  assert.ok(primeTag > 0 && appTag > 0 && primeTag < appTag, 'prime script must run before app module');
  assert.match(html, /data-a9-css/);
  assert.match(html, /id="a9-prime"/);
  assert.match(html, /data-prime-round/);
  assert.match(html, /data-prime-pool/);
  assert.match(html, /data-prime-target/);
  assert.match(html, /id="a9-prime-cta"/);
  assert.ok(!/<script[^>]*>/i.test(html.slice(html.indexOf('<style id="a9-prime-css">'), html.indexOf('</style>'))), 'no inline script in critical style');
});

test('phase2: first-screen inline styles reserve production header and tabbar dimensions', () => {
  const html = read('index.html');
  assert.match(html, /\.app-header\{height:65px/);
  assert.match(html, /\.app-tabbar\{min-height:65px/);
  assert.match(html, /\.app-main\{padding-bottom:88px/);
});

test('phase2: official footer links attach after app-ready on mobile', () => {
  const src = read('js/web-entry.js');
  assert.match(src, /attachMobileLinks/);
  assert.match(src, /a9:app-ready/);
  assert.match(src, /setTimeout\(attachMobileLinks, 3000\)/);
});

test('phase2: wallet SDK SRI matches the patched vendor bundle', () => {
  const vendor = readFileSync(join(APP, 'js/vendor/tonconnect-ui.min.js'));
  const sri = 'sha384-' + createHash('sha384').update(vendor).digest('base64');
  const src = read('js/tonconnect.js');
  assert.ok(src.includes(`script.integrity = '${sri}'`), 'tonconnect.js must pin the patched bundle SRI');
  assert.ok(!vendor.includes('setAttribute("ontouchstart","")'), 'vendor must not add an inline CSP event attribute');
});

test('phase2: sync check replays sourceRevision and all source/output hashes', () => {
  const src = readFileSync(join(APP, '../a9-official-web/scripts/sync-app.mjs'), 'utf8');
  assert.match(src, /cat-file/);
  assert.match(src, /merge-base/);
  assert.match(src, /gitBlob\(saved\.sourceRevision, name\)/);
  assert.match(src, /outputHashes/);
});
