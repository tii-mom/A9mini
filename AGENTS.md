# AGENTS.md — A9mini 工作约定

## 项目边界与分支协作
- BAM（`/Users/yu1/Desktop/BAM`）是**只读迁移来源**。不得在 BAM 中提交任何实现改动；BAM 历史未跟踪文件一律不碰。
- `a9-official-web/` 由独立官网 worktree `codex/a9-official-web` 并行开发，非明确授权不得修改或提交该目录。
- 所有小程序、Worker、Bot、Ops 与生产合约实现、配置、文档、测试落在 `/Users/yu1/Desktop/A9mini`。
- 本地预览与测试产物目录由 `.gitignore` 忽略。
- **分支纪律**：小程序/后端/运维集成统一在 `release/a9-rc1`；未经业主明确验收通过与书面授权，不得合并 `main` 或执行生产发布。
- 官网 Web 与 Telegram 小程序的钱包身份会话使用 `ton_proof` 验证及 Worker 签发的 `__Host-a9_session` HttpOnly Cookie；钱包使用 6 位邀请码进行归因。Telegram SDK 按需加载，微信/QQ 内置浏览器提供外跳引导；四套裂变海报为 `1080×1920` Canvas 图片，二维码由前端本地绘制。

## 设计红线
- 视觉体系统一为「任天堂第一方红白触感界面」（以双端 `css/tokens.css` 为单源真值：雪白底 `#F4F5F8` + 任天堂正红 `#E60012`，支持暗夜石墨 `#121318` 主题），保留双端现役共享生产素材 `a9-mini-app/assets/boxheads/` 与 `a9-official-web/assets/boxheads/`（各 37 个文件，`sync-app.mjs` 与 `check-dist.mjs` 强依赖）及双端 `assets/token/` 官方代币图标，绝不可删除（旧 `assets/paper-craft/` 已退役清理）。
- 主导航与命名体系统一为 **冲关 / 金库 / 市场 / 战队**（`Quest / Vault / Market / Squad`，应用总称 `A9`，中英双语同步）；底栏「市场」使用商店／摊位图标，宝箱图标只用于市场内「宝箱」子页，「宝箱商城 / Chest Mall」仅保留为商品详情与说明文案。市场三级入口统一为 **宝箱 / Chests**、**交易 / Trade**、**合成 / Fusion**；交易页内部二级入口统一为 **买卡 / Buy**、**卖卡 / Sell**、**订单 / Orders**，点击卖卡后的具体动作仍称「寄售 / List」。历史路由与深链（`#/internal/market`、`#/market`、`#/market?tab=cards`、`#/market?tab=fuse`、`#/claim`、`#/rewards`、`#/warmup`、`#/team/invite`、`#/risk/audit`）必须持续可用，三级入口切换写入 hash 历史以保证浏览器返回可用。
- 优先复用 `css/tokens.css`、`components.css`、`animations.css`，不新建互相覆盖的样式系统；不迁入 BAM 的 CSS / 组件样式 / 视觉规范。
- **全站数字完整展示，不缩写**（如 `10,000,000,000 A9`、`700,000,000 A9`、`550,000,000 A9`、`200,000,000 A9`，严禁 `100 亿` / `7 亿` / `200M` / `700M` 等缩写）；金额单位统一；零 Emoji、零原生系统控件。

