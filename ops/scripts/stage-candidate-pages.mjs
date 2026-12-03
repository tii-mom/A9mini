#!/usr/bin/env node
// 候选测试网 Pages 构建与落盘前体检（只写本地目录，不上传）。
// 目的：杜绝手工拼装 dist 时沿用生产 tonconnect-manifest.json、runtime-config 或缺失同源代理，
// 导致钱包 ton_proof 域名不一致或会话 Cookie 失效。
// 用法：node ops/scripts/stage-candidate-pages.mjs --out <dir> [--live-actions presale,stake] [--support-url https://t.me/xxx]
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CANDIDATE_PAGES_ORIGIN,
  PRODUCTION_HOSTS,
  buildCandidateManifest,
  buildCandidateRuntimeConfig,
  renderRuntimeConfigJs,
} from './lib/candidate-pages-config.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const CANDIDATE_WORKER_API = 'https://a9-v17-testnet-candidate.348421501.workers.dev';

/** 同源代理源码：仅转发本域 /api/*，保证 __Host- 会话 Cookie 落在候选 Pages 域名。 */
export function renderCandidateProxy(host = new URL(CANDIDATE_PAGES_ORIGIN).hostname, api = CANDIDATE_WORKER_API) {
  return `// The isolated candidate uses this same-origin proxy for host-only wallet cookies.
const CANDIDATE_HOST = ${JSON.stringify(host)};
const CANDIDATE_API = ${JSON.stringify(api)};

export async function onRequest({ request }) {
  const incoming = new URL(request.url);
  if (incoming.protocol !== 'https:' || incoming.hostname !== CANDIDATE_HOST || !incoming.pathname.startsWith('/api/')) {
    return new Response('Not found', { status: 404 });
  }
  const upstream = new URL(incoming.pathname + incoming.search, CANDIDATE_API);
  const forwarded = new Request(upstream, request);
  const response = await fetch(forwarded, { redirect: 'manual' });
  const result = new Response(response.body, response);
  result.headers.set('Cache-Control', 'no-store');
  return result;
}
`;
}

/**
 * 校验已落盘的候选 dist：manifest、runtime-config、代理与测试产物必须全部指向候选域名。
 * @returns {string[]} 错误列表，空数组代表通过
 */
export function verifyCandidatePagesDist(dir, origin = CANDIDATE_PAGES_ORIGIN) {
  const errors = [];
  const read = (rel) => {
    const p = join(dir, rel);
    if (!existsSync(p)) { errors.push(`MISSING: ${rel}`); return ''; }
    return readFileSync(p, 'utf8');
  };
  const manifestRaw = read('tonconnect-manifest.json');
  if (manifestRaw) {
    let m = null;
    try { m = JSON.parse(manifestRaw); } catch { errors.push('MANIFEST_INVALID_JSON'); }
    if (m) {
      if (m.url !== origin) errors.push(`MANIFEST_URL_MISMATCH: ${m.url} != ${origin}`);
      for (const key of ['iconUrl', 'termsOfUseUrl', 'privacyPolicyUrl']) {
        if (typeof m[key] !== 'string' || !m[key].startsWith(`${origin}/`)) errors.push(`MANIFEST_${key}_NOT_CANDIDATE`);
      }
    }
  }
  const rc = read('js/runtime-config.js');
  if (rc) {
    if (!rc.includes(`"apiBase": "${origin}"`)) errors.push('RUNTIME_CONFIG_API_NOT_CANDIDATE');
    if (!rc.includes('"network": "testnet"')) errors.push('RUNTIME_CONFIG_NOT_TESTNET');
    for (const host of PRODUCTION_HOSTS) {
      if (rc.includes(`https://${host}`)) errors.push(`RUNTIME_CONFIG_PRODUCTION_HOST: ${host}`);
    }
  }
  const proxy = read('functions/api/[[path]].js');
  if (proxy && !proxy.includes(`"${new URL(origin).hostname}"`)) errors.push('PROXY_HOST_MISMATCH');
  if (existsSync(join(dir, 'bot'))) errors.push('BOT_SOURCE_PRESENT');
  const jsDir = join(dir, 'js');
  if (existsSync(jsDir) && readdirSync(jsDir).some((f) => f.endsWith('.test.mjs'))) errors.push('TEST_FILES_PRESENT');
  return errors;
}

/** 生成候选 dist：复制小程序、写入候选 runtime-config / manifest / 同源代理并剔除测试与 Bot 源码。 */
export function stageCandidatePages({ outDir, liveActions = [], supportUrl = '', sourceDir = join(ROOT, 'a9-mini-app') }) {
  const out = resolve(outDir);
  if (out === ROOT || out.startsWith(join(ROOT, 'a9-'))) throw new Error('outDir must not be inside tracked app sources');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(sourceDir, out, { recursive: true });
  rmSync(join(out, 'bot'), { recursive: true, force: true });
  for (const f of readdirSync(join(out, 'js'))) if (f.endsWith('.test.mjs')) rmSync(join(out, 'js', f));
  const cfg = buildCandidateRuntimeConfig({
    apiOrigin: CANDIDATE_PAGES_ORIGIN,
    liveFundsEnabled: liveActions.length > 0,
    allowedLiveActions: liveActions,
  });
  const support = String(supportUrl || '').trim();
  if (support && !/^https:\/\/t\.me\/[A-Za-z0-9_]{5,64}$/.test(support)) throw new Error('supportUrl must be https://t.me/<handle>');
  const finalCfg = support ? { ...cfg, supportUrl: support } : cfg;
  writeFileSync(join(out, 'js/runtime-config.js'), renderRuntimeConfigJs(finalCfg));
  writeFileSync(join(out, 'tonconnect-manifest.json'), `${JSON.stringify(buildCandidateManifest(CANDIDATE_PAGES_ORIGIN), null, 2)}\n`);
  mkdirSync(join(out, 'functions/api'), { recursive: true });
  writeFileSync(join(out, 'functions/api/[[path]].js'), renderCandidateProxy());
  const errors = verifyCandidatePagesDist(out);
  if (errors.length) throw new Error(`candidate dist verification failed: ${errors.join('; ')}`);
  return { outDir: out, runtimeConfig: finalCfg };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const get = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const outDir = get('--out');
  if (!outDir) { console.error('Usage: node stage-candidate-pages.mjs --out <dir> [--live-actions a,b] [--support-url https://t.me/xxx] | --verify <dir>'); process.exit(2); }
  const liveActions = (get('--live-actions') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const res = stageCandidatePages({ outDir, liveActions, supportUrl: get('--support-url') || '' });
  console.log(JSON.stringify({ ok: true, outDir: res.outDir, liveFundsEnabled: res.runtimeConfig.liveFundsEnabled, allowedLiveActions: res.runtimeConfig.allowedLiveActions }, null, 2));
  console.log(`Next: cd "${res.outDir}" && wrangler pages deploy . --project-name a9-v17-testnet-candidate --branch main`);
}
