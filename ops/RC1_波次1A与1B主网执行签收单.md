# A9 RC1 波次 1A + 波次 1B 主网上线执行与签收单

> **硬约束**：波次 1A（生产只读基础设施与 D1 迁移）与波次 1B（主网 4 合约部署、一次铸币弃权与 8,200,000,000 A9 注资）必须分别获得业主独立书面授权，严禁捆绑执行；全程保持四道生产总闸关闭，1B 完成后不开轮。

## 0. 执行基线与前置门禁

| 基线字段 | 核定值 |
|---|---|
| 分支与基线提交 | `release/a9-rc1` @ `023aef1`（前序多签对齐提交 `613afcd`） |
| 协议版本与网络 | `v17.0` 涨价解锁 · TON Mainnet (`chainId: -239`) |
| 锁定部署包 | `ops/deploy-console/bundle-mainnet-v17.0.json` |
| 锁定产物校验 | `v17/ci/artifacts.sha256`（4/4 OK）、`v16/ci/artifacts.sha256`（4/4 OK）、Bot Python 单测（5/5 OK） |
| 测试网多签演练归档 | `ops/测试网 2-3 多签与小程序全流程演练记录.md`（提交 `023aef1`） |
| 生产 D1 数据库 | `a9mini-v15-prod`（ID 见 `worker/wrangler.toml`） |
| 生产域名 | 前端 `https://app.a9.lat` · API `https://api.a9.lat` · 官网 `https://a9.lat` |

### 启动波次 1A 前 3 项业主确认门禁（全项勾选后方可签发 1A 授权）

| 序号 | 核验项 | 目标标准 | 实测结果 / 交易哈希 | 确认 |
|---|---|---|---|---|
| 1 | 主网 2/3 多签 `EQDtbJ7mPyIeIJ1KxNiaMxRbm5ytYtGg6THOi_zgVcKX3vK5` 自检 | 已完成 0.01 GRAM 2/3 自转自检并确认 3 位签名人可正常审批执行 | 待填 | [ ] |
| 2 | 部署与金库钱包 GRAM 储备 | `deployer`（`UQBq...wbX`）>= 5 GRAM；`treasury`（`UQCO...W7e`）>= 3 GRAM | 待填 | [ ] |
| 3 | 线上前端实盘开关状态 | 正常网络打开 `https://app.a9.lat/js/runtime-config.js`，确认 `liveFundsEnabled: false` 且 `allowedLiveActions: []` | 待填 | [ ] |

## 一、波次 1A：生产只读基础设施与 D1 迁移（零主网铸币/注资）

### 1A.0 业主独立书面授权栏

- **授权结论**：[ ] 批准执行波次 1A  /  [ ] 暂缓
- **允许范围**：[ ] D1 备份与本地隔离恢复演练  [ ] 远程应用基础库 `0014..0015`  [ ] 远程应用增量库 `0016..0018`  [ ] 核验生产 Worker 运行时配置
- **执行窗口**：`____-__-__ __:__ ~ __:__ (UTC+8)`
- **业主签字 / 授权原文**：`____________________`
- **执行人**：`____________`　**复核人**：`____________`

### 1A.1 备份前现状盘点、Time Travel 书签与导出备份

在 `worker/` 目录按 `ops/MAINNET_LAUNCH_RUNBOOK.md` 第 1A.2 节顺序执行（备份文件存放在受控本地目录，严禁入库）：

1. 盘点线上 Worker 部署版本（`deployments list`）与生产 D1 基本信息（`d1 info`）
2. 记录迁移前 D1 Time Travel 书签（`d1 time-travel info`）
3. 核对当前已应用迁移列表（`d1 migrations list`，2026-11-29 核查基线为 `0001..0013`）
4. 导出远程生产库完整 SQL 备份（`d1 export`），保存至受控备份路径并计算 SHA-256

