import { createHash } from 'node:crypto';
import { readFile, readdir, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceIndex = process.argv.indexOf('--source');
const source = sourceIndex < 0 ? path.resolve(site, '../a9-mini-app') : path.resolve(process.argv[sourceIndex + 1]);
const check = process.argv.includes('--check');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const files = new Map();
const sourceHashes = {};

async function collect(relative) {
  const entries = await readdir(path.join(source, relative), { withFileTypes: true });
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name.endsWith('.test.mjs')) continue;
    const name = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) { await collect(name); continue; }
    let bytes = await readFile(path.join(source, name));
    sourceHashes[name] = digest(bytes);
    // Runtime modules stay byte-identical. Exported CSS resolves the shared root assets.
    if (name.startsWith('css/')) bytes = Buffer.from(bytes.toString().replaceAll('../assets/', '../../assets/'));
    files.set(name.startsWith('assets/') ? name : `app/${name}`, bytes);
  }
}
for (const directory of ['js', 'css', 'assets']) await collect(directory);
const html = await readFile(path.join(source, 'index.html'), 'utf8');
sourceHashes['index.html'] = digest(html);
const entry = html
  .replace('<html ', '<html data-entry="official" ')
  .replaceAll('./js/', './app/js/')
  .replaceAll('./css/', './app/css/')
  .replace('https://app.a9.lat/assets/brand/social-card.png', 'https://a9.lat/assets/brand/social-card.png')
  .replace(/<script src="\.\/app\/js\/runtime-config\.js[^\"]*"><\/script>/, '<script src="./js/runtime-config.js"></script>')
  .replace('<title>A9</title>', '<link rel="canonical" href="https://a9.lat/" />\n  <title>A9</title>');
files.set('index.html', Buffer.from(entry));
for (const name of ['terms.html', 'privacy.html']) {
  const bytes = await readFile(path.join(source, name));
  sourceHashes[name] = digest(bytes);
  files.set(name, bytes);
}
const manifest = {
  sourceRevision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim(),
  sourceHashes,
  outputHashes: Object.fromEntries([...files].map(([name, bytes]) => [name, digest(bytes)])),
};
const versionPath = path.join(site, 'app/VERSION.json');
if (check) {
  const saved = JSON.parse(await readFile(versionPath, 'utf8'));
  if (JSON.stringify(saved.sourceHashes) !== JSON.stringify(sourceHashes)) throw new Error('Shared app source changed. Run sync-app.mjs.');
  for (const [name, bytes] of files) {
    if (digest(await readFile(path.join(site, name))) !== digest(bytes)) throw new Error(`Shared app export differs: ${name}`);
  }
} else {
  // Only the generated runtime directory is replaced. Official documents stay independently editable.
  await rm(path.join(site, 'app'), { recursive: true, force: true });
  for (const [name, bytes] of files) {
    await mkdir(path.dirname(path.join(site, name)), { recursive: true });
    await writeFile(path.join(site, name), bytes);
  }
  await writeFile(versionPath, JSON.stringify(manifest, null, 2) + '\n');
}
console.log(`[sync-app] ${check ? 'verified' : 'exported'} ${files.size} shared application files`);
