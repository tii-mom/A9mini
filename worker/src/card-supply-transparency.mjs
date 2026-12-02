import { GENESIS_BATCH_1_CAPS as caps, QuestCardError, supplyPoolKey } from './quest-card-engine.mjs';
import { holdingsMerkleRoot, holdingFields, canonicalJson, sha256 } from './card-supply-proof.mjs';
import { genesisPayload, snapshotPayload, multisigAddress } from './card-supply-anchor.mjs';

const { pools: limits, ...batch } = caps;
const fields = ['mintedCount','fusionMintedCount','burnedByFusionCount','consumedInRoundCount','activeCirculatingCount'];

export async function readTransparency(engine, roundId) {
  const pools = Object.entries(limits).map(([poolKey,maxSupply]) => ({
    poolKey, tier: poolKey.slice(0,2), tradable: poolKey.endsWith('TRADABLE'), maxSupply,
    ...Object.fromEntries(fields.map(key => [key,0])), boundOriginalMintedCount: 0,
  }));
  let groups, anchors;
  if (engine.db) {
    try {
      const [capRows, cardRows, anchorRows] = await Promise.all([
        engine.db.prepare("SELECT pool_key,max_supply,minted_count FROM quest_card_batch_caps WHERE batch_id='batch_1'").all(),
        engine.db.prepare(`SELECT owner_wallet_key AS walletKey, owner_user_id AS accountId,tier,tradable,
          source_kind='FUSION' AS fusion,status,COUNT(*) AS n FROM quest_cards GROUP BY owner_wallet_key,owner_user_id,tier,tradable, fusion,status`).all(),
        engine.db.prepare(`SELECT anchor_kind AS anchorKind,snapshot_seq AS snapshotSeq,round_id AS roundId,
          payload_sha256 AS payloadSha256,merkle_root AS merkleRoot,chain_tx_hash AS chainTxHash,
          anchor_address AS anchorAddress,anchored_at AS anchoredAt FROM quest_card_supply_anchors
          WHERE batch_id='batch_1' AND chain_tx_hash IS NOT NULL ORDER BY created_at DESC,snapshot_seq DESC LIMIT 20`).all(),
      ]);
      if (capRows.results.length !== pools.length) throw new Error('incomplete first batch caps');
      for (const pool of pools) {
        const row = capRows.results.find(row => row.pool_key === pool.poolKey);
        if (row?.max_supply !== pool.maxSupply) throw new Error('unexpected first batch cap');
        pool.mintedCount = row.minted_count;
      }
      groups = cardRows.results;
      anchors = anchorRows.results;
    } catch (error) {
      if (/no such table: .*quest_card_(batch_caps|supply_anchors)/i.test(String(error))) {
        return { migrationRequired: true, batch, pools: null, conservation: null, anchors: null, currentMerkleRoot: null, liveSnapshotDigest: null, roundSupplyCaps: null };
      }
      throw error;
    }
  } else {
    groups = Array.from(engine.cards.values(), c => ({walletKey:c.ownerWalletKey, accountId:c.ownerUserId, tier:c.tier,tradable:c.tradable,fusion:c.sourceKind==='FUSION',status:c.status,n:1}));
    for (const p of pools) p.mintedCount = engine.batchMinted.get(p.poolKey) || 0;
    anchors = engine.anchors.slice(-20).reverse();
  }
  const holdings = new Map();
  let unboundCount = 0;
  for (const row of groups) {
    const pool = pools.find(p => p.poolKey === supplyPoolKey(row.tier,row.tradable));
    if (row.fusion) pool.fusionMintedCount += row.n;
    else if (!row.tradable && !row.fusion) pool.boundOriginalMintedCount += row.n;
    if (row.status === 'FUSED_BURNED') pool.burnedByFusionCount += row.n;
    else if (row.status === 'CONSUMED') pool.consumedInRoundCount += row.n;
    else {
      pool.activeCirculatingCount += row.n;
      if (!row.walletKey) { unboundCount += row.n; continue; }
      const wallet = holdings.get(row.walletKey) ?? {walletKey:row.walletKey,...Object.fromEntries(holdingFields.map(k => [k,0]))};
      wallet[row.tier==='T1' && !row.tradable ? 't1Bound' : row.tier.toLowerCase()] += row.n;
      holdings.set(row.walletKey,wallet);
    }
  }
  for (const p of pools) p.remainingCount = p.maxSupply-p.mintedCount;
  const sum = field => pools.reduce((n,p) => n+p[field],0);
  const conservation = {
    tradableOriginalNominalCapA9: batch.tradableOriginalNominalCapA9,
    tradableOriginalMintedNominalA9: String(pools.filter(p=>p.tradable).reduce((n,p)=>n+(p.mintedCount-p.boundOriginalMintedCount)*10**(Number(p.tier[1])+1),0)),
    totalOriginalMintedCards:sum('mintedCount'), totalFusionMintedCards:sum('fusionMintedCount'),
    totalBurnedByFusionCards:sum('burnedByFusionCount'), totalConsumedInRoundCards:sum('consumedInRoundCount'),
    activeCirculatingCards:sum('activeCirculatingCount'), batchConsumptionRateBps: Math.floor(10000*sum('mintedCount')/sum('maxSupply')),
  };
  const currentMerkleRoot = unboundCount ? null : await holdingsMerkleRoot(batch.batchId,[...holdings.values()]);
  const roundSupplyCaps = roundId ? await engine.getRoundSupplyStatus(roundId) : null;
  const snapshot = {batch,pools,conservation,currentMerkleRoot,roundSupplyCaps};
  return {...snapshot,liveSnapshotDigest:await sha256(canonicalJson(snapshot)), anchors,migrationRequired:false};
}

