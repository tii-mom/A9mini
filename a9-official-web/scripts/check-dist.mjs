import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(path.join(root, 'app/VERSION.json'), 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
for (const [name, expected] of Object.entries(manifest.outputHashes)) {
  if (hash(await readFile(path.join(root, name))) !== expected) throw new Error(`Shared export modified: ${name}`);
}
const html = await readFile(path.join(root, 'index.html'), 'utf8');
if (!html.includes('./app/js/app.js') || !html.includes('data-entry="official"')) throw new Error('Official root must run the shared application');
for (const ref of html.matchAll(/(?:src|href)="(\.\/[^"?#]+)(?:[?#][^"]*)?"/g)) {
  await readFile(path.join(root, ref[1]));
}
for (const name of ['redpaper/index.html', 'rules/index.html', 'greenpaper/index.html', 'tonconnect-manifest.json', 'terms.html', 'privacy.html']) {
  await readFile(path.join(root, name));
}
const sdk = await readFile(path.join(root, 'app/js/vendor/tonconnect-ui.min.js'));
const wallet = await readFile(path.join(root, 'app/js/tonconnect.js'), 'utf8');
const integrity = createHash('sha384').update(sdk).digest('base64');
if (!wallet.includes(`sha384-${integrity}`)) throw new Error('TonConnect SRI mismatch');
const boxheads = Object.keys(manifest.outputHashes).filter(name => name.startsWith('assets/boxheads/'));
if (boxheads.length !== 37) throw new Error('Expected 37 current boxheads assets');
for (const name of Object.keys(manifest.outputHashes)) {
  if (/\.test\.|\.dev\.vars|\.wrangler|\/scripts\//.test(name)) throw new Error(`Tooling in export: ${name}`);
  if (/\.(?:js|mjs|html|css)$/.test(name) && !name.includes('/vendor/')) {
    const text = await readFile(path.join(root, name), 'utf8');
    if (/\/Users\/[^/]+\//.test(text)) throw new Error(`Local path in export: ${name}`);
  }
}
const ignored = await readFile(path.join(root, '.assetsignore'), 'utf8');
if (!ignored.includes('/scripts/')) throw new Error('Exclude preview scripts from deployment');
console.log(`[check-dist] ${Object.keys(manifest.outputHashes).length} shared files, SRI, entry and protected assets verified`);
