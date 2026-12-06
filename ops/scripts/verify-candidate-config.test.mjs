import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPECTED_CANDIDATE, parseStrictWranglerToml, verifyCandidateConfig } from './verify-candidate-config.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '../..');
const WRANGLER_PATH = join(REPO_ROOT, 'worker/wrangler.toml');
const WRANGLER_TOML = readFileSync(WRANGLER_PATH, 'utf8');
const CLI_PATH = join(HERE, 'verify-candidate-config.mjs');

function replaceCandidateLine(toml, key, newLine) {
  const idx = toml.indexOf('[env.candidate.vars]');
  assert.ok(idx > 0);
  const before = toml.slice(0, idx);
  const after = toml.slice(idx);
  const re = new RegExp(`^${key}\\s*=.*$`, 'm');
  assert.match(after, re, `expected key ${key} in candidate vars`);
  return before + after.replace(re, newLine);
}

test('worker/wrangler.toml candidate section passes drift guard and production section stays locked', () => {
  const res = verifyCandidateConfig(WRANGLER_TOML, { targetEnv: 'candidate', baselineTomlText: WRANGLER_TOML });
  assert.equal(res.ok, true, `unexpected errors: ${res.errors.join('; ')}`);
  assert.deepEqual(res.errors, []);

  const stdout = execFileSync('node', [
    CLI_PATH,
    '--config', WRANGLER_PATH,
    '--baseline', WRANGLER_PATH,
    '--env', 'candidate',
  ], { encoding: 'utf8' });
  assert.equal(JSON.parse(stdout).ok, true);
});

test('production and candidate require the latest migration for readiness', () => {
  const parsed = parseStrictWranglerToml(WRANGLER_TOML);
  for (const section of ['env.production.vars', 'env.candidate.vars']) {
    assert.equal(parsed.sections.get(section).get('A9_REQUIRE_LATEST_MIGRATION').value, '1');
  }
});

test('every guarded candidate var fails when tampered or removed', () => {
  for (const [k, v] of Object.entries(EXPECTED_CANDIDATE.vars)) {
    const tamperedVal = v === '0' ? '1' : (v === '' ? 'kQB0niqgx63K4_A6F5m3tE2_GuVwjKdP8BR_tiU9DXjQDz8H' : `${v}_TAMPERED`);
    const tampered = replaceCandidateLine(WRANGLER_TOML, k, `${k} = "${tamperedVal}"`);
    const rTamper = verifyCandidateConfig(tampered, { targetEnv: 'candidate', baselineTomlText: WRANGLER_TOML });
    assert.equal(rTamper.ok, false, `tampering ${k} must fail`);
    assert.ok(rTamper.errors.some((e) => e.includes(k)), `error must mention ${k}`);

    const missing = replaceCandidateLine(WRANGLER_TOML, k, `# removed ${k}`);
    const rMissing = verifyCandidateConfig(missing, { targetEnv: 'candidate', baselineTomlText: WRANGLER_TOML });
    assert.equal(rMissing.ok, false, `removing ${k} must fail`);
    assert.ok(rMissing.errors.some((e) => e.includes('MISSING_VAR') && e.includes(k)));
  }
});

test('wrong env, wrong types, duplicate keys/sections, active cron, and production drift all fail', () => {
  assert.equal(verifyCandidateConfig(WRANGLER_TOML, { targetEnv: 'production' }).ok, false);
  assert.equal(verifyCandidateConfig(replaceCandidateLine(WRANGLER_TOML, 'A9_PRESALE_OPEN', 'A9_PRESALE_OPEN = 0')).ok, false);
  assert.equal(verifyCandidateConfig(replaceCandidateLine(WRANGLER_TOML, 'A9_CARD_MARKET_ENABLED', 'A9_CARD_MARKET_ENABLED = false')).ok, false);
  assert.equal(verifyCandidateConfig(`${WRANGLER_TOML}\nA9_PRESALE_OPEN = "0"\n`).ok, false);
  assert.equal(verifyCandidateConfig(`${WRANGLER_TOML}\n[env.candidate.vars]\nA9_PRESALE_OPEN = "1"\n`).ok, false);
  assert.equal(verifyCandidateConfig(WRANGLER_TOML.replace('crons = []', 'crons = ["*/1 * * * *"]')).ok, false);
  const prodDrift = WRANGLER_TOML.replace('A9_PRESALE_OPEN = "0"', 'A9_PRESALE_OPEN = "1"');
  const rProd = verifyCandidateConfig(prodDrift, { targetEnv: 'candidate', baselineTomlText: WRANGLER_TOML });
  assert.equal(rProd.ok, false);
  assert.ok(rProd.errors.some((e) => e.includes('PRODUCTION_SECTION_DRIFT')));
});
