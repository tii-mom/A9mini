import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseBoc } from '../../worker/src/ton-cell.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'a9-multisig-'));
const project = join(dir, 'project');
const queryId = '18446744073709551615';
const rcRaw = '0:' + '12'.repeat(32);
let rc, opener, openerWallet;
after(() => rmSync(dir, { recursive: true, force: true }));

before(() => {
  // Run the real Tolk entrypoint against a deterministic local controller. The
  // adapter accepts only fork reads and never passes a network flag to Acton.
  for (const path of ['Acton.toml', '.acton', 'contracts', 'gen', 'tests']) {
    cpSync(join(root, 'v17', path), join(project, path), { recursive: true });
  }
  const source = readFileSync(join(root, 'ops/tolk/round_ops_v16.tolk'), 'utf8');
  writeFileSync(join(project, 'fixture.tolk'), 'import "@tests/helpers"\nimport "@acton/emulation/testing"\n' +
    source.replace('fun main() {', `fun main() {
      val fixture = setup();
      if (env<bool>("TEST_ACTIVE") ?? false) {
          openRound(fixture, 116000, 174000);
          if (!(env<bool>("TEST_EARLY") ?? false)) {
              testing.setNow(T0 + STAKE_WINDOW + OBS_WINDOW);
          }
      }`));
  const guard = readFileSync(join(root, 'ops/tolk/guardrail_proposal_v17.tolk'), 'utf8');
  writeFileSync(join(project, 'guard.tolk'), 'import "@tests/helpers"\nimport "@acton/emulation/testing"\n' +
    guard.replace('fun main() {', `fun main() {
      val f = setup();
      if (env<bool>("TEST_ACTIVE") ?? false) { openRound(f, 0, 150800); }
      if (env<bool>("TEST_EXITED") ?? false) {
        val owner = user(f, "cancel-exited", 200 * A9);
        stake(f, owner, 1, 100 * A9);
        stake(f, owner, 1, 100 * A9);
        earlyExit(f, owner, 1);
      }
      if (env<bool>("TEST_PENDING") ?? false) {
        net.send(f.roundOpener, createMessage({bounce:true, value:ton("0.1"), dest:f.rc,
          body: ProposeRoleUpdate { queryId:0, keeper:f.keeper, roundOpener:f.roundOpener, teamWallet:f.teamWallet }}));
        testing.setNow(T0 + 172800);
      }`));
  writeFileSync(join(project, 'address.tolk'), `import "@tests/helpers"
import "@acton/io"
fun main() { val f = setup(); println("FIXTURE_RC={}", f.rc); println("OPENER={}", f.roundOpener); println("JW={}", walletOf(f.master,f.roundOpener)); }`);
  const address = spawnSync('acton', ['script', 'address.tolk'], { cwd: project, encoding: 'utf8' });
  assert.equal(address.status, 0, address.stdout + address.stderr);
  rc = address.stdout.match(/^FIXTURE_RC=(\S+)/m)[1];
  opener = address.stdout.match(/^OPENER=(\S+)/m)[1];
  openerWallet = address.stdout.match(/^JW=(\S+)/m)[1];
  writeFileSync(join(dir, 'acton'), `#!/bin/sh
set -eu
[ "$#" -eq 4 ] && [ "$1" = script ] && [ "$2" = --fork-net ] && [ "$3" = testnet ] || exit 91
[ "$OPS_EXECUTE" = false ] && [ -z "\${A9_SIGNER_WALLET+x}" ] || exit 92
cd "$TEST_PROJECT"
case "$4" in
 ../ops/tolk/guardrail_proposal_v17.tolk) script=guard.tolk ;;
 ../ops/tolk/round_ops_v16.tolk) script=fixture.tolk ;;
 *) exit 91 ;;
esac
PATH="$TEST_ORIGINAL_PATH" exec acton script "$script"
`, { mode: 0o755 });
});

function run(args, extra = {}) {
  return spawnSync(process.execPath, [resolve(root, 'ops/scripts/round-ops.mjs'), '--protocol', 'v17',
    '--profile', 'testnet', '--export-multisig', '--query-id', queryId, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: dir + delimiter + process.env.PATH,
      TEST_ORIGINAL_PATH: process.env.PATH, TEST_PROJECT: project,
      A9_ROUND_CONTROLLER_ADDRESS: rc, OPS_EXECUTE: '1', OPS_CONFIRM: 'YES',
      OPS_CONFIRM_MAINNET: 'YES', ...extra },
  });
}
const open = ['--action', 'open-round', '--round', '1', '--twap', '116000', '--target', '174000'];
const settle = ['--action', 'settle-round', '--round', '1', '--qualified', '8', '--candle-hash', '0x1234',
  '--target', '174000', '--stake-close-at', '1086400'];

function decoded(result, amount, bits) {
  assert.equal(result.status, 0, result.stderr);
  const { message, summary } = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(message).sort(), ['address', 'amount', 'bounce', 'payloadBoc']);
  assert.equal(message.address, rc);
  assert.equal(message.amount, amount);
  assert.equal(message.bounce, true);
  const roots = parseBoc(message.payloadBoc);
  assert.equal(roots.length, 1);
  const [body] = roots;
  assert.equal(body.bits, bits);
  assert.equal(body.refs.length, 0);
  assert.equal(body.readBits(32, 64), BigInt(queryId));
  assert.equal(summary.queryId, queryId);
  assert.equal(summary.round, 1);
  assert.equal(summary.network, 'testnet');
  return { body, summary };
}

