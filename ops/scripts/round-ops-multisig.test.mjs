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
let rc, opener, openerWallet, storageBoc;
after(() => rmSync(dir, { recursive: true, force: true }));

before(() => {
  // Run the real Tolk entrypoint against a deterministic local controller. The
  // adapter accepts only fork reads and never passes a network flag to Acton.
  for (const path of ['Acton.toml', '.acton', 'contracts', 'gen', 'tests']) {
    cpSync(join(root, 'v17', path), join(project, path), { recursive: true });
  }
  const source = readFileSync(join(root, 'ops/tolk/round_ops_v17.tolk'), 'utf8');
  writeFileSync(join(project, 'fixture.tolk'), 'import "@tests/helpers"\nimport "@acton/emulation/testing"\n' +
    source.replace('fun main() {', `fun main() {
      val rewardPool: uint128 = (env<bool>("A9_TEST_DUST") ?? false) ? 9 : 2 * ROUND_REWARD;
      val fixture = setup(rewardPool, 2 * TEAM_ROUND);
      if (env<bool>("A9_TEST_ACTIVE") ?? false) {
          openRound(fixture, 116000, 174000);
          if (!(env<bool>("A9_TEST_EARLY") ?? false)) {
              testing.setNow(T0 + STAKE_WINDOW + OBS_WINDOW);
          }
      }`));
  const guard = readFileSync(join(root, 'ops/tolk/guardrail_proposal_v17.tolk'), 'utf8');
  writeFileSync(join(project, 'guard.tolk'), 'import "@tests/helpers"\nimport "@acton/emulation/testing"\n' +
    guard.replace('fun main() {', `fun main() {
      val f = setup(2 * ROUND_REWARD, 2 * TEAM_ROUND);
      if (env<bool>("A9_TEST_ACTIVE") ?? false) {
        openRound(f, 0, 150800);
        if (env<bool>("A9_TEST_AFTER_LOCK") ?? false) {
          testing.setNow(T0 + STAKE_WINDOW);
        }
      }
      if (env<bool>("A9_TEST_EXITED") ?? false) {
        val owner = user(f, "cancel-exited", 200 * A9);
        stake(f, owner, 1, 100 * A9);
        stake(f, owner, 1, 100 * A9);
        earlyExit(f, owner, 1);
      }
      if (env<bool>("A9_TEST_RETRY") ?? false) {
        val refundUser = user(f, "retry-alice", 10 * A9);
        transfer(refundUser, walletOf(f.master, refundUser), f.rc, 5 * A9, ton("0.01"), emptyPayload(), ton("0.2"));
      }
      if (env<bool>("A9_TEST_PENDING") ?? false) {
        val nextOpener = user(f, "next-opener", 0);
        net.send(f.roundOpener, createMessage({bounce:true, value:ton("0.1"), dest:f.rc,
          body: ProposeRoleUpdate { queryId:0, keeper:f.keeper, roundOpener:nextOpener, teamWallet:f.teamWallet }}));
        if (!(env<bool>("A9_TEST_UNACCEPTED") ?? false)) {
          net.send(nextOpener, createMessage({bounce:true, value:ton("0.1"), dest:f.rc,
            body: AcceptRoleUpdate { queryId:1 }}));
        }
        testing.setNow(T0 + 172800);
      }`));
  writeFileSync(join(project, 'address.tolk'), `import "@tests/helpers"
import "@acton/io"
import "@acton/types/transaction"
import "@acton/emulation/testing"
fun main() { val f = setup(2 * ROUND_REWARD, 2 * TEAM_ROUND); val state = testing.getAccountState(f.rc)!.storage.state; assert (state is TlbAccountStateActive) throw 101; println("STORAGE={}", state.stateInit.data!); println("FIXTURE_RC={}", f.rc); println("OPENER={}", f.roundOpener); println("JW={}", walletOf(f.master,f.roundOpener)); }`);
  const address = spawnSync('acton', ['script', 'address.tolk'], { cwd: project, encoding: 'utf8' });
  assert.equal(address.status, 0, address.stdout + address.stderr);
  rc = address.stdout.match(/^FIXTURE_RC=(\S+)/m)[1];
  storageBoc = Buffer.from(address.stdout.match(/^STORAGE=([0-9a-f]+)$/mi)[1], "hex").toString("base64");
  opener = address.stdout.match(/^OPENER=(\S+)/m)[1];
  openerWallet = address.stdout.match(/^JW=(\S+)/m)[1];
  writeFileSync(join(dir, 'acton'), `#!/bin/sh
set -eu
[ "$#" -eq 4 ] && [ "$1" = script ] && [ "$2" = --fork-net ] && [ "$3" = testnet ] || exit 91
[ "$OPS_EXECUTE" = false ] && [ -z "\${A9_SIGNER_WALLET+x}" ] || exit 92
cd "$A9_TEST_PROJECT"
case "$4" in
 ../ops/tolk/guardrail_proposal_v17.tolk) script=guard.tolk ;;
 ../ops/tolk/round_ops_v17.tolk) script=fixture.tolk ;;
 *) exit 91 ;;
esac
PATH="$A9_TEST_ORIGINAL_PATH" exec acton script "$script"
`, { mode: 0o755 });
});

