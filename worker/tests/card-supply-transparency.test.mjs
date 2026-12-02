import assert from 'node:assert/strict';
import test from 'node:test';
import { QuestCardEngine, GENESIS_BATCH_1_CAPS } from '../src/quest-card-engine.mjs';
import { D1QuestCardEngine } from '../src/d1-quest-card-store.mjs';
import { readTransparency, registerAnchor } from '../src/card-supply-transparency.mjs';
import { exportAnchor } from '../../ops/scripts/card-supply-anchor.mjs';
import { createSqliteD1, MIGRATIONS } from './helpers/test-env.mjs';
import { createApiRouter } from '../src/api.mjs';
import { AuditLog } from '../src/audit-log.mjs';

const wallet = '0:' + '11'.repeat(32);

test('memory batch caps isolate bound and tradable T1, and fusion burns 10 without mint debit', async () => {
  const engine = new QuestCardEngine({ teamWalletAddress: wallet });
  const newbie = await engine.claimNewbieCards({ userId: 'newbie', walletAddress: wallet }, 100);
  const direct = await engine.mintCard({ userId: 'trader', walletAddress: wallet, tier: 'T1', tradable: true, sourceKind: 'CHEST' }, 101);
  assert.equal(newbie.count, 20);
  assert.equal(engine.batchMinted.get('T1_NEWBIE_BOUND'), 20);
  assert.equal(engine.batchMinted.get('T1_TRADABLE'), 1);
  await engine.fuseCards({ userId: 'newbie', walletAddress: wallet, cardIds: newbie.cards.slice(0, 10).map(card => card.cardId) }, 102);
  assert.equal(engine.batchMinted.get('T2_TRADABLE') || 0, 0);
  assert.equal([...engine.cards.values()].filter(card => card.status === 'FUSED_BURNED').length, 10);
  assert.equal(direct.tradable, true);
  const view = await readTransparency(engine, 1);
  assert.equal(view.pools.find(pool => pool.poolKey === 'T1_NEWBIE_BOUND').mintedCount, 20);
  assert.equal(view.conservation.totalFusionMintedCards, 1);
  assert.equal(view.conservation.totalBurnedByFusionCards, 10);
  assert.ok(view.currentMerkleRoot);
  assert.equal(JSON.stringify(view).includes(wallet), false);
});