## 模式隔离与生产总闸矩阵（不可绕过）
- `config.isDemo === true`：允许模拟钱包、模拟余额、随机行情、随机哈希、模拟开箱/领取、阶段与角色场景切换。
- `config.isDemo === false`（`?mode=live`）：**默认严格只读**，资金动作一律拦截；钱包 SDK / 配置 / 接口缺失时显示明确异常与重试；`lockMode: true` 时禁止 `?mode=demo` 切换。
- **生产总闸与分波次开关矩阵（1 项前端总闸 + 7 项 Worker 开关 + 白名单/心跳守卫）**（未获对应上线波次单独授权前一律保持关闭）：
  1. 前端实盘签名总闸：`window.__A9_CONFIG__.liveFundsEnabled === true`（仅允许由受信任部署配置显式注入，URL 参数绝不可开启，且 `tonconnect.js` 签发瞬间复验 `assertWalletReadyForLiveTx()`、`ton_proof` 与 `config.allowedLiveActions` 动作白名单）；
  2. 宝箱商城下单开关：`worker/wrangler.toml` `A9_PRESALE_OPEN = "0"`；
  3. 免费开箱与队长创世金库发卡开关 `A9_CHEST_OPEN_ENABLED = "0"`，由 `/api/config` 的 `chestMall.openEnabled` 提供。
  4. Telegram 群/私聊播报开关：`A9_BROADCAST_ENABLED = "0"`；
  5. 冲关卡二级交易开关：`A9_CARD_MARKET_ENABLED = "0"`；
  6. 冲关卡阶梯合成开关 `A9_CARD_FUSE_ENABLED = "0"`。
  7. 冲关卡官方封顶价购卡开关：`A9_CARD_OFFICIAL_CAP_ENABLED = "0"`；
  8. 冲关卡插卡参赛锁仓开关：`A9_CARD_STAKE_ENABLED = "0"`；
  - 辅助安全守卫：`A9_PILOT_MODE = "allowlist"`（配合 `A9_PILOT_ALLOWLIST_WALLETS`，生产名单默认留空）、`A9_REQUIRE_RUNNER_HEARTBEAT = "1"`；`wrangler.toml` 中保留的 `A9_PRESALE_RATE_A9_PER_TON` 与 `A9_PRESALE_MIN_ORDER_TON` 仅为历史兼容读取字段（固定 SKU 下单已拒绝旧汇率）。
- `js/demo-data.js` 是唯一允许出现模拟资金数据的地方；`tx-ux.js` 仅使用 `sessionStorage` 追踪在途交易且实施全局单槽防重锁。
- `localStorage` 键 `a9_ui_prefs_v1` 只存 `settings`、`user.profileMode`、`user.autoRenew`（键位兼容保留）。不得把余额、凭证、轮次、行情写入任何持久化存储。
- 模式不写入 `localStorage`；URL 参数仅在未开启 `lockMode` 时优先于 `window.__A9_CONFIG__`。

## 数据契约与后端存储
- `js/data.js` 是唯一前端读取层，复用统一 `ENDPOINTS` 与 `ApiResponse<T>` 信封（`{ok, data, ts}` / `{ok:false,error}`），并以 `PROTOCOL_SPECS` 作为前端参数单源真值。
- 服务端状态与时间驱动轮次阶段、倒计时、目标价、判定均价与达标时段；缺值用 `null` 并在 UI 显示明确状态（严防 `Number(null) === 0`），**绝不把 0 当成真实价格，也不把演示数字当真实余额**。
- Worker D1 现役完整迁移清单为 **`worker/migrations/0001..0043`**（远端已应用版本待核验，按各环境 `d1_migrations` 记录补齐）。波次 1A 基础库为 `0001..0015`，`0016..0018` 为终局快照、精算预留及出账保护，`0019..0024` 为冲关卡与市场、链上签名及付款核验，`0025_promo_to_quest_cards_v2.sql` 为推广发卡配额、任务、配方快照、告警与旧单回填，`0026_wallet_sessions.sql` 为钱包证明挑战、HttpOnly 钱包会话、6 位邀请码及旧身份映射审计，`0027_admin_audit_logs.sql` 为管理审计留痕，`0028_payout_and_chest_job_leases.sql` 为出账/发卡分布式租约、Webhook 去重与写操作幂等键，`0029_query_indexes_and_cleanup.sql` 为查询组合索引与冗余索引清理，`0030_market_orders_created_at_indexes.sql` 为用户市场订单按 `created_at DESC` 排序的组合索引，`0031_quest_card_batch_supply_and_anchors.sql` 为首批创世冲关卡六池硬上限、原子发卡计数与链上存证登记表。0032 按绑定卡来源校正首批六池计数。各环境按其已应用记录补齐；仓库存在迁移文件不代表远端已应用。依赖对应表的 Worker 或 Daemon 在迁移验收后启用。缺失必需表时资金路径明确拒绝。新变更追加新编号，`worker/schema.sql` 同步维护并通过空库一致性与备份恢复演练（`node ops/scripts/d1-backup-drill.mjs`）测试。