| 备份与现状登记项 | 实测记录 |
|---|---|
| 迁移前 Worker 部署版本 ID | `0f9eb2bc-1fa9-4eab-a210-7c677b2ce58a`（2026-11-25 03:14:56 UTC，100% 流量；Wrangler `4.169.1`） |
| 迁移前 D1 Time Travel Bookmark | `00000014-00000000-00005132-ff1c2c9cadebbe7afa61431e02725a32`（33 表 / 479 kB / 24h 写入 0） |
| 迁移前已应用迁移范围 | `0001..0013`（13 条，待应用 `0014..0018` 共 5 条） |
| SQL 备份文件路径与 SHA-256 | `~/.config/a9-mainnet/backups/a9mini-v15-prod-20261129-215841.sql`（16,950 字节，权限 600，SHA-256 `0d69827893061f47fd24171d48f3a2cb00624322d30af4dbff67bf7a98f04db2`） |
| 未完成订单 / 退款 / 待领余额存量核对 | `presale_orders = 0`（未完成 0 / 待退款 0）、`promo_claims = 0`（未完成 0）、`promo_balances = 0`（正余额 0） |

### 1A.2 本地隔离恢复演练（未通过严禁执行远程迁移）

按 `ops/MAINNET_LAUNCH_RUNBOOK.md` 第 1A.2 节使用仅含 `a9-restore-check` 绑定的隔离配置与全新本地持久化目录导入备份 SQL，完成后核验 `integrity_check = ok`、迁移记录表 `d1_migrations`、关键表行数及未完成订单/退款/待领余额与线上一致。

- **恢复演练结果**：[x] 已通过（2026-11-29，`85 commands executed successfully`；SQLite 只读 `PRAGMA integrity_check = ok`；`d1_migrations` 13 条与线上一致；三张业务表均 0 行；临时恢复目录已清理）

### 1A.3 生产 D1 远程迁移逐文件核验表

> 注意：执行远程迁移会按序应用 `worker/migrations/` 中全部未应用文件。若本次仅授权基础库 `0014..0015` 而暂不应用 `0016..0018`，须在隔离导出目录中仅保留 `0001..0015` 后再执行；若一次授权补齐 `0014..0018`，可直接在 `worker/` 执行。完成后只读复核 `integrity_check = ok` 与 `d1_migrations`。

| 迁移文件 | 归属波次 | 核心对象 / 依赖说明 | 授权 | 执行结果 |
|---|---|---|---|---|
| `0001..0013` | 存量已应用 | 基线表、宝箱商城、热钱包游标、预热预留、精算加固、通知偏好 | 存量 | [x] 已核 |
| `0014_v17_price_unlock.sql` | 1A 基础库 | v17.0 涨价解锁轮次与账本结构 | [x] | [x] OK (2026-11-29 14:10:49 UTC) |
| `0015_v17_1_chest_direct_payout.sql` | 1A 基础库 | v17.1 宝箱合并直发字段 | [x] | [x] OK (2026-11-29 14:10:49 UTC) |
| `0016_v17_finality_snapshots.sql` | 增量 | `v17_round_finality_snapshots` 终局证据快照 | [x] | [x] OK (2026-11-29 14:10:49 UTC) |
| `0017_actuarial_reservations_and_vouchers.sql` | 增量 | `presale_order_reservations`、`pending_reward_vouchers`、`actuarial_reconciliation_items` | [x] | [x] OK (2026-11-29 14:10:50 UTC) |
| `0018_hot_wallet_payout_debits.sql` | 增量 | `hot_wallet_payout_debits` 热钱包出账扣账缓存 | [x] | [x] OK (2026-11-29 14:10:50 UTC) |

- **迁移后只读核验实测（2026-11-29）**：`d1_migrations` 共 18 条（`0001..0018`）；`num_tables = 40`（+7 张目标新表全部存在）、`database_size = 565 kB`；`promo_budget_ledger` 6 桶合计精确 `550,000,000 A9` 且 `spent_raw` 全为 `0`；迁移后 Time Travel 书签 `00000015-0000000a-00005132-3cc996ecce28d9bf1ab452f5933adea7`。

### 1A.4 静态只读验收、运行时配置与回滚预案

