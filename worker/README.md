# A9 Worker、冲关卡与宝箱商城出账

Cloudflare Worker / D1 提供 v17.3 轮次读取、`ton_proof` 钱包会话、宝箱商城、冲关卡、集市及推广发卡接口；Telegram 提供可选入口与通知。API 入口经过模块化拆分为 `src/routes/admin-routes.mjs`、`src/routes/chest-presale-routes.mjs`、`src/routes/social-prediction-routes.mjs`、`src/routes/quest-cards-routes.mjs` 以及 `src/d1-presale-repo.mjs`，统一使用 `{ ok, data, ts }` 或 `{ ok: false, error }` 信封。小程序统一通过 `a9-mini-app/js/data.js` 读取。

本页描述仓库实现。生产环境启用、远程 D1 迁移、密钥注入及真实签名仍按分波次授权执行。

## 宝箱商城与历史推广账本

- 只有 `presale_hot_wallet` 承担项目方自动出账。六档付费箱（`0.99–500 GRAM`）的固定 A9 直发买家钱包，保底冲关卡和额外抽中的冲关卡入金库。配送费为 `0.06 GRAM`，异常或逾期退款沿用商城流程。
- 每个钱包最多同时持有 3 笔仍有效的待支付订单；到期的未支付订单不再占用该数量名额和商城库存预留，相关发卡额度由后台到期处理释放。已支付订单不计入该待支付数量限制，也不设累计购箱次数上限；其他库存、渠道额度与安全门禁仍适用。重复提交可使用同一幂等键取回原订单，不同订单内容不得复用同一键。
- `src/payout-daemon.mjs` 使用 `A9_PRESALE_HOT_WALLET_ADDRESS`、持久账本和 TonCenter 启动。执行模式另需明确配置商城签名钱包、A9 JettonMaster 及既有执行确认。旧推广热钱包配置无法启动推广扫描或出账。
- 无扫描游标时，TonCenter v3 从账本起点按逻辑时间升序补扫，不再只取最新 30 笔。`A9_PRESALE_SCAN_START_UTIME` 可指定已核实的最早账本时间（Unix 秒，默认 `0` 从创世开始）；不可填晚于仍可能付款的旧单时间。每批入账全部处理成功后才保存连续安全前缀，追平历史后才释放过期预留；RPC 异常、坏页和未终局交易均不得跳过。
- 发币和退款在签名前按入账、订单与尝试序号核对链上记录。新单首次完整扫描无记录即可发送，重试也必须预检。扫描失败或不完整继续等待。旧版随机编号无法还原全部历史尝试，无明确到账证据时转人工对账。恢复快照必须先切只读，尤其要人工核对快照之后的所有收支再恢复签名。
- 老客户端调用 `POST /api/promo/intent` 或 `POST /api/prediction/activate` 通过鉴权后收到 `410 PROMO_A9_RETIRED`。`GET /api/promo/balance/:wallet` 与 `GET /api/promo/claim/:id` 继续提供当前绑定钱包的历史账目。旧单响应标为 `payable: false`，没有付款地址。

## 推广冲关卡

推广卡直接发入金库。可交易卡可在市场卖出，所有用于冲关的卡只提供入场额度，用户自备 A9 本金及链上网络费。

| 付费宝箱 | 箱价 | 邀请人所得（可交易） |
| --- | ---: | --- |
| 青铜 | 0.99 GRAM | 2×T1 |
| 白银 | 4.99 GRAM | 1×T2 |
| 黄金 | 9.99 GRAM | 2×T2 |
| 白金 | 19.99 GRAM | 4×T2 |
| 钻石 | 99.99 GRAM | 2×T3 |
| 传说 | 500 GRAM | 1×T4 |

| 免费助力箱 | 条件 | 奖励 |
| --- | --- | --- |
| 青铜 | 0 助力 | 2×T1，绑定 |
| 白银 | 2 助力 | 5×T1，绑定 |
| 黄金 | 10 助力、30 GRAM 商城流水 | 2×T2，可交易 |
| 白金 | 60 助力、300 GRAM 商城流水、50 人认证群 | 8×T2，可交易 |
| 钻石 | 300 助力、2,000 GRAM 商城流水、200 人认证群 | 2×T3，可交易 |

