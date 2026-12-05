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

function git(args, cwd, options = {}) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', ...options }).trim();
}

/**
 * sourceRevision 代表「小程序源码最后一次提交」，不是官网导出提交，也不是当前工作树。
 * 理由：VERSION.json 在提交前生成，写入导出提交 SHA 会形成自引用；工作树 SHA 不可解析。
 * 导出必须在小程序源码干净时生成，校验时再用该提交的 git blob 重算每个 sourceHash。
 */
const repoRoot = git(['rev-parse', '--show-toplevel'], source);
const sourcePrefix = path.relative(repoRoot, source).split(path.sep).join('/');
const sourceRevision = git(['log', '-1', '--format=%H', '--', '.'], source);
if (!/^[0-9a-f]{40}$/.test(sourceRevision)) throw new Error('Cannot resolve source revision for a9-mini-app');

function gitBlob(rev, name) {
  const spec = `${rev}:${sourcePrefix ? `${sourcePrefix}/` : ''}${name}`;
  return execFileSync('git', ['show', spec], { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 });
}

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
  .replace(/\s*<script src="\.\/app\/js\/runtime-config\.js[^\"]*"><\/script>/, '')
  .replace(/\s*<script src="\.\/app\/js\/prime\.js" defer><\/script>/, '')
  .replace('<script src="./app/js/theme-init.js"></script>', '<script src="./js/runtime-config.js"></script>\n  <script src="./app/js/prime.js" defer fetchpriority="high"></script>\n  <script src="./app/js/theme-init.js"></script>')
  .replace('<link rel="modulepreload" href="./app/js/quest/stage-view.js" />', '<link rel="modulepreload" href="./app/js/quest/stage-view.js" fetchpriority="low" />')
  .replace(/(<link rel="preload" as="style" href="\.\/app\/css\/quest\.css[^\"]*" data-a9-css) \/>/, '$1 fetchpriority="low" />')
  .replace('<title>A9</title>', '<link rel="canonical" href="https://a9.lat/" />\n  <title>A9</title>');
files.set('index.html', Buffer.from(entry));
for (const name of ['terms.html', 'privacy.html']) {
  const bytes = await readFile(path.join(source, name));
  sourceHashes[name] = digest(bytes);
  files.set(name, bytes);
}
const manifest = {
  sourceRevision,
  sourceHashes,
  outputHashes: Object.fromEntries([...files].map(([name, bytes]) => [name, digest(bytes)])),
};
const versionPath = path.join(site, 'app/VERSION.json');

if (check) {
  const saved = JSON.parse(await readFile(versionPath, 'utf8'));
  if (!/^[0-9a-f]{40}$/.test(saved.sourceRevision || '')) {
    throw new Error('VERSION.sourceRevision must be a full 40-character commit SHA');
  }
  try {
    git(['cat-file', '-e', `${saved.sourceRevision}^{commit}`], repoRoot);
  } catch {
    throw new Error(`VERSION.sourceRevision is not a resolvable commit: ${saved.sourceRevision}`);
  }
  try {
    git(['merge-base', '--is-ancestor', saved.sourceRevision, 'HEAD'], repoRoot);
  } catch {
    throw new Error(`VERSION.sourceRevision is not an ancestor of HEAD: ${saved.sourceRevision}`);
  }
  const latestSourceCommit = git(['log', '-1', '--format=%H', '--', '.'], source);
  if (latestSourceCommit !== saved.sourceRevision) {
    throw new Error(`VERSION.sourceRevision is stale: expected latest source commit ${latestSourceCommit}, got ${saved.sourceRevision}`);
  }
  for (const [name, expected] of Object.entries(saved.sourceHashes)) {
    let blob;
    try {
      blob = gitBlob(saved.sourceRevision, name);
    } catch {
      throw new Error(`VERSION.sourceRevision ${saved.sourceRevision} does not contain ${name}`);
    }
    if (digest(blob) !== expected) {
      throw new Error(`Source hash mismatch at ${saved.sourceRevision}: ${name}`);
    }
  }
  if (JSON.stringify(saved.sourceHashes) !== JSON.stringify(sourceHashes)) {
    throw new Error('Shared app source changed. Run sync-app.mjs.');
  }
  for (const [name, bytes] of files) {
    if (digest(await readFile(path.join(site, name))) !== digest(bytes)) throw new Error(`Shared app export differs: ${name}`);
  }
} else {
  const dirty = git(['status', '--porcelain=v1', '--', '.'], source);
  if (dirty) {
    throw new Error('a9-mini-app has uncommitted changes; commit the source before generating the official export');
  }
  // Only the generated runtime directory is replaced. Official documents stay independently editable.
  await rm(path.join(site, 'app'), { recursive: true, force: true });
  for (const [name, bytes] of files) {
    await mkdir(path.dirname(path.join(site, name)), { recursive: true });
    await writeFile(path.join(site, name), bytes);
  }
  await writeFile(versionPath, JSON.stringify(manifest, null, 2) + '\n');
}
console.log(`[sync-app] ${check ? 'verified' : 'exported'} ${files.size} shared application files at ${sourceRevision}`);
