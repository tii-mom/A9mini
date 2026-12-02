import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { exportAnchor } from './card-supply-anchor.mjs';
import { holdingsMerkleRoot } from '../../worker/src/card-supply-proof.mjs';
import { GENESIS_BATCH_1_CAPS as caps } from '../../worker/src/quest-card-engine.mjs';

test('commitment reproducibly exports a self-transfer comment with the canonical cap digest', async () => {
  const anchor = await exportAnchor('genesis-commitment');
  assert.equal(anchor.amountNano, '10000000');
  assert.equal(anchor.payloadSha256, createHash('sha256').update(anchor.payloadJson).digest('hex'));
  assert.ok(anchor.comment.endsWith(anchor.payloadSha256));
  assert.deepEqual(JSON.parse(anchor.payloadJson).caps, caps);
});

test('holdings use ordered raw SHA-256 child hashes and duplicate odd nodes', async () => {
  const holdings = ['C','A','B'].map(walletKey => ({walletKey,t1Bound:1,t1:0,t2:0,t3:0,t4:0,t5:0}));
  const hash = bytes => createHash('sha256').update(bytes).digest();
  const [a,b,c] = ['A','B','C'].map(key => hash('A9_CARD_LEAF_V1:batch_1:' + key + ':1:0:0:0:0:0'));
  const expected = hash(Buffer.concat([hash(Buffer.concat([a,b])),hash(Buffer.concat([c,c]))])).toString('hex');
  assert.equal(await holdingsMerkleRoot('batch_1', holdings), expected);
  assert.equal(await holdingsMerkleRoot('batch_1', []), '0'.repeat(64));
  await assert.rejects(holdingsMerkleRoot('batch_1', [holdings[0], holdings[0]]));
});

test('snapshot exporter verifies circulation and omits private holdings', async () => {
  const pools = Object.entries(caps.pools).map(([poolKey,maxSupply]) => ({ poolKey,maxSupply,remainingCount:maxSupply,mintedCount:0,fusionMintedCount:0,burnedByFusionCount:0,consumedInRoundCount:0,activeCirculatingCount:0 }));
  const input = {batchId:'batch_1',roundId:1,snapshotSeq:1,holdings:[],pools};
  const output = await exportAnchor('supply-snapshot',input);
  assert.equal(JSON.parse(output.payloadJson).merkleRoot, '0'.repeat(64));
  assert.ok(!output.payloadJson.includes('holdings'));
  pools[0].mintedCount = 1;
  pools[0].remainingCount = pools[0].maxSupply - 1;
  pools[0].activeCirculatingCount = 1;
  await assert.rejects(exportAnchor('supply-snapshot', input));
  const withUnbound = await exportAnchor('supply-snapshot', {
    ...input,
    unboundLegacyActiveCards: 1,
    unboundLegacyByPool: Object.fromEntries(Object.keys(caps.pools).map((k, idx) => [k, idx === 0 ? 1 : 0])),
  });
  assert.equal(JSON.parse(withUnbound.payloadJson).unboundLegacyActiveCards, 1);
});