- **运行时配置**：按 `ops/MAINNET_LAUNCH_RUNBOOK.md` 第 1A.3 节核验生产 Worker 所需 4 项运行时配置已就绪。
- **静态资产与只读前端**：核验 `app.a9.lat` 下的代币元数据 JSON、钱包连接清单、代币图标均返回 HTTP 200，`runtime-config.js` 保持 `liveFundsEnabled: false` 且 `allowedLiveActions: []`；移动端 `390×844` 打开小程序确认资金按钮只读禁用、零报错。
- **原地回滚预案**：仅事故恢复单独授权后按 `ops/MAINNET_LAUNCH_RUNBOOK.md` 第 1A.2 节以迁移前书签执行 D1 Time Travel 恢复，并登记返回的撤销书签（待填）。

### 1A 签收结论

- **结论**：[x] 通过（生产 D1 0001..0018 迁移与只读核验全部完成，允许申请波次 1B 独立授权）  /  [ ] 待补证  /  [ ] 停止
- **四道闸状态复核**：前端签名 `关` · 商城新单 `关` · 免费开箱 `关` · TG 播报 `关`
- **依据与备注**：备份、本地隔离恢复、`0014..0018` 远程迁移、6 桶 5.5 亿预算账本与 7 张新表核验全部通过，仓库零污染。
- **业主签收**：已书面确认（2026-11-29）　**复核人**：Gemini　**时间**：2026-11-29 23:12 (UTC+9)

## 二、波次 1B：主网 4 合约部署、一次铸币弃权与 82 亿 A9 注资（暂不开轮）

> **前提**：波次 1A 签收结论为「通过」，且业主对本波次签署独立书面授权。

### 2B.0 业主独立书面授权与风险确认栏

- **授权结论**：[ ] 批准执行波次 1B 全部 5 步  /  [ ] 暂缓
- **角色架构书面确认**：[ ] 业主已确认 `bundle-mainnet-v17.0.json` 中 `keeper` 与 `roundOpener` 均指向已验证的 2/3 主网多签 `EQDtbJ...3vK5`
- **预算上限确认**：锁定包 5 步附带 GRAM 合计 `1.51 GRAM`（推荐最低 `1.80 GRAM`，预估净耗 `~1.15 GRAM`）；储备额 `deployer >= 5 GRAM`、`treasury >= 3 GRAM` 仅作缓冲，不代表授权超额支出
- **执行方式**：[ ] 本地零私钥手机 W5 扫码控制台（`ops/deploy-console/server.mjs`）  /  [ ] 受控签名机 CLI（`deploy-v15.mjs`）
- **执行窗口**：待填（UTC+8）
- **业主签字 / 授权原文**：待填
- **执行人**：待填　**复核人**：待填

### 2B.1 锁定产物与主网角色/合约核对清单

执行前在本地 `v17/` 目录复核 `shasum -a 256 -c ci/artifacts.sha256`（须全部 4/4 OK），并核对完整地址与 `ops/deploy-console/bundle-mainnet-v17.0.json`、`worker/wrangler.toml` `[env.production.vars]` 一致：

| 角色 / 衍生合约 | 锁定地址缩写（完整地址以 `bundle-mainnet-v17.0.json` 为准） | 核对 |
|---|---|---|
| `deployer` | `UQBqTR...iwbX` | [ ] |
| `treasury` | `UQCOox...tW7e` | [ ] |
| `keeper` / `roundOpener`（2/3 多签） | `EQDtbJ...3vK5` | [ ] |
| `teamWallet` | `UQCJGn...0Qyf` | [ ] |
| `presaleHotWallet`（独立） | `UQA0lN...rCHG` | [ ] |
| `promoHotWallet`（独立） | `UQC4L8...QilQ` | [ ] |
| `JettonMaster` | `EQDyBU...CsI2` | [ ] |
| `RoundController` (v17.0) | `EQArF_...KjTI` | [ ] |
| `treasuryJettonWallet` | `EQCOkJ...JYlH` | [ ] |
| `rcJettonWallet` | `EQArrr...rTUE` | [ ] |

### 2B.2 启动零私钥扫码部署控制台（推荐）

在仓库根目录运行 `node ops/deploy-console/server.mjs`，浏览器打开本地端口 `127.0.0.1:8799`，按控制台逐格解锁顺序用手机 W5 钱包扫码签名。控制台自动校验 4 个锁定产物 `codeHash` 与 `stateInit` 派生地址；任一前序步骤未在链上实测达成时，后续步骤自动锁定。

