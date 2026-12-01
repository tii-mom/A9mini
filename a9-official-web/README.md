# A9 官网与共用应用

`a9.lat/` 直接运行小程序的完整应用，包含冲关、金库、市场、战队、账户设置、订单、战队管理和分享海报。
桌面使用侧栏与宽屏布局，手机使用底栏。红皮书保留在 `/redpaper/`，规则与帮助也可从应用内进入。

业务源码维护在 `a9-mini-app/`。`app/js/`、`app/css/`、对应现役素材和首页由构建脚本生成。
更改业务功能后重新生成官网，避免手动改动生成物。`app/VERSION.json` 记录源文件与产物摘要及源提交。

```sh
node a9-official-web/scripts/sync-app.mjs
node a9-official-web/scripts/sync-shared.mjs
node a9-official-web/scripts/sync-app.mjs --check
node a9-official-web/scripts/check-dist.mjs
node a9-official-web/scripts/dev-server.mjs
```

预览默认地址为 `http://127.0.0.1:4173/`，页面明确标识本地测试数据。预览使用真实 Worker 路由、内存引擎和
WalletSessions，测试轮次来自 `js/demo-data.js`，SKU 与卡配方由现役服务端提供。预览采用官网的 CSP，
仅对 HTTP 本地测试移除 `upgrade-insecure-requests`。测试辅助接口只存在于本机脚本，部署资产已排除 scripts。

```sh
NODE_PATH=<playwright node_modules> node a9-official-web/scripts/ui-check.mjs
```

截图和检查结果写入 `output/playwright/shared-web/`。钱包身份测试使用明确的本地 SDK 替身与内存会话，
钱包组件加载测试使用内置真实 SDK，密码学证明由 Worker 单元测试覆盖。真实手机钱包、生产 Cookie 和
Telegram WebView 的设备验收仍需相应环境。

生产入口注入 `mode:'live'`、`lockMode:true`、`liveFundsEnabled:false` 和空动作白名单。
双端共用 `https://api.a9.lat`、ton_proof 和 HttpOnly 会话。后端生产七项开关维持关闭，心跳保持开启。
生产部署、远端迁移、Secrets 和资金波次开放遵守项目原有授权要求。