- 队长在群核验及队员条件满足后可获 `3×T2` 可交易卡。预热宝箱默认按 2 至 5 位有效好友发 `2×T1` 至 `5×T1` 绑定卡，以该轮配置为准。
- 通关返佣根据好友当轮真实锁仓额发可交易卡。按 `100,000 A9 → 1×T3`、`10,000 A9 → 1×T2`、`1,000 A9 → 1×T1` 从高到低分档。单个邀请人单轮最多 300 张 T1 等值（T2 等于 10 张 T1，T3 等于 100 张 T1）。
- 普通轮次空投发 `1×T2`，大奖发 `1×T3`，均可交易。12H 预言的猜中和首次猜错保底均为 `1×T1` 绑定卡。通关返佣与轮次空投主网写入入口继续返回 `503 V17_CHAIN_SETTLEMENT_UNAVAILABLE`，等待链上终局校验入口独立验收。
- 历史通关返佣和轮次空投中未能解析收卡钱包的记录保留为 `PENDING_BIND`，需按历史账本与身份映射审计核对，不能当作已经发卡。
- `quest_card_promo_quotas` 按渠道和卡档限制发行。额度用尽时拒绝发卡。保底宝箱掉卡与购箱返佣分别使用 `quest_card_chest_jobs` 和 `quest_card_promo_jobs`，订单变为 `COMPLETED` 时由 D1 触发器写入任务。返佣按渠道和订单号去重，任务可补跑，通知与卡片均以实际发放结果为准。

## 合成、锁仓与集市

| 合成 | 同档卡片 | A9 合成费 |
| --- | ---: | ---: |
| T1 → T2 | 10 | 5 A9 |
| T2 → T3 | 10 | 20 A9 |
| T3 → T4 | 10 | 200 A9 |
| T4 → T5 | 10 | 1,000 A9 |

服务端通过 `/api/config` 的 `questCards.fusionRecipes` 下发配方。合成费转入团队钱包，用户承担链上网络费。链上核验的备注为 `fuse:T[1-4]:<时间戳>`。旧付款单按建单时的配方快照核销，新建单使用 v3 配方。每轮 T4 的 80 张与 T5 的 8 张限额只用于宝箱额外掉落，合成及保底掉卡均可分配稀缺卡编号。

新人免费 20 张 T1 可以合出最多 2 张绑定 T2。输入卡必须同档且同为可交易或同为绑定。绑定合出的 T2 无法出售、无法继续合成，锁仓需自备 `1,000 A9`，占单轮 3 个总槽之一。单轮 1 张免费白卡的限制只统计 `NEWBIE_FREE` 来源。市场常规手续费为成交金额的 `4%`，符合条件的折扣券可将其降至 `2%`。

付款核验超过单次扫描预算时返回 `409 ONCHAIN_SCAN_INCOMPLETE`，继续核验原单即可续扫，不能重新付款。分页位置与已命中的付款写入既有 `quest_card_events` 的 `PAYMENT_SCAN_PROGRESS`，Worker 重启及 RPC 暂时失败后继续使用。完整扫描仍未找到的部分会在下次核验重新检查，以等待索引补齐。关闸只限制新单：Cron 在合成、官方购卡或插卡开关为 `0` 时仍核验存量付款，履行已付款单；释放未付款卡片仍需严格的链上未付款证明。

### 市场部分到账管理处置

`POST /api/admin/market/listings/:listingId/resolve-partial` 只接受 `A9_ADMIN_TOKEN` 写权限，必须配置真实链上核验器。适用于仍锁定的 `PARTIAL_PAYMENT` 订单，关闸时也可处理。请求均需 `agreementRef`（双方协商/工单编号，最多 160 字符，不填聊天原文或密钥）和 `paymentTxHashes`（实际原付款的完整 64 位十六进制交易哈希）。

1. 补款成交：`decision: "COMPLETE"`，提交卖家款及团队费两笔哈希。核验原买家、两个收款人、金额及本单备注后，过户、哈希占用、处置回执与管理审计一次原子提交。
2. 协商退款准备：付款窗口及 60 秒宽限期结束后，`decision: "PREPARE_REFUND"`，登记全部已确认原付款。返回每笔的 `refundPlan`（原收款人、买家地址、确切金额、专用备注），并将订单置为 `REFUND_REVIEW`，阻止普通核验继续成交。若后来发现第二笔付款，必须一并纳入退款，历史已确认凭据不可省略。
3. 退款后释放：双方自行执行退款后，`decision: "REFUND"`，提交同一 `agreementRef`、全部原付款哈希及 `refunds: [{paymentTxHash, refundTxHash}]`。逐笔核验原收款人向买家退回确切金额、专用备注及实际落地交易；成功后撤单，释放卖家卡片和折扣券，同时原子记录 `admin_audit_logs`。本接口只核对证据，不代签、不转账、不声称平台可以单方追回卖家资金。

