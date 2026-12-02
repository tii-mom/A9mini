#!/usr/bin/env node
// 官网共享契约生成器。
//
// 单一维护点在主仓库的 a9-mini-app/js/data.js：ENDPOINTS、PROTOCOL_SPECS 与 ApiResponse
// 语义都在那里定义。官网必须能独立部署，所以构建期把它们抽成一个本地 ES 模块，
// 而不是运行时引用另一个 worktree 的路径。
//
// 用法：
//   node scripts/sync-shared.mjs           # 生成 + 校验
//   node scripts/sync-shared.mjs --check   # 只校验（CI 用），不一致退出码 1
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(SITE_ROOT, '..');
const sourceIndex = process.argv.indexOf('--source');
const SOURCE = path.join(sourceIndex < 0 ? path.join(REPO_ROOT, 'a9-mini-app') : path.resolve(process.argv[sourceIndex + 1]), 'js/data.js');
const OUTPUT_DIR = path.join(SITE_ROOT, 'js/shared');
const OUTPUT = path.join(OUTPUT_DIR, 'contract.mjs');
const VERSION_FILE = path.join(OUTPUT_DIR, 'VERSION.json');

const checkOnly = process.argv.includes('--check');

function fail(message) {
  console.error(`[sync-shared] ${message}`);
  process.exit(1);
}

if (!existsSync(SOURCE)) fail(`missing shared source: ${SOURCE}`);
const sourceText = readFileSync(SOURCE, 'utf8');

/** 抽取 `export const NAME = Object.freeze({ ... });` 的完整字面量源码。 */
function extractBlock(name) {
  const startToken = `export const ${name} = Object.freeze({`;
  const start = sourceText.indexOf(startToken);
  if (start < 0) fail(`cannot find "export const ${name} = Object.freeze({" in ${SOURCE}`);
  let index = start + startToken.length;
  let depth = 1;
  let inString = null;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (; index < sourceText.length; index += 1) {
    const ch = sourceText[index];
    const next = sourceText[index + 1];
    if (inLineComment) { if (ch === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; index += 1; } continue; }
    if (inString) {
      if (ch === '\\') { index += 1; continue; }
      if (ch === inString) inString = null;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') { index += 1; continue; }
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; index += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; index += 1; continue; }
    if (ch === '"' || ch === "'") { inString = ch; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        // 收尾必须紧跟 `);`
        const tail = sourceText.slice(index + 1, index + 3);
        if (tail !== ');') fail(`unexpected terminator after ${name}: "${tail}"`);
        return sourceText.slice(start, index + 3);
      }
    }
  }
  fail(`unterminated literal for ${name}`);
}

const blocks = ['PROTOCOL_SPECS', 'ENDPOINTS'].map(extractBlock);
const sourceSha = createHash('sha256').update(sourceText).digest('hex');
const body = `${blocks.join('\n\n')}\n`;

// 自检：抽出物必须能被求值，且关键端点与现役约定一致。
function selfCheck(code) {
  const evaluable = code.replace(/^export\s+const\s+/gm, 'const ');
  const factory = new Function(`${evaluable}\nreturn { PROTOCOL_SPECS, ENDPOINTS };`);
  const { PROTOCOL_SPECS, ENDPOINTS } = factory();
  const expect = [
    [ENDPOINTS.rounds === '/api/rounds', 'ENDPOINTS.rounds'],
    [ENDPOINTS.round(7) === '/api/rounds/7', 'ENDPOINTS.round'],
    [ENDPOINTS.me === '/api/me', 'ENDPOINTS.me'],
    [ENDPOINTS.tonProofPayload === '/api/auth/ton-proof/payload', 'ENDPOINTS.tonProofPayload'],
    [ENDPOINTS.tonProofVerify === '/api/auth/ton-proof/verify', 'ENDPOINTS.tonProofVerify'],
    [ENDPOINTS.cardsMine === '/api/cards/mine', 'ENDPOINTS.cardsMine'],
    [ENDPOINTS.marketListings() === '/api/market/listings', 'ENDPOINTS.marketListings'],
    [PROTOCOL_SPECS.version === 'v17.3', 'PROTOCOL_SPECS.version'],
    [PROTOCOL_SPECS.minStakeA9 === 100, 'PROTOCOL_SPECS.minStakeA9'],
    [PROTOCOL_SPECS.passRequired === 8 && PROTOCOL_SPECS.passTotal === 12, 'PROTOCOL_SPECS.pass'],
    [PROTOCOL_SPECS.lockHours === 24 && PROTOCOL_SPECS.pushHours === 12, 'PROTOCOL_SPECS.phase'],
    [PROTOCOL_SPECS.maxRewardMultiplier === 5, 'PROTOCOL_SPECS.maxRewardMultiplier'],
    [PROTOCOL_SPECS.linearVestingDays === 14 && PROTOCOL_SPECS.immediateUnlockPct === 20, 'PROTOCOL_SPECS.unlock'],
  ];
  const broken = expect.filter(([ok]) => !ok).map(([, label]) => label);
  if (broken.length) fail(`shared contract self-check failed: ${broken.join(', ')}`);
}
selfCheck(body);

const header = `// AUTO-GENERATED — do not edit by hand.
// Source: a9-mini-app/js/data.js (single source of truth for ENDPOINTS / PROTOCOL_SPECS)
// Source sha256: ${sourceSha}
// Regenerate: node scripts/sync-shared.mjs
`;

const next = `${header}\n${body}`;
const previous = existsSync(OUTPUT) ? readFileSync(OUTPUT, 'utf8') : null;

if (previous !== next) {
  if (checkOnly) fail('js/shared/contract.mjs is out of date; run: node scripts/sync-shared.mjs');
  mkdirSync(OUTPUT_DIR, { recursive: true });
  writeFileSync(OUTPUT, next);
  console.log(`[sync-shared] wrote ${path.relative(SITE_ROOT, OUTPUT)}`);
} else {
  console.log('[sync-shared] contract.mjs is up to date');
}

const version = {
  source: 'a9-mini-app/js/data.js',
  sourceSha256: sourceSha,
  output: 'js/shared/contract.mjs',
  outputSha256: createHash('sha256').update(next).digest('hex'),
};
const versionJson = `${JSON.stringify(version, null, 2)}\n`;
if (!existsSync(VERSION_FILE) || readFileSync(VERSION_FILE, 'utf8') !== versionJson) {
  if (checkOnly) fail('js/shared/VERSION.json is out of date; run: node scripts/sync-shared.mjs');
  writeFileSync(VERSION_FILE, versionJson);
  console.log('[sync-shared] wrote js/shared/VERSION.json');
}
