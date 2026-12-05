import { readFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(path.join(root, 'app/VERSION.json'), 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
if (!/^[0-9a-f]{40}$/.test(manifest.sourceRevision || '')) {
  throw new Error('VERSION.sourceRevision must be a full 40-character commit SHA');
}
const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8' }).trim();
try {
  execFileSync('git', ['cat-file', '-e', `${manifest.sourceRevision}^{commit}`], { cwd: repoRoot, stdio: 'ignore' });
} catch {
  throw new Error(`VERSION.sourceRevision is not a resolvable commit: ${manifest.sourceRevision}`);
}
try {
  execFileSync('git', ['merge-base', '--is-ancestor', manifest.sourceRevision, 'HEAD'], { cwd: repoRoot, stdio: 'ignore' });
} catch {
  throw new Error(`VERSION.sourceRevision is not an ancestor of HEAD: ${manifest.sourceRevision}`);
}
const latestSourceCommit = execFileSync('git', ['log', '-1', '--format=%H', '--', 'a9-mini-app'], { cwd: repoRoot, encoding: 'utf8' }).trim();
if (latestSourceCommit !== manifest.sourceRevision) {
  throw new Error(`VERSION.sourceRevision is stale: expected ${latestSourceCommit}, got ${manifest.sourceRevision}`);
}
for (const [name, expected] of Object.entries(manifest.outputHashes)) {
  if (hash(await readFile(path.join(root, name))) !== expected) throw new Error(`Shared export modified: ${name}`);
}
const html = await readFile(path.join(root, 'index.html'), 'utf8');
if (!html.includes('./app/js/app.js') || !html.includes('data-entry="official"')) throw new Error('Official root must run the shared application');
const configTag = '<script src="./js/runtime-config.js"></script>';
const primeTag = '<script src="./app/js/prime.js" defer fetchpriority="high"></script>';
const appTag = '<script type="module" src="./app/js/app.js"></script>';
if (html.split(configTag).length !== 2 || html.split(primeTag).length !== 2 || html.indexOf(configTag) > html.indexOf(primeTag) || html.indexOf(primeTag) > html.indexOf(appTag) || !html.includes(appTag)) {
  throw new Error('Official bootstrap scripts must appear once in config, prime, app order');
}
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