function run(args, extra = {}) {
  return spawnSync(process.execPath, [resolve(root, 'ops/scripts/round-ops.mjs'), '--protocol', 'v17',
    '--profile', 'testnet', '--export-multisig', '--query-id', queryId, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: dir + delimiter + process.env.PATH,
      A9_TEST_ORIGINAL_PATH: process.env.PATH, A9_TEST_PROJECT: project,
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
  assert.deepEqual(summary.rewardBudget, {
    baseRaw: '140000000000000000', carryRaw: '0', totalRaw: '140000000000000000',
  });
});

test('SettleRound exports the exact round, slots and evidence hash with 0.40 GRAM', () => {
  const { body, summary } = decoded(run(settle, { A9_TEST_ACTIVE: 'true' }), '400000000', 392);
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
    [[...open, '--round', '2'], { A9_TEST_ACTIVE: 'true' }, /previous round is still ACTIVE/],
    [open, { A9_TEST_DUST: 'true' }, /no reward available/],
    [settle, {}, /settle-round mismatch/],
    [settle, { A9_TEST_ACTIVE: 'true', A9_TEST_EARLY: 'true' }, /observation window/],
    [[...settle, '--target', '175000'], { A9_TEST_ACTIVE: 'true' }, /target mismatch/],
    [[...settle, '--stake-close-at', '1'], { A9_TEST_ACTIVE: 'true' }, /stakeCloseAt mismatch/],
  ]) {
    const r = run(args, env);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, reason);
    assert.equal(r.stdout, '');
  }
});

