# A9mini — A9 Protocol 主项目（v17.3 涨价解锁 + 宝箱直发与冲关卡集市）

本目录是 A9 Protocol 的唯一主项目，现役主网生产合约采用 **v17.3 涨价解锁（Price-Unlock）极简 4 合约架构**（严格 O(1) 状态、零待决字典、32 位无限轮次、24H 锁仓〔头矿 6H 5% 止损 / 普通 10% 止损，锁仓期可提前解押退 85% 烧 15%〕→ 12H 冲价 ≥ 8/12 达标、通关退 100% 本金 + 20% 秒提 + 14 天逐秒解锁 + 3 折急提、空轮 100% 滚存零销毁且不放大预算、团队池按 10% 同步递减、出账 bounce 恢复队列与无许可重试、锁仓期急停与两步角色交接时锁、7 天超时无许可 `AbortRound` 100% 退本，编译产物 SHA-256 已锁定于 `v17/ci/artifacts.sha256`）。

小程序主导航为 **冲关 / 金库 / 市场 / 战队**。六档付费宝箱由商城热钱包把固定 A9 直发买家钱包，随箱冲关卡进入金库。邀请返佣、免费宝箱、队长奖励、预热和活动奖励按渠道配额发卡。冲关卡支持 T1 到 T5 的四级阶梯合成和 A9 计价交易。

推广热钱包出账与旧推广领币签名入口已退役。原绑定钱包可查询历史推广余额与旧单，新发推广奖励直入金库。商城出账、退款和发卡重试由 Worker 与 `payout-daemon.mjs` 负责。奖励明细和页面入口见 [Worker 说明](worker/README.md)、[小程序说明](a9-mini-app/README.md) 和 [现役文档索引](docs/00-文档索引与冻结清单.md)。

官网 Web 与 Telegram 小程序共用纯钱包身份会话：钱包通过 `ton_proof` 验证后，由 Worker 以 `__Host-a9_session` Secure、HttpOnly Cookie 维持会话；每个钱包对应一个 6 位邀请码，用于短链归因。Telegram SDK 按需加载，微信与 QQ 内打开时提供跳转默认浏览器引导。开箱、通关、助力和战队招募分享提供 4 套 `1080×1920` Canvas 海报，二维码由本地前端绘制，不依赖第三方二维码服务。

## 目录结构

| 路径 | 用途 |
|---|---|
| `v17/` | A9 v17.3 唯一主网 4 合约套件（标准 TEP-74 `JettonMaster` / `JettonWallet` + `RoundController` + `StakeTicket`）、Acton 单测与锁定哈希 `ci/artifacts.sha256` |
| `ops/` | v17.3 主网部署包与控制台（`deploy-console/bundle-mainnet-v17.json`）、部署与轮次运维脚本（`deploy-v15.mjs --protocol v17` / `round-ops.mjs --protocol v17`）、D1 备份恢复演练（`d1-backup-drill.mjs`）、外部可用性探测（`external-uptime-check.mjs`）、Bot Webhook 注册（`setup-tg-bot.mjs`）及分波次主网上线手册（`MAINNET_LAUNCH_RUNBOOK.md`） |
| `worker/` | Cloudflare Worker + D1 后端（现役 `0001..0043` 增量迁移与 `schema.sql`、模块化路由 `src/routes/*` 与 `src/d1-presale-repo.mjs`、钱包 Cookie 会话、6 位邀请码、轮次状态、商城出账、冲关卡、私人告警及 D1 共享限流；远端已应用版本待核验） |
| `a9-mini-app/` | Telegram Mini App（原生 ES Modules，零构建）、合规条款页（`terms.html` / `privacy.html`）、TEP-64 代币元数据（`a9.json`）及本地开发辅助 Bot（`bot/a9_bot.py`） |
| `a9-official-web/` | 项目官网（独立 worktree 维护，含 Cloudflare Worker 静态托管配置与红皮书） |
| `docs/` | 现役索引、[冲关卡产品方案](docs/25-A9冲关卡产品方案与实施任务.md)与[用户指南](docs/a9-user-guide.html)。历史过程资料保存在 Git 记录中 |

D1 波次 1A 基础库使用 `0001..0015`。`0016..0018` 增加终局快照、精算预留和出账保护，`0019..0024` 增加冲关卡及支付核验，`0025_promo_to_quest_cards_v2.sql` 增加推广发卡配额、任务、配方快照、告警及旧单回填，`0026_wallet_sessions.sql` 增加钱包证明挑战、服务端钱包会话、6 位邀请码和旧身份映射审计，`0027_admin_audit_logs.sql` 增加管理审计留痕，`0028_payout_and_chest_job_leases.sql` 增加分布式出账/发卡租约、Webhook 去重与写操作幂等键，`0029_query_indexes_and_cleanup.sql` 增加组合索引与冗余索引清理，`0030_market_orders_created_at_indexes.sql` 补齐用户市场订单按创建时间排序组合索引。`0031_quest_card_batch_supply_and_anchors.sql` 建立首批冲关卡直发池和链上存证登记表，须在波次 1C 前单独授权后补齐。各环境是否已应用以各自 D1 迁移记录为准；空库以迁移和 `worker/schema.sql` 的一致性及 `d1-backup-drill.mjs` 测试为准。

