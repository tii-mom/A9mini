#!/usr/bin/env node
// 官网部署产物检查：确保「独立部署时不会有缺失模块、失效引用或本机路径」。
//
// 检查项：
// 1. 必需文件存在（页面、样式、模块、共享契约、TonConnect SDK、钱包列表、清单与元数据）；
// 2. 所有 HTML/JS/CSS 里的本地引用（import / <script src> / <link href> / url()）都能落到真实文件；
//    动态 import 与字符串字面量路径一并覆盖；
// 3. 共享契约与 a9-mini-app/js/data.js 的生成版本一致（VERSION.json 指纹）；
// 4. 内置 SDK 的 SRI 与 wallet.js 中声明的 integrity 一致；
// 5. 产物内不包含测试、脚本工具、Wrangler 缓存、Secrets 与本机绝对路径；
// 6. 小程序现役 boxheads 素材保持 37 个（官网产品化不得误删双端共享素材）。
//
// 用法：node scripts/check-dist.mjs
import { readFile, readdir, stat } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(HERE, '..');
const REPO = path.resolve(SITE, '..');

const REQUIRED = [
  'index.html',
  '404.html',
  'css/tokens.css',
  'css/app.css',
  'js/app.js',
  'js/api.js',
  'js/ui.js',
  'js/i18n.js',
  'js/format.js',
  'js/wallet.js',
  'js/runtime-config.js',
  'js/boot-preferences.js',
  'js/shared/contract.mjs',
  'js/shared/VERSION.json',
  'js/vendor/tonconnect-ui.min.js',
  'assets/tonconnect-wallets-v2.json',
  'tonconnect-manifest.json',
  'a9.json',
  'robots.txt',
  'manifest.webmanifest',
  'redpaper/index.html',
  'greenpaper/index.html',
  'rules/index.html',
  'cloudflare/worker.mjs',
  'cloudflare/wrangler.jsonc',
];

const FORBIDDEN_PATTERNS = [
  [/\/Users\/[A-Za-z0-9._-]+\//, 'absolute local path'],
  [/file:\/\//, 'file:// URL'],
  [/\.wrangler/, 'wrangler cache reference'],
  [/\.dev\.vars/, 'secret env file reference'],
  [/BEGIN (?:RSA |EC )?PRIVATE KEY/, 'private key material'],
  [/CLOUDFLARE_API_TOKEN\s*=/, 'inline API token'],
];

const TEXT_EXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.txt', '.svg']);
const SKIP_DIRS = new Set(['node_modules', '.wrangler', 'scripts', 'output', '.git']);

const requireStat = (p) => statSync(p);
const problems = [];
function fail(message) { problems.push(message); }

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else out.push(full);
  }
  return out;
}

const files = await walk(SITE);
const rel = (file) => path.relative(SITE, file);

// 1) required files
for (const required of REQUIRED) {
  try {
    const info = await stat(path.join(SITE, required));
    if (!info.isFile() || info.size === 0) fail(`required file is empty: ${required}`);
  } catch {
    fail(`missing required file: ${required}`);
  }
}

