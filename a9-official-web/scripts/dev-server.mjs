import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApiRouter } from '../../worker/src/api.mjs';
import { WalletSessions, SESSION_COOKIE } from '../../worker/src/wallet-sessions.mjs';
import { QuestCardEngine } from '../../worker/src/quest-card-engine.mjs';
import { SocialStore } from '../../worker/src/social-store.mjs';
import { ChestEngine } from '../../worker/src/chest-engine.mjs';
import { V17RewardEngine } from '../../worker/src/v17-rewards.mjs';
import { PresaleHotWalletEngine } from '../../worker/src/presale-hotwallet.mjs';
import { demoFixture } from '../../a9-mini-app/js/demo-data.js';
import edge from '../cloudflare/worker.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = process.argv.indexOf('--port');
const PORT = arg < 0 ? 4173 : Number(process.argv[arg + 1]);
const origin = `http://127.0.0.1:${PORT}`;
const now = () => Math.floor(Date.now() / 1000);
const wallets = ['0:' + 'ab'.repeat(32), '0:' + 'cd'.repeat(32)];
const sessions = new WalletSessions();
const cards = new QuestCardEngine();
const social = new SocialStore();
const presale = new PresaleHotWalletEngine({ hotWalletAddress: '0:' + '11'.repeat(32), open: false });
const sample = demoFixture('early');
const item = {
  roundId: sample.detail.roundId,
  round: { status: 1, stakeOpenAt: Math.floor(sample.detail.stakeOpenAt / 1000),
    stakeCloseAt: Math.floor(sample.detail.stakeCloseAt / 1000), targetPriceUsdE8: sample.detail.targetPriceUsdE8,
    twap24hUsdE8: sample.detail.priceUsdE8, rewardBudgetRaw: sample.detail.rewardBudgetRaw,
    totalStakeRaw: sample.detail.totalAcceptedStakeRaw, totalWeightRaw: sample.detail.totalWeightRaw },
  candles: [],
};
for (const wallet of wallets) {
  await cards.mintCard({ userId: wallet, walletAddress: wallet, tier: 'T2' });
  await sessions.referralCode({ walletKey: wallet, walletAddress: wallet }, '-3', now());
}
const stateStore = {
  getTiming: () => ({ observationSeconds: 43200 }),
  getProtocolState: () => ({ currentRoundId: item.roundId, dataAvailable: true, poolRemainingRaw: sample.detail.rewardBudgetRaw, carryRaw: '0' }),
  listRounds: () => [item],
  getRound: id => Number(id) === item.roundId ? item : null,
};
const route = createApiRouter({
  env: { A9_PUBLIC_ORIGIN: origin, A9_NETWORK: 'testnet', A9_TG_BOT_HANDLE: 'A9_TestnetBot', A9_PILOT_MODE: 'allowlist' },
  stateStore, walletSessions: sessions, questCardEngine: cards, socialStore: social, presaleEngine: presale,
  chestEngine: new ChestEngine({ questCardEngine: cards }), v17RewardEngine: new V17RewardEngine(),
  userReader: async () => ({ a9BalanceRaw: null, balanceAvailable: false, tickets: [], ticketsAvailable: false, onchainAvailable: false }),
});
const calls = [];
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain' };

function json(res, data, status = 200, extra = {}) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-a9-fixture': '1', ...extra });
  res.end(JSON.stringify(data));
}
async function serve(req, res) {
  const url = new URL(req.url, origin);
  if (url.pathname === '/api/_fixture/login') {
    const wallet = wallets[url.searchParams.get('wallet') === 'b' ? 1 : 0];
    const challenge = await sessions.issue(null, new URL(origin).host, '-3', now());
    const row = await sessions.challenge(challenge.payload, challenge.browserToken, new URL(origin).host, '-3', now());
    const login = await sessions.login(row, wallet, now());
    return json(res, { wallet }, 200, { 'set-cookie': `a9_fixture_session=${login.sessionToken}; HttpOnly; Path=/; SameSite=Lax` });
  }
  if (url.pathname === '/api/_fixture/calls') return json(res, { calls, referrals: [...social.referrals.values()] });
  if (url.pathname === '/api/_fixture/revoke') {
    await sessions.revokeAll(wallets[0], '-3', now());
    return json(res, { ok: true });
  }
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/c/')) {
    calls.push({ method: req.method, path: url.pathname });
    let body = '';
    for await (const chunk of req) body += chunk;
    const headers = { ...req.headers };
    const token = /(?:^|;\s*)a9_fixture_session=([a-f0-9]+)/.exec(headers.cookie || '')?.[1];
    if (token) headers.cookie = `${headers.cookie || ''}; ${SESSION_COOKIE}=${token}`;
    const out = await route({ method: req.method, pathname: url.pathname, query: Object.fromEntries(url.searchParams),
      body: body ? JSON.parse(body) : null, headers });
    // The fixture cookie is a local HTTP transport for real WalletSessions state.
    const extra = out.cookies?.length ? { 'set-cookie': out.cookies } : {};
    if (out.rawBody !== undefined) {
      res.writeHead(out.status, { ...extra, 'content-type': out.contentType, 'cache-control': 'no-store' });
      res.end(out.rawBody);
      return;
    }
    return json(res, out.body, out.status, extra);
  }
  const requested = path.resolve(ROOT, '.' + decodeURIComponent(url.pathname));
  if (!requested.startsWith(ROOT + path.sep) && requested !== ROOT) { res.writeHead(403).end(); return; }
  let file = requested;
  if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
  let bytes = await readFile(file);
  if (url.pathname === '/js/runtime-config.js') bytes = Buffer.from(`window.__A9_CONFIG__ = Object.freeze({ mode:'live', lockMode:true, network:'testnet', apiBase:'', liveFundsEnabled:false, allowedLiveActions:[], botHandle:'A9_TestnetBot', fixture:true });`);
  const contentType = MIME[path.extname(file)] || 'application/octet-stream';
  const secured = await edge.fetch(new Request('https://preview.invalid' + url.pathname), {
    ASSETS: { fetch: async () => new Response(bytes, { headers: { 'content-type': contentType } }) },
  });
  const headers = Object.fromEntries(secured.headers);
  headers['content-security-policy'] = (headers['content-security-policy'] || '').replace('; upgrade-insecure-requests', '');
  headers['cache-control'] = 'no-store';
  res.writeHead(secured.status, headers);
  res.end(Buffer.from(await secured.arrayBuffer()));
}
const server = http.createServer((req, res) => serve(req, res).catch(error => {
  if (!res.headersSent) res.writeHead(error.code === 'ENOENT' ? 404 : 500);
  res.end('Preview request failed');
}));
server.listen(PORT, '127.0.0.1', () => console.log(`[a9] local fixtures + real API router + deployment CSP at ${origin}`));