审计表缺失或写入失败会使整笔管理处置回滚。相同完成请求可幂等重试，不同证据不能改写已完成处置；失败或扫描未完时卡片继续锁定。上述状态复用现有表，不需要 `0031` 迁移。

## D1 迁移、分布式租约与私人告警

- 已有库先核对迁移记录并按顺序补齐。[0025](migrations/0025_promo_to_quest_cards_v2.sql) 增加发卡额度与任务、通关返佣上限、告警状态及合成配方快照字段，并回填切换前已完成订单的待发返佣；[0026](migrations/0026_wallet_sessions.sql) 增加钱包证明挑战、钱包会话、6 位邀请码与旧身份映射审计（待换绑、未绑定及冲突记录需人工核查，已记账或状态不明的旧返佣保留历史记录供核查）；[0027](migrations/0027_admin_audit_logs.sql) 增加管理审计留痕；[0028](migrations/0028_payout_and_chest_job_leases.sql) 增加出账与发卡任务分布式租约、Webhook 幂等去重与写入幂等键；[0029](migrations/0029_query_indexes_and_cleanup.sql) 增加热查询组合索引并清理冗余单列索引；[0030](migrations/0030_market_orders_created_at_indexes.sql) 补齐用户市场订单按 `created_at DESC` 排序的组合索引。
- [0031](migrations/0031_quest_card_batch_supply_and_anchors.sql) 建立首批创世发行六个硬上限池、原子计数和管理员链上存证登记。`GET /api/cards/supply-transparency` 只返回聚合统计、SHA-256 和持仓 Merkle Root；管理员经 `POST /api/admin/cards/supply-anchors` 登记已广播的交易哈希，写入 `admin_audit_logs`。旧库缺少 0031 时公开查询返回 `migrationRequired`，所有直发失败关闭。
- 空库按仓库现役 `migrations/0001…0043` 清单顺序初始化（远端已应用版本以该环境迁移记录为准，须核验）。本地测试通过 `schema.sql` 建空库校验表、索引和触发器一致。`node ops/scripts/d1-backup-drill.mjs` 另会创建非空订单、入账和待出账，备份后由本地模拟链确认付款，再恢复旧快照，断言对账完成且恢复后广播次数为 `0`；这是隔离 SQLite 与模拟链演练，不代表主网实测。远端是否已应用以该环境迁移记录为依据；远程迁移须先备份、演练恢复并获得授权。
- 运维与弹性机制：`src/payout-daemon.mjs` 对已完成 A9 出账通过 `LEFT JOIN hot_wallet_payout_debits` 增量补漏并带分布式租约；`src/d1-http-client.mjs` 为每次请求设独立超时预算并仅对可重试瞬断做有限退避；`src/toncenter.mjs` 跨调用共享基于 `apiBase` 的节流窗口；市场列表与用户订单支持基于复合游标 (`nextCursor`) 与边界限制的稳定分页。
- 钱包灰度写操作使用 `A9_PILOT_MODE=allowlist` 和 `A9_PILOT_ALLOWLIST_WALLETS`，地址以逗号分隔。解析规则：按逗号切分、去首尾空白、忽略空项（支持尾随逗号），friendly / raw / testOnly 等同一地址的写法会归一到 `wc:hex64` 后比较。空名单合法但拒绝全部受保护写操作；出现无法解析的非空条目时，运行期对全部写操作失败关闭，部署时 `validateDeployEnv()` 直接返回 `PILOT_ALLOWLIST_INVALID` 并给出条目序号（不回显地址）。生产默认空名单，旧 Telegram ID 名单已退役、不再参与任何放行判断。
- 迁移 [0027](migrations/0027_admin_audit_logs.sql) 建立 `admin_audit_logs`：记录管理端写操作与鉴权失败（`action/path/method/actor_hint/client_ip/status_code/detail_json/created_at`）。`detail_json` 只按允许字段清单组装，token、Cookie、Authorization、钱包证明与原始请求体一律不落库。普通旁路审计失败不改变已成功业务的响应；市场资金管理处置要求审计与资金状态原子提交，审计失败则全部回滚。
- 会话接口：`POST /api/auth/logout` 只吊销当前会话；`POST /api/auth/logout-all` 吊销该钱包在当前网络下的全部有效会话（重复调用返回 `alreadyLoggedOut: true`）；`POST /api/admin/sessions/revoke` 使用 `A9_ADMIN_TOKEN` 吊销指定钱包，需 `walletAddress`，可选 `network` 且必须与本部署一致。`GET /api/auth/session` 永远 200，仅回答 `{ authenticated }`，供双端首屏判断登录态而不用 401 试错。
- 边缘限流为 isolate 内滑动窗口（每实例 8000 桶上限）：过期桶会回收，活跃桶保留计数，容量耗尽时只拒绝新键并返回 `Retry-After`，不整表清空。它只能约束单实例，跨实例总量依赖 Cloudflare 平台侧规则，因此不能当作资金限额。
- 私人 Telegram 告警使用 `A9_ADMIN_ALERT_TG_ID` 与 `A9_BOT_TOKEN`。未配置目标 ID 时保持静默。Worker 每分钟巡检守护进程是否超过 3 分钟未刷新心跳、商城热钱包可用库存和探测状态、商城订单或发卡任务的 `NEEDS_REVIEW` 队列、活跃轮次是否达到 `stakeCloseAt + observationSeconds`。
- 库存默认低水位为 `0.10 GRAM` 和 `2,500 A9`，可通过 `A9_HOT_WALLET_MIN_GRAM_NANO` 与 `A9_PRESALE_MIN_A9_RAW` 配置。D1 记录告警状态，同类异常每 30 分钟最多提醒一次，恢复时提醒一次。结算提醒按轮去重，由本地控制台人工发起结算。

