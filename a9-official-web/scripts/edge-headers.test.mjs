import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../cloudflare/worker.mjs';

test('official edge serves wallet metadata with CORS and keeps runtime configuration fresh', async () => {
  const env = { ASSETS: { fetch: async () => new Response('fixture', { headers: { 'cache-control': 'public, max-age=31536000' } }) } };
  for (const path of ['/a9.json', '/tonconnect-manifest.json', '/assets/token/a9-token.svg']) {
    const response = await worker.fetch(new Request(`https://a9.lat${path}`), env);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.match(response.headers.get('cache-control'), /max-age=(?:300|86400)/);
    assert.match(response.headers.get('content-security-policy'), /script-src 'self' https:\/\/telegram\.org/);
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'self' https:\/\/web\.telegram\.org https:\/\/\*\.telegram\.org https:\/\/t\.me/);
  }
  for (const path of ['/', '/app/js/runtime-config.js']) {
    const response = await worker.fetch(new Request(`https://a9.lat${path}`), env);
    assert.equal(response.headers.get('cache-control'), 'no-cache, must-revalidate');
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
});
