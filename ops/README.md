# A9mini 运维入口

现役主网使用 [v17.3](../v17/README.md) 的 4 个合约（`RoundController` 等产物 SHA-256 已锁定，过时历史版本代码与旧演练归档已清理）。运维脚本默认 dry-run，主网操作按 [分波次上线手册](MAINNET_LAUNCH_RUNBOOK.md) 逐项授权。

| 路径 | 用途 |
|---|---|
| `scripts/deploy-v15.mjs --protocol v17` | 部署预检与 Acton 部署入口 |
| `scripts/round-ops.mjs --protocol v17` | 开轮、结算与异常中止。开轮、结算可导出未签名多签提案 |
| `deploy-console/` | 主网部署控制台与锁定部署包（`deploy-console/bundle-mainnet-v17.json`） |
| `tolk/deploy_v17.tolk` | v17.3 合约部署脚本 |
| `config/daemon.mainnet.env.template` | 商城出账和发卡守护进程配置模板 |
| `scripts/d1-backup-drill.mjs` | D1 空库全迁移对齐与本地备份恢复一致性演练 |
| `scripts/external-uptime-check.mjs` | 外部健康探测与延迟阈值检查 |
| `scripts/selftest.mjs` | 离线自测 |

波次 1A 基础库为 `0001..0015`，仓库 D1 迁移清单包括 `0001..0032`，其中 `0026_wallet_sessions.sql` 处理钱包会话、短码及旧身份映射审计，`0027_admin_audit_logs.sql` 记录管理审计日志，`0028_payout_and_chest_job_leases.sql` 增加分布式出账/发卡租约与幂等表，`0029_query_indexes_and_cleanup.sql` 增加热查询组合索引并清理冗余索引，`0030_market_orders_created_at_indexes.sql` 补齐用户市场订单按创建时间排序索引，`0031_quest_card_batch_supply_and_anchors.sql` 建立首批发行上限和链上存证登记表。各环境按已应用记录顺序补齐；仓库存在迁移文件不代表远端已执行。推广奖励直接发冲关卡，推广热钱包与旧领币签名已经退役，历史账本保留对账。商城 A9 配送和退款继续由商城热钱包处理。迁移和当前波次 2 的业务细节见 [Worker 说明](../worker/README.md)。

在 `ops/` 目录运行离线自测。

```bash
node scripts/selftest.mjs
```

主网只读部署预检及签名来源清单要求见 [仓库总览](../README.md#常用验证命令)。