## 并发请求、签名与 Telegram 恢复

- 通用 `X-Idempotency-Key` 在业务执行前通过 `INSERT OR IGNORE` 原子占用，绑定钱包、操作范围和请求内容。相同键、不同内容返回 `409 IDEMPOTENCY_CONFLICT`；相同内容尚在处理中返回 `409 IN_PROGRESS`，客户端应保留同一键稍后重试。完成响应缓存 24 小时。业务抛错或非 2xx 会清除本次占位；若业务已经成功而缓存响应写入失败，则保留占位防止重做，需核实实际业务结果后处理，不能盲目删除占位并重发。
- 实盘签名在调用钱包前同步占用 `PendingTxManager` 的 `signing` 单槽。拒签、钱包错误或最终身份检查失败均按本次 ID 释放；成功直接转为 `confirming`。调用页面用回执 `pendingTxId` 接管同一条跟踪记录；其他交易或无匹配 ID 的 `start()` 无法覆盖。所有状态只存 `sessionStorage`，仍不把资金或凭证写入本地偏好存储。
- `POST /api/me/telegram` 需当前钱包 HttpOnly 会话及受允许的 Origin，请求体仅需 `{initData}`。服务端用本部署 Bot Token 校验 Telegram 签名、有效期及用户 ID，再建立通知关联。小程序与官网共享设置页提供「关联 Telegram 通知身份」按钮，需在 Telegram 内打开；过期凭据需重新打开小程序。关联后可保存通知偏好，并为战队群管理员校验提供已验证 ID。接口不信任裸 Telegram ID，不改变钱包主账户，也不会触发旧账户换绑、历史资金迁移或覆盖其他钱包的关联。
- Webhook 的 `telegram_webhook_updates` 只记录已成功处理的更新。处理中使用 `runner_leases` 的 120 秒租约；并发重投收到 503 `IN_PROGRESS`，处理异常或回复发送失败收到 5xx 并释放租约，允许 Telegram 重投。进程中断后租约到期可接管，已完成的更新仍返回 `duplicate:true`。
- 多目标群播报按 `eventKey + chatId` 保存成功回执；失败目标进入 `api_idempotency_keys` 的独立 `tg_delivery` 范围（不是用户请求范围），存投递内容、尝试次数、HTTP 状态和下次尝试时间。Cron 独立于当前轮次及行情 RPC 补跑，每次最多 10 个，仍严格受播报开关控制。一般失败至少等待 30 秒，429 尊重 `retry_after`（最多 600 秒），400/403 等待 30 分钟；成功目标不会随失败目标一起重发。
- 自动补发最多持续 24 小时。仍失败的目标变为 `status_code=410` 的持久死信，保留内容及失败记录，普通幂等过期清理不会删除它们；需运维核对收件群、权限及消息时效后另行处置。成功任务保留短期队列记录及长期目标回执。旧版只有总事件回执，无法从中可靠重建哪些群已收到，不自动重播这些旧事件。
- 发送成功到回执落库之间若发生崩溃，或 Telegram 已接收但网络回包丢失，外部接口无法提供绝对的只投递一次保证；本次保证已记录成功的目标不会在普通重试中再次发送。生产需现有 0028 表完整，未增加表或列，不占用迁移 0031。