> **红线**：任一步若地址、金额或状态不符立即停手；到账不明先查链，严禁凭超时重发。

### 2B.3 主网 5 步部署核验与回执登记表

| 步骤 | 动作 | 签名钱包 | 附带 GRAM | 目标地址 | 必过链上核验项 | 交易哈希 | 读取时间 | 核验 |
|---|---|---|---|---|---|---|---|---|
| Step 1 | 部署 `JettonMaster` | `deployer` (`UQBq...wbX`) | `0.20` | `EQDyBU...CsI2` | 账户 `active`，`code_hash` 匹配锁定产物，`metadataUri` 为 `https://app.a9.lat/a9.json` | 待填 | 待填 | [ ] |
| Step 2 | 一次铸造 100 亿 A9 (`MintOnce`) | `treasury` (`UQCO...W7e`) | `0.35` | `EQDyBU...CsI2` | `get_jetton_data` 总量 100 亿 A9；实测 `treasuryJettonWallet` (`EQCOkJ...JYlH`) 余额精确为 100 亿 A9 | 待填 | 待填 | [ ] |
| Step 3 | 永久弃权 (`DropMinterAdmin`) | `treasury` (`UQCO...W7e`) | `0.06` | `EQDyBU...CsI2` | 仅在 Step 2 实收 100 亿确认后执行；执行后 `mintable = false`、`admin_address = null` | 待填 | 待填 | [ ] |
| Step 4 | 部署 `RoundController v17.0` | `deployer` (`UQBq...wbX`) | `0.70` | `EQArF_...KjTI` | 账户 `active`，`code_hash` 匹配锁定产物，`get_protocol_state` 核对多签、`teamWallet` 与 24H/6H/12H/14D 参数、`currentRoundId = 0` | 待填 | 待填 | [ ] |
| Step 5 | 注资 82 亿 A9 至控制器 | `treasury` (`UQCO...W7e`) | `0.20` | `EQCOkJ...JYlH` | 实测 `rcJettonWallet` (`EQArrr...rTUE`) 余额精确为 82 亿 A9；金库留存 18 亿 A9；`currentRoundId = 0` | 待填 | 待填 | [ ] |

### 2B.4 1B 完成后主网只读交叉复核（0 Gas）

通过 TonAPI 主网只读方法独立核验 4 项链上状态（完整地址取自 `bundle-mainnet-v17.0.json`）：
- `JettonMaster` · `get_jetton_data`：`totalSupply = 10,000,000,000 A9`、`mintable = false`、`admin_address = null`
- `treasuryJettonWallet` · `get_wallet_data`：余额精确为 `1,800,000,000 A9`
- `rcJettonWallet` · `get_wallet_data`：余额精确为 `8,200,000,000 A9`
- `RoundController` · `get_protocol_state`：`currentRoundId = 0`、`keeper`/`roundOpener` 为 2/3 多签、`teamWallet` 匹配

### 1B 签收结论

- **结论**：[ ] 通过（允许申请波次 1C 独立授权）  /  [ ] 待补证  /  [ ] 停止
- **最终余额核对**：`JettonMaster` 弃权 `是/否` · `rcJettonWallet` 实收 `待填 A9` · `treasuryJettonWallet` 留存 `待填 A9` · `currentRoundId` `待填`
- **异常与处置记录**：待填
- **业主签收**：待填　**复核人**：待填　**时间**：待填

## 三、下一步衔接（波次 1C 与金库划拨前置提醒）

1. **波次 1C（独立授权后执行）**：核对 `worker/wrangler.toml` `[env.production.vars]` 与 1B 实测地址完全一致后，在 `worker/` 执行生产部署（三开关仍为 `"0"`），验收 `api.a9.lat/api/health` 与 `api.a9.lat/api/config` 返回 200 OK、只读拦截 `400 PRESALE_CLOSED` / `403 CHEST_OPEN_DISABLED` 与移动端 `ton_proof` 绑定。
2. **金库 1,800,000,000 A9 划拨台账**：波次 1B 实收核验通过后、进入波次 2 之前，按 `ops/RC1_分波次实施与验收方案.md` 的「金库划拨授权台账」对商城首批、推广首批、STON.fi 流动池与冷存留底逐笔独立编号授权与签收。