export async function registerAnchor(engine, body, audit, nowSec) {
  let payload;
  try {
    const supplied = typeof body.payloadJson === 'string' ? JSON.parse(body.payloadJson) : body.payloadJson;
    payload = body.anchorKind === 'GENESIS_CAP_COMMITMENT' ? genesisPayload() : snapshotPayload(supplied);
    if (canonicalJson(supplied) !== canonicalJson(payload) ||
        ['anchorKind','batchId','snapshotSeq','merkleRoot'].some(key => body[key] !== payload[key]) ||
        body.payloadSha256 !== await sha256(canonicalJson(payload)) || !/^[0-9a-f]{64}$/.test(body.chainTxHash) ||
        body.anchorAddress !== multisigAddress || !Number.isSafeInteger(body.anchoredAt) || body.anchoredAt <= 0 || body.anchoredAt > nowSec) throw new Error();
  } catch {
    throw new QuestCardError('INVALID_SUPPLY_ANCHOR','存证载荷或摘要无效',400);
  }
  const {anchorKind,batchId,snapshotSeq,roundId,merkleRoot} = payload;
  const {payloadSha256,chainTxHash,anchorAddress,anchoredAt} = body;
  const record = {anchorKind,batchId,snapshotSeq,roundId,merkleRoot,payloadSha256,chainTxHash,anchorAddress,anchoredAt};
  if (!engine.db) {
    if (engine.anchors.some(a => a.snapshotSeq >= snapshotSeq || a.chainTxHash === chainTxHash)) throw new QuestCardError('ANCHOR_CONFLICT','存证序号或交易哈希重复',409);
    engine.anchors.push(record);
  } else {
    try {
      await engine.db.batch([
        engine.db.prepare(`INSERT INTO quest_card_supply_anchors
          (anchor_id,batch_id,anchor_kind,snapshot_seq,round_id,payload_json,payload_sha256,merkle_root,chain_tx_hash,anchor_address,anchored_at,created_at)
          VALUES(?,?,?,CASE WHEN ?>COALESCE((SELECT MAX(snapshot_seq) FROM quest_card_supply_anchors WHERE batch_id=?),-1) THEN ? END,?,?,?,?,?,?,?,?)`)
          .bind(crypto.randomUUID(),batchId,anchorKind,snapshotSeq,batchId,snapshotSeq,roundId,canonicalJson(payload),payloadSha256,merkleRoot,chainTxHash,anchorAddress,anchoredAt,nowSec),
      ]);
    } catch (error) {
      engine._checkSupplyError(error);
      if (/UNIQUE constraint|NOT NULL constraint/i.test(String(error))) throw new QuestCardError('ANCHOR_CONFLICT','存证序号或交易哈希重复',409);
      throw error;
    }
  }
  return record;
}
