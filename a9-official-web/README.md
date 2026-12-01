# A9 官网（a9-official-web）

`https://a9.lat` 的功能化站点：冲关 / 金库 / 市场 / 战队四大入口，与 Telegram 小程序共用同一套
Worker、D1 账本、钱包会话与业务规则。

## 本地预览

```sh
node scripts/dev-server.mjs            # http://127.0.0.1:4173
```

- 纯静态服务 + **fixture 模式**的 `/api/*`：页面、模块、样式都来自仓库真实文件，只有
  `js/runtime-config.js` 被改写为同源 `apiBase:''`，请求落到本进程。
- fixture 数据只用于界面与交互验收，**不代表任何链上状态、余额或订单**；页面不会把它当真实数据。
- 想连真实 API 时不要改这个脚本，直接用生产同源部署或另建隔离代理，并在验收记录里注明环境。

## 构建与检查

```sh
node scripts/sync-shared.mjs --check   # 共享契约是否与 a9-mini-app/js/data.js 一致
node scripts/check-dist.mjs            # 部署产物：引用可解析、SRI、无本机路径、素材齐全
NODE_PATH=<playwright node_modules> node scripts/ui-check.mjs   # 真实 Chromium 验收 + 截图
```

`sync-shared.mjs` 把 `a9-mini-app/js/data.js` 里的 `PROTOCOL_SPECS` 与 `ENDPOINTS` 抽成
`js/shared/contract.mjs`（带源码 sha256 指纹，写入 `js/shared/VERSION.json`）。端点表与协议常量
只有一处维护点，官网不另写一套；产物可以独立部署，运行时不引用另一个 worktree 的路径。

截图与 `summary.json` 写到仓库根目录的 `output/playwright/official-web/`（`output/` 已被忽略）。

## 数据与身份

| 事项 | 做法 |
| --- | --- |
| API 入口 | `js/runtime-config.js` 注入 `https://api.a9.lat`，所有请求 `credentials:'include'` |
| 会话 Cookie | `__Host-a9_session`（Secure / HttpOnly / SameSite=Lax / Path=/，无 Domain） |
| 登录 | TonConnect 连接后必须带本次 challenge 的 `ton_proof` 并由 Worker 校验通过；只连上钱包不算登录 |
| 首屏登录态 | `GET /api/auth/session`（永远 200），避免用 401 试错产生控制台错误 |
| 退出 | `POST /api/auth/logout` 只退当前；`POST /api/auth/logout-all` 退该钱包全部会话 |
| 私有数据 | `/api/me`、`/api/user/:wallet`、`/api/cards/mine`、`/api/market/orders/mine`、`/api/team/:wallet` |
| 公共数据 | `/api/config`、`/api/rounds`、`/api/rounds/:id`、`/api/market/listings` |

钱包切换 / 断开 / 会话失效都会清空页面内私有结果，迟到请求用 `AbortController` 丢弃。

## 只读与开关

- `runtime-config.js` 固定 `mode:'live'`、`lockMode:true`、`liveFundsEnabled:false`、`allowedLiveActions:[]`；
  URL 参数无法修改这些值，也无法切到 demo。
- 所有资金动作按钮都是「可点击但只解释关闭原因」：不创建订单、不占库存、不触发钱包签名。
  后端仍然独立校验七项 Worker 开关、灰度白名单与心跳，前端关闸不是唯一防线。
- 教学沙盘（帮助页）带常驻「示例 · DEMO」标识，与实时数据完全隔离。

## 路由

- `#/quest`（默认）、`#/vault`、`#/market?tab=chests|trade|fusion&sub=buy|sell|orders`、`#/squad`、`#/help`
- 历史深链保留：`#/internal/market`、`#/market?tab=cards`、`#/market?tab=fuse`、`#/claim`、`#/rewards`、
  `#/warmup`、`#/team/invite`、`#/risk/audit`，以及旧站锚点 `#observatory` / `#unlock` / `#allocation` /
  `#ecosystem` / `#sandbox`，进入后会被替换成新路由，保证刷新与前进后退一致。

## 部署

`cloudflare/worker.mjs` 负责静态资源与安全响应头（CSP 只放行本域脚本、`api.a9.lat` 与钱包列表里
实际出现的 bridge 主机；HSTS 只声明当前主机）。上线、远端迁移、Secrets 注入与域名切换仍按
`ops/MAINNET_LAUNCH_RUNBOOK.md` 的波次授权执行。
