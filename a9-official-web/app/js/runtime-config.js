/** 生产域名默认只读配置注入（在 app.js 之前同步执行）。 */
if (['https://app.a9.lat', 'https://a9.lat', 'https://www.a9.lat'].includes(window.location.origin)) {
  window.__A9_CONFIG__ = {
    ...window.__A9_CONFIG__,
    mode: 'live',
    lockMode: true,
    network: 'mainnet',
    apiBase: 'https://api.a9.lat',
    liveFundsEnabled: false,
    allowedLiveActions: [],
  };
}