## v17.3 涨价解锁（Price-Unlock）+ 宝箱直发唯一主网架构
- **4 合约极简架构**（`A9mini/v17/` 为全项目唯一维护与生产合约套件，`17.3.0` 版本，`ci/artifacts.sha256` 4/4 已锁定；严格 O(1) 零待决字典、32 位无限轮次）：标准零魔改 TEP-74 `JettonMaster` + `JettonWallet`（`10,000,000,000 A9` 一次铸完验明即永久弃权）、极简 `RoundController`（4 态状态机，单笔 `SettleRound`，含出账 bounce 恢复队列与无许可重试、锁仓期急停与两步角色交接时锁，附带 >= 0.06 GRAM 的无效入金即时原路退回）、极简 `StakeTicket`（单用户单轮，头矿/普通分账记账）。
- **奖池分完为止（无固定 10 轮上限、无第 10 轮 $0.50 底线）**：总奖励池 `7,000,000,000 A9`（每轮基础 `700,000,000 A9` + `carryRaw` 滚存）+ 团队池 `1,200,000,000 A9`（按 10% 同步递减及按实发比例释放），主网部署由 `treasury` 一次性注资 `8,200,000,000 A9` 至 `RoundController`。
- **链上核心玩法（v17.3 涨价解锁 · 全币圈母语版）**：
  - 目标价走廊 `[1.30×, 2.00×]`；最低锁仓 `100 A9`；全员 `1 A9 = 1 份` 公平分奖；单轮奖金封顶 `5×`（超额 100% 滚存下轮）。
  - 单轮节奏：`24H` 锁仓（前 `6H = 21,600s` 为「头矿 6H · 5% 止损」，之后为「10% 止损」，同地址按 `earlyAmountRaw / lateAmountRaw` 分账防追加白嫖）→ 封盘禁进禁出 → `12H` 冲价（`12` 根 1H K 线，`≥ 8/12` 达标通关）。
  - 提前解押（`OP_TICKET_EARLY_EXIT = 0x52540306`，附 `0.34 GRAM` 双动作 Gas）：仅限 `24H` 锁仓期内（`now < stakeCloseAt`）可执行，退 `85%` 本金、扣 `15%` 销毁；进入 `12H` 冲价期自动拒绝（`Errors.LockClosed = 225`）。
  - 通关与 3 折急提：退 `100%` 本金 + `20%` 秒提（`0.22 GRAM` Gas），余下 `80%` 分 `14` 天（`1,209,600s`）逐秒解锁（每日 `5.71%`，永久不倒扣）；支持随时对**尚未解锁的未来余额**走 `3 折急提`（`instantDiscount = true`，`0.34 GRAM` 双动作 Gas：`30%` 秒提 + `70%` 直接销毁；满 14 天后误传零销毁 100% 实发）。
  - 未通关（永不爆仓 · 自动止损）：头矿 6H 自动退 `95%` 本金（烧 `5%`）、普通自动退 `90%` 本金（烧 `10%`），另烧向上取整一半奖池与一半团队结转；零锁仓空轮无论胜负 100% 滚存零销毁且不放大后续轮次预算；7 天超时 `AbortRound` 无许可 `100%` 无损退本；事件 `EvEarlyExited = 0x52540109`、`EvInstantCashout = 0x5254010A`。
