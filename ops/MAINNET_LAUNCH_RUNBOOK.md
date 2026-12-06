# A9 主网分波次上线执行手册（波次 1 → 波次 2 → 波次 3）

> **安全总则**：本手册严格遵循 `AGENTS.md` 安全边界——所有写操作脚本默认 dry-run；任何密钥、助记词与 API Token 严禁入库或粘贴进聊天记录；未完成前置波次验收前，严禁提前打开下一波次开关。

---

## 0. 主网前置物料准备（业主提供 / 本机生成）

| 序号 | 配置项 | 说明 | 获取/生成方式 |
|---|---|---|---|
| 1 | 正式域名 | 前端域名（如 `https://app.<domain>`）与 API 域名（如 `https://api.<domain>`） | Cloudflare DNS 接入正式域名并开启 HTTPS 代理 |
| 2 | 正式 Telegram Bot | `A9_BOT_TOKEN`（Secret）、`A9_TG_WEBHOOK_SECRET`（Secret，>=16位）与 `A9_TG_BOT_HANDLE`（不含 `@`） | `@BotFather` 执行 `/newbot` 与 `/newapp` 绑定前端域名；`openssl rand -hex 24` 生成 Webhook Secret |
| 3 | 主网 TonCenter Key | `TONCENTER_API_KEY`（Worker Secret）与 `TONCENTER_MAINNET_API_KEY`（Acton 1.1.0 主网 Key，建议 >= 10 RPS） | `@tonapibot` 或 toncenter.com 申请 Mainnet Key（CLI 会自动从 `TONCENTER_API_KEY` 映射） |
| 4 | 主网钱包 | 链上角色 `deployer`、`treasury`、`keeper`、`roundOpener`、`teamWallet` 与商城 `presaleHotWallet`。锁定部署包仍包含历史 `promoHotWallet` 角色供预检与历史对账；推广热钱包已退役，不承担新业务出账或启动注资。若同时配置历史推广与商城地址，二者必须不同。当前锁定部署包 `ops/deploy-console/bundle-mainnet-v17.json`（v17.3）中 `keeper` 与 `roundOpener` 已统一指向业主批准的 2/3 主网多签（`EQDtbJ7mPyIeIJ1KxNiaMxRbm5ytYtGg6THOi_zgVcKX3vK5`），**不得自行更换地址或重新生成主网钱包** | 按锁定包、实际地址及 `signer-manifest.json`（含公开 `StateInit`）核验；历史 `promoHotWallet` 可标为 `retired` 并仅核对公开地址。波次 1B 签名路线仍需完成验证，波次 3 可导出未签名多签提案供双人审批；助记词离线冷备 |
| 5 | 团队多签/硬件地址 | `A9_TEAM_WALLET_ADDRESS`（主网部署 `RoundController` 时永久固化） | 硬件钱包或 TON Multisig 主网地址 |
| 6 | 管理与 D1 Token | `A9_ADMIN_TOKEN`（Secret）与 `CLOUDFLARE_API_TOKEN`（仅 `Account: D1: Edit` 权限） | `openssl rand -hex 32` 与 Cloudflare Dashboard API Tokens |
| 7 | 代币元数据 JSON | `A9_METADATA_URI`（如 `https://app.a9.lat/a9.json`） | 上传符合 TEP-64 的 `a9.json`（精度 9、名称、Logo）至正式前端静态域 |
| 8 | 管理身份与私人告警 | `A9_ADMIN_OPERATORS` 和 `A9_ADMIN_ALERT_TG_ID`（均作为 Secret 注入） | 在受控环境准备管理员 Telegram 身份映射及私人告警接收 ID；不得将值写入仓库 |

建议主网启动 GRAM 储备（余额仅通过只读查询核对，严禁自动充值或跨钱包调拨）：
- `deployer`：`>= 5 GRAM`（部署合约 Gas）
- `treasury`：`>= 3 GRAM`（`10,000,000,000 A9` 一次铸造弃权 + `8,200,000,000 A9` 注资 RoundController）
- `keeper` / `roundOpener`（2/3 主网多签 `EQDtbJ...3vK5`）：`>= 3 GRAM`（启动前须完成 0.01 GRAM 2/3 自转自检）
- `presaleHotWallet`：`>= 5 GRAM`（A9 发币与被动退款 Gas 垫底）
- 历史 `promoHotWallet` 只用于核对旧账，余额与未完成旧单未经独立授权不得处理。

---

## 1. 波次 1：分阶段独立授权执行（波次 1A 生产只读基础设施 → 波次 1B 不可逆合约部署、铸币弃权与注资 → 波次 1C 地址回填与只读 Worker）