## 存活与业务就绪探测

`GET /api/health` 的 `alive` 表示进程可响应，`ready` 表示业务可用。Worker 核验配置网络、`v17` 协议、D1、最近 60 秒链上状态，并明确返回 `checks.phase`、`checks.chain` 和 `checks.runner`。RPC 异常、错误协议或资金阶段缺失有效同网心跳时返回 HTTP 503、`ok:false`。只有链上明确返回 `currentRoundId=0` 且数据新鲜才属于合法 `NO_ROUND`，数据缺失不算未开轮。

资金入口全部关闭且没有待处理商城订单时为 `readonly`，Runner 可以为 `NOT_REQUIRED`；开启资金入口或仍有存量待处理订单时为 `funds`，要求生产心跳守卫开启且存在新鲜、同网、非 dry-run 的正常心跳。外部脚本同时核对 health/config，默认预期主网 v17；候选环境必须显式 `--network testnet`，可以用 `--phase readonly` 或 `--phase funds` 固定预期波次。例如：

```bash
node ops/scripts/external-uptime-check.mjs --base-url https://api.a9.lat --network mainnet --phase readonly
```

## 本地验证命令

在仓库根目录执行。

```bash
node --test --test-concurrency=1 worker/tests/*.test.mjs
node --check worker/src/server.mjs && node ops/scripts/d1-backup-drill.mjs
(cd worker && node src/server.mjs)
```

本地 Node 服务可用于调试读接口。持久账本、发卡原子性和迁移应以 Worker / D1 测试通过为准。

应用每用户每轮仅可锁仓冲关一次，单次可选 1–3 张卡。未付款取消后可重新选择；成功参与后不可追加，提前解押后也不可重入。Worker 按用户和钱包共同检查，D1 事务防并发重复。此限制适用于应用入口；锁定的 v17 链上合约仍允许追加/重入，链上强制变更需另行授权审计。

## 安全加固新增件（本地实现）
- `src/wallet-sessions.mjs` / `src/auth.mjs`：iframe Bearer 短时会话（`transport: 'bearer'`，仅钱包 API）。
- `src/admin-session.mjs`：短时管理员会话、IP 失败锁定、scope 校验。`A9_ADMIN_TOKEN` 仅紧急后门。
- `src/delivery-lease.mjs` / `d1-presale-repo.mjs` / `presale-hotwallet.mjs`：lease_epoch fencing 与 payout 状态 CAS。
- `src/payout-daemon.mjs`：库存回执 keyset 游标（每轮 8 笔，重启续扫，链上查询失败 fail-closed）。
- `src/cron-coordinator.mjs`：全局/阶段租约、超时、执行记录；告警哨兵独立兜底。
- `src/rate-limit.mjs`：可信 IP 边界、分组额度、D1 共享限流适配器（`createD1RateLimitAdapter`）与 1 MiB 请求体上限；生产 `A9_SHARED_RATE_LIMIT_D1=1` 用 `DB` 绑定跨实例共享额度，关键入口后端不可用 fail-closed。
- `src/admin-session.mjs`：`parseAdminOperatorAllowlist` 从 `A9_ADMIN_OPERATORS` + 已验证 Telegram 身份派生 operatorId/scope，绝不信 body。
- 新增迁移 0039–0043；`schema.sql` 已同步，`ops/scripts/d1-backup-drill.mjs` 会校验最新迁移（0043）、必需表/列和全量 Schema 一致性。
