import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_DIR = path.join(process.cwd(), 'a9-mini-app');
const FIXTURES = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures.json'), 'utf8'));

export const BASE_TS_MS = FIXTURES._meta.baseTimestampSec * 1000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (obj) => JSON.parse(JSON.stringify(obj));

export function buildRoundsList(scenario) {
  const r1 = clone(FIXTURES.roundDetails['1']);
  const r2 = clone(FIXTURES.roundDetails['2']);
  const r3 = clone(FIXTURES.roundDetails['3']);
  if (scenario === 'missing_slot_5') return [r1, clone(FIXTURES.specialRounds.r2_missing_slot_5), r3];
  if (scenario === 'oracle_paused') return [r1, clone(FIXTURES.specialRounds.r2_oracle_paused), r3];
  if (scenario === 'state_7_of_12') return [r1, clone(FIXTURES.specialRounds.r2_7_of_12_observing), r3];
  if (scenario === 'state_8_of_12_unsettled') return [r1, clone(FIXTURES.specialRounds.r2_8_of_12_unsettled), r3];
  if (scenario === 'state_8_of_12_settled') return [r1, clone(FIXTURES.specialRounds.r2_8_of_12_settled), r3];
  return [r1, r2, r3];
}

export function createMockServer(port) {
  const host = '127.0.0.1';
  const baseUrl = `http://${host}:${port}`;
  let activeScenario = 'baseline';
  let apiRequestLog = [];

  function setScenario(name) {
    activeScenario = name;
    apiRequestLog = [];
  }

  function getApiLog() {
    return apiRequestLog.slice();
  }

  async function handleMockApi(req, res, urlObj) {
    const pathname = urlObj.pathname;
    const startedAt = Date.now();
    const logEntry = { method: req.method, pathname, query: urlObj.search, scenario: activeScenario, at: startedAt };
    apiRequestLog.push(logEntry);

    const sendJson = (status, body) => {
      logEntry.status = status;
      logEntry.durationMs = Date.now() - startedAt;
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };

    if (pathname === '/api/config') return sendJson(200, { ok: true, data: clone(FIXTURES.config), ts: BASE_TS_MS });
    if (pathname === '/api/rounds') return sendJson(200, { ok: true, data: buildRoundsList(activeScenario), ts: BASE_TS_MS });

    const roundMatch = pathname.match(/^\/api\/rounds\/(\d+)$/);
    if (roundMatch) {
      const id = roundMatch[1];
      if (activeScenario === 'race_r1_slow_r2_fast') {
        if (id === '1') {
          await sleep(950);
          return sendJson(200, { ok: true, data: clone(FIXTURES.roundDetails['1']), ts: BASE_TS_MS });
        }
        if (id === '2') {
          await sleep(25);
          return sendJson(200, { ok: true, data: clone(FIXTURES.roundDetails['2']), ts: BASE_TS_MS });
        }
      }
      if (activeScenario === 'mismatch_r2_returns_r3' && id === '2') return sendJson(200, { ok: true, data: clone(FIXTURES.roundDetails['3']), ts: BASE_TS_MS });
      if (activeScenario === 'missing_slot_5' && id === '2') return sendJson(200, { ok: true, data: clone(FIXTURES.specialRounds.r2_missing_slot_5), ts: BASE_TS_MS });
      if (activeScenario === 'oracle_paused' && id === '2') return sendJson(200, { ok: true, data: clone(FIXTURES.specialRounds.r2_oracle_paused), ts: BASE_TS_MS });
      if (activeScenario === 'state_7_of_12' && id === '2') return sendJson(200, { ok: true, data: clone(FIXTURES.specialRounds.r2_7_of_12_observing), ts: BASE_TS_MS });
      if (activeScenario === 'state_8_of_12_unsettled' && id === '2') return sendJson(200, { ok: true, data: clone(FIXTURES.specialRounds.r2_8_of_12_unsettled), ts: BASE_TS_MS });
      if (activeScenario === 'state_8_of_12_settled' && id === '2') return sendJson(200, { ok: true, data: clone(FIXTURES.specialRounds.r2_8_of_12_settled), ts: BASE_TS_MS });
      const detail = FIXTURES.roundDetails[id];
      if (!detail) return sendJson(404, { ok: false, error: { code: 'NOT_FOUND', message: `round ${id} not found` }, ts: BASE_TS_MS });
      return sendJson(200, { ok: true, data: clone(detail), ts: BASE_TS_MS });
    }

    if (pathname === '/api/warmup/current') {
      return sendJson(200, {
        ok: true,
        data: {
          roundId: 4,
          currentOnchainRoundId: 3,
          open: true,
          config: { roundId: 4, status: 'OPEN', plannedOpenAt: FIXTURES._meta.baseTimestampSec + 86400, targetUsers: 500 },
          stats: { roundId: 4, totalRegistered: 128, walletBoundCount: 80, activeWalletCount: 64, remindEnabledCount: 95, targetUsers: 500 },
          myReservation: null,
          myWarmupChest: null,
          inviteDeepLink: '',
        },
        ts: BASE_TS_MS,
      });
    }
    if (pathname === '/api/chests/crit-feed') return sendJson(200, { ok: true, data: { items: [] }, ts: BASE_TS_MS });
    if (pathname === '/api/v17/airdrop/draws') return sendJson(200, { ok: true, data: { items: [], draws: [] }, ts: BASE_TS_MS });
    return sendJson(404, { ok: false, error: { code: 'NOT_FOUND', message: `mock route not found: ${pathname}` }, ts: BASE_TS_MS });
  }

  function buildStaticIndex(dir, prefix = '') {
    const map = new Map();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        for (const [k, v] of buildStaticIndex(full, rel)) map.set(k, v);
      } else {
        const ext = path.extname(entry.name).toLowerCase();
        if (MIME_TYPES[ext]) map.set('/' + rel, { full, mime: MIME_TYPES[ext] });
      }
    }
    return map;
  }

  const staticFiles = buildStaticIndex(APP_DIR);

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url, baseUrl);
      if (urlObj.pathname.startsWith('/api/')) return await handleMockApi(req, res, urlObj);
      const key = urlObj.pathname === '/' ? '/index.html' : urlObj.pathname;
      const hit = staticFiles.get(key);
      if (!hit) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      res.writeHead(200, { 'content-type': hit.mime, 'cache-control': 'no-store' });
      res.end(fs.readFileSync(hit.full));
    } catch (err) {
      res.writeHead(500);
      res.end(String(err?.message || err));
    }
  });

  return {
    baseUrl,
    setScenario,
    getApiLog,
    start: () => new Promise((resolve, reject) => {
      server.on('error', reject);
      server.listen(port, host, () => resolve(server));
    }),
    stop: () => server.close(),
  };
}
