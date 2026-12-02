import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { holdingsMerkleRoot, holdingFields } from '../../worker/src/card-supply-proof.mjs';
import { genesisPayload, snapshotPayload, encodeAnchor } from '../../worker/src/card-supply-anchor.mjs';

export async function exportAnchor(kind, input) {
  if (kind === 'genesis-commitment') return encodeAnchor(genesisPayload());
  if (kind !== 'supply-snapshot' || !input) throw new Error('expected genesis-commitment or supply-snapshot --input <file>');
  const merkleRoot = await holdingsMerkleRoot(input.batchId, input.holdings);
  const payload = snapshotPayload({ ...input, merkleRoot });
  for (const [index, pool] of payload.pools.entries()) {
    const held = input.holdings.reduce((total, row) => total + row[holdingFields[index]], 0);
    if (held !== pool.activeCirculatingCount) throw new Error('holdings disagree with ' + pool.poolKey);
  }
  return encodeAnchor(payload);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { kind: { type: 'string', default: 'genesis-commitment' }, input: { type: 'string' }, 'dry-run': { type: 'boolean', default: true } } });
  const input = values.input ? JSON.parse(await readFile(values.input, 'utf8')) : null;
  console.log(JSON.stringify(await exportAnchor(values.kind, input), null, 2));
}
