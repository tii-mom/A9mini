// A9 官网边缘 Worker：静态资源 + 安全响应头。
//
// CSP 只放行实际需要的主机：
// - 脚本：本域和 Telegram SDK（TonConnect UI SDK 已内置并校验 SRI）；
// - 接口：本域与 https://api.a9.lat（统一 API 入口，Cookie 由该主机签发）；
// - 桥接：TonConnect 钱包列表里实际出现的 bridge 主机（见 BRIDGE_HOSTS，更新钱包列表时同步）；
// - 图片：本域 + data: + https:（钱包图标、代币图标由各钱包仓库托管）。
const productionHosts = new Set(['a9.lat', 'www.a9.lat']);
const pages = new Set([
  '/', '/index.html', '/a9.json', '/robots.txt', '/manifest.webmanifest',
  '/tonconnect-manifest.json', '/redpaper', '/greenpaper', '/rules', '/terms.html', '/privacy.html',
]);

/** 与 assets/tonconnect-wallets-v2.json 中的 bridge.url 主机保持一致。 */
const BRIDGE_HOSTS = [
  'api-node.bybit.com', 'api.defiway.com', 'bridge.mirai.app', 'bridge.stower.money',
  'bridge.tonapi.io', 'bridge.uxuy.me', 'bridge.wallet.coffee.agency', 'connect.token.im',
  'connect.ton.org', 'connect.tonhubapi.com', 'dapp.gateio.services', 'go-bridge.tomo.inc',
  'sse-bridge.hot-labs.org', 'tc.architecton.su', 'ton-bridge.safepal.com',
  'ton-connect-bridge.bgwapi.io', 'ton-connect-bridge.echooo.link', 'ton-connect.mytokenpocket.vip',
  'tonbridge.telegram.org', 'tonconnectbridge.mytonwallet.org', 'wallet.binance.com',
  'walletbot.me', 'web3-bridge.kolo.in', 'web3.okx.com', 'www.okx.com',
];

const connectSrc = [
  "'self'",
  'https://api.a9.lat',
  ...BRIDGE_HOSTS.flatMap((host) => [`https://${host}`, `wss://${host}`]),
].join(' ');

const documentPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "script-src 'self' https://telegram.org",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src ${connectSrc}`,
  "object-src 'none'",
  "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://t.me",
  "form-action 'self'",
  'upgrade-insecure-requests',
].join('; ');

function withSecurityHeaders(response, pathname, statusOverride = null) {
  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', documentPolicy);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  // 只声明当前主机；includeSubDomains 需要逐个子域确认强制 HTTPS 后再开启。
  headers.set('Strict-Transport-Security', 'max-age=31536000');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (response.ok && statusOverride === null) {
    if (pathname === '/a9.json' || pathname === '/tonconnect-manifest.json') {
      headers.set('Access-Control-Allow-Origin', '*');
      headers.set('Content-Type', 'application/json; charset=utf-8');
      headers.set('Cache-Control', 'public, max-age=300');
    } else if (pathname.startsWith('/assets/token/')) {
      headers.set('Access-Control-Allow-Origin', '*');
      headers.set('Cache-Control', 'public, max-age=86400');
    } else if (pathname === '/' || pathname.endsWith('.html') || pathname.endsWith('/runtime-config.js')) {
      headers.set('Cache-Control', 'no-cache, must-revalidate');
    }
  }
  return new Response(response.body, { status: statusOverride ?? response.status, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { hostname, pathname } = url;
    const readOnly = request.method === 'GET' || request.method === 'HEAD';
    const normalized = pathname.replace(/\/$/, '') || '/';
    const page = pages.has(normalized);
    const asset = /^\/(assets|css|js)\//.test(pathname) || /^\/app\/(js|css)\//.test(pathname);

    if (readOnly && (page || asset)) {
      const response = await env.ASSETS.fetch(request);
      if (response.status !== 404) {
        return withSecurityHeaders(response, pathname);
      }
    }

    // 正式域名的其它路径（元数据、旧站深链）继续回源，避免 SPA 兜底吞掉 API 或元数据。
    if (productionHosts.has(hostname)) return fetch(request);

    if (readOnly) {
      const notFoundUrl = new URL('/404.html', url.origin);
      const notFoundRes = await env.ASSETS.fetch(new Request(notFoundUrl, request));
      if (notFoundRes.ok) {
        return withSecurityHeaders(notFoundRes, '/404.html', 404);
      }
    }
    return new Response('Not found', { status: 404 });
  },
};
