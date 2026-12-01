# 官网与小程序共用应用交接

官网根页直接运行小程序的完整业务应用。冲关、金库、市场、战队、订单、账户设置、战队管理与海报共用
`a9-mini-app/` 的现役源码。官网保留红皮书和规则入口，桌面提供侧栏与双列内容，手机提供底栏。

## 构建与源码边界

小程序和 Worker 修复在 `release/a9-rc1`，官网产物在 `codex/a9-official-web`。
通过 `sync-app.mjs` 生成首页、`app/js/`、`app/css/`、现役素材及条款隐私页，JS 与源文件逐字节一致，
CSS 仅调整导出目录下的素材相对路径。`app/VERSION.json` 记录源提交及每个文件摘要。
官网部署包独立运行，业务更改后重新生成产物。`sync-app.mjs --check` 与 CI 检查生成物是否一致。

```sh
node a9-official-web/scripts/sync-app.mjs
node a9-official-web/scripts/sync-shared.mjs
node a9-official-web/scripts/sync-app.mjs --check
node a9-official-web/scripts/check-dist.mjs
node a9-official-web/scripts/dev-server.mjs
```

本地预览为 `http://127.0.0.1:4173/`。预览明确标识测试数据，并使用真实 Worker 路由、内存引擎、
WalletSessions 与官网 CSP。预览脚本和测试入口排除在部署资产之外。

## 本轮修复

- 出账领取原子比较状态、尝试次数、不确定标记和时间，覆盖同秒失败回写后的陈旧快照竞态。
- 生产钱包证明域名、CORS 来源覆盖官网、www 与小程序，未知域名继续拒绝。
- 管理写操作与鉴权失败统一记录审计，凭证和敏感请求体不进入日志。
- 官网使用共用钱包状态、会话代次、数据层与弹层。钱包切换和 401 清理私有状态，旧请求拒绝回写。
- 退出全部会话在两个入口共用，退出失败明确提示。
- 邀请码通过共用流程提交服务端归因，红皮书入口保留合法邀请码。
- 退款等待、已发送与已确认状态分别展示，轮次阶段使用现役适配逻辑，失效数据使用共用提示。
- 市场主入口及买卡、卖卡、订单进入浏览器历史，合成补材料后保留返回配方上下文。
- 建队绑群失败保留输入。条款待支付订单上限同步为 3。
- 官网 CSP 允许钱包 SDK 必需的动态样式，脚本来源继续受限。小程序补 HSTS 并限定钱包桥接主机。
- 生产资金总闸、七项开关、空白名单和心跳守卫保持原有安全配置。没有新增数据库迁移。

## 验证入口

全栈基线包含小程序、Worker、Ops、Bot、迁移一致性与合约锁定哈希。官网浏览器脚本为
`a9-official-web/scripts/ui-check.mjs`，截图和结果位于 `output/playwright/shared-web/`。

浏览器脚本覆盖五档视口、四个主页面、亮暗主题、英文设置、卖卡深链、返回历史、失败表单输入、
钱包切换、实际 AUTH_REQUIRED 失效、退出成功与失败、邀请归因落盘，以及部署 CSP 下的钱包组件。
会话交互使用本地 SDK 替身，钱包组件加载使用真实内置 SDK。所有资金 broadcaster 测试均为隔离模拟。

最终验证结果如下。

| 项目 | 结果 |
| --- | --- |
| 主仓库全栈 Node 基线 | 297/297 通过 |
| 官网分支全栈 Node 基线 | 297/297 通过 |
| Bot unittest | 5/5 通过 |
| v17 与 v16 锁定哈希 | 4/4 与 4/4 通过 |
| 共用应用导出、契约、SRI 与现役素材 | 通过，117 个共用文件 |
| 官网 Chromium 浏览器检查 | 56/56 通过，41 张截图 |

主仓库日志在 `/tmp/a9-main-complete.log`，官网分支日志在 `/tmp/a9-official-complete.log`，
浏览器日志在 `/tmp/a9-web-complete.log`。浏览器结构化结果为 `output/playwright/shared-web/summary.json`。

## 仍需环境验收

真实手机钱包 ton_proof、生产跨域 Cookie、移动 Safari / Telegram WebView 与钱包唤起返回，
以及远端 0027 应用状态仍需对应环境验证。生产配置文件修复尚需通过既定部署流程应用到远端。
本轮没有生产部署、远端迁移、Secrets 注入或入口切换。