test('memory compare-and-set at the final slot allows only one concurrent direct mint', async () => {
  const engine = new QuestCardEngine();
  engine.batchMinted.set('T1_TRADABLE', GENESIS_BATCH_1_CAPS.pools.T1_TRADABLE - 1);
  const results = await Promise.allSettled([
    engine.mintCard({ userId: 'one', tier: 'T1', tradable: true }, 100),
    engine.mintCard({ userId: 'two', tier: 'T1', tradable: true }, 100),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'BATCH_SUPPLY_CAP_REACHED');
});

test('D1 compare-and-set rejects an exhausted batch and old schemas fail closed', async () => {
  const db = createSqliteD1(MIGRATIONS);
  const engine = new D1QuestCardEngine({ db });
  await db.prepare("UPDATE quest_card_batch_caps SET max_supply=1,minted_count=0 WHERE pool_key='T1_TRADABLE'").run();
  const results = await Promise.allSettled([
    engine.mintCard({ userId: 'one', tier: 'T1', tradable: true }, 100),
    engine.mintCard({ userId: 'two', tier: 'T1', tradable: true }, 100),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'BATCH_SUPPLY_CAP_REACHED');
  await db.prepare("UPDATE quest_card_batch_caps SET max_supply=300000 WHERE pool_key='T1_TRADABLE'").run();
  const liveView = await readTransparency(engine, 1);
  assert.equal(liveView.pools.find(pool => pool.poolKey === 'T1_TRADABLE').mintedCount, 1);
  assert.equal(liveView.currentMerkleRoot, null);
  const oldEngine = new D1QuestCardEngine({ db: createSqliteD1(MIGRATIONS.slice(0, 30)) });
  assert.equal((await readTransparency(oldEngine, null)).migrationRequired, true);
  await assert.rejects(oldEngine.mintCard({ userId: 'old', tier: 'T1', tradable: true }), error => error.code === 'MIGRATION_0031_REQUIRED');
});

test('anchor registration verifies payload digest and enforces sequence and transaction uniqueness', async () => {
  const engine = new QuestCardEngine();
  const genesis = await exportAnchor('genesis-commitment');
  const base = {
    anchorKind: 'GENESIS_CAP_COMMITMENT', batchId: 'batch_1', snapshotSeq: 0,
    merkleRoot: '0'.repeat(64), payloadJson: genesis.payloadJson, payloadSha256: genesis.payloadSha256,
    chainTxHash: 'a'.repeat(64), anchorAddress: genesis.destination, anchoredAt: 100,
  };
  const audit = { path: '/api/admin/cards/supply-anchors', actorHint: 'admin', clientIp: null };
  const record = await registerAnchor(engine, base, audit, 101);
  assert.equal(record.chainTxHash, base.chainTxHash);
  await assert.rejects(registerAnchor(engine, base, audit, 101), error => error.code === 'ANCHOR_CONFLICT');
  await assert.rejects(registerAnchor(engine, { ...base, payloadSha256: 'b'.repeat(64), chainTxHash: 'c'.repeat(64) }, audit, 101), error => error.code === 'INVALID_SUPPLY_ANCHOR');

  const dbEngine = new D1QuestCardEngine({ db: createSqliteD1(MIGRATIONS) });
  await registerAnchor(dbEngine, base, audit, 101);
  const pools = Object.entries(GENESIS_BATCH_1_CAPS.pools).map(([poolKey, maxSupply]) => ({
    poolKey, maxSupply, mintedCount: 0, remainingCount: maxSupply, fusionMintedCount: 0,
    burnedByFusionCount: 0, consumedInRoundCount: 0, activeCirculatingCount: 0,
  }));
  const snapshot = await exportAnchor('supply-snapshot', { batchId: 'batch_1', roundId: 1, snapshotSeq: 1, holdings: [], pools });
  const snapshotBody = {
    anchorKind: 'SUPPLY_SNAPSHOT', batchId: 'batch_1', snapshotSeq: 1,
    merkleRoot: '0'.repeat(64), payloadJson: snapshot.payloadJson, payloadSha256: snapshot.payloadSha256,
    chainTxHash: base.chainTxHash, anchorAddress: snapshot.destination, anchoredAt: 100,
  };
  await assert.rejects(registerAnchor(dbEngine, snapshotBody, audit, 101), error => error.code === 'ANCHOR_CONFLICT');
});

test('public route returns aggregate-only data and admin route audits auth, digest validation, and registration', async () => {
  const db = createSqliteD1(MIGRATIONS);
  const engine = new D1QuestCardEngine({ db });
  const auditLog = new AuditLog({ db });
  const route = createApiRouter({
    env: { A9_ADMIN_TOKEN: 'supply-test-token' },
    stateStore: { getProtocolState: () => ({ currentRoundId: 1 }) },
    questCardEngine: engine,
    auditLog,
  });
  const publicResult = await route({ method: 'GET', pathname: '/api/cards/supply-transparency' });
  assert.equal(publicResult.status, 200);
  assert.equal(publicResult.body.data.pools.length, 6);
  assert.equal(JSON.stringify(publicResult.body.data).includes(wallet), false);
  assert.equal(publicResult.body.data.currentMerkleRoot, '0'.repeat(64));
  const unauthorized = await route({ method: 'POST', pathname: '/api/admin/cards/supply-anchors', body: {} });
  assert.equal(unauthorized.status, 401);
  const genesis = await exportAnchor('genesis-commitment');
  const body = {
    anchorKind: 'GENESIS_CAP_COMMITMENT', batchId: 'batch_1', snapshotSeq: 0,
    merkleRoot: '0'.repeat(64), payloadJson: genesis.payloadJson, payloadSha256: genesis.payloadSha256,
    chainTxHash: 'd'.repeat(64), anchorAddress: genesis.destination, anchoredAt: 100,
  };
  const headers = { 'x-a9-admin-token': 'supply-test-token' };
  const badDigest = await route({ method: 'POST', pathname: '/api/admin/cards/supply-anchors', headers, body: { ...body, payloadSha256: 'e'.repeat(64) } });
  assert.equal(badDigest.status, 400);
  const saved = await route({ method: 'POST', pathname: '/api/admin/cards/supply-anchors', headers, body });
  assert.equal(saved.status, 200);
  const duplicate = await route({ method: 'POST', pathname: '/api/admin/cards/supply-anchors', headers, body: { ...body, chainTxHash: 'd'.repeat(64) } });
  assert.equal(duplicate.status, 409);
  const rows = await auditLog.listRecent();
  assert.deepEqual(rows.map(row => row.statusCode), [409, 200, 400, 401]);
  assert.ok(!JSON.stringify(rows).includes('supply-test-token'));
  assert.equal(Number((await db.prepare('SELECT COUNT(*) AS n FROM quest_card_supply_anchors').first()).n), 1);
});
