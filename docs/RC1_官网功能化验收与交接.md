# 官网功能化与双端互通 · 验收交接（RC1）

> 分支：`codex/a9-official-web`（官网）+ `release/a9-rc1`（Worker / 小程序 / 共享契约）。
> 本文件记录本轮实际交付、可复现命令、已验证范围与未验证项，供业主验收。

## 1. 提交与集成顺序

| 顺序 | 分支 | 提交 | 内容 |
| --- | --- | --- | --- |
| 1 | `release/a9-rc1` | `fa9a18e` | 灰度白名单解析、商城幂等与 3 单上限、出账领取版本锁、会话吊销与审计（0027）、限流与 HSTS |
| 2 | `release/a9-rc1` | `90fca26` | `GET /api/auth/session` 会话探针 + 并发证明测试去竞态 |
| 3 | `release/a9-rc1` | `ac514b8` | 文档索引 0001..0027、Worker README、隐私页 Cookie/吊销说明 |
| 4 | `codex/a9-official-web` | `a55512e` | 以 rc1 为准合并官网目录（旧 paper-craft / 1,000 A9 口径退役） |
| 5 | `codex/a9-official-web` | `a55512e`+`9b1ecab` | 清理退役素材，官网目录与 rc1 完全一致 |
| 6 | `codex/a9-official-web` | `83e6607` | 官网四端功能化、共享契约生成、只读总闸、浏览器验收、CI |

合并方向：`release/a9-rc1` → `codex/a9-official-web`（本轮已合并两次），**未合并 `main`**。
官网产物版本：`js/shared/VERSION.json` 记录 `a9-mini-app/js/data.js` 的 sha256，可复现。

## 2. 本地预览

```sh
cd a9-official-web
node scripts/dev-server.mjs          # http://127.0.0.1:4173
```

- 依赖：Node ≥ 22（仅内置模块），无需安装任何 npm 包。
- 模式：fixture。`/api/*` 由脚本返回带 `x-a9-fixture: 1` 的示例响应，页面其余部分全部是仓库真实文件；
  只有 `js/runtime-config.js` 被改写为同源 `apiBase:''`。
- 入口：`#/quest`、`#/vault`、`#/market?tab=chests|trade|fusion`、`#/squad`、`#/help`，
  以及 `./redpaper/`、`./rules/`、`./greenpaper/`。

## 3. 核心流程与后端接口

| 流程 | 官网表现 | 后端接口 | 状态 |
| --- | --- | --- | --- |
| 游客看真实公共状态 | 当前轮、阶段、服务端倒计时、目标价、7/12 达标、剩余奖池与滚存 | `GET /api/config`、`GET /api/rounds` | 已实现 |
| 12 根 1H 判定 | 仅渲染服务端已公布的 K 线，未判定数量单列显示 | 同上（rounds 内含 candles） | 已实现 |
| 连接钱包并登录 | 连接请求带 `ton_proof` challenge，验证通过才建立会话 | `POST /api/auth/ton-proof/payload|verify` | 已实现，未用真实钱包验收 |
| 首屏登录态 | 200 探针，不用 401 试错 | `GET /api/auth/session` | 已实现 |
| 金库 | 锁定/可领取、冲关卡档位汇总与明细、解锁记录、商城订单 | `/api/user/:wallet`、`/api/cards/mine`、`/api/presale/orders/:wallet` | 已实现 |
| 市场·宝箱 | 6 档 SKU、固定 A9、配送/退款 Gas、开箱按钮关闭原因 | `GET /api/config`（chestMall） | 已实现 |
| 市场·交易 | 在售挂单、地板价、卖卡清单、我的订单 | `/api/market/listings`、`/api/market/orders/mine` | 已实现 |
| 市场·合成 | 四级配方 10/15/20/25 张、5/20/200/1,000 A9 | `GET /api/config`（questCards.fusionRecipes） | 已实现 |
| 战队 | 战队信息、6 位邀请码、邀请链接、Telegram 深链、海报说明 | `/api/team/:wallet`、`/api/me` | 已实现 |
| 退出全部会话 | 钱包菜单 → 吊销该钱包全部会话并清空私有视图 | `POST /api/auth/logout-all` | 已实现并有浏览器证据 |
| 资金动作 | 全部关闭：点击只解释原因，不发请求、不占库存、不弹签名 | 前端 `liveFundsEnabled=false` + Worker 7 开关 | 已实现 |

