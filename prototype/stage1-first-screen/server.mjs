#!/usr/bin/env node
/**
 * Stage 1 first-screen prototype server. Isolated from both production entries.
 *
 *   node prototype/stage1-first-screen/server.mjs --entry mini --port 18491
 *   node prototype/stage1-first-screen/server.mjs --entry web  --port 18473
 *
 * Query:
 *   variant=B|C|D  (A is the production baseline, not served here)
 *   theme=light|dark
 *   lang=zh|en
 *   fail=1         (web only: simulate missing config/data)
 *
 * It serves the real app assets from the checked-out repo so hydration uses
 * the production module graph. It never writes storage or performs a wallet
 * action; the shell only clicks the real CTA after hydration.
 */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const ENTRY = argValue('--entry', 'mini');
if (!['mini', 'web'].includes(ENTRY)) throw new Error('--entry must be mini or web');
const PORT = Number(argValue('--port', ENTRY === 'mini' ? 18491 : 18473));
const SITE = path.join(REPO, ENTRY === 'mini' ? 'a9-mini-app' : 'a9-official-web');
const API_ORIGIN = 'http://127.0.0.1:14173';
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};
const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://api.a9.lat",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

const digestFmt = raw => {
  const n = BigInt(raw) / 1000000000n;
  return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
};
const usd = e8 => '$' + (Number(e8) / 1e8).toFixed(6);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function demoData() {
  const { demoFixture } = await import(`file://${path.join(REPO, 'a9-mini-app/js/demo-data.js')}`);
  const d = demoFixture('early');
  const seconds = Math.max(0, Math.floor((Number(d.detail.earlyCloseAt) - Date.now()) / 1000));
  return {
    roundId: d.detail.roundId,
    phase: '头矿 6 小时',
    countdown: seconds,
    pool: digestFmt(d.detail.rewardBudgetRaw),
    target: usd(d.detail.targetPriceUsdE8),
    modeLabel: '演示',
    cta: '一键插卡锁仓冲关',
    walletLabel: '演示',
  };
}

let liveCache = { at: 0, value: null };
async function liveData() {
  if (Date.now() - liveCache.at < 800 && liveCache.value) return liveCache.value;
  const res = await fetch(`${API_ORIGIN}/api/rounds`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`fixture API ${res.status}`);
  const json = await res.json();
  const r = json?.data?.[0];
  if (!r) throw new Error('fixture API has no round');
  const seconds = Number(r.earlySecondsRemaining ?? r.secondsRemaining ?? 0);
  const value = {
    roundId: r.roundId,
    phase: r.inFirst6h ? '头矿 6 小时' : (r.state === 'OBSERVING' ? '冲价 12 小时' : '锁仓中'),
    countdown: Math.max(0, seconds),
    pool: digestFmt(r.rewardBudgetRaw),
    target: usd(r.targetPriceUsdE8),
    modeLabel: '测试网 · 只读',
    cta: '一键连接钱包开始',
    walletLabel: '测试网 · 只读',
  };
  liveCache = { at: Date.now(), value };
  return value;
}

function heroHtml(d, { lang, fail, app, css, webEntry }) {
  if (fail) {
    return `<section id="proto-error" class="proto-error" role="alert">
      <h1>${lang === 'en' ? 'Data unavailable' : '数据暂不可用'}</h1>
      <p>${lang === 'en' ? 'The round configuration could not be loaded. No fallback numbers are shown.' : '未能读取本轮配置，不显示任何替代数字。'}</p>
      <button class="proto-retry" id="proto-retry" type="button">${lang === 'en' ? 'Retry' : '重试'}</button>
    </section>`;
  }
  const stage = lang === 'en' ? `Stage ${String(d.roundId).padStart(2, '0')}` : `第 ${String(d.roundId).padStart(2, '0')} 关`;
  const cta = lang === 'en' ? (ENTRY === 'web' ? 'Connect wallet' : 'Stake with cards') : d.cta;
  const mode = lang === 'en' ? (ENTRY === 'web' ? 'Testnet · Read-only' : 'Demo') : d.modeLabel;
  const phase = lang === 'en' ? 'Head-mine 6h' : d.phase;
  const note = ENTRY === 'web'
    ? (lang === 'en' ? 'Read-only mode: connect and query only. No fund action is enabled.' : '只读模式：仅连接钱包与查询，不执行资金动作。')
    : (lang === 'en' ? 'Demo data. The full app takes over after first paint.' : '演示数据。完整应用将在首屏后接管。');
  return `<section id="proto-hero" class="proto-hero"
    data-variant="${esc(app.variant)}" data-countdown="${esc(d.countdown)}"
    data-app="${esc(app.app)}" data-css="${esc(css.join(','))}"
    data-web-entry="${webEntry ? '1' : '0'}" data-entry="${ENTRY}">
    <div class="proto-top">
      <span class="proto-round">${esc(stage)}</span>
      <span class="proto-phase">${esc(phase)}</span>
      <span class="proto-mode">${esc(mode)}</span>
    </div>
    <div class="proto-timer" data-proto-countdown>${esc(fmtCountdown(d.countdown))}</div>
    <div class="proto-timer-label">${lang === 'en' ? 'Until head-mine window closes' : '距头矿结束'}</div>
    <div class="proto-grid">
      <div><small>${lang === 'en' ? 'Pool budget' : '奖池预算'}</small><b>${esc(d.pool)} A9</b></div>
      <div><small>${lang === 'en' ? 'Target price' : '目标价 · 基准'}</small><b>${esc(d.target)}</b></div>
    </div>
    <button class="proto-cta" id="proto-cta" type="button">${esc(cta)}</button>
    <p class="proto-note">${esc(note)}</p>
  </section>`;
}