- **v17.1 宝箱商城与链下推广发卡**：
  - **宝箱商城（6 档固定 A9 · 冲关卡入金库）**：`0.99–500 GRAM` 共 6 档纯整数 SKU（含 500 GRAM 传说宝箱、不限个人购箱上限），固定 A9 经 TEP-74 直发买家钱包，保底冲关卡与抽中的额外卡发至金库；冲关卡仅提供入场额度，参赛须自备等额 A9 和 GRAM；下单仅收一次 `+0.06 GRAM` 配送 Gas，逾期/异常退款扣除 `0.03 GRAM` Gas；配 6 档任天堂开箱剧场（`js/chest-theater.js`）。
  - 免费箱、商城与通关返佣、队长奖励、预热和活动奖品发冲关卡，直接入金库。每渠道按卡档限额。商城买家掉卡与邀请人发卡独立落盘，后台可幂等补发。
  - 四级合成统一用 `10` 张同档卡（新单配方 `v3`），费用为 `5 / 20 / 200 / 1,000 A9`。新人免费 T1 只可合出绑定 T2。旧合成单按原配方核销。应用与 Worker 每用户每轮仅允许一次锁仓冲关（单次仍可选 1–3 张卡）；未付款取消可重试，已参与后不可追加或提前解押后重入。锁定 v17 合约本身仍保留追加/重入能力，链上强制变更需另行授权与审计。
  - 商城热钱包承担自动出账与退款。推广热钱包与旧领币签名已退役，历史 A9 账本和旧推广单保留对账。详见 [Worker 说明](worker/README.md) 和 [现役文档索引](docs/00-文档索引与冻结清单.md)。
- **全币圈母语术语与全局禁用词守卫**：
  - 核心口径：`涨价解锁 / 头矿 6H · 5% 止损 / 24H 锁仓 → 12H 冲价 / 提前解押（扣 15% 销毁）/ 永不爆仓 · 自动止损 / 20% 秒提 + 14 天逐秒解锁 / 3 折急提（7 折销毁）/ 异常中止 · 退回本金 / 宝箱商城（固定 A9 到钱包，冲关卡到金库）`。
  - 原生币对外名称与代码统一为 **GRAM**；**TON** 仅保留为区块链名称与技术协议名称。
  - **严禁出现旧术语与违规文案**（已由 `a9-mini-app/js/batch-a-live-guard.test.mjs` 全局强断言守卫）：`十城`、`军饷`、`攻城令`、`主城`、`商会`、`背包`、`主城商行`、`A9 兑换屋`、`暴击`、`早鸟`、`Early Bird`、`链上质押`、`自动连闯`、`Auto-Continue`、`1 GRAM = 2,002 A9`、`24H 预言/观测盘/竞猜`、`16/24`、`15x`、`No Liq`、`200M`、`700M`。

## 仍然有效的安全边界（业主重申）
- 未经业主授权不得修改已锁定哈希的 `v17`（`17.3.0`）合约及其编译产物、主网部署包 `ops/deploy-console/bundle-mainnet-v17.json` 与既有 D1 迁移脚本（`0001..0027`）。
- 未经波次单独授权，前端总闸和 7 项 Worker 生产开关必须保持关闭。生产心跳守卫保持开启。
- 不得混用演示数据与真实数据，不得伪造资产、收益、支付、绑定、分享或用户人数。
- 未经业主明确通知验收通过，不进入下一阶段、不合并生产分支 `main`。

## 合约、运维与上线波次
- 唯一生产合约源码与锁定哈希位于 `A9mini/v17/`（`ci/artifacts.sha256`）；主网部署脚本使用 `ops/tolk/deploy_v17.tolk`、`ops/scripts/deploy-v15.mjs --protocol v17`、`ops/scripts/round-ops.mjs --protocol v17`（全部默认 dry-run，真实广播需显式 `--execute` 与环境变量确认），分波次步骤见 `ops/MAINNET_LAUNCH_RUNBOOK.md`。
- 主网部署、资产迁移、生产 D1 迁移（`--remote`）、Secrets 注入、Bot Webhook / Telegram 入口切换需单独书面授权；密钥由环境注入，严禁入库。