## 4. 已验证范围

| 项 | 结果 | 证据 |
| --- | --- | --- |
| Node 全栈基线（主仓库） | 293 / 293 通过 | `/tmp/final-main.txt` |
| Node 全栈基线（官网分支） | 293 / 293 通过 | `/tmp/final-branch.txt` |
| Bot 单元测试 | 5 / 5 通过 | `Ran 5 tests ... OK` |
| v17 / v16 锁定哈希 | 4/4 + 4/4 OK | `shasum -a 256 -c ci/artifacts.sha256` |
| 迁移链空库 ↔ schema.sql | 表与索引集合完全一致，0027 列齐 | `rate-limit-and-schema-parity.test.mjs` |
| 官网契约同步 | `contract.mjs` 与 `data.js` 指纹一致 | `sync-shared.mjs --check` |
| 部署产物 | 52 个文件、5 个 html 入口、引用全部可解析、SRI 匹配、无本机路径 | `check-dist.mjs` |
| 浏览器验收（Chromium 1280/1440/768/390/320） | 74 / 74 通过 | `output/playwright/official-web/` + `summary.json` |

浏览器验收覆盖：四大路由与导航高亮、8 条历史深链、市场三级/二级入口写历史与返回、关闭动作零写入、
会话失效清理、双语文案、明暗主题、五档视口无水平溢出、金额不在数字中间折行、弹层焦点圈定与 Esc 返回、
Tab 方向键、控制台错误为 0、失败请求为 0。

## 5. 明确未验证（需后续环境）

- **真实钱包 ton_proof**：无真实钱包/助记词，登录流程只做了代码路径与类型校验，未在 TON 钱包里走通。
- **生产跨域 Cookie**：`api.a9.lat` 签发 `__Host-a9_session`、`a9.lat` 与 `app.a9.lat` 携带行为需在部署后实测；
  本地 fixture 为同源，不能代表跨域结果。
- **移动 Safari / Telegram WebView / 手机钱包唤起返回**：无设备，未验证。
- **远端 D1 迁移 0027**：仓库有文件，任何环境都未执行；`--remote` 需单独授权。
- **生产部署与入口切换**：未执行。

## 6. 开关与白名单终值

| 配置 | 生产 | candidate |
| --- | --- | --- |
| `liveFundsEnabled`（前端总闸） | `false`（`runtime-config.js`） | `false` |
| `allowedLiveActions` | `[]` | `[]` |
| `A9_PRESALE_OPEN` | `0` | `0` |
| `A9_CHEST_OPEN_ENABLED` | `0` | `0` |
| `A9_BROADCAST_ENABLED` | `0` | `0` |
| `A9_CARD_MARKET_ENABLED` | `0` | `1`（隔离测试网联调） |
| `A9_CARD_FUSE_ENABLED` | `0` | `1` |
| `A9_CARD_OFFICIAL_CAP_ENABLED` | `0` | `1` |
| `A9_CARD_STAKE_ENABLED` | `0` | `1` |
| `A9_PILOT_MODE` | `allowlist` | `allowlist` |
| `A9_PILOT_ALLOWLIST_WALLETS` | 空 | 1 个候选测试钱包 |
| `A9_REQUIRE_RUNNER_HEARTBEAT` | `1` | `1` |

candidate 的四项冲关卡开关为隔离测试网联调遗留，**不随本轮进入生产**；生产侧七项全部为 `0`。

## 7. 待业主决策

1. candidate 是否继续保持四项冲关卡开关开启（当前为隔离测试用途）。
2. 生产 `a9.lat` 是否启用 `Strict-Transport-Security: includeSubDomains`（当前只声明当前主机）。
3. 官网资金动作若要在 Web 侧开放，需要独立波次：签名链路、动作白名单与 `liveFundsEnabled` 同步放行。
