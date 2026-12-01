import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { onRequest } from '../functions/api/[[path]].js';
import { normalizeTonAddress } from '../../worker/src/ton-address.mjs';

const origin = 'https://a9-v17-testnet-candidate.pages.dev';
const upstream = 'https://a9-v17-testnet-candidate.348421501.workers.dev';

test('candidate proxy forwards wallet session requests to the fixed testnet API', async () => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async (request, options) => {
    forwarded = request;
    assert.equal(options.redirect, 'manual');
    const headers = new Headers({ 'content-type': 'application/json' });
    headers.append('set-cookie', '__Host-a9_attempt=abc; Secure; HttpOnly; SameSite=Lax; Path=/');
    headers.append('set-cookie', '__Host-a9_session=def; Secure; HttpOnly; SameSite=Lax; Path=/');
    return new Response('{"ok":true}', { status: 200, headers });
  };
  try {
    const request = new Request(`${origin}/api/auth/ton-proof/verify?x=1`, {
      method: 'POST',
      headers: { origin, cookie: '__Host-a9_attempt=abc', 'content-type': 'application/json', 'x-idempotency-key': 'sample-key' },
      body: '{"proof":"test"}',
    });
    const response = await onRequest({ request });
    assert.equal(forwarded.url, `${upstream}/api/auth/ton-proof/verify?x=1`);
    assert.equal(forwarded.method, 'POST');
    assert.equal(forwarded.headers.get('origin'), origin);
    assert.equal(forwarded.headers.get('cookie'), '__Host-a9_attempt=abc');
    assert.equal(forwarded.headers.get('x-idempotency-key'), 'sample-key');
    assert.equal(await forwarded.text(), '{"proof":"test"}');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(response.headers.getSetCookie(), [
      '__Host-a9_attempt=abc; Secure; HttpOnly; SameSite=Lax; Path=/',
      '__Host-a9_session=def; Secure; HttpOnly; SameSite=Lax; Path=/',
    ]);
    assert.equal(await response.text(), '{"ok":true}');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('candidate proxy rejects other hosts and paths without forwarding', async () => {
  for (const url of ['https://app.a9.lat/api/me', 'https://elsewhere.pages.dev/api/me', `${origin}/not-api`, 'http://a9-v17-testnet-candidate.pages.dev/api/me']) {
    const response = await onRequest({ request: new Request(url) });
    assert.equal(response.status, 404, url);
  }
});

test('production pilot stays empty and candidate pilot contains the documented test wallet', () => {
  const toml = readFileSync(new URL('../../worker/wrangler.toml', import.meta.url), 'utf8');
  const production = toml.split('[env.production.vars]')[1].split('[env.candidate]')[0];
  const candidate = toml.split('[env.candidate.vars]')[1];
  assert.match(production, /^A9_PILOT_ALLOWLIST_WALLETS = ""$/m);
  const wallet = candidate.match(/^A9_PILOT_ALLOWLIST_WALLETS = "([^"]+)"$/m)?.[1];
  assert.equal(wallet, 'kQB0niqgx63K4_A6F5m3tE2_GuVwjKdP8BR_tiU9DXjQDz8H');
  assert.ok(normalizeTonAddress(wallet));
  assert.match(candidate, /^A9_PILOT_MODE = "allowlist"$/m);
});