**分阶段独立授权原则**：主网上线严格划分为 **波次 1A（生产只读基础设施）→ 波次 1B（不可逆合约部署、铸币弃权与注资）→ 波次 1C（地址回填与只读 Worker）→ 波次 2（商城与推广）→ 波次 3（冲关开轮）**，**每个阶段均须获得业主单独书面授权**，严禁将多阶段捆绑执行。先在**零主网铸币、零资金暴露**前提下完成前端静态站、域名、Bot 与 D1 只读链路验收（波次 1A），再经业主单独书面授权执行主网 4 合约部署、铸币弃权与 8,200,000,000 A9 注资（波次 1B，仍不开轮），随后单独授权回填合约地址并部署只读 Worker（波次 1C）。

冲关卡透明账本使用迁移 `0031_quest_card_batch_supply_and_anchors.sql` 与 `0032_reconcile_genesis_card_counts.sql`。0032 按实际发卡来源重新计算首批六池计数，适用于已执行旧版 0031 的库。在波次 1C 之前，必须取得该迁移的单独授权，按环境已应用记录补齐并验收；当前已知远端生产 D1 仍停在 `0030`，本任务不操作远端生产库。

### 1A. 前端静态站只读上线与生产基础设施预演（零链上铸币/注资）
> **生产写操作红线**：本步中的**远程生产 D1 迁移（`--remote`）**与**生产 Worker Secrets 注入（`wrangler secret put`）**均直接写入生产 Cloudflare 环境，**必须由业主单独书面授权后方可执行**；未获单独授权前仅可进行本地只读预演与静态资产核对。

1. **发布静态前端与元数据（含官网分域对齐）**：若独立官网（`a9-official-web/`）占根域 `https://a9.lat`，推荐 Mini App 部署至 `https://app.a9.lat` 并同步更新 `tonconnect-manifest.json` 的 `url`、`A9_PUBLIC_ORIGIN` 与 `A9_TON_PROOF_DOMAINS`，同时确保根域或静态域上的 `a9.json`、`tonconnect-manifest.json` 与 `assets/token/a9-token-2048.png` 返回 `HTTP 200` 且带 `Access-Control-Allow-Origin: *`（`a9-mini-app/_headers` 已内置）；确认 `window.__A9_CONFIG__.liveFundsEnabled = false`；
2. **生产 D1 迁移（波次 1A 须取得全量 `0001..0030` 清单的单独书面授权；`0031` 在波次 1C 前另行授权；安全加固 `0039..0043` 见本文末节单独授权）**：
   - **现役全量迁移口径**：仓库当前共有 `0001..0043`（43 个）迁移。当前 Worker 的钱包会话、审计、只读查询、冲关卡透明账本与本轮安全加固（Bearer 会话、管理会话/租约 fencing、Cron 协调、库存游标、共享限流）依赖完整 `0001..0043`。按环境 `d1_migrations` 已应用记录补齐，不重复应用。**远端各环境实际已应用到哪一版必须单独核验，本 Runbook 不声明任何远端已应用版本**；用 `node ops/scripts/migration-audit.mjs --remote`（只读）取得实际最新记录后再决定待应用清单。以下是结构分组，不是分别可独立上线的范围：
     - **历史基础库（`0001..0015`）**：覆盖主网只读基础设施、宝箱商城与 v17.3 涨价解锁 / 宝箱直发核心账本；
     - **终局与精算加固（`0016..0018`）**：`0016_v17_finality_snapshots.sql`（终局证据快照）、`0017_actuarial_reservations_and_vouchers.sql`（精算订单预留、48H 待激活凭证账本与存量对账表）、`0018_hot_wallet_payout_debits.sql`（热钱包出账扣账缓存）；**按环境 `d1_migrations` 已应用记录顺序补齐**，任何依赖 `0016–0018` 表的 Worker 或 Daemon 必须在对应迁移通过验收后方可启用（缺失 `0017` 时商城下单/开箱/结算返回 `503 MIGRATION_0017_REQUIRED`，缺失 `0018` 时商城新单返回 `503 MIGRATION_0018_REQUIRED`，热钱包扣账核验停止放行）。
     - **冲关卡、会话与安全加固（`0019..0031`）**：`0019..0024` 覆盖冲关卡、市场、链上签名及付款核验；`0025_promo_to_quest_cards_v2.sql` 覆盖推广发卡配额、任务与配方快照；`0026_wallet_sessions.sql` 增加钱包证明挑战、钱包会话、6 位邀请码与旧身份映射审计；`0027_admin_audit_logs.sql` 增加管理审计留痕；`0028_payout_and_chest_job_leases.sql` 增加出账与发卡分布式租约、Webhook 去重及写操作幂等键；`0029_query_indexes_and_cleanup.sql` 增加热查询组合索引并清理冗余索引；`0030_market_orders_created_at_indexes.sql` 补齐用户市场订单按 `created_at DESC` 排序组合索引；`0031_quest_card_batch_supply_and_anchors.sql` 建立首批创世额度池、原子发卡计数器与链上存证账本。对待换绑、未绑定与冲突记录先核对审计状态，不把未迁移记录视为完成。仓库有迁移文件不代表任何远端环境已应用。
   - **迁移准备与备份**：记录当前 Worker 版本、D1 绑定与待迁移清单。暂停数据库写入并记下未完成的支付、退款和发奖。检查 D1 存储版本。支持 Time Travel 的库要在迁移前取书签，与 SQL 导出一起登记。
