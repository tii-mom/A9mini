# A9mini — A9 Protocol 主项目（v17.0 涨价解锁 + v17.1 宝箱直发 + 冲关卡与集市）

本目录是 A9 Protocol 的唯一主项目，现役主网生产合约采用 **v17.0 涨价解锁（Price-Unlock）极简 4 合约架构**（严格 O(1) 状态、零待决字典、32 位无限轮次、6 个合约源码文件、24H 锁仓〔头矿 6H 5% 止损 / 普通 10% 止损，锁仓期可提前解押退 85% 烧 15%〕→ 12H 冲价 ≥ 8/12 达标、通关退 100% 本金 + 20% 秒提 + 14 天逐秒解锁 + 3 折急提、空轮 100% 滚存零销毁、7 天超时无许可 `AbortRound` 100% 退本，编译产物 SHA-256 已锁定于 `v17/ci/artifacts.sha256`），配合 **v17.1 宝箱商城（0.99–500 GRAM 6 档固定 A9 经 TEP-74 直发买家钱包，保底与额外冲关卡发至金库）**、**5 档十进制冲关卡与 A9 计价二级集市（不含本金的入场额度通行卡、单轮 3 卡槽、11 合 1 仅前 3 档禁 T4/T5、4% 集市手续费归团队钱包、0 项目方 Gas、零改动 v17 合约，详见 `docs/25-A9冲关卡产品方案与实施任务.md`）**与 0 合约推广热钱包（0.06 GRAM 一键领币）。

小程序唯一运行与发布目录为 `a9-mini-app/`，双端采用「任天堂第一方红白触感界面」统一视觉与交互体系，主导航为 **冲关 / 金库 / 市场 / 战队**。

## 目录结构

| 路径 | 用途 |
|---|---|
| `v17/` | A9 v17.0 唯一主网 4 合约套件（标准 TEP-74 `JettonMaster` / `JettonWallet` + `RoundController` + `StakeTicket`）、Acton 单测与锁定哈希 `ci/artifacts.sha256` |
| `v16/` | v16.2 只读归档合约套件（已冻结不改，`ci/artifacts.sha256` 仅作完整性校验） |
| `ops/` | v17 主网部署包与控制台（`deploy-console/bundle-mainnet-v17.0.json`）、部署与轮次运维脚本（`deploy-v15.mjs --protocol v17` / `round-ops.mjs --protocol v17`）、Bot Webhook 注册（`setup-tg-bot.mjs`）及分波次主网上线手册（`MAINNET_LAUNCH_RUNBOOK.md`） |
| `worker/` | Cloudflare Worker + D1 后端（`0001..0024` 增量迁移与 `schema.sql`、链上状态缓存、1H K 线落库、Telegram `initData` + `ton_proof` 身份绑定、推广/商城双独立热钱包状态机、5 档冲关卡与二级集市原子引擎、`payout-daemon.mjs` 出账守护进程、6 桶 `550,000,000 A9` 推广熔断账本） |
| `a9-mini-app/` | Telegram Mini App（原生 ES Modules，零构建）、合规条款页（`terms.html` / `privacy.html`）、TEP-64 代币元数据（`a9.json`）及本地开发辅助 Bot（`bot/a9_bot.py`） |
| `a9-official-web/` | 项目官网（独立 worktree 维护，含 Cloudflare Worker 静态托管配置与红皮书） |
| `stitch_a9_telegram_mini_app/` | 设计参考，只读 |
| `docs/` | 现役权威方案（索引见 `docs/00-文档索引与冻结清单.md`）、验收手册与已冻结历史归档文档 |

## Telegram Bot 入口与 Token 边界

- **生产唯一入口（Webhook）**：生产环境由 Cloudflare Worker `POST /api/telegram/webhook`（`worker/src/api.mjs`）统一承载，使用 `ops/scripts/setup-tg-bot.mjs` 注册 Webhook 与菜单按钮，密钥通过 `wrangler secret put A9_BOT_TOKEN` 与 `A9_TG_WEBHOOK_SECRET` 注入，严禁入库。
- **本地开发脚本（Polling）**：`a9-mini-app/bot/a9_bot.py` 采用 `run_polling()`，仅用于本地/测试 Bot 调试。**严禁使用同一个生产 `A9_BOT_TOKEN` 同时运行 `a9_bot.py` 与 Worker Webhook**（Telegram `getUpdates` 会顶掉已注册的 Webhook 导致生产 Bot 失联）。

## 分波次发布与生产总闸矩阵

主网上线按 `ops/MAINNET_LAUNCH_RUNBOOK.md` 严格分波次独立书面授权执行：**波次 1A（生产只读基础设施，`0001..0015` 基础库 + 按环境记录与功能启用条件补齐 `0016..0024`）→ 波次 1B（主网 4 合约部署、`10,000,000,000 A9` 铸币弃权与 `8,200,000,000 A9` 注资）→ 波次 1C（回填主网地址与只读 Worker）→ 波次 2（宝箱商城与推广领币）→ 波次 3（闯关开轮与终局核验放行）**。

未获对应波次单独书面授权前，全部生产总闸（1 项前端总闸 + 7 项 Worker 开关）保持关闭：
1. 前端实盘签名总闸：`window.__A9_CONFIG__.liveFundsEnabled === false`（`a9-mini-app/js/runtime-config.js`，配合 `config.allowedLiveActions`）
2. 宝箱商城下单总闸：`A9_PRESALE_OPEN = "0"`（`worker/wrangler.toml`）
3. 免费开箱与队长创世金库发放总闸：`A9_CHEST_OPEN_ENABLED = "0"`
4. Telegram 群/私聊播报总闸：`A9_BROADCAST_ENABLED = "0"`
5. 冲关卡二级交易开关：`A9_CARD_MARKET_ENABLED = "0"`
6. 冲关卡 11 合 1 合成开关：`A9_CARD_FUSE_ENABLED = "0"`
7. 冲关卡官方封顶价购卡开关：`A9_CARD_OFFICIAL_CAP_ENABLED = "0"`
8. 冲关卡插卡参赛锁仓开关：`A9_CARD_STAKE_ENABLED = "0"`

## 常用验证命令

以下命令默认在仓库根目录执行（干净检出后需先运行 `acton build` 生成编译产物再校验 `ci/artifacts.sha256`，详见 `ops/qa/product-review/README.md`）：

```bash
# 1. 合约构建与编译产物 SHA-256 锁定校验（v17 主网 + v16 归档）
export PATH="$HOME/.acton/bin:$PATH"
(cd v17 && acton build && shasum -a 256 -c ci/artifacts.sha256)
(cd v16 && acton build && shasum -a 256 -c ci/artifacts.sha256)

# 2. v17 合约 Acton 单元测试
(cd v17 && acton test)

# 3. 全栈 Node 必跑基线（前端守卫 + 视图/交易测试 + Worker 全套 + Ops 离线自测）
node --test --test-concurrency=1 a9-mini-app/js/*.test.mjs worker/tests/*.test.mjs ops/scripts/selftest.mjs

# 4. Telegram Bot 单元测试
python3 -m unittest a9-mini-app/bot/test_a9_bot.py

# 5. 主网部署只读干跑预检（零链上消息）
(cd ops && node scripts/deploy-v15.mjs --protocol v17 --profile mainnet --strict --dry-run)

# 6. 本地启动 Mini App 前端开发服务
(cd a9-mini-app && node dev-server.mjs)
```