## Telegram Bot 入口与 Token 边界

- **生产 Webhook** 由 Cloudflare Worker `POST /api/telegram/webhook` 承载。Webhook 与菜单按钮由 `ops/scripts/setup-tg-bot.mjs` 注册。`A9_BOT_TOKEN` 与 `A9_TG_WEBHOOK_SECRET` 由部署环境注入，严禁入库。
- **本地轮询** 使用 `a9-mini-app/bot/a9_bot.py` 的 `run_polling()` 和独立测试 Bot。生产 `A9_BOT_TOKEN` 专用于 Worker Webhook。

## 分波次发布与生产总闸矩阵

主网上线按 `ops/MAINNET_LAUNCH_RUNBOOK.md` 分波次独立书面授权。波次 1A 建只读基础设施（`0001..0015` 基础库，按环境记录与功能依赖续补至 `0031`；若远端暂停在 `0030`，须在波次 1C 前单独授权补齐 `0031`），波次 1B 部署 4 个合约并完成铸币、弃权和注资，波次 1C 回填主网地址与只读 Worker，波次 2 验收宝箱商城与链下推广发卡，波次 3 验收冲关开轮与终局核验。

未获对应波次单独书面授权前，1 项前端总闸与 7 项 Worker 开关保持关闭。

1. 前端实盘签名总闸 `window.__A9_CONFIG__.liveFundsEnabled === false`（`a9-mini-app/js/runtime-config.js`，签发时复验 `config.allowedLiveActions`）
2. 宝箱商城下单开关 `A9_PRESALE_OPEN = "0"`（`worker/wrangler.toml` 的生产段）
3. 免费开箱与队长创世金库发卡开关 `A9_CHEST_OPEN_ENABLED = "0"`
4. Telegram 群和私聊播报开关 `A9_BROADCAST_ENABLED = "0"`
5. 冲关卡二级交易开关 `A9_CARD_MARKET_ENABLED = "0"`
6. 冲关卡阶梯合成开关 `A9_CARD_FUSE_ENABLED = "0"`
7. 冲关卡官方封顶价购卡开关 `A9_CARD_OFFICIAL_CAP_ENABLED = "0"`
8. 冲关卡插卡参赛锁仓开关 `A9_CARD_STAKE_ENABLED = "0"`

生产灰度使用 `A9_PILOT_MODE = "allowlist"` 与 `A9_PILOT_ALLOWLIST_WALLETS`，出账心跳守卫保持 `A9_REQUIRE_RUNNER_HEARTBEAT = "1"`。生产钱包名单默认留空，须在获对应波次授权后配置；旧 Telegram ID 名单不作为钱包写操作放行依据。

主网通关返佣和空投写入继续由 `V17_CHAIN_SETTLEMENT_UNAVAILABLE`（HTTP 503）保护，待链上终局核验的运行时入口单独验收。

## 常用验证命令

以下命令在仓库根目录执行。干净检出需先用仓库指定的 Acton 版本生成构建产物。主网严格干跑由运维准备部署配置与 TonCenter 凭证，并将 `A9_SIGNER_MANIFEST_PATH` 指向已核验的签名来源清单。

```bash
# 1. 合约构建与编译产物 SHA-256 锁定校验（v17.3 主网）
export PATH="$HOME/.acton/bin:$PATH"
(cd v17 && acton build && shasum -a 256 -c ci/artifacts.sha256)

# 2. v17 合约 Acton 单元测试（主网部署包沙盒核验需传入 bundle-mainnet-v17.json 的 A9_V_* 变量后运行 ops/tolk/verify_mainnet_bundle_v17.tolk）
(cd v17 && acton test)

# 3. 全栈 Node 必跑基线（前端守卫 + 视图/交易测试 + Worker 全套 + Ops 测试与离线自测）
node --test --test-concurrency=1 a9-mini-app/js/*.test.mjs worker/tests/*.test.mjs ops/scripts/*.test.mjs ops/scripts/selftest.mjs

# 4. Node 入口语法检查与 D1 备份恢复演练
node --check worker/src/server.mjs && node ops/scripts/d1-backup-drill.mjs

# 5. Telegram Bot 单元测试
python3 -m unittest a9-mini-app/bot/test_a9_bot.py

# 6. 主网部署只读干跑预检（零链上消息）
(cd ops && node scripts/deploy-v15.mjs --protocol v17 --profile mainnet --strict --dry-run --signer-manifest "$A9_SIGNER_MANIFEST_PATH")

# 7. 本地启动 Mini App 前端开发服务
(cd a9-mini-app && node dev-server.mjs)
```

# 8. 只读迁移状态审计（不执行任何迁移）
node ops/scripts/migration-audit.mjs --db /path/to/backup.sqlite
# 远端只读检查（需 Cloudflare 凭据，仅 SELECT）
node ops/scripts/migration-audit.mjs --remote