// 5) forbidden content
for (const file of files) {
  const ext = path.extname(file).toLowerCase();
  if (!TEXT_EXT.has(ext)) continue;
  const text = await readFile(file, 'utf8');
  for (const [pattern, label] of FORBIDDEN_PATTERNS) {
    if (pattern.test(text)) fail(`${label} found in ${rel(file)}`);
  }
  if (/\.test\.mjs$/.test(file) || /scripts\//.test(rel(file))) fail(`tooling file inside deployable tree: ${rel(file)}`);
}

// 2) local references resolve
const REF_PATTERNS = [
  /(?:^|[\s(])(?:import|export)[^'"]*from\s*['"](\.[^'"]+)['"]/g,
  /import\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g,
  /(?:src|href)=["'](\.\/[^"'#?]+|\.\.?\/[^"'#?]+)["']/g,
  /url\(\s*['"]?(\.\.?\/[^'")?#]+)['"]?\s*\)/g,
  /['"](\.\/assets\/[^'"]+)['"]/g,
];

const htmlFiles = files.filter((f) => f.endsWith('.html'));
for (const file of files) {
  const ext = path.extname(file).toLowerCase();
  if (!['.html', '.js', '.mjs', '.css'].includes(ext)) continue;
  const text = await readFile(file, 'utf8');
  for (const pattern of REF_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const spec = match[1];
      if (!spec || spec.startsWith('http') || spec.startsWith('data:') || spec.startsWith('//')) continue;
      // 浏览器里的 './assets/...' 是相对页面 URL（站点根），不是相对模块文件。
      const candidates = ext === '.js' || ext === '.mjs'
        ? [path.resolve(SITE, spec), path.resolve(path.dirname(file), spec)]
        : [path.resolve(path.dirname(file), spec), path.resolve(SITE, spec)];
      const target = candidates.find((candidate) => {
        try { return Boolean(requireStat(candidate)); } catch { return false; }
      }) || candidates[0];
      try {
        const info = await stat(target);
        if (info.isDirectory()) {
          const ok = await stat(path.join(target, 'index.html')).then(() => true).catch(() => false);
          if (!ok) fail(`unresolved directory reference "${spec}" in ${rel(file)}`);
        }
      } catch {
        fail(`unresolved reference "${spec}" in ${rel(file)}`);
      }
    }
  }
  // dynamic module names built at runtime must still be listed explicitly
  if (!rel(file).includes('vendor/') && /tonconnect-ui\.min\.js/.test(text) && !text.includes('integrity')) {
    fail(`SDK reference without SRI in ${rel(file)}`);
  }
}

// 3) shared contract fingerprint
try {
  const version = JSON.parse(await readFile(path.join(SITE, 'js/shared/VERSION.json'), 'utf8'));
  const contractText = await readFile(path.join(SITE, 'js/shared/contract.mjs'), 'utf8');
  const outputSha = createHash('sha256').update(contractText).digest('hex');
  if (version.outputSha256 !== outputSha) fail('js/shared/VERSION.json does not match contract.mjs; run scripts/sync-shared.mjs');
  const sourceText = await readFile(path.join(REPO, 'a9-mini-app/js/data.js'), 'utf8');
  const sourceSha = createHash('sha256').update(sourceText).digest('hex');
  if (version.sourceSha256 !== sourceSha) fail('contract.mjs is stale relative to a9-mini-app/js/data.js; run scripts/sync-shared.mjs');
  for (const endpoint of ['/api/rounds', '/api/me', '/api/auth/session', '/api/market/listings']) {
    if (!contractText.includes(endpoint)) fail(`contract.mjs misses ${endpoint}`);
  }
} catch (e) {
  fail(`shared contract check failed: ${e.message}`);
}

// 4) SDK SRI
try {
  const sdk = await readFile(path.join(SITE, 'js/vendor/tonconnect-ui.min.js'));
  const digest = createHash('sha384').update(sdk).digest('base64');
  const wallet = await readFile(path.join(SITE, 'js/wallet.js'), 'utf8');
  const declared = wallet.match(/SDK_INTEGRITY\s*=\s*'sha384-([^']+)'/)?.[1];
  if (!declared) fail('wallet.js does not declare SDK_INTEGRITY');
  else if (declared !== digest) fail('vendored TonConnect SDK does not match the declared SRI hash');
} catch (e) {
  fail(`SDK integrity check failed: ${e.message}`);
}

// 6) mini-app production assets stay intact
try {
  const boxheads = await walk(path.join(REPO, 'a9-mini-app/assets/boxheads'));
  if (boxheads.length !== 37) fail(`a9-mini-app/assets/boxheads must keep 37 files, found ${boxheads.length}`);
} catch (e) {
  fail(`boxheads check failed: ${e.message}`);
}

if (problems.length) {
  console.error(`[check-dist] ${problems.length} problem(s):`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`[check-dist] OK — ${files.length} deployable files, ${htmlFiles.length} html entries, references and assets resolved`);