test('guardrail exports select the intended contract, query and opcode', () => {
  for (const [action, opcode, extra, state] of [
    ['cancel-empty', 0x52540006n, [], { A9_TEST_ACTIVE:'true', A9_TEST_EXITED:'true' }],
    ['emergency-abort', 0x52540007n, [], { A9_TEST_ACTIVE:'true' }],
    ['propose-role', 0x52540008n, ['--keeper', opener, '--round-opener', opener, '--team-wallet', opener], {}],
    ['accept-role', 0x5254000bn, [], { A9_TEST_PENDING:'true', A9_TEST_UNACCEPTED:'true' }],
    ['execute-role', 0x52540009n, [], { A9_TEST_PENDING:'true' }],
    ['cancel-role', 0x5254000an, [], { A9_TEST_PENDING:'true' }],
    ['retry-user-payout', 0x5254000cn, ['--payout-id', '1'], { A9_TEST_RETRY:'true' }],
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
    if (action === 'retry-user-payout') {
      assert.equal(body.readBits(96, 32), 1n);
    }
  }
  assert.notEqual(run(['--action', 'emergency-abort'], { A9_TEST_ACTIVE:'true', A9_TEST_AFTER_LOCK:'true' }).status, 0);
  assert.notEqual(run(['--action', 'execute-role'], { A9_TEST_PENDING:'true', A9_TEST_UNACCEPTED:'true' }).status, 0);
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
  const environment = {A9_TEST_ACTIVE:'true', A9_CANDLE_ARCHIVE_DIR:dir};
  const result = run(args, environment);
  assert.equal(result.status, 0, result.stderr);
  const {summary} = JSON.parse(result.stdout);
  const hash = '0x' + BigInt(summary.candleHash).toString(16).padStart(64, '0');
  const archive = JSON.parse(readFileSync(join(dir, 'testnet', hash + '.json')));
  assert.deepEqual(archive, {roundId:1, targetPriceUsdE8:'174000', candleHash:hash, candles});
  assert.equal(run(args, environment).status, 0);
});

test('loopback console API enforces origin and units and exports real fork-checked messages', async () => {
  const {createConsoleServer} = await import('../deploy-console/server.mjs');
  const {buildProposal} = await import('../deploy-console/round-api.mjs');
  const profile='testnet', controller=rc;
  const status=async()=>({currentRoundId:0,nextRewardBudget:{totalRaw:'140000000000000000'},status:'UNOPENED',p0:'116000',totalStakeRaw:'0',roundOpener:opener,treasury:opener,pendingTeamReleaseRaw:'0',stakeCloseAt:Math.floor(Date.now()/1000)+3600});
  let dustOnly = false;
  const build=input=>buildProposal(input,{
    status:async()=>({...await status(), ...(dustOnly ? {poolRemainingRaw:'9',nextRewardBudget:{totalRaw:'0'}} : {}),
      ...(input.action.includes('abort') || input.action==='cancel-empty' ? {currentRoundId:1,status:'ACTIVE',stakeCloseAt:Math.floor(Date.now()/1000)+3600} : {})}),
    exporter:async(args)=>{
      const r=run(args,{A9_TEST_ACTIVE:input.roundId?'true':'false'});
      assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
    },
  });
  const server=createConsoleServer({build});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  async function post(fields, extra={}) {
    const res=await fetch(origin+'/api/ops/build-proposal',{method:'POST',headers:{'content-type':'application/json',origin,...extra},
      body:JSON.stringify({profile,controller,roundId:0,action:'open-round',nextRound:'1',target:'0.00174',...fields})});
    return [res.status,await res.json()];
  }
  try {
    assert.equal((await post({},{origin:'https://other.invalid'}))[0],403);
    assert.equal((await post({},{host:'other.invalid',origin:'http://other.invalid'}))[0],403);
    assert.equal((await post({target:'0.003'}))[0],400);
    assert.equal((await post({market:'0.004'}))[0],400);
    dustOnly = true;
    assert.equal((await post({}))[0],400);
    dustOnly = false;
    const [code,ok]=await post({market:'0.004',override:true});
    assert.equal(code,200,JSON.stringify(ok));
    const body=parseBoc(ok.data.proposal.message.payloadBoc)[0];
    assert.equal(body.readBits(224,128),174000n);
    assert.equal(ok.data.proposal.summary.rewardBudget.totalRaw,'140000000000000000');
    for(const [action,op] of [['cancel-empty',0x52540006n],['emergency-abort',0x52540007n]]) {
      const [status,r]=await post({action,roundId:1});assert.equal(status,200,JSON.stringify(r));
      assert.equal(parseBoc(r.data.proposal.message.payloadBoc)[0].readBits(0,32),op);
    }
    const [top,r]=await post({action:'top-up-pool',reward:'1400000000.000000001',team:'240000000'});
    assert.equal(top,200,JSON.stringify(r));
    const [payload]=parseBoc(r.data.proposal.message.payloadBoc)[0].refs;
    assert.equal(payload.readBits(32,128),1400000000000000001n);
    assert.equal(payload.readBits(160,128),240000000000000000n);
  } finally {await new Promise(resolve=>server.close(resolve));}
});


test('TonCenter state adapter decodes v17.3 balances, next reward budget, governance config and pending timelock', async () => {
  const {roundStatus} = await import('../deploy-console/round-api.mjs');
  const {cellFromBits, serializeBoc} = await import('../../worker/src/ton-cell.mjs');
  const {parseTonAddress} = await import('../../a9-mini-app/js/v15-tx.js');
  const role = parseTonAddress(opener);
  const roleBits = '10000000000' + [...role.hash].map(v=>v.toString(2).padStart(8,'0')).join('');
  const roleSlice = await serializeBoc(cellFromBits(roleBits));
  const pending = await serializeBoc(cellFromBits(roleBits.repeat(3) + (1234567).toString(2).padStart(64,'0') + '1'));
  const codeHash = JSON.parse(readFileSync(join(root,'v17/build/RoundController.json'))).hash;
  let pendingEntry = {type:'cell',value:pending};
  const mock = async(url, request) => {
    assert.equal(new URL(url).host,'testnet.toncenter.com');
    let data;
    if (!request.body) data={accounts:[{address:rc,status:'active',code_hash:codeHash,data_boc:storageBoc}]};
    else {
      const {method} = JSON.parse(request.body);
      if (method==='get_pending_role_update') {
        data={exit_code:0,stack:[pendingEntry]};
      } else if (method==='get_governance_config') {
        data={exit_code:0,stack:[
          {type:'slice',value:roleSlice},
          {type:'slice',value:roleSlice},
          {type:'slice',value:roleSlice},
          {type:'slice',value:roleSlice},
          {type:'num',value:'172800'},
          {type:'num',value:'604800'},
        ]};
      } else {
        const numeric = {
          get_protocol_state: [1,0,'1400000000000000000',2,3,0,0,0,0,0],
          get_round: [1,174000,116000,100,200,0,500,0,0,0,0,0,0,0,0,0],
          get_reward_pool_budget: ['1400000000000000000','240000000000000000','140000000000000000',2],
        }[method];
        data={exit_code:0,stack:numeric.map(value=>({type:'num',value:String(value)}))};
      }
    }
    return {ok:true,json:async()=>data};
  };
  const s=await roundStatus('testnet',rc,mock);
  assert.equal(s.poolRemainingRaw,'1400000000000000000');
  assert.equal(s.rewardFundedRaw,'1400000000000000000');
  assert.equal(s.teamFundedRaw,'240000000000000000');
  assert.equal(s.treasury,s.roundOpener);
  assert.equal(s.roleTimelockSeconds,172800);
  assert.deepEqual(s.nextRewardBudget,{
    baseRaw:'140000000000000000',carryRaw:'2',totalRaw:'140000000000000002',
  });
  assert.equal(s.totalStakeRaw,'500');
  assert.equal(s.status,'ACTIVE');
  assert.equal(s.pendingRoleUpdate.executeAfter,1234567);
  assert.equal(s.pendingRoleUpdate.newOpenerAccepted,true);
  assert.equal(s.pendingRoleUpdate.keeper,s.roundOpener);
  pendingEntry = {type:'list',value:[]};
  assert.equal((await roundStatus('testnet',rc,mock)).pendingRoleUpdate,null);
  await assert.rejects(roundStatus('testnet-fast',rc,mock),/时序/);
});