```bash
wrangler d1 info a9mini-v15-prod --env production
# 支持 Time Travel 时记录此命令返回的迁移前书签
wrangler d1 time-travel info a9mini-v15-prod --env production
# 将文件放在具有访问控制的备份目录
wrangler d1 export a9mini-v15-prod --remote --env production --output "${A9_D1_BACKUP_FILE:?set the secured SQL backup path}"
```
   - **恢复演练**：使用只包含 `a9-restore-check` 绑定的隔离 Wrangler 配置和全新本地数据目录，把 SQL 导入空库。对比迁移记录、关键表行数、未完成订单、退款和发奖记录、预算及待领余额。保存校验结果。需要启用替代库时，先在获授权的空隔离数据库完成同样的恢复和对账，再审批切换绑定。
```bash
A9_D1_RESTORE_DIR="$(mktemp -d)"
wrangler d1 execute a9-restore-check --local --config "${A9_D1_ISOLATED_CONFIG:?set the isolated config path}" \
  --persist-to "$A9_D1_RESTORE_DIR" --file "${A9_D1_BACKUP_FILE:?set the secured SQL backup path}"
```
   - **应用迁移**：在从已验收提交导出的专用目录核对现役全量 `0001..0043` 及环境待应用清单（以只读迁移审计实测的最远已应用版本为准）。`migrations apply` 会应用该目录全部未应用迁移；仅当待应用清单与逐文件书面授权完全一致，且备份恢复演练通过后才执行。若仅获 `0001..0015` 等部分授权，必须使用独立迁移目录及指向该目录的专用 Wrangler 配置，禁止直接运行下面仓库全量命令；部分迁移不满足 1D 验收，禁止启用当前 Worker。
