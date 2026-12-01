// 受信任部署配置：只能由仓库内静态注入，URL 参数无法修改。
// 生产入口固定 live + lockMode + 资金总闸关闭 + 空动作白名单；开放资金动作必须走波次授权后改这里并重新部署。
window.__A9_WEB_CONFIG__ = Object.freeze({
  apiBase: 'https://api.a9.lat',
  siteOrigin: 'https://a9.lat',
  network: 'mainnet',
  mode: 'live',
  lockMode: true,
  liveFundsEnabled: false,
  allowedLiveActions: Object.freeze([]),
  requestTimeoutMs: 5000,
});