const fmtCountdown = s => {
  const pad = n => String(Math.max(0, Math.floor(n))).padStart(2, '0');
  return `${pad(s / 3600)}:${pad((s % 3600) / 60)}:${pad(s % 60)}`;
};

async function shell(req, res, url) {
  const variant = ['B', 'C', 'D'].includes(url.searchParams.get('variant')) ? url.searchParams.get('variant') : 'D';
  const theme = url.searchParams.get('theme') === 'dark' ? 'dark' : 'light';
  const lang = url.searchParams.get('lang') === 'en' ? 'en' : 'zh';
  const fail = ENTRY === 'web' && url.searchParams.get('fail') === '1';
  let data = null;
  let error = null;
  if (!fail) {
    try { data = ENTRY === 'mini' ? await demoData() : await liveData(); }
    catch (e) { error = e; }
  }
  const isFail = fail || !!error;
  const app = {
    variant,
    app: ENTRY === 'mini' ? '/js/app.js' : '/app/js/app.js',
  };
  const css = ENTRY === 'mini'
    ? ['/css/tokens.css', '/css/components.css', '/css/quest.css', '/css/stage-position.css']
    : ['/app/css/tokens.css', '/app/css/components.css', '/app/css/quest.css', '/app/css/stage-position.css'];
  const template = await readFile(path.join(HERE, 'shell.html'), 'utf8');
  const critical = await readFile(path.join(HERE, 'critical.css'), 'utf8');
  const labels = lang === 'en'
    ? { round: 'Quest', vault: 'Vault', market: 'Market', squad: 'Squad' }
    : { round: '冲关', vault: '金库', market: '市场', squad: '战队' };
  const stageShort = isFail ? (lang === 'en' ? 'Round syncing' : '轮次待同步') : (lang === 'en' ? `Stage ${String(data.roundId).padStart(2, '0')}` : `第 ${String(data.roundId).padStart(2, '0')} 关`);
  const walletLabel = isFail ? (lang === 'en' ? 'Unavailable' : '暂不可用') : (lang === 'en' ? (ENTRY === 'web' ? 'Testnet · Read-only' : 'Demo') : data.walletLabel);
  const html = template
    .replaceAll('{{LANG}}', lang === 'en' ? 'en' : 'zh-CN')
    .replaceAll('{{THEME}}', theme)
    .replaceAll('{{ENTRY_ATTR}}', ENTRY === 'web' ? ' data-entry="official"' : '')
    .replaceAll('{{BODY_ATTRS}}', isFail ? ' data-proto-fail="1"' : '')
    .replaceAll('{{TITLE}}', `A9 ${ENTRY === 'mini' ? 'Mini App' : 'Official'} · First Screen Prototype`)
    .replaceAll('{{CRITICAL_CSS}}', critical)
    .replaceAll('{{STAGE_SHORT}}', esc(stageShort))
    .replaceAll('{{WALLET_LABEL}}', esc(walletLabel))
    .replaceAll('{{HERO}}', heroHtml(data || { roundId: '--' }, { lang, fail: isFail, app, css, webEntry: ENTRY === 'web' }))
    .replaceAll('{{TAB_ROUND}}', labels.round)
    .replaceAll('{{TAB_VAULT}}', labels.vault)
    .replaceAll('{{TAB_MARKET}}', labels.market)
    .replaceAll('{{TAB_SQUAD}}', labels.squad);
  if (html.includes('{{')) throw new Error('unreplaced shell placeholder');
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': CSP,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
  });
  res.end(html);
}

function proxyApi(req, res, url) {
  const upstream = new URL(url.pathname + url.search, API_ORIGIN);
  const headers = { ...req.headers, host: new URL(API_ORIGIN).host };
  const request = http.request(upstream, { method: req.method, headers }, upstreamRes => {
    res.writeHead(upstreamRes.statusCode || 502, {
      ...upstreamRes.headers,
      'cache-control': 'no-store',
    });
    upstreamRes.pipe(res);
  });
  request.on('error', () => {
    res.writeHead(502, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: false, error: { code: 'PROTOTYPE_API_UNREACHABLE' } }));
  });
  req.pipe(request);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  try {
    if (url.pathname === '/') return await shell(req, res, url);
    if (url.pathname.startsWith('/api/')) {
      if (ENTRY === 'web') return proxyApi(req, res, url);
      res.writeHead(502, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ ok: false, error: { code: 'DEMO_HAS_NO_API' } }));
    }
    if (url.pathname === '/js/runtime-config.js' && ENTRY === 'web') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      return res.end("window.__A9_CONFIG__ = Object.freeze({ mode:'live', lockMode:true, network:'testnet', apiBase:'', liveFundsEnabled:false, allowedLiveActions:[], botHandle:'A9_TestnetBot', fixture:true });");
    }
    if (url.pathname === '/prototype/shell.js' || url.pathname === '/prototype/critical.css') {
      const file = path.join(HERE, path.basename(url.pathname));
      const bytes = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      return res.end(bytes);
    }
    let base = SITE;
    let relative = decodeURIComponent(url.pathname);
    if (ENTRY === 'web') {
      if (relative.startsWith('/app/') || relative.startsWith('/assets/') || relative.startsWith('/js/')) {
        base = SITE;
      } else {
        res.writeHead(404).end('Not found');
        return;
      }
    }
    const file = path.resolve(base, '.' + relative);
    if (!file.startsWith(base + path.sep) && file !== base) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const info = await stat(file).catch(() => null);
    if (!info || !info.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    const bytes = await readFile(file);
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(bytes);
  } catch (e) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Prototype request failed: ' + e.message);
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`[stage1] ${ENTRY} prototype at http://127.0.0.1:${PORT}/`));
