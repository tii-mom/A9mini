import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./setup-tg-bot.mjs', import.meta.url));

test('Bot setup refuses secrets in command arguments without echoing their values', () => {
  for (const arg of ['--bot-token', '--secret', '--bot-token=example-secret', '--secret=example-secret']) {
    const result = spawnSync(process.execPath, [script, arg, 'example-secret'], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Do not pass secrets in arguments/);
    assert.doesNotMatch(result.stderr, /example-secret/);
  }
});