test('OpenRound exports one unsigned 0.10 GRAM transfer with the approved prices', () => {
  const { body, summary } = decoded(run(open), '100000000', 352);
  assert.equal(summary.action, 'open-round');
  assert.equal(body.readBits(0, 32), 0x52540001n);
  assert.equal(body.readBits(96, 128), BigInt(summary.twap24hUsdE8));
  assert.equal(body.readBits(224, 128), BigInt(summary.targetPriceUsdE8));
  assert.equal(summary.targetPriceUsdE8, '174000');
});

test('SettleRound exports the exact round, slots and evidence hash with 0.40 GRAM', () => {
  const { body, summary } = decoded(run(settle, { TEST_ACTIVE: 'true' }), '400000000', 392);
  assert.equal(summary.action, 'settle-round');
  assert.equal(body.readBits(0, 32), 0x52540002n);
  assert.equal(body.readBits(96, 32), 1n);
  assert.equal(body.readBits(128, 8), 8n);
  assert.equal(body.readBits(136, 256), 0x1234n);
  assert.equal(summary.candleHash, '4660');
});

test('incompatible modes, out-of-corridor price and unverified mainnet evidence produce no proposal', () => {
  writeFileSync(join(dir, 'raw.json'), '[]');
  for (const [args, reason] of [
    [[...open, '--execute'], /incompatible/],
    [[...open, '--offline'], /incompatible/],
    [[...open, '--target', '300000'], /corridor/],
    [[...open, '--query-id', (1n << 64n).toString()], /uint64/],
    [[...settle, '--profile', 'mainnet'], /manual.*forbidden/],
    [[...settle, '--profile', 'mainnet', '--candles-file', join(dir, 'raw.json')], /verified market settlement input bundle/],
  ]) {
    const r = run(args, { A9_ROUND_CONTROLLER_ADDRESS: rcRaw });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, reason);
    assert.equal(r.stdout, '');
  }
});

test('current controller state is required before export', () => {
  for (const [args, env, reason] of [
    [[...open, '--round', '2'], {}, /open-round mismatch/],
    [[...open, '--round', '2'], { TEST_ACTIVE: 'true' }, /previous round is still ACTIVE/],
    [settle, {}, /settle-round mismatch/],
    [settle, { TEST_ACTIVE: 'true', TEST_EARLY: 'true' }, /observation window/],
    [[...settle, '--target', '175000'], { TEST_ACTIVE: 'true' }, /target mismatch/],
    [[...settle, '--stake-close-at', '1'], { TEST_ACTIVE: 'true' }, /stakeCloseAt mismatch/],
  ]) {
    const r = run(args, env);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, reason);
    assert.equal(r.stdout, '');
  }
});

test('guardrail exports select the intended contract, query and opcode', () => {
  for (const [action, opcode, extra, state] of [
    ['cancel-empty', 0x52540006n, [], { TEST_ACTIVE:'true', TEST_EXITED:'true' }],
    ['emergency-abort', 0x52540007n, [], { TEST_ACTIVE:'true' }],
    ['propose-role', 0x52540008n, ['--keeper', rc, '--round-opener', opener, '--team-wallet', rc], {}],
    ['execute-role', 0x52540009n, [], { TEST_PENDING:'true' }],
    ['cancel-role', 0x5254000an, [], { TEST_PENDING:'true' }],
    ['top-up-pool', 0x0f8a7ea5n, ['--round-opener', opener, '--reward-add-raw', '12', '--team-add-raw', '3'], {}],
  ]) {
    const r = run(['--action', action, ...extra], state);
    assert.equal(r.status, 0, r.stderr);
    const {message} = JSON.parse(r.stdout);
    assert.equal(message.address, action === 'top-up-pool' ? openerWallet : rc);
    const [body] = parseBoc(message.payloadBoc);
    assert.equal(body.readBits(0, 32), opcode);
    assert.equal(body.readBits(32, 64), BigInt(queryId));
    if (action === 'top-up-pool') {
      const [payload] = body.refs;
      assert.equal(payload.readBits(0, 32), 0x52540011n);
      assert.equal(payload.readBits(32, 128), 12n);
      assert.equal(payload.readBits(160, 128), 3n);
    }
  }
});

test('DEX reference checks opening base while preserving the target corridor', () => {
  const bad = [...open, '--market-price-usd', '0.002'];
  assert.match(run(bad).stderr, /more than 5%/);
  const approved = run([...bad, '--force-price-override']);
  assert.equal(approved.status, 0, approved.stderr);
  assert.equal(JSON.parse(approved.stdout).summary.targetUsd, '0.00174000');
});

test('settlement archives all 12 source candles under the exported hash', () => {
  const start = 1086400;
  const candles = Array.from({length:12}, (_, i) => ({
    start: start + 3600 * i, end: start + 3600 * (i + 1), twapUsdE8: '174000',
  }));
  const source = join(dir, 'candles.json');
  writeFileSync(source, JSON.stringify(candles));
  const args = ['--action', 'settle-round', '--round', '1', '--target', '174000',
    '--stake-close-at', String(start), '--candles-file', source];
  const environment = {TEST_ACTIVE:'true', A9_CANDLE_ARCHIVE_DIR:dir};
  const result = run(args, environment);
  assert.equal(result.status, 0, result.stderr);
  const {summary} = JSON.parse(result.stdout);
  const hash = '0x' + BigInt(summary.candleHash).toString(16).padStart(64, '0');
  const archive = JSON.parse(readFileSync(join(dir, 'testnet', hash + '.json')));
  assert.deepEqual(archive, {roundId:1, targetPriceUsdE8:'174000', candleHash:hash, candles});
  assert.equal(run(args, environment).status, 0);
});
