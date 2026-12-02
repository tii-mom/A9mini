import { GENESIS_BATCH_1_CAPS as caps } from './quest-card-engine.mjs';
import { canonicalJson, sha256 } from './card-supply-proof.mjs';

export const multisigAddress = 'EQDtbJ7mPyIeIJ1KxNiaMxRbm5ytYtGg6THOi_zgVcKX3vK5';
export const emptyRoot = '0'.repeat(64);
export const countFields = Object.freeze(['mintedCount', 'remainingCount', 'fusionMintedCount', 'burnedByFusionCount', 'consumedInRoundCount', 'activeCirculatingCount']);

export function genesisPayload() {
  return { anchorKind: 'GENESIS_CAP_COMMITMENT', batchId: caps.batchId, snapshotSeq: 0, roundId: null, caps, merkleRoot: emptyRoot };
}

export function snapshotPayload({ batchId, roundId, snapshotSeq, pools, merkleRoot }) {
  if (batchId !== caps.batchId || !Number.isSafeInteger(roundId) || roundId < 1 || roundId > caps.endRound ||
      !Number.isSafeInteger(snapshotSeq) || snapshotSeq < 1 || !/^[a-f0-9]{64}$/.test(merkleRoot) ||
      !Array.isArray(pools) || pools.length !== Object.keys(caps.pools).length) throw new Error('invalid snapshot header');
  const ordered = Object.entries(caps.pools).map(([poolKey, maxSupply]) => {
    const pool = pools.find(item => item.poolKey === poolKey);
    if (pool?.maxSupply !== maxSupply || !countFields.every(key => Number.isSafeInteger(pool[key]) && pool[key] >= 0) ||
        pool.remainingCount + pool.mintedCount !== maxSupply ||
        pool.activeCirculatingCount + pool.burnedByFusionCount + pool.consumedInRoundCount !== pool.mintedCount + pool.fusionMintedCount) {
      throw new Error('invalid pool counts: ' + poolKey);
    }
    return { poolKey, maxSupply, ...Object.fromEntries(countFields.map(key => [key, pool[key]])) };
  });
  return { anchorKind: 'SUPPLY_SNAPSHOT', batchId, roundId, snapshotSeq, pools: ordered, merkleRoot };
}

export async function encodeAnchor(payload) {
  const payloadJson = canonicalJson(payload);
  const payloadSha256 = await sha256(payloadJson);
  const comment = ['A9_CARD_V1', payload.batchId, payload.anchorKind, payload.snapshotSeq, payloadSha256].join(':');
  return { payloadJson, payloadSha256, destination: multisigAddress, amountNano: '10000000', comment };
}