```bash
wrangler d1 migrations list a9mini-v15-prod --remote --env production
wrangler d1 migrations apply a9mini-v15-prod --remote --env production
```
   - **生产原地回滚**：保持资金开关关闭并暂停写入，对齐数据库时间点与链上出入账。对于已确认支持 Time Travel 的 D1 生产库，经事故恢复单独书面授权后，使用迁移前书签恢复数据库。保留恢复命令返回的撤销书签。恢复后复核迁移记录、数据库与链上金额，使用与恢复后结构兼容的 Worker 和 Daemon，验收通过后再恢复服务。对于旧版 D1 库，事先确定可用的备份恢复流程或经授权的替代库切换流程。 [Cloudflare D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) · [D1 数据导入与导出](https://developers.cloudflare.com/d1/best-practices/import-export-data/)
```bash
wrangler d1 time-travel restore a9mini-v15-prod --env production \
  --bookmark "${A9_D1_PRE_MIGRATION_BOOKMARK:?set the approved pre-migration bookmark}"
```
   验收项：先备份存量库再按序执行对应波次迁移，确认关键表与索引、迁移记录和账实对账结果；完成 `0026..0031` 后核查 `auth_wallet_proof_payloads`、`auth_wallet_sessions`、`referral_short_codes`、`wallet_identity_migration_audit`、`admin_audit_logs`、分布式租约/幂等表、组合索引、`quest_card_batch_caps` 与 `quest_card_supply_anchors`。本地可通过 `node ops/scripts/d1-backup-drill.mjs` 执行全量迁移对齐与备份完整性演练，并在恢复演练环境确认 `PRAGMA integrity_check = ok`。
3. **注入生产 Worker Secrets（写生产环境 · 须单独授权，严禁写入 wrangler.toml）**：
```bash
cd /Users/yu1/Desktop/A9mini/worker
npx wrangler secret put A9_BOT_TOKEN --env production
npx wrangler secret put A9_TG_WEBHOOK_SECRET --env production
npx wrangler secret put A9_ADMIN_TOKEN --env production
npx wrangler secret put TONCENTER_API_KEY --env production
```
4. **前端只读验收**：在移动端 `390×844` 打开正式 Telegram Mini App，确认冲关/金库/市场（`#/internal/market` 与 `#/market`）/战队/我的零报错、零 Emoji、数字完整不缩写、所有资金按钮只读禁用，且 `tonconnect-manifest.json` 握手正常。

### 1B. 主网 4 合约部署（v17.3 涨价解锁）、铸币弃权与 8,200,000,000 A9 注资（暂不开轮）
先验证 `v17/ci/artifacts.sha256`（4/4，已锁定 v17.3 涨价解锁与 `ops/deploy-console/bundle-mainnet-v17.json`：24H 锁仓（头矿 6H `A9_EARLY_WINDOW_SECONDS=21600` 享 5% 轻止损 / 之后 10% 止损，锁仓期可提前解押退 85% / 烧 15%）→ 封盘 12H 冲价 `A9_OBS_SECONDS=43200`（>= 8/12 通关）；通关退 100% 本金 + 秒领 20% 奖励 + 余下 80% 分 14 天逐秒线性解锁 `A9_VESTING_SECONDS=1209600`，支持随时对未解锁余额 3 折急提 / 7 折销毁；含出账 bounce 恢复队列与无许可重试、空轮 100% 滚存零销毁且不放大预算、团队池按 10% 同步递减、锁仓期急停与两步角色交接时锁；未通关自动退本 95%/90% 且奖池与团队结转向上取整折半；两段式 `MintOnce -> 验收到账 -> DropMinterAdmin` 弃权）与 Acton 单元测试全部通过，核对锁定主网合约地址（`JettonMaster = EQDyBUBbZ40uzMoLd5LU-WJsn4H1dbHoVNSMXvAsN7PNCsI2`、`RoundController = EQDzru935Cka4LC7dmDF4BKXsljlyLGjjf7GlXubHEgv0zPO`），导出主网必填部署变量（`A9_DEPLOY_WALLET`、`A9_TREASURY_WALLET`、`A9_KEEPER_ADDRESS`、`A9_ROUND_OPENER_ADDRESS`、`A9_TEAM_WALLET_ADDRESS`、`A9_METADATA_URI`），先只读干跑预检，再由业主单独书面授权执行：
```bash
cd /Users/yu1/Desktop/A9mini/ops
export A9_DEPLOY_WALLET="<mainnet_deployer_wallet_name>"
export A9_TREASURY_WALLET="<mainnet_treasury_wallet_name>"
export A9_KEEPER_ADDRESS="<mainnet_keeper_addr>"
export A9_ROUND_OPENER_ADDRESS="<mainnet_opener_addr>"
export A9_TEAM_WALLET_ADDRESS="<mainnet_team_multisig_addr>"
export A9_METADATA_URI="https://app.a9.lat/a9.json"
export A9_SIGNER_MANIFEST="<approved_signer_manifest_path>"

# 1) 只读干跑预检（零链上消息，派生并核对合约地址与钱包余额；主网默认 earlyWindowSeconds=21600 / obsSeconds=43200 / vestingSeconds=1209600）
node scripts/deploy-v15.mjs --protocol v17 --profile mainnet --strict --signer-manifest "$A9_SIGNER_MANIFEST" --dry-run

# 2) 业主书面授权后执行真实主网铸币、验明实收 10,000,000,000 A9 后再弃权、并注资 8,200,000,000 A9 至 RoundController（部署后暂不开轮）
OPS_EXECUTE=1 OPS_CONFIRM=YES OPS_CONFIRM_MAINNET=YES \
  node scripts/deploy-v15.mjs --protocol v17 --profile mainnet --strict --signer-manifest "$A9_SIGNER_MANIFEST" --execute
```
核验输出：
- `JettonMaster` `totalSupply === 10,000,000,000 A9` 且 `mintable === false`（永久弃权）；
- `RoundController` JettonWallet 余额精确为 `8,200,000,000 A9`，`currentRoundId === 0`，`teamWallet` 为正确的多签/硬件主网地址；
- `treasury` 留存 `1,800,000,000 A9`，后续商城库存与流动性划拨须另行授权；历史推广热钱包不承担新发奖励。

### 1C. 回填主网合约地址并部署只读 Worker（七项生产开关保持 `"0"`）
> **关于预期的 `503 PRODUCTION_CONFIG_INCOMPLETE`**：生产 Worker 内置 Fail-Closed 安全门禁。在必需合约、商城地址和来源配置未就绪前，线上 `GET /api/config` 与 `GET /api/health` 可能返回该错误，须在获授权部署前完成配置核对。

确认 `[env.production.vars]` 的必需网络、地址与来源配置；历史推广热钱包并非新业务出账的必填项：
- `A9_NETWORK = "mainnet"`
- `A9_PROTOCOL_VERSION = "v17"`
- `A9_OBS_SECONDS = "43200"`、`A9_VESTING_SECONDS = "1209600"`、`A9_EARLY_WINDOW_SECONDS = "21600"`
- `TONCENTER_API_BASE = "https://toncenter.com/api/v2"`
- `A9_PUBLIC_ORIGIN = "https://app.a9.lat"`
- `A9_API_ORIGIN = "https://api.a9.lat"`（Telegram 战报卡片 `/c/img/*.png` 必须走 Worker API 域，绝不可误拼静态前端域）
- `A9_TG_BOT_HANDLE = "<BotUsername>"`
- `A9_ALLOWED_ORIGINS = "https://app.a9.lat,https://a9.lat,https://www.a9.lat"`
- `A9_TON_PROOF_DOMAINS = "app.a9.lat,a9.lat,www.a9.lat"`
- `A9_REQUIRE_RUNNER_HEARTBEAT = "1"`
- `A9_REQUIRE_LATEST_MIGRATION = "1"`；最新迁移不匹配时健康检查不就绪，此项不会执行迁移。
- 私人库存预警：`A9_HOT_WALLET_ALERT_GRAM_NANO = "2000000000"`、`A9_PRESALE_ALERT_A9_RAW = "2000000000000000"`（2 GRAM、2,000,000 A9）；预警线不改变 daemon 停单线，须配置私人告警接收 Secret 才能通知。
- `A9_BROADCAST_WHALE_MIN_GRAM = "50"`（先保留默认 50，待放量后按需调优）
- `A9_JETTON_MASTER_ADDRESS` / `A9_ROUND_CONTROLLER_ADDRESS` / `A9_PRESALE_HOT_WALLET_ADDRESS`；如保留 `A9_PROMO_HOT_WALLET_ADDRESS`，必须与商城地址不同。
- `A9_PILOT_MODE = "allowlist"`、`A9_PILOT_ALLOWLIST_WALLETS = ""`；获授权灰度时再配置已核对的钱包地址，逗号分隔，空项或无效地址会拒绝受保护操作。
- `A9_PRESALE_OPEN`、`A9_CHEST_OPEN_ENABLED`、`A9_BROADCAST_ENABLED`、`A9_CARD_MARKET_ENABLED`、`A9_CARD_FUSE_ENABLED`、`A9_CARD_OFFICIAL_CAP_ENABLED`、`A9_CARD_STAKE_ENABLED` 均为 `"0"`，前端 `liveFundsEnabled` 为 `false`。

```bash
cd /Users/yu1/Desktop/A9mini/worker
npx wrangler deploy --env production
```

### 1D. 波次 1 必过验收项
1. `GET https://api.<domain>/api/health` 返回 `200`，`checks.db.ok === true`；
2. `GET https://api.<domain>/api/config` 返回 `network: "mainnet"`、`protocolVersion: "v17"`、`presaleHotWallet.open: false`、`chestMall.openEnabled: false`、6 档宝箱纯整数 SKU（含 500 GRAM 传说宝箱、不限个人购箱上限）、无伪造数据；
3. 核验关闭状态与空白名单下购箱、开箱等资金操作均被拒绝；具体错误可能先由认证、白名单或开关守卫返回；
4. 移动端 `390×844` 打开 Web 和 Telegram 入口，完成 `ton_proof` 钱包验证，检查同一钱包会话与只读页面。

---

## 2. 波次 2：宝箱商城与推广冲关卡

**前置门禁**：
- 导出第 1 批创世上限存证载荷，核对 SHA-256 后由 2/3 主网多签完成上链公示，并在 Worker 登记接口登记真实交易哈希；不得预填或模拟存证记录。运维载荷使用 `node ops/scripts/card-supply-anchor.mjs --kind genesis-commitment --dry-run` 生成。
- 已完成备份和迁移验收，`presaleHotWallet` 的当批 A9 库存与 GRAM 启动储备经单独授权准备；旧推广热钱包不再用于新奖励出账；
- 独立签名主机已创建权限 `chmod 600` 的 `~/.config/a9-mainnet/daemon.env`，包含完整必填项：
  - `A9_NETWORK=mainnet`
  - `A9_PROTOCOL_VERSION=v17`
  - `CLOUDFLARE_ACCOUNT_ID=<account_id>`
  - `CLOUDFLARE_D1_DATABASE_ID=<prod_d1_id>`
  - `CLOUDFLARE_API_TOKEN=<d1_edit_token>`
  - `TONCENTER_API_BASE=https://toncenter.com/api/v2`
  - `TONCENTER_V3_API_BASE=https://toncenter.com/api/v3`（可选，默认自动派生）
  - `TONCENTER_API_KEY=<mainnet_key>`（与 `TONCENTER_MAINNET_API_KEY=<mainnet_key>`）
  - `A9_JETTON_MASTER_ADDRESS=<master_addr>`
  - `A9_PRESALE_HOT_WALLET_ADDRESS=<presale_addr>` / `A9_PRESALE_HOT_WALLET_NAME=<presale_wallet_name>`
  - `A9_RUNNER_ID=mainnet-payout-daemon-1`、`A9_DAEMON_INTERVAL_MS=10000`、`A9_DAEMON_HEALTH_PORT=18788`；需开启相关资金动作时须获得对应波次单独授权。
  - 若开启波次 2 战报播报：同时配置 `A9_BROADCAST_ENABLED=1`、`A9_BOT_TOKEN=<bot_token>`、`A9_TG_BOT_HANDLE=<BotUsername>`、`A9_PUBLIC_ORIGIN=https://app.a9.lat`、`A9_API_ORIGIN=https://api.a9.lat`、`A9_BROADCAST_WHALE_MIN_GRAM=50`

### 2.1 独立签名主机启动 `payout-daemon.mjs`
先干跑验证连接生产 D1 与主网 TonCenter v3（零广播）：
```bash
cd /Users/yu1/Desktop/A9mini/worker
set -a && source ~/.config/a9-mainnet/daemon.env && set +a
node src/payout-daemon.mjs --once
```
确认输出无报错且取得单独书面授权后，用守护进程（systemd / launchd / pm2）启动正式执行态：
```bash
OPS_EXECUTE=1 OPS_CONFIRM=YES OPS_CONFIRM_MAINNET=YES \
  node src/payout-daemon.mjs --execute
```
确认 `GET https://api.<domain>/api/health` 中 `data.checks.runnerHeartbeats[i]` 显示 `network: "mainnet"` 且 `meta.status: "ok"`、`meta.executeLive: true`。

### 2.2 小额实测与分步开闸（放量前必做）
1. 先在隔离测试环境完成订单、退款与发卡对账。生产实际资金动作、钱包灰度名单、开关和部署须取得对应波次单独书面授权；未获授权时前端与七项 Worker 生产开关保持关闭、心跳守卫保持开启。
2. 获授权后使用批准的测试钱包按批准范围逐项核对：
   - 青铜箱标价 `0.99 GRAM`，另付 `0.06 GRAM` 配送费；核对买家实际收到固定 `1,500 A9`，保底 `1×T2 + 2×T1` 冲关卡入金库，额外卡以实际发放结果为准。核对 `presale_orders`、`presale_payouts`、`quest_card_chest_jobs` 和链上交易。
   - 购箱推荐人与免费助力箱奖励发冲关卡至金库；核对相应 `quest_card_promo_jobs`、`quest_card_promo_quotas` 与卡片记录，重试不得重复发放。新推广奖励不得写成可领取 A9。
   - 核对逾期付款和异常转账的处理状态、费用与链上结果；不符合自动退款条件或状态不明的记录转人工核查。旧推广账本及旧单仅供历史对账。
3. **Bot 注册冒烟与账实对平**：
   - 先干跑再授权注册 Bot Webhook（`https://api.<domain>/api/telegram/webhook`）、菜单命令（`/start`、`/status`、`/help`）与左下角 WebApp 菜单按钮：
```bash
cd /Users/yu1/Desktop/A9mini/ops
node scripts/setup-tg-bot.mjs --dry-run \
  --webhook-url https://api.<domain>/api/telegram/webhook \
  --app-url https://app.<domain>
# 业主授权后真实注册：
OPS_EXECUTE=1 OPS_CONFIRM=YES node scripts/setup-tg-bot.mjs --execute \
  --webhook-url https://api.<domain>/api/telegram/webhook \
  --app-url https://app.<domain>
```
   - 冒烟 3 项必过：`POST /api/telegram/webhook` 缺或错 `X-Telegram-Bot-Api-Secret-Token` 必返 `401`；私聊 Bot 发送 `/start`、`/status`、`/help` 均收到零 Emoji 回复且 `/status` 无轮次时明确显示待核验；打开小程序【我的 -> 提醒与设置】验证「结算与领取」开关持久化、整点推送行显示「个人整点推送暂未开放」并置灰。
   - 核验商城订单、付款、卡片发放、通知及心跳记录与链上数据一致。历史 `promo_balances`、`promo_claims`、`promo_payouts` 保留只读对账；播报开关和放量需另行取得对应授权。

---

## 3. 波次 3：开启 `v17` 主网阶段 C 冲关锁仓

**前置门禁与波次 3 技术待办（完成并独立验收前严禁开启波次 3）**：
- **波次 3 技术待办 1 — 主网返佣/空投终局核验服务**：在链上终局、实际通关奖金、真实参与者与随机种子证据核验服务完成并独立验收前，主网 `POST /api/admin/v17/stake-referral/settle` 与 `POST /api/admin/v17/airdrop/draw` 代码级保持 `503 V17_CHAIN_SETTLEMENT_UNAVAILABLE`；
- **波次 3 技术待办 2 — 正式行情采集与轮次结算链路**：STON.fi 主网 A9/GRAM 初始流动性池建立后，完成 12 根 1H K 线采集、时间对齐与异常（缺段/重复/陈旧价格）自动化验证，主网严禁手工达标数旁路；
- **波次 3 技术待办 3 — 2/3 多签主网自检与运维通道**：`round-ops.mjs --export-multisig` 只读提案导出与 2/3 多签全流程已在测试网闭环验收（历史演练归档存 Git 记录）；主网开轮前须完成主网 2/3 多签（`EQDtbJ...3vK5`）的 0.01 GRAM 自转自检及业主书面确认；
- 再次核对 `RoundController` JettonWallet 余额精确为 `8,200,000,000 A9` 且 `teamWallet` 为正确多签/硬件地址；

### 3.1 轮次日常运维（主网强制严格 12 根 1H K 线对齐）
```bash
cd /Users/yu1/Desktop/A9mini/ops
export A9_ROUND_CONTROLLER_ADDRESS="<mainnet_v17_rc_addr>"

# 开轮（必须显式指定 --round，目标价须严格落在 [1.30x, 2.00x] 走廊内；由 A9_OPENER_WALLET 或 --signer 指定独立开轮钱包）
OPS_EXECUTE=1 OPS_CONFIRM=YES OPS_CONFIRM_MAINNET=YES \
  node scripts/round-ops.mjs --protocol v17 --profile mainnet --action open-round \
    --round 1 --twap 116000 --target 174000 --execute

# 单笔结算（主网强制 12 根 --candles-file 与 --stake-close-at，自动与链上 get_round 交叉核验 target/stakeCloseAt；由 A9_KEEPER_WALLET 或 --signer 指定独立结算钱包；附 0.4 GRAM Gas）
OPS_EXECUTE=1 OPS_CONFIRM=YES OPS_CONFIRM_MAINNET=YES \
  node scripts/round-ops.mjs --protocol v17 --profile mainnet --action settle-round \
    --round 1 --target 174000 --candles-file /path/to/r1-candles.json \
    --stake-close-at <unix_sec> --execute

# 若极端拥堵导致结算附带的团队释放/销毁 bounce 积压在 pendingTeamReleaseRaw / pendingBurnRaw，可无许可一键重放（幂等 O(1)）
OPS_EXECUTE=1 OPS_CONFIRM=YES OPS_CONFIRM_MAINNET=YES \
  node scripts/round-ops.mjs --protocol v17 --profile mainnet --action retry-payouts --execute
```

---

## 4. 一键应急止损与回滚清单

若发现任何异常（RPC 持续抖动、余额对账偏差、`NEEDS_REVIEW` 积压）：
1. **关停资金入口**：将前端 `liveFundsEnabled` 和七项 Worker 资金及播报开关全部关闭，保持 `A9_REQUIRE_RUNNER_HEARTBEAT = "1"`；按事故授权流程发布关闭配置；
2. **保留 `payout-daemon.mjs` 在线或切回只读**：已支付未完成的订单会通过唯一 `queryId` 与 TonCenter v3 终局核验安全收尾或进入 `NEEDS_REVIEW`（绝不重复发币）；
3. **人工核账后解锁**：通过带 `A9_ADMIN_TOKEN` 的管理接口核查异常记录与 `runner_heartbeats`，确认链上与 D1 完全对平后再恢复开放；
4. **v17.3 主控合约出账运维巡检**：定期监听链上 `EvClaimPayoutBounced` 事件，排查 `RoundController` 中是否存在长期滞留未核销的 `inFlightPayouts`，并核对 `RoundController` JettonWallet 实际 A9 余额与协议预期池余额是否吻合；若出现第二跳 bounce 退回或队列积压，先走无许可重试（`retry-user-payout` / `retry-payouts`）再结合链上回执人工对账。

恢复旧快照时先切只读，登记快照时间点后的全部链上出入账。待发和重试出账会先按订单、入账与各次尝试的确定性编号核对，已上链则闭环不重发；RPC 异常或扫描未完继续等待。快照若早于出账记录创建，缺失的历史 `queryId` 必须人工找回并对账，不能把无记录当作未付款。运行 `node ops/scripts/d1-backup-drill.mjs` 可在本地验证非空快照恢复后的零重复广播；链上证据由本地模拟提供。

合成、官方购卡和插卡开关关闭时，Cron 仍安全收尾已有订单，不会借此创建新单。市场部分到账须用 [Worker 管理处置流程](../worker/README.md#市场部分到账管理处置)：补款核验后成交，或先登记协商记录、冻结成交，再提交实际退款证据释放卡片；后台不会替卖家签名退款。续扫进度与处置回执复用既有事件表，本批无需新迁移。

## 5. 隔离候选环境准备（测试网）

本节是准备与验收清单，不代表任何远端迁移或部署已执行。候选 Workers 绑定 `a9mini-v17-candidate`，先核对当前版本、D1 标识、环境变量和测试网地址，再按对应环境迁移记录评估待执行文件。远端迁移及候选部署应在备份、隔离恢复演练及人工确认后另行执行；`migrations apply` 会运行所有未应用文件。

- 手工构建候选 Pages 发布目录时，确保 `a9-mini-app/functions/api/[[path]].js` 以相同相对路径包含在发布根目录中，以同源转发 `/api/*` 到候选 Worker。生成器的 `apiOrigin` 输入及构建产物 `js/runtime-config.js` 的 `apiBase` 均使用 `https://a9-v17-testnet-candidate.pages.dev`，并保留测试网、`lockMode`、测试 Bot 和经批准的候选资金开关配置。`ops/scripts/lib/candidate-pages-config.mjs` 只提供纯函数，不会自行构建或部署发布包。
- Worker 的 `A9_PUBLIC_ORIGIN`、`A9_ALLOWED_ORIGINS`、`A9_TON_PROOF_DOMAINS` 与实际 Pages 域对应；`A9_PILOT_ALLOWLIST_WALLETS` 使用已核验测试钱包。不得以放开公开模式替代灰度名单。
- 使用浏览器核验同源挑战、`__Host-a9_session`、邀请码、钱包回跳以及四种海报扫码落地；确认 Cookies、`Origin` 和认证请求头通过代理，认证响应不被缓存。真机测试中只使用测试网资产。

## 安全加固迁移（0039–0043）上线前置条件
- 本轮加固仅完成本地代码、测试与 Schema 演练；**未执行远端迁移、未广播链上交易、未开启任何生产资金开关**。
- **远端已应用版本：待核验。** 本 Runbook 不假定任何远端环境已应用 0038 或更早版本；上线前必须用 `node ops/scripts/migration-audit.mjs --remote`（只读）实测各环境 `d1_migrations` 最新记录，据此生成待应用清单。
- 生产 D1 必须按序应用 0039→0040→0041→0042→0043，且先备份并跑 `node ops/scripts/d1-backup-drill.mjs`（当前应报 `latestMigration = 0043_shared_rate_limit_counters.sql`，43 个迁移）。
- 应用后再次只读审计，确认 `latestMigration = 0043_shared_rate_limit_counters.sql`、`rate_limit_counters` 等必需表/列齐全；`A9_REQUIRE_LATEST_MIGRATION=1` 时 `/api/health` 才会把最新迁移不匹配判为未就绪。
- 管理员短时会话：`POST /api/admin/sessions` 只接受**已验证 Telegram initData**（`A9_BOT_TOKEN` HMAC）+ 服务端 `A9_ADMIN_OPERATORS` allowlist 映射得到 operatorId/scope；body.operatorId/scope 一律忽略，静态 `A9_ADMIN_TOKEN` 仅作紧急后门直接授权、不可签发会话。上线前须配置 `A9_ADMIN_OPERATORS`（JSON：`{"<telegramUserId>":{"operatorId":"...","scope":"admin:write"}}`）并限制紧急 token 使用范围。
- 共享限流：生产/候选已配置 `A9_SHARED_RATE_LIMIT_D1=1` + `A9_REQUIRE_SHARED_RATE_LIMIT=1`，Worker 用现有 `DB` 绑定构建 D1 共享适配器（迁移 0043 `rate_limit_counters`），两个实例共享同一额度；后端不可用（含缺表）时资金 / ton-proof / admin / webhook 关键入口 **fail-closed**（429），general 组保持可用。上线前须在隔离候选环境用两实例验证共享额度与 fail-closed 行为。
- 生产开关保持：`A9_PRESALE_OPEN=0`、`A9_CHEST_OPEN_ENABLED=0`、`A9_CARD_MARKET_ENABLED=0`、`A9_CARD_FUSE_ENABLED=0`、`A9_CARD_OFFICIAL_CAP_ENABLED=0`、`A9_CARD_STAKE_ENABLED=0`、`A9_BROADCAST_ENABLED=0`、`A9_REQUIRE_RUNNER_HEARTBEAT=1`。