## 验收与必跑基线
- 视口 `390×844` 及更窄；检查底栏遮挡、倒计时/按钮溢出折行、长金额完整展示、暗夜主题对比度、多语言、Telegram 安全区与弹层。
- 提交前运行全栈基线。
  - `node --test --test-concurrency=1 a9-mini-app/js/*.test.mjs worker/tests/*.test.mjs ops/scripts/*.test.mjs ops/scripts/selftest.mjs`
  - `python3 -m unittest a9-mini-app/bot/test_a9_bot.py`
  - `(cd v17 && PATH="$HOME/.acton/bin:$PATH" acton test && shasum -a 256 -c ci/artifacts.sha256)`
  - `node --check worker/src/server.mjs && node ops/scripts/d1-backup-drill.mjs`
- 区分「原有失败」与「迁移引入失败」，不得把演示环境结果写成链上实测。

## 安全加固基线（0039–0043，本地已实现，远端未迁移）
- 新增迁移 `0039_iframe_bearer_sessions.sql`（短时 Bearer 会话用途列）、`0040_admin_session_audit.sql`（管理会话/失败锁定/审计操作人）、`0041_lease_fencing_cron.sql`（租约 epoch + Cron 阶段租约）、`0042_inventory_cursor_payment_intents.sql`（库存 keyset 游标 + 服务端支付意图）、`0043_shared_rate_limit_counters.sql`（D1 共享限流计数器）。0001–0038 保持原样，远端 D1 迁移需单独书面授权；远端已应用版本待核验。
- Telegram iframe：无 Cookie 时走短时 Bearer（15 分钟，仅内存持有，D1 只存哈希）；Bearer 仅普通钱包 API，禁止 `/api/admin/*`；顶层浏览器 Cookie 流程保持兼容。
- 热钱包：租约 epoch 单调递增且软释放保留水位（不回退）；renew/release/payout 状态写入必须匹配 key+owner+epoch **且 lease_until > now**（到期无人接管也不得写入）；广播前复验租约仍有效，先落 BROADCASTING 与确定性 query_id；广播超时只查链不重发；库存回执按持久化 keyset 游标每轮 8 笔补扫，未覆盖扣账用精确 SQL SUM 全量计入准备金，链上回执查询失败或必需表缺失即 fail-closed。
- 管理端：`A9_ADMIN_TOKEN` 仅为紧急后门，不可签发会话；短时管理员会话（operatorId/scope/iat/exp/jti）的 operatorId/scope 只来自「已验证 Telegram initData + `A9_ADMIN_OPERATORS` allowlist」，`body.operator/operatorId/scope` 永不参与授权；审计与业务写原子提交，异常退款/关单等所有关键管理写审计失败均回滚业务。
- Cron：全局租约 + 各阶段独立租约；阶段超时后旧任务结束前禁止接管（租约延长到旧任务真正 settle 才释放）；超时/失败不阻塞告警哨兵；阶段运行记录用真实墙钟耗时（含毫秒）、状态与积压。
- 共享限流：生产/候选 `A9_SHARED_RATE_LIMIT_D1=1` 用 D1（迁移 0043）跨实例共享额度，`A9_REQUIRE_SHARED_RATE_LIMIT=1` 时关键入口后端不可用即 fail-closed（429）；生产只信 `cf-connecting-ip`，XFF 仅本地测试模式。
- 限流：生产只信 `cf-connecting-ip`，`x-forwarded-for` 仅在 `A9_ALLOW_X_FORWARDED_FOR=1` 的非生产模式生效；POST/PATCH/DELETE 请求体上限 1 MiB；本地内存桶为测试 fallback，生产可通过 `A9_RATE_LIMIT_ADAPTER` 接入共享限流。
- 只读审计：`node ops/scripts/migration-audit.mjs --db <backup.sqlite>` 或 `--remote`，只查询绝不迁移；`d1-backup-drill.mjs` 同时校验迁移最新记录、必需表、必需列与 Schema 全量一致性。
